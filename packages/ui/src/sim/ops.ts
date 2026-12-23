/**
 * Read helpers over the operating slices (manufacturing, retail, finance, economy). Pure: they take
 * a `WorldState` / `ContentPack` and return plain view data. No sim mutation, public barrels only.
 */
import {
  calendarFromTick,
  type CompanyId,
  type BalanceSheet,
  type ContentPack,
  type Facility,
  type FacilityId,
  type Loan,
  type MarketId,
  type Money,
  type ProductId,
  type StarvedReason,
  type Store,
  type StoreId,
  type WorldState,
} from '@nepo/sim';
import { balanceSheet } from '@nepo/sim/accounting';
import { captureFraction } from '@nepo/sim/economy';
import { bankOf, interestFor, loansOfIn, principalDue, totalDebtIn } from '@nepo/sim/finance';
import { formatMoney, formatQty } from '../format/index.js';
import { ledgerOf } from './queries.js';
import { cashOf } from './selectors.js';

/** `facility_000002` -> `2`. */
function ordinal(id: string): string {
  const digits = /(\d+)$/.exec(id)?.[1];
  return digits === undefined ? id : String(Number(digits));
}

export function facilityName(content: ContentPack, state: WorldState, id: FacilityId): string {
  const facility = state.manufacturing.facilities[id];
  const type = facility === undefined ? undefined : content.facilityTypes[facility.typeId];
  return `${type?.name ?? 'Facility'} #${ordinal(id)}`;
}

export function storeName(content: ContentPack, state: WorldState, id: StoreId): string {
  const store = state.retail.stores[id];
  const format = store === undefined ? undefined : content.storeFormats[store.formatId];
  return `${format?.name ?? 'Store'} #${ordinal(id)}`;
}

export function loanName(id: string): string {
  return `Loan #${ordinal(id)}`;
}

export function productName(content: ContentPack, id: ProductId): string {
  return content.products[id]?.name ?? id;
}

export function playerFacilityIds(state: WorldState, player: CompanyId | null): FacilityId[] {
  return (Object.keys(state.manufacturing.facilities) as FacilityId[])
    .filter((id) => state.manufacturing.facilities[id]?.ownerId === player)
    .sort();
}

export function playerStoreIds(state: WorldState, player: CompanyId | null): StoreId[] {
  return (Object.keys(state.retail.stores) as StoreId[])
    .filter((id) => state.retail.stores[id]?.ownerId === player)
    .sort();
}

/** Days of stepping until a site under construction operates (0 once operating). */
export function daysLeft(site: { status: string; completesTick: number }, tick: number): number {
  return site.status === 'operating' ? 0 : Math.max(1, site.completesTick - tick + 1);
}

export const STARVED_TEXT: Record<StarvedReason, string> = {
  no_recipe: 'No recipe set',
  off: 'Production target is 0',
  capacity: 'All capacity busy',
  storage_full: 'Storage full: stores are not pulling enough',
  no_inputs: 'Out of raw materials',
  no_cash: 'Not enough cash for materials and labour',
};

export interface FacilityStatusView {
  tone: 'ok' | 'warn' | 'wait';
  label: string;
}

export function facilityStatus(facility: Facility, tick: number): FacilityStatusView {
  if (facility.status !== 'operating') {
    return { tone: 'wait', label: `Building, ${String(daysLeft(facility, tick))} days left` };
  }
  if (facility.starvedReason !== null) {
    return { tone: 'warn', label: STARVED_TEXT[facility.starvedReason] };
  }
  // Before the first operating day nothing has been evaluated yet.
  if (facility.recipeId === null) return { tone: 'warn', label: STARVED_TEXT.no_recipe };
  if (facility.targetBatches === 0) return { tone: 'warn', label: STARVED_TEXT.off };
  return { tone: 'ok', label: 'Running' };
}

/** Batches started on the last simulated day (they stay in WIP until they complete). */
export function batchesStarted(facility: Facility, tick: number): number {
  return facility.wip.reduce((n, b) => (b.startedTick === tick - 1 ? n + b.batches : n), 0);
}

export function wipValue(facility: Facility): number {
  return facility.wip.reduce((n, b) => n + b.value, 0);
}

export function outputUnits(facility: Facility): number {
  return Object.values(facility.outputs).reduce((n, lot) => n + lot.quantity, 0);
}

export function referencePriceOf(
  state: WorldState,
  store: Store,
  productId: ProductId,
): Money | null {
  return state.economy.markets[store.marketId]?.products[productId]?.referencePrice ?? null;
}

/** The price ratio at and above which nobody buys: `1 + 1/elasticity`. */
export function killRatio(elasticity: number): number {
  return elasticity > 0 ? 1 + 1 / elasticity : Infinity;
}

/**
 * Units a lone seller would capture in a day at `price`, from the latest day's baseline demand.
 * `null` if the product has no market there.
 */
export function dailyDemandAt(
  content: ContentPack,
  state: WorldState,
  store: Store,
  productId: ProductId,
  price: number,
): number | null {
  const pm = state.economy.markets[store.marketId]?.products[productId];
  const product = content.products[productId];
  if (pm === undefined || product === undefined) return null;
  // Before the first day opens there is no `demandToday` yet; use the authored baseline.
  const baseline =
    pm.demandToday > 0
      ? pm.demandToday
      : (content.markets[store.marketId]?.demand.find((d) => d.product === productId)
          ?.baseDailyDemand ?? 0);
  const g = captureFraction(
    price / pm.referencePrice,
    product.elasticity,
    content.economy.pricing.maxCapture,
  );
  return Math.floor(baseline * g);
}

export interface Shortfall {
  marketId: MarketId;
  productId: ProductId;
  /** Buyers who would have bought at your prices but found the shelves empty, last day. */
  unserved: number;
  /** Units your stores sold in this market. */
  sold: number;
  /** `unserved` split over the stores that sold out; the parts add up to it. */
  byStore: Partial<Record<StoreId, number>>;
}

/**
 * Unserved buyers per market and product, at the player's own prices. The sim's `unmetToday` is
 * demand left over at the reference price and is repeated on every sold-out store, so it is not a
 * head count. Here demand is what the stores together would sell with ample stock: each store's
 * share of `D g_i g_i / sum(g)` (economy.md section 5), or `D g` for a single store.
 */
export function marketShortfalls(
  content: ContentPack,
  state: WorldState,
  player: CompanyId | null,
): Shortfall[] {
  const groups = new Map<string, { storeId: StoreId; store: Store; productId: ProductId }[]>();
  for (const storeId of playerStoreIds(state, player)) {
    const store = state.retail.stores[storeId];
    if (store?.status !== 'operating') continue;
    for (const key of Object.keys(store.shelves).sort()) {
      const productId = key as ProductId;
      const line = store.shelves[productId];
      // A shelf that was empty before trading made no offer.
      if (line === undefined || (line.lot.quantity === 0 && line.soldToday === 0)) continue;
      const group = `${store.marketId}\n${productId}`;
      const members = groups.get(group) ?? [];
      members.push({ storeId, store, productId });
      groups.set(group, members);
    }
  }

  const out: Shortfall[] = [];
  for (const members of groups.values()) {
    const first = members[0];
    if (first === undefined) continue;
    const { productId } = first;
    const marketId = first.store.marketId;
    const pm = state.economy.markets[marketId]?.products[productId];
    const elasticity = content.products[productId]?.elasticity;
    if (pm === undefined || elasticity === undefined) continue;
    const offers = members.map(({ storeId, store }) => {
      const line = store.shelves[productId];
      const price = line?.price ?? pm.referencePrice;
      return {
        storeId,
        sold: line?.soldToday ?? 0,
        soldOut: line?.lot.quantity === 0,
        g: captureFraction(
          price / pm.referencePrice,
          elasticity,
          content.economy.pricing.maxCapture,
        ),
      };
    });
    const weight = offers.reduce((n, o) => n + o.g, 0);
    const wanted = offers.map((o) => (weight > 0 ? (pm.demandToday * o.g * o.g) / weight : 0));
    const sold = offers.reduce((n, o) => n + o.sold, 0);
    const unserved = Math.max(0, Math.floor(wanted.reduce((n, w) => n + w, 0)) - sold);
    if (unserved === 0 || !offers.some((o) => o.soldOut)) continue;

    // Split over the sold-out stores by how far each fell short of its share.
    const gaps = offers.map((o, i) => (o.soldOut ? Math.max(0, (wanted[i] ?? 0) - o.sold) : 0));
    let gapTotal = gaps.reduce((n, g) => n + g, 0);
    if (gapTotal === 0) {
      offers.forEach((o, i) => (gaps[i] = o.soldOut ? 1 : 0));
      gapTotal = gaps.reduce((n, g) => n + g, 0);
    }
    const byStore: Shortfall['byStore'] = {};
    let running = 0;
    let given = 0;
    offers.forEach((o, i) => {
      if (!o.soldOut) return;
      running += gaps[i] ?? 0;
      const upTo = Math.round((unserved * running) / gapTotal);
      byStore[o.storeId] = upTo - given;
      given = upTo;
    });
    out.push({ marketId, productId, unserved, sold, byStore });
  }
  return out;
}

/** A facility's recipe and target as they will be once the queued commands have run. */
export function facilitySettings(
  state: WorldState,
  facilityId: FacilityId,
): { recipeId: string | null; targetBatches: number } | null {
  const facility = state.manufacturing.facilities[facilityId];
  if (facility === undefined) return null;
  let recipeId: string | null = facility.recipeId;
  let targetBatches: number = facility.targetBatches;
  for (const c of state.pendingCommands) {
    if (c.type === 'facility.set_recipe' && c.payload.facilityId === facilityId) {
      recipeId = c.payload.recipeId;
    } else if (c.type === 'facility.set_production' && c.payload.facilityId === facilityId) {
      targetBatches = c.payload.targetBatches;
    }
  }
  return { recipeId, targetBatches };
}

/** A shelf line's price and restock policy with queued commands applied; `null` if there is none. */
export function shelfSettings(
  state: WorldState,
  storeId: StoreId,
  productId: ProductId,
): { price: Money | null; sourceFacilityId: FacilityId | null; targetStock: number } | null {
  const line = state.retail.stores[storeId]?.shelves[productId];
  let settings =
    line === undefined
      ? null
      : {
          price: line.price,
          sourceFacilityId: line.restock.sourceFacilityId,
          targetStock: line.restock.targetStock as number,
        };
  const empty = { price: null, sourceFacilityId: null, targetStock: 0 };
  for (const c of state.pendingCommands) {
    if (c.type !== 'store.set_price' && c.type !== 'store.set_restock_policy') continue;
    if (c.payload.storeId !== storeId || c.payload.productId !== productId) continue;
    settings =
      c.type === 'store.set_price'
        ? { ...(settings ?? empty), price: c.payload.price }
        : {
            ...(settings ?? empty),
            sourceFacilityId: c.payload.sourceFacilityId,
            targetStock: c.payload.targetStock,
          };
  }
  return settings;
}

export function playerLoans(state: WorldState, player: CompanyId | null): Loan[] {
  return player === null ? [] : loansOfIn(state.finance, player);
}

export function playerDebt(state: WorldState, player: CompanyId | null): number {
  return player === null ? 0 : totalDebtIn(state.finance, player);
}

export function playerBalanceSheet(
  state: WorldState,
  player: CompanyId | null,
): BalanceSheet | null {
  const ledger = ledgerOf(state, player);
  return ledger === null ? null : balanceSheet(ledger);
}

export function nextMonthEndTick(state: WorldState): number {
  let tick = state.tick;
  while (!calendarFromTick(tick, state.epochYear).isMonthEnd) tick += 1;
  return tick;
}

/** The next scheduled payment of an active loan (straight-line principal plus interest). */
export function nextPayment(
  state: WorldState,
  content: ContentPack,
  loan: Loan,
): { tick: number; principal: number; interest: number } | null {
  if (loan.status !== 'active') return null;
  let tick = nextMonthEndTick(state);
  // A loan drawn on a month-end day first pays at the following month end.
  if (tick <= loan.drawnTick) tick += 30;
  const bank = content.finance.banks[loan.bankId];
  const rate = loan.annualRate + (loan.consecutiveMissed > 0 ? (bank?.latePenaltySpread ?? 0) : 0);
  return {
    tick,
    principal: principalDue(loan.outstanding, loan.monthsRemaining),
    interest:
      loan.accruedInterest + interestFor(loan.outstanding, rate, tick - loan.lastAccrualTick),
  };
}

/** Daily operating cost of every owned site, including those still being built. */
export function dailyFixedCost(
  content: ContentPack,
  state: WorldState,
  player: CompanyId | null,
): number {
  let total = 0;
  for (const id of playerFacilityIds(state, player)) {
    const f = state.manufacturing.facilities[id];
    total += f === undefined ? 0 : (content.facilityTypes[f.typeId]?.dailyOperatingCost ?? 0);
  }
  for (const id of playerStoreIds(state, player)) {
    const s = state.retail.stores[id];
    total += s === undefined ? 0 : (content.storeFormats[s.formatId]?.dailyOperatingCost ?? 0);
  }
  return total;
}

/** Whole days current cash pays the fixed costs with no sales; `null` when there are none. */
export function runwayDays(
  content: ContentPack,
  state: WorldState,
  player: CompanyId | null,
): number | null {
  const cost = dailyFixedCost(content, state, player);
  const cash = player === null ? null : cashOf(state, player);
  return cost <= 0 || cash === null ? null : Math.floor(Math.max(0, cash) / cost);
}

export type AdvisoryView = 'factories' | 'stores' | 'bank';

export interface Advisory {
  key: string;
  tone: 'neg' | 'warn' | 'info';
  text: string;
  view: AdvisoryView;
}

/** Things the player should act on, most urgent first. Capped so large empires stay readable. */
export function advisories(
  content: ContentPack,
  state: WorldState,
  player: CompanyId | null,
  limit = 8,
): Advisory[] {
  const out: Advisory[] = [];
  const add = (tone: Advisory['tone'], view: AdvisoryView, key: string, text: string): void => {
    out.push({ key, tone, view, text });
  };
  if (player === null) return out;

  const cash = cashOf(state, player) ?? 0;
  const credit = state.finance.credit[player];
  if (credit?.insolventSince !== null && credit?.insolventSince !== undefined) {
    add('neg', 'bank', 'insolvent', 'Insolvent: cash is beyond the overdraft limit.');
  } else if (cash < 0) {
    const limit = bankOf(content)?.overdraftLimit ?? 0;
    add(
      'neg',
      'bank',
      'overdrawn',
      `Overdrawn by ${formatMoney(Math.abs(cash))} of ${formatMoney(limit)}.`,
    );
  }
  for (const loan of playerLoans(state, player)) {
    if (loan.status === 'defaulted') {
      add('neg', 'bank', loan.id, `${loanName(loan.id)} is in default.`);
    } else if (loan.status === 'active' && loan.consecutiveMissed > 0) {
      add('neg', 'bank', loan.id, `${loanName(loan.id)}: a payment was missed.`);
    }
  }

  const facilities = playerFacilityIds(state, player);
  const stores = playerStoreIds(state, player);
  for (const id of facilities) {
    const f = state.manufacturing.facilities[id];
    if (f === undefined) continue;
    const name = facilityName(content, state, id);
    if (f.recipeId === null) add('warn', 'factories', id, `${name} has no recipe.`);
    else if (f.targetBatches === 0)
      add('warn', 'factories', id, `${name} has a production target of 0.`);
    else if (f.status === 'operating' && f.starvedReason !== null) {
      add('warn', 'factories', id, `${name}: ${STARVED_TEXT[f.starvedReason]}.`);
    }
  }
  for (const id of stores) {
    const s = state.retail.stores[id];
    if (s === undefined) continue;
    const name = storeName(content, state, id);
    const lines = Object.entries(s.shelves);
    if (!lines.some(([, line]) => line.restock.sourceFacilityId !== null)) {
      add('warn', 'stores', id, `${name} has no restock source, so it has nothing to sell.`);
    }
    for (const [productId, line] of lines) {
      if (line.restock.sourceFacilityId !== null && line.restock.targetStock === 0) {
        add(
          'warn',
          'stores',
          `${id}:${productId}:target`,
          `${name}: ${productName(content, productId as ProductId)} has a restock target of 0, so it is not restocked.`,
        );
      }
      const reference = referencePriceOf(state, s, productId as ProductId);
      const elasticity = content.products[productId as ProductId]?.elasticity ?? 0;
      if (
        line.price !== null &&
        reference !== null &&
        line.price / reference >= killRatio(elasticity)
      )
        add(
          'neg',
          'stores',
          `${id}:${productId}`,
          `${name}: ${productName(content, productId as ProductId)} is priced so high nobody buys.`,
        );
    }
  }

  for (const s of marketShortfalls(content, state, player)) {
    // Only worth acting on when more buyers were turned away than served.
    if (s.unserved <= s.sold) continue;
    const soldOut = Object.keys(s.byStore) as StoreId[];
    const product = productName(content, s.productId);
    const market = content.markets[s.marketId]?.name ?? s.marketId;
    const who =
      soldOut.length === 1 && soldOut[0] !== undefined
        ? `${storeName(content, state, soldOut[0])} sold out of ${product}`
        : `${String(soldOut.length)} stores sold out of ${product} in ${market}`;
    add(
      'info',
      'stores',
      `unserved:${s.marketId}:${s.productId}`,
      `${who} with ${formatQty(s.unserved)} buyers unserved at your price: there is room for more supply.`,
    );
  }

  const runway = runwayDays(content, state, player);
  if (runway !== null && runway < 30 && cash >= 0) {
    add('warn', 'bank', 'runway', `Cash covers only ${String(runway)} days of fixed costs.`);
  }
  if (facilities.length === 0) {
    add('info', 'factories', 'first-factory', 'Build a factory to start producing.');
  }
  if (stores.length === 0) {
    add('info', 'stores', 'first-store', 'Build a store to sell what you make.');
  }

  const rank = { neg: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]).slice(0, limit);
}
