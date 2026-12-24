/**
 * Pure store logic (docs/design/retail.md sections 3-5): construction, shelf lines, restock sizing,
 * offers, sale settlement, shrinkage and depreciation over plain inputs. Nothing here touches the
 * engine, accounting or other systems; `system.ts` wires these functions to the services.
 */
import { allocateMoney } from '../accounting/index.js';
import type { MarketOffer } from '../economy/index.js';
import type { DeepReadonly } from '../engine/index.js';
import {
  InvariantError,
  mulMoney,
  money,
  quantity,
  addMoney,
  subMoney,
  type CityId,
  type CompanyId,
  type ContentPack,
  type Money,
  type MarketId,
  type ProductId,
  type Quantity,
  type ShelfLine,
  type Store,
  type StoreFormat,
  type StoreId,
} from '../schema/index.js';
import { emptyLot, issueFrom } from './lots.js';

export type ReadonlyStoreFormat = DeepReadonly<StoreFormat>;

/**
 * `record[key]` for an id that comes from a command or a caller: only own properties count, so ids
 * such as `constructor` do not find what every object inherits.
 */
export function ownEntry<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Whether content gives the market a demand line for the product (without one it cannot clear). */
export function hasMarketDemand(
  content: DeepReadonly<Pick<ContentPack, 'markets'>>,
  marketId: MarketId,
  productId: ProductId,
): boolean {
  return ownEntry(content.markets, marketId)?.demand.some((d) => d.product === productId) === true;
}

/** Highest shelf price: a full shelf sold at it still fits in `Money`. */
export function maxShelfPrice(format: ReadonlyStoreFormat): Money {
  return money(Math.floor(Number.MAX_SAFE_INTEGER / format.shelfCapacity));
}

/** A shelf line with an empty lot, reference-following price and no restocking. */
export function newShelfLine(): ShelfLine {
  return {
    lot: emptyLot(),
    price: null,
    restock: { sourceFacilityId: null, targetStock: quantity(0) },
    soldToday: quantity(0),
    revenueToday: money(0),
    unmetToday: quantity(0),
    shrunk: quantity(0),
  };
}

export interface NewStoreInput {
  id: StoreId;
  ownerId: CompanyId;
  format: ReadonlyStoreFormat;
  cityId: CityId;
  marketId: MarketId;
  tick: number;
}

/** A store under construction: `completesTick = tick + constructionTicks`, `cost = buildCost`. */
export function createStore(input: NewStoreInput): Store {
  const { format } = input;
  return {
    id: input.id,
    ownerId: input.ownerId,
    formatId: format.id,
    cityId: input.cityId,
    marketId: input.marketId,
    status: 'under_construction',
    orderedTick: input.tick,
    completesTick: input.tick + format.constructionTicks,
    shelves: {},
    cost: format.buildCost,
    accumulatedDepreciation: money(0),
    brand: 0,
  };
}

/** Total units across all shelf lines of the store. */
export function shelfUnits(store: DeepReadonly<Store>): number {
  let total = 0;
  for (const line of Object.values(store.shelves)) total += line.lot.quantity;
  return total;
}

/** Total carrying value across all shelf lines of the store. */
export function shelfValue(store: DeepReadonly<Store>): Money {
  let total = money(0);
  for (const line of Object.values(store.shelves)) total = addMoney(total, line.lot.value);
  return total;
}

/** Free shelf space in units (never negative). */
export function freeCapacity(store: DeepReadonly<Store>, format: ReadonlyStoreFormat): number {
  return Math.max(0, format.shelfCapacity - shelfUnits(store));
}

/**
 * Units to pull for one shelf line (retail.md 5.3):
 * `min(targetStock - onShelf, freeCapacity, available)`, never negative.
 */
export function restockQuantity(
  targetStock: number,
  onShelf: number,
  freeShelfCapacity: number,
  available: number,
): Quantity {
  const room = Math.min(targetStock - onShelf, freeShelfCapacity);
  return quantity(Math.max(0, Math.min(room, available)));
}

/** Resets today's per-line results (retail.md 5.2). */
export function resetDay(line: ShelfLine): void {
  line.soldToday = quantity(0);
  line.revenueToday = money(0);
  line.unmetToday = quantity(0);
}

/** The price a line charges today: its own price, or the reference price when it follows the market. */
export function effectivePrice(line: DeepReadonly<ShelfLine>, referencePrice: Money): Money {
  return line.price ?? referencePrice;
}

/** The offer a line makes to the consumer market (M1: quality and brand are placeholders). */
export function buildOffer(
  store: DeepReadonly<Store>,
  productId: ProductId,
  referencePrice: Money,
): MarketOffer {
  const line = store.shelves[productId];
  if (line === undefined) {
    throw new InvariantError('retail.no_shelf_line', `${store.id} has no shelf line ${productId}`);
  }
  return {
    sellerId: store.ownerId,
    storeId: store.id,
    productId,
    price: effectivePrice(line, referencePrice),
    quantity: line.lot.quantity,
    quality: 0,
    brand: store.brand,
  };
}

export interface SaleSettlement {
  quantity: Quantity;
  revenue: Money;
  cogs: Money;
}

/**
 * Settles `sold` units of a line at `price`: `revenue = price x sold`, `cogs` = the carrying cost the
 * lot releases (ADR-012 split, so `Σ cogs + lot.value` is conserved), `soldToday`/`revenueToday`
 * updated. Throws `InvariantError('retail.issue_exceeds_stock')` if `sold` exceeds the stock.
 */
export function settleSale(line: ShelfLine, sold: Quantity, price: Money): SaleSettlement {
  const cogs = issueFrom(line.lot, sold);
  const revenue = mulMoney(price, sold);
  line.soldToday = quantity(line.soldToday + sold);
  line.revenueToday = addMoney(line.revenueToday, revenue);
  return { quantity: sold, revenue, cogs };
}

/** Units lost to shrinkage today: `floor(stock x perMille / 1000)`. */
export function shrinkageUnits(stock: number, perMille: number): Quantity {
  return quantity(Math.floor((stock * perMille) / 1000));
}

export interface ShrinkResult {
  lost: Quantity;
  cost: Money;
}

/** Writes off shrinkage from a line (retail.md 5.5). `cost` is the value the caller posts (6900). */
export function applyShrinkage(line: ShelfLine, perMille: number): ShrinkResult {
  const lost = shrinkageUnits(line.lot.quantity, perMille);
  if (lost < 1) return { lost: quantity(0), cost: money(0) };
  const cost = issueFrom(line.lot, lost);
  line.shrunk = quantity(line.shrunk + lost);
  return { lost, cost };
}

/**
 * Straight-line charge for this month end (ADR-009), identical to manufacturing's schedule: the
 * schedule is `allocateMoney(cost, [1 x life])` (exactly `life` charges, parts differ by at most one
 * minor unit and sum to `cost`). The charge brings `accumulated` to the next schedule boundary above
 * it, so no month counter is needed. Returns 0 once `accumulated >= cost`.
 */
export function depreciationCharge(
  cost: Money,
  accumulated: Money,
  usefulLifeMonths: number,
): Money {
  if (accumulated >= cost || cost <= 0) return money(0);
  const parts = allocateMoney(cost, new Array<number>(usefulLifeMonths).fill(1));
  let cumulative = money(0);
  for (const part of parts) {
    cumulative = addMoney(cumulative, part);
    if (cumulative > accumulated) return subMoney(cumulative, accumulated);
  }
  return subMoney(cost, accumulated);
}
