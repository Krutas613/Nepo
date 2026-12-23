import type { ContentPack, Event, WorldState } from '@nepo/sim';
import { formatMoney, formatPercent, formatQty } from '../format/index.js';
import { facilityName, loanName, productName, STARVED_TEXT, storeName } from '../sim/ops.js';
import { humanReason } from './useCommand.js';

/** Filter value: `all`, `prefix:<group>` (text before the first dot) or `type:<full type>`. */
export type EventFilter = string;

export function matchesEventFilter(type: string, filter: EventFilter): boolean {
  if (filter === 'all') return true;
  if (filter.startsWith('prefix:')) return type.startsWith(`${filter.slice(7)}.`);
  if (filter.startsWith('type:')) return type === filter.slice(5);
  return true;
}

/** Filter choices from every known/seen event type: `all`, then groups, then exact types. */
export function eventFilterOptions(
  types: Iterable<string>,
): { value: EventFilter; label: string }[] {
  const all = [...new Set(types)].sort();
  const groups = [...new Set(all.map((t) => t.split('.')[0] ?? t))].sort();
  return [
    { value: 'all', label: 'All events' },
    ...groups.map((g) => ({ value: `prefix:${g}`, label: `${g}.*` })),
    ...all.map((t) => ({ value: `type:${t}`, label: t })),
  ];
}

/** Index of the first event with `tick >= minTick` (events are in tick order). */
export function firstEventAtOrAfter(events: readonly Event[], minTick: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((events[mid]?.tick ?? 0) < minTick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** What summaries need to turn ids into names. */
export interface NameContext {
  content: ContentPack;
  state: WorldState;
}

/** One-line description of an event for the log. Unknown types fall back to `key=value` pairs. */
export function summarizeEvent(e: Event, names?: NameContext): string {
  const facility = (id: Parameters<typeof facilityName>[2]): string =>
    names === undefined ? id : facilityName(names.content, names.state, id);
  const store = (id: Parameters<typeof storeName>[2]): string =>
    names === undefined ? id : storeName(names.content, names.state, id);
  const product = (id: Parameters<typeof productName>[1]): string =>
    names === undefined ? id : productName(names.content, id);
  const company = (id: string): string =>
    names?.state.companies[id as keyof WorldState['companies']]?.name ?? id;
  const cash = (v: number): string => formatMoney(v);

  switch (e.type) {
    case 'command.rejected':
      return `${e.payload.commandType} rejected (${e.payload.code}): ${humanReason(e.payload.code, e.payload.reason)}`;
    case 'company.renamed':
      return `${e.payload.companyId} renamed to "${e.payload.name}"`;
    case 'company.founded':
      return `${e.payload.companyId} founded as "${e.payload.name}"`;
    case 'ledger.posted':
      return `${company(e.payload.entityId)}: ${e.payload.memo}`;
    case 'period.closed':
      return `${company(e.payload.entityId)}: ${e.payload.kind} closed Y${String(e.payload.year)} M${String(e.payload.month)}`;
    case 'market.opened':
      return `Market open in ${names?.content.cities[e.payload.cityId]?.name ?? e.payload.cityId}`;
    case 'macro.month_applied':
      return `Monthly economy update, price index ${e.payload.priceIndex.toFixed(3)}`;
    case 'commodity.purchased':
      return `Bought ${formatQty(e.payload.quantity)} ${product(e.payload.productId)} at ${cash(e.payload.unitPrice)} (${cash(e.payload.total)})`;
    case 'facility.ordered':
      return `${facility(e.payload.facilityId)} ordered, construction started`;
    case 'facility.completed':
      return `${facility(e.payload.facilityId)} finished construction`;
    case 'facility.recipe_set':
      return `${facility(e.payload.facilityId)}: recipe ${e.payload.recipeId === null ? 'cleared' : `set to ${names?.content.recipes[e.payload.recipeId]?.name ?? e.payload.recipeId}`}`;
    case 'facility.production_set':
      return `${facility(e.payload.facilityId)}: target ${formatQty(e.payload.targetBatches)} batches a day`;
    case 'production.completed':
      return `${facility(e.payload.facilityId)} produced ${e.payload.outputs.map((o) => `${formatQty(o.quantity)} ${product(o.productId)}`).join(', ')}`;
    case 'production.starved':
      return `${facility(e.payload.facilityId)} started ${formatQty(e.payload.started)} of ${formatQty(e.payload.wanted)} batches: ${STARVED_TEXT[e.payload.reason]}`;
    case 'store.ordered':
      return `${store(e.payload.storeId)} ordered, construction started`;
    case 'store.opened':
      return `${store(e.payload.storeId)} opened`;
    case 'store.price_set':
      return `${store(e.payload.storeId)}: ${product(e.payload.productId)} price ${e.payload.price === null ? 'follows the market' : `set to ${cash(e.payload.price)}`}`;
    case 'store.restock_policy_set':
      return `${store(e.payload.storeId)}: restock ${product(e.payload.productId)} ${e.payload.sourceFacilityId === null ? 'off' : `from ${facility(e.payload.sourceFacilityId)} up to ${formatQty(e.payload.targetStock)}`}`;
    case 'store.restocked':
      return `${store(e.payload.storeId)} received ${formatQty(e.payload.quantity)} ${product(e.payload.productId)} from ${facility(e.payload.facilityId)}`;
    case 'store.restock_failed':
      return `${store(e.payload.storeId)}: restocking ${product(e.payload.productId)} failed (${e.payload.code})`;
    case 'store.sold':
      return `${store(e.payload.storeId)} sold ${formatQty(e.payload.quantity)} ${product(e.payload.productId)} at ${cash(e.payload.price)} for ${cash(e.payload.revenue)}${e.payload.stockout ? ', sold out' : ''}`;
    case 'loan.issued':
      return `${loanName(e.payload.loanId)} issued: ${cash(e.payload.principal)} over ${String(e.payload.termMonths)} months at ${formatPercent(e.payload.annualRate, 2)}`;
    case 'loan.payment':
      return `${loanName(e.payload.loanId)} payment: ${cash(e.payload.principal)} principal, ${cash(e.payload.interest)} interest, ${cash(e.payload.outstanding)} left`;
    case 'loan.payment_missed':
      return `${loanName(e.payload.loanId)} payment MISSED: ${cash(e.payload.due)} due, cash ${cash(e.payload.cash)}`;
    case 'loan.defaulted':
      return `${loanName(e.payload.loanId)} is in default`;
    case 'loan.repaid':
      return `${loanName(e.payload.loanId)} repaid early: ${cash(e.payload.principal)} principal, ${cash(e.payload.interest)} interest`;
    case 'loan.closed':
      return `${loanName(e.payload.loanId)} paid off`;
    case 'credit.overdrawn':
      return `${company(e.payload.companyId)} is overdrawn (${cash(e.payload.cash)})`;
    case 'credit.insolvent':
      return `${company(e.payload.companyId)} is INSOLVENT (${cash(e.payload.cash)}, limit ${cash(e.payload.limit)})`;
    case 'credit.restored':
      return `${company(e.payload.companyId)} is back in the black`;
    default: {
      const payload = (e as { payload?: Record<string, unknown> }).payload ?? {};
      return Object.keys(payload)
        .sort()
        .map((k) => `${k}=${JSON.stringify(payload[k])}`)
        .join(' ');
    }
  }
}
