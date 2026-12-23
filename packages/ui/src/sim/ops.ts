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
      if (line.soldToday > 0 && line.unmetToday > line.soldToday) {
        add(
          'info',
          'stores',
          `${id}:${productId}:unmet`,
          `${name} sold out with ${formatQty(line.unmetToday)} buyers unserved: there is room for more supply.`,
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
