/**
 * Invariant framework (ARCHITECTURE.md section 13). An invariant that cannot fail is worthless:
 * every active check has a corruption test in `invariants.test.ts`. Never weaken a check; when one
 * fails, route it to the owner named in `owner`.
 */
import { ACCOUNTS, balanceSheet, checkLedgerInvariants } from '@nepo/sim/accounting';
import { checkEconomyInvariants, expectedCaptureFor } from '@nepo/sim/economy';
import {
  calendarFromTick,
  DAYS_PER_MONTH,
  DAYS_PER_QUARTER,
  DAYS_PER_YEAR,
  findNonFinite,
  hashState,
  restore,
  snapshot,
  type World,
} from '@nepo/sim/engine';
import { checkFinanceInvariants } from '@nepo/sim/finance';
import { checkManufacturingInvariants, ppeByEntity } from '@nepo/sim/manufacturing';
import { checkRetailInvariants, ppeOfStores } from '@nepo/sim/retail';
import type {
  AccountingState,
  CompanyId,
  FacilityId,
  InventoryLot,
  ProductId,
  StoreId,
} from '@nepo/sim/schema';
import { goodsKey, type GoodsTracker, type Tally } from './goods.js';
import type { LedgerTally } from './ledger-tally.js';
import type { AnySystem } from '@nepo/sim/engine';

export interface Violation {
  invariant: string;
  seed: number;
  tick: number;
  entity?: string;
  detail: string;
}

export interface InvariantContext {
  seed: number;
  /** Paths from a `hashState(..., { collectNonFinite: true })` walk of this tick, if one was done. */
  nonFinite?: readonly string[];
  /** Event tally since tick 0; enables the event-side half of `4-goods-conservation`. */
  goods?: GoodsTracker;
  /** Journal tally since tick 0; enables the tick-by-tick half of `1-ledger`. */
  ledger?: LedgerTally;
}

export interface Invariant {
  /** Stable id, e.g. `1-ledger`. */
  id: string;
  title: string;
  /** Directory/agent that owns the bug when this fails. */
  owner: string;
  /** Not applicable worlds are reported as skipped with `skipReason`. */
  applicable(world: World): boolean;
  skipReason?: string;
  check(world: World, ctx: InvariantContext): Violation[];
}

function violation(
  invariant: string,
  ctx: InvariantContext,
  world: World,
  detail: string,
  entity?: string,
): Violation {
  const v: Violation = { invariant, seed: ctx.seed, tick: world.state.tick, detail };
  if (entity !== undefined) v.entity = entity;
  return v;
}

/** Check 1: Σ balance === 0 per entity, every entry balanced (accounting's checker). */
export const ledgerInvariant: Invariant = {
  id: '1-ledger',
  title: 'Ledger: entries balanced, Σ balance === 0, balances and reports equal the journal',
  owner: 'packages/sim/src/accounting (a balance written outside it: the writing system)',
  applicable: () => true,
  check(world, ctx) {
    const out = checkLedgerInvariants(world.state.accounting).map((v) =>
      violation(this.id, ctx, world, `${v.code}: ${v.message}`, v.entityId),
    );
    for (const v of ctx.ledger?.violations ?? []) {
      out.push(violation(this.id, ctx, world, `tally: ${v.detail}`, v.entity));
    }
    return out;
  },
};

function sumByLead(
  accounting: AccountingState,
  entityId: CompanyId,
): { assets: number; rest: number } {
  const ledger = accounting.entities[entityId];
  let assets = 0;
  let rest = 0;
  if (ledger === undefined) return { assets, rest };
  for (const code of Object.keys(ledger.accounts).sort()) {
    const acct = ledger.accounts[code as keyof typeof ledger.accounts];
    if (acct === undefined) continue;
    // Codes are `aNNNN` (schema v2): the first digit is the account type.
    if (code.startsWith('a1')) assets += acct.balance;
    else rest += acct.balance;
  }
  return { assets, rest };
}

/** Check 2: A = L + E (two independent formulations) and netChange === closing - opening. */
export const balanceSheetInvariant: Invariant = {
  id: '2-balance-sheet',
  title: 'A = L + E now and in every report; cash flow adds up; the latest closes exist',
  owner: 'packages/sim/src/accounting',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    const acc = world.state.accounting;
    for (const entityId of Object.keys(acc.entities).sort() as CompanyId[]) {
      const ledger = acc.entities[entityId];
      if (ledger === undefined) continue;
      const bs = balanceSheet(ledger);
      if (bs.assets !== bs.liabilities + bs.equity) {
        out.push(
          violation(
            this.id,
            ctx,
            world,
            `balanceSheet: assets ${bs.assets} !== liabilities ${bs.liabilities} + equity ${bs.equity}`,
            entityId,
          ),
        );
      }
      const raw = sumByLead(acc, entityId);
      if (raw.assets !== -raw.rest) {
        out.push(
          violation(
            this.id,
            ctx,
            world,
            `raw balances: Σ assets ${raw.assets} !== -(Σ non-assets) ${-raw.rest}`,
            entityId,
          ),
        );
      }
      // The close of the last elapsed month, quarter and year must be there. (A report missing from
      // the middle, or wrong figures, are the ledger checker's job.)
      for (const [kind, days] of [
        ['month', DAYS_PER_MONTH],
        ['quarter', DAYS_PER_QUARTER],
        ['year', DAYS_PER_YEAR],
      ] as const) {
        if (world.state.tick < days) continue;
        const due = Math.floor(world.state.tick / days) * days - 1;
        let newest: number | undefined;
        for (const r of ledger.reports) if (r.kind === kind) newest = r.tick;
        if (newest !== due) {
          out.push(
            violation(
              this.id,
              ctx,
              world,
              `newest ${kind} report is at tick ${String(newest)}, expected ${due}`,
              entityId,
            ),
          );
        }
      }
      ledger.reports.forEach((r, i) => {
        const cf = r.cashFlow;
        const where = `report #${i} ${r.kind} ${r.year}-${r.month}`;
        if (cf.netChange !== cf.closingCash - cf.openingCash) {
          out.push(
            violation(
              this.id,
              ctx,
              world,
              `${where}: netChange ${cf.netChange} !== closing ${cf.closingCash} - opening ${cf.openingCash}`,
              entityId,
            ),
          );
        }
        if (r.balance.assets !== r.balance.liabilities + r.balance.equity) {
          out.push(violation(this.id, ctx, world, `${where}: report A !== L + E`, entityId));
        }
      });
    }
    return out;
  },
};

/** Check 5: no NaN / Infinity / -0 anywhere in state. */
export const finiteInvariant: Invariant = {
  id: '5-finite',
  title: 'No NaN, Infinity or -0 in state',
  owner: 'the system owning the offending slice (path in detail)',
  applicable: () => true,
  check(world, ctx) {
    return (ctx.nonFinite ?? findNonFinite(world.state)).map((path) =>
      violation(this.id, ctx, world, `non-finite value at ${path}`),
    );
  },
};

/** True when the tick that just executed was a year end (derived from the calendar). */
export function isFirstTickAfterYearEnd(world: World): boolean {
  return (
    world.state.tick > 0 && calendarFromTick(world.state.tick - 1, world.state.epochYear).isYearEnd
  );
}

/**
 * Check 8: year-end close. `state.tick` is the next tick to execute, so when the tick that just
 * executed (`state.tick - 1`) was a year end, accounting's `close` phase has run and posted the
 * closing entry: every income-statement account (4xxx-7xxx) must be exactly 0 in every entity.
 */
export const yearEndCloseInvariant: Invariant = {
  id: '8-year-end-close',
  title: 'First tick after a year end: every income-statement account (4xxx-7xxx) is 0',
  owner: 'packages/sim/src/accounting',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    if (!isFirstTickAfterYearEnd(world)) return out;
    const acc = world.state.accounting;
    for (const entityId of Object.keys(acc.entities).sort() as CompanyId[]) {
      const ledger = acc.entities[entityId];
      if (ledger === undefined) continue;
      for (const code of Object.keys(ledger.accounts).sort()) {
        if (!/^a[4-7]/.test(code)) continue;
        const bal = ledger.accounts[code as keyof typeof ledger.accounts]?.balance ?? 0;
        if (bal !== 0) {
          out.push(
            violation(
              this.id,
              ctx,
              world,
              `income-statement account ${code} has balance ${bal} after year-end close`,
              entityId,
            ),
          );
        }
      }
    }
    return out;
  },
};

function sorted<T>(record: Readonly<Record<string, T>>): [string, T][] {
  return Object.keys(record)
    .sort()
    .map((k) => [k, record[k] as T]);
}

interface LotRef {
  where: string;
  holder: string;
  product: string;
  lot: InventoryLot;
}

function lotsOf(world: World): { inputs: LotRef[]; outputs: LotRef[]; shelves: LotRef[] } {
  const inputs: LotRef[] = [];
  const outputs: LotRef[] = [];
  const shelves: LotRef[] = [];
  for (const [id, f] of sorted(world.state.manufacturing.facilities)) {
    for (const [p, lot] of sorted(f.inputs)) {
      inputs.push({ where: `${id} inputs[${p}]`, holder: id, product: p, lot });
    }
    for (const [p, lot] of sorted(f.outputs)) {
      outputs.push({ where: `${id} outputs[${p}]`, holder: id, product: p, lot });
    }
  }
  for (const [id, s] of sorted(world.state.retail.stores)) {
    for (const [p, line] of sorted(s.shelves)) {
      shelves.push({ where: `${id} shelves[${p}]`, holder: id, product: p, lot: line.lot });
    }
  }
  return { inputs, outputs, shelves };
}

/** Check 3: no negative quantity anywhere; cash < 0 only with an overdrawn credit record. */
export const negativeQuantityInvariant: Invariant = {
  id: '3-non-negative',
  title: 'No negative quantity; cash < 0 only when the credit record says overdrawn',
  owner: 'manufacturing | retail | economy (by entity); finance for cash',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    const neg = (entity: string, what: string, n: number): void => {
      if (!(n >= 0)) out.push(violation(this.id, ctx, world, `${what} is ${n}`, entity));
    };
    const { inputs, outputs, shelves } = lotsOf(world);
    for (const r of [...inputs, ...outputs, ...shelves]) {
      neg(r.holder, `${r.where}.quantity`, r.lot.quantity);
      neg(r.holder, `${r.where}.received`, r.lot.received);
      neg(r.holder, `${r.where}.issued`, r.lot.issued);
    }
    for (const [id, f] of sorted(world.state.manufacturing.facilities)) {
      neg(id, 'targetBatches', f.targetBatches);
      f.wip.forEach((b, i) => {
        neg(id, `wip[${i}].batches`, b.batches);
      });
    }
    for (const [id, s] of sorted(world.state.retail.stores)) {
      for (const [p, line] of sorted(s.shelves)) {
        neg(id, `shelves[${p}].soldToday`, line.soldToday);
        neg(id, `shelves[${p}].unmetToday`, line.unmetToday);
        neg(id, `shelves[${p}].shrunk`, line.shrunk);
        neg(id, `shelves[${p}].restock.targetStock`, line.restock.targetStock);
      }
    }
    for (const [mid, m] of sorted(world.state.economy.markets)) {
      for (const [p, pm] of sorted(m.products)) {
        neg(`${mid}/${p}`, 'demandToday', pm.demandToday);
        neg(`${mid}/${p}`, 'demandRemaining', pm.demandRemaining);
        neg(`${mid}/${p}`, 'soldToday', pm.soldToday);
        neg(`${mid}/${p}`, 'offeredToday', pm.offeredToday);
      }
    }
    for (const [p, c] of sorted(world.state.economy.commodities)) {
      neg(p, 'purchasedToday', c.purchasedToday);
    }
    for (const [id, ledger] of sorted(world.state.accounting.entities)) {
      const cash = ledger.accounts[ACCOUNTS.CASH]?.balance ?? 0;
      const credit = world.state.finance.credit[id as CompanyId];
      if (cash < 0 && (credit === undefined || credit.overdrawnSince === null)) {
        out.push(
          violation(this.id, ctx, world, `cash ${cash} < 0 without an overdrawn credit record`, id),
        );
      }
    }
    return out;
  },
};

/**
 * Consumption and output against the recipes: every batch that started is in WIP or completed; each
 * input lot issued exactly the recipe quantity per such batch; each output lot received exactly the
 * recipe quantity per completed batch.
 */
function recipeYield(
  world: World,
  goods: GoodsTracker,
  bad: (entity: string, detail: string) => void,
): void {
  const { recipes } = world.scenario.content;
  const inProgress: Tally = new Map();
  for (const [id, f] of sorted(world.state.manufacturing.facilities)) {
    for (const batch of f.wip) {
      const key = goodsKey(id, batch.recipeId);
      inProgress.set(key, (inProgress.get(key) ?? 0) + batch.batches);
    }
  }
  const issued: Tally = new Map();
  const received: Tally = new Map();
  const keys = new Set([...goods.started.keys(), ...goods.completed.keys(), ...inProgress.keys()]);
  for (const key of [...keys].sort()) {
    const [facility = '', recipeId = ''] = key.split('|');
    const done = goods.completed.get(key) ?? 0;
    const open = inProgress.get(key) ?? 0;
    const started = goods.started.get(key) ?? 0;
    if (started !== done + open) {
      bad(
        facility,
        `${recipeId}: ${started} batches started !== ${done} completed + ${open} in WIP`,
      );
    }
    const recipe = recipes[recipeId as keyof typeof recipes];
    if (recipe === undefined) {
      bad(facility, `batches of unknown recipe ${recipeId}`);
      continue;
    }
    for (const line of recipe.inputs) {
      const k = goodsKey(facility, line.product);
      issued.set(k, (issued.get(k) ?? 0) + line.quantity * (done + open));
    }
    for (const line of recipe.outputs) {
      const k = goodsKey(facility, line.product);
      received.set(k, (received.get(k) ?? 0) + line.quantity * done);
    }
  }
  for (const [id, f] of sorted(world.state.manufacturing.facilities)) {
    for (const [p, lot] of sorted(f.inputs)) {
      const expected = issued.get(goodsKey(id, p)) ?? 0;
      issued.delete(goodsKey(id, p));
      if (lot.issued !== expected) {
        bad(id, `inputs[${p}]: issued ${lot.issued} !== ${expected} the batches' recipes consume`);
      }
    }
    for (const [p, lot] of sorted(f.outputs)) {
      const expected = received.get(goodsKey(id, p)) ?? 0;
      received.delete(goodsKey(id, p));
      if (lot.received !== expected) {
        bad(
          id,
          `outputs[${p}]: received ${lot.received} !== ${expected} the batches' recipes yield`,
        );
      }
    }
  }
  for (const [key, n] of [...issued, ...received]) {
    if (n !== 0) bad(key, `recipes call for ${n} units but no lot records them`);
  }
}

/**
 * Check 4: goods conservation. State side: `received - issued === quantity` per lot, and per
 * (owner, product) units withdrawn from factories === units received on shelves (M1 has no transit).
 * Event side (needs `ctx.goods`): the lot counters equal the movements reported since tick 0, i.e.
 * produced - withdrawn === factory on-hand; received - sold - shrinkage === shelf on-hand. Also from
 * `ctx.goods`: consumption and output follow the recipes, and each shelf's day tallies are exactly
 * that tick's sales.
 */
export const goodsConservationInvariant: Invariant = {
  id: '4-goods-conservation',
  title: 'Goods conserved: purchase, production, withdrawal, shelf, sale, shrinkage',
  owner: 'packages/sim/src/manufacturing | packages/sim/src/retail (entity in detail)',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    const bad = (entity: string, detail: string): void => {
      out.push(violation(this.id, ctx, world, detail, entity));
    };
    const { inputs, outputs, shelves } = lotsOf(world);
    for (const r of [...inputs, ...outputs, ...shelves]) {
      if (r.lot.received - r.lot.issued !== r.lot.quantity) {
        bad(
          r.holder,
          `${r.where}: received ${r.lot.received} - issued ${r.lot.issued} !== quantity ${r.lot.quantity}`,
        );
      }
    }

    const plantOwner = (r: LotRef): string =>
      world.state.manufacturing.facilities[r.holder as FacilityId]?.ownerId ?? '?';
    const storeOwner = (r: LotRef): string =>
      world.state.retail.stores[r.holder as StoreId]?.ownerId ?? '?';
    const transfer = new Map<string, { out: number; in: number }>();
    const flow = (owner: string, product: string): { out: number; in: number } => {
      const key = goodsKey(owner, product);
      let row = transfer.get(key);
      if (row === undefined) transfer.set(key, (row = { out: 0, in: 0 }));
      return row;
    };
    for (const r of outputs) flow(plantOwner(r), r.product).out += r.lot.issued;
    for (const r of shelves) flow(storeOwner(r), r.product).in += r.lot.received;
    for (const key of [...transfer.keys()].sort()) {
      const row = transfer.get(key);
      if (row !== undefined && row.out !== row.in) {
        bad(key, `withdrawn from factories ${row.out} !== received on shelves ${row.in}`);
      }
    }

    const goods = ctx.goods;
    if (goods === undefined) return out;
    const match = (
      refs: readonly LotRef[],
      tally: Tally,
      counter: (r: LotRef) => number,
      what: string,
    ): void => {
      const seen = new Set<string>();
      for (const r of refs) {
        const key = goodsKey(r.holder, r.product);
        seen.add(key);
        const expected = tally.get(key) ?? 0;
        if (counter(r) !== expected) {
          bad(r.holder, `${r.where}: ${what}: counter ${counter(r)} !== events ${expected}`);
        }
      }
      for (const key of [...tally.keys()].sort()) {
        if (!seen.has(key) && (tally.get(key) ?? 0) !== 0) {
          bad(key, `${what}: events report ${tally.get(key)} units but no lot holds them`);
        }
      }
    };
    match(outputs, goods.produced, (r) => r.lot.received, 'produced');
    match(outputs, goods.withdrawn, (r) => r.lot.issued, 'withdrawn');
    match(shelves, goods.received, (r) => r.lot.received, 'received');
    const shrunk = (r: LotRef): number =>
      world.state.retail.stores[r.holder as StoreId]?.shelves[r.product as ProductId]?.shrunk ?? 0;
    match(shelves, goods.sold, (r) => r.lot.issued - shrunk(r), 'sold (issued - shrunk)');

    // Raw inputs are per facility in state but per company in `commodity.purchased`.
    const bought = new Map<string, number>();
    for (const r of inputs) {
      const key = goodsKey(plantOwner(r), r.product);
      bought.set(key, (bought.get(key) ?? 0) + r.lot.received);
    }
    for (const key of [...new Set([...bought.keys(), ...goods.bought.keys()])].sort()) {
      const a = bought.get(key) ?? 0;
      const b = goods.bought.get(key) ?? 0;
      if (a !== b) bad(key, `raw inputs received ${a} !== purchased ${b}`);
    }

    recipeYield(world, goods, bad);

    for (const r of shelves) {
      const line = world.state.retail.stores[r.holder as StoreId]?.shelves[r.product as ProductId];
      const key = goodsKey(r.holder, r.product);
      const units = goods.soldLastTick.get(key) ?? 0;
      const revenue = goods.revenueLastTick.get(key) ?? 0;
      if (line !== undefined && (line.soldToday !== units || line.revenueToday !== revenue)) {
        bad(
          r.holder,
          `${r.where}: day tally ${line.soldToday}/${line.revenueToday} !== this tick's sales ${units}/${revenue}`,
        );
      }
    }
    return out;
  },
};

/** Check 9: PP&E records of facilities and stores equal a1500 / a1590 per entity. */
export const ppeInvariant: Invariant = {
  id: '9-ppe',
  title: 'PP&E: Σ facility + store cost === a1500; Σ accumulated depreciation === -a1590',
  owner: 'packages/sim/src/manufacturing | packages/sim/src/retail | packages/sim/src/accounting',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    const plants = ppeByEntity(world.state.manufacturing);
    const ledgers = world.state.accounting.entities;
    const owners = new Set<string>(Object.keys(ledgers));
    for (const id of Object.keys(plants)) owners.add(id);
    for (const s of Object.values(world.state.retail.stores)) owners.add(s.ownerId);
    for (const id of [...owners].sort() as CompanyId[]) {
      const stores = ppeOfStores(world.state, id);
      const cost = (plants[id]?.cost ?? 0) + stores.cost;
      const accumulated =
        (plants[id]?.accumulatedDepreciation ?? 0) + stores.accumulatedDepreciation;
      const gl = ledgers[id]?.accounts;
      const glCost = gl?.[ACCOUNTS.PPE]?.balance ?? 0;
      const glAccum = 0 - (gl?.[ACCOUNTS.ACCUM_DEPRECIATION]?.balance ?? 0);
      if (cost !== glCost) {
        out.push(violation(this.id, ctx, world, `Σ cost ${cost} !== a1500 ${glCost}`, id));
      }
      if (accumulated !== glAccum) {
        out.push(
          violation(this.id, ctx, world, `Σ accumulated ${accumulated} !== -a1590 ${glAccum}`, id),
        );
      }
    }
    return out;
  },
};

/**
 * Check 10: no store sells more in a day than its own price can attract,
 * `floor(demandToday x g(price / reference))`: the per-seller bound the market total cannot see.
 */
export const sellerCaptureInvariant: Invariant = {
  id: '10-seller-capture',
  title: 'No store sells more than its own demand curve allows at its price',
  owner: 'packages/sim/src/economy (clearing) | packages/sim/src/retail',
  applicable: () => true,
  check(world, ctx) {
    const out: Violation[] = [];
    const { economy, retail } = world.state;
    for (const [id, store] of sorted(retail.stores)) {
      for (const [p, line] of sorted(store.shelves)) {
        if (line.soldToday <= 0) continue;
        const product = p as ProductId;
        const reference = economy.markets[store.marketId]?.products[product]?.referencePrice;
        if (reference === undefined) {
          out.push(violation(this.id, ctx, world, `sold ${p} without a market for it`, id));
          continue;
        }
        const price = line.price ?? reference;
        const bound = expectedCaptureFor(
          economy,
          world.scenario.content,
          store.marketId,
          product,
          price,
        );
        if (line.soldToday > bound) {
          out.push(
            violation(
              this.id,
              ctx,
              world,
              `sold ${line.soldToday} ${p} at ${price}, but that price attracts at most ${bound}`,
              id,
            ),
          );
        }
      }
    }
    return out;
  },
};

interface DomainViolation {
  code: string;
  message: string;
  facilityId?: string;
  storeId?: string;
  loanId?: string;
  marketId?: string;
  productId?: string;
  companyId?: string;
  ownerId?: string;
  entityId?: string;
}

/** Wraps a domain module's exported checker; the entity is the first id the violation names. */
function domain(name: string, run: (world: World) => readonly DomainViolation[]): Invariant {
  const id = `d-${name}`;
  return {
    id,
    title: `check${name[0]?.toUpperCase()}${name.slice(1)}Invariants`,
    owner: `packages/sim/src/${name}`,
    applicable: () => true,
    check(world, ctx) {
      return run(world).map((v) =>
        violation(
          id,
          ctx,
          world,
          `${v.code}: ${v.message}`,
          v.facilityId ??
            v.storeId ??
            v.loanId ??
            v.entityId ??
            v.companyId ??
            v.ownerId ??
            v.marketId ??
            v.productId,
        ),
      );
    },
  };
}

export const economyDomainInvariant = domain('economy', (w) =>
  checkEconomyInvariants(w.state, w.scenario.content),
);
export const manufacturingDomainInvariant = domain('manufacturing', (w) =>
  checkManufacturingInvariants(w.state, w.scenario.content),
);
export const retailDomainInvariant = domain('retail', (w) =>
  checkRetailInvariants(w.state, w.scenario.content),
);
export const financeDomainInvariant = domain('finance', (w) =>
  checkFinanceInvariants(w.state, w.scenario.content),
);

function stub(id: string, title: string, until: string): Invariant {
  return {
    id,
    title,
    owner: 'n/a (stub)',
    applicable: () => false,
    skipReason: `not-applicable-until: ${until}`,
    check: () => [],
  };
}

export const economicSanityInvariant = stub(
  '7-economic-sanity',
  'Bounded price volatility, no permanent collapse, no runaway inflation',
  'M2 (economy system)',
);

/** Check 6 is run by the sweep (hash sequences across repeat runs) and `snapshotEquivalence`. */
export const hashStabilityId = '6-hash-stability';

export const INVARIANTS: readonly Invariant[] = [
  ledgerInvariant,
  balanceSheetInvariant,
  negativeQuantityInvariant,
  goodsConservationInvariant,
  finiteInvariant,
  economicSanityInvariant,
  yearEndCloseInvariant,
  ppeInvariant,
  sellerCaptureInvariant,
  economyDomainInvariant,
  manufacturingDomainInvariant,
  retailDomainInvariant,
  financeDomainInvariant,
];

export interface InvariantRun {
  violations: Violation[];
  skipped: { invariant: string; reason: string }[];
}

export function runInvariants(
  world: World,
  ctx: InvariantContext,
  invariants: readonly Invariant[] = INVARIANTS,
): InvariantRun {
  const violations: Violation[] = [];
  const skipped: { invariant: string; reason: string }[] = [];
  for (const inv of invariants) {
    if (!inv.applicable(world)) {
      skipped.push({ invariant: inv.id, reason: inv.skipReason ?? 'not applicable' });
      continue;
    }
    violations.push(...inv.check(world, ctx));
  }
  return { violations, skipped };
}

/** Ids of the skipped stubs. */
export function skippedInvariants(): { invariant: string; reason: string }[] {
  return INVARIANTS.filter((i) => i.skipReason !== undefined).map((i) => ({
    invariant: i.id,
    reason: i.skipReason ?? '',
  }));
}

/** Compare two hash sequences; returns a violation for the first divergence. */
export function compareHashSequences(
  a: readonly string[],
  b: readonly string[],
  seed: number,
  label: string,
): Violation[] {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) {
      return [
        {
          invariant: hashStabilityId,
          seed,
          tick: i,
          detail: `${label}: hash sequences diverge at index ${i}: ${String(a[i])} vs ${String(b[i])} (lengths ${a.length}/${b.length})`,
        },
      ];
    }
  }
  return [];
}

/**
 * Snapshot/restore equivalence: snapshot `world` now (through JSON text), restore it, step both
 * `ticks` more, and compare the hash at every tick.
 * Both worlds are advanced; use throwaway worlds.
 */
export function snapshotEquivalence(
  world: World,
  systems: readonly AnySystem[],
  ticks: number,
  stepFn: (w: World) => void,
  seed: number,
): Violation[] {
  const text = JSON.stringify(snapshot(world));
  const restored = restore(JSON.parse(text) as unknown, systems);
  const a: string[] = [hashState(world.state)];
  const b: string[] = [hashState(restored.state)];
  for (let i = 0; i < ticks; i++) {
    stepFn(world);
    stepFn(restored);
    a.push(hashState(world.state));
    b.push(hashState(restored.state));
  }
  return compareHashSequences(a, b, seed, 'snapshot-restore');
}
