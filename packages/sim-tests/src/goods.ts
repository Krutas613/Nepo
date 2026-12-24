/**
 * Event-side tally of goods movements, for invariant `4-goods-conservation`. State keeps only
 * per-lot `received`/`issued` counters; this tracker accumulates the same movements from the events
 * of every tick since `createWorld`, so the two can be compared:
 * produced (`production.completed`), bought (`commodity.purchased`), withdrawn and received
 * (`store.restocked`), sold (`store.sold`). Shrinkage comes from the shelf's `shrunk` counter.
 *
 * It also counts batches started (read from WIP on the tick they start) and completed, per
 * facility|recipe, so consumption and output can be checked against the recipes, and keeps the last
 * tick's sales per store|product for the day-tally check.
 *
 * It must observe every tick from tick 0 (it cannot be attached to a restored world).
 */
import type { World } from '@nepo/sim/engine';

export type Tally = Map<string, number>;

export const goodsKey = (holder: string, product: string): string => `${holder}|${product}`;

function add(tally: Tally, holder: string, product: string, q: number): void {
  const key = goodsKey(holder, product);
  tally.set(key, (tally.get(key) ?? 0) + q);
}

export class GoodsTracker {
  /** Factory output, per facility|product. */
  readonly produced: Tally = new Map();
  /** Raw purchases, per company|product. */
  readonly bought: Tally = new Map();
  /** Withdrawn from factories, per facility|product. */
  readonly withdrawn: Tally = new Map();
  /** Received on shelves, per store|product. */
  readonly received: Tally = new Map();
  /** Sold, per store|product. */
  readonly sold: Tally = new Map();
  /** Batches that entered WIP, per facility|recipe. */
  readonly started: Tally = new Map();
  /** Batches completed, per facility|recipe. */
  readonly completed: Tally = new Map();
  /** Units and revenue of the last observed tick's `store.sold`, per store|product. */
  readonly soldLastTick: Tally = new Map();
  readonly revenueLastTick: Tally = new Map();
  private seenTick = 0;

  /** Call after each `step`. Idempotent per tick. */
  observe(world: World): void {
    if (world.state.tick === this.seenTick) return;
    if (world.state.tick !== this.seenTick + 1) {
      throw new Error(`GoodsTracker skipped a tick: saw ${this.seenTick}, now ${world.state.tick}`);
    }
    this.seenTick = world.state.tick;
    this.soldLastTick.clear();
    this.revenueLastTick.clear();
    for (const [id, facility] of Object.entries(world.state.manufacturing.facilities)) {
      for (const batch of facility.wip) {
        if (batch.startedTick === world.state.tick - 1) {
          add(this.started, id, batch.recipeId, batch.batches);
        }
      }
    }
    for (const e of world.lastEvents) {
      if (e.type === 'production.completed') {
        add(this.completed, e.payload.facilityId, e.payload.recipeId, e.payload.batches);
        for (const o of e.payload.outputs) {
          add(this.produced, e.payload.facilityId, o.productId, o.quantity);
        }
      } else if (e.type === 'commodity.purchased') {
        add(this.bought, e.payload.companyId, e.payload.productId, e.payload.quantity);
      } else if (e.type === 'store.restocked') {
        add(this.withdrawn, e.payload.facilityId, e.payload.productId, e.payload.quantity);
        add(this.received, e.payload.storeId, e.payload.productId, e.payload.quantity);
      } else if (e.type === 'store.sold') {
        add(this.sold, e.payload.storeId, e.payload.productId, e.payload.quantity);
        add(this.soldLastTick, e.payload.storeId, e.payload.productId, e.payload.quantity);
        add(this.revenueLastTick, e.payload.storeId, e.payload.productId, e.payload.revenue);
      }
    }
  }
}
