/**
 * Consumer-market clearing core (docs/design/economy.md section 5, `clearConsumerMarket` steps
 * 1-3), as a pure function over plain inputs so it can be tested without state or engine.
 *
 * Given today's remaining baseline demand `D`, the reference price and the product's elasticity,
 * and the offers of every store in array order (retail builds it from `sortedKeys(stores)`):
 *
 * 1. `g_i = g(price_i / referencePrice)`; weight `w_i = quantity_i > 0 ? g_i : 0`.
 * 2. `W = Σ w_i`. If `W === 0` nobody sells. Otherwise `want_i = floor(D g_i w_i / W)` and
 *    `sold_i = min(want_i, quantity_i)`. One redistribution pass: the unfilled `Σ (want_i - sold_i)`
 *    is offered to sellers with stock left, in array order, and each takes at most what its OWN
 *    demand curve still allows: `min(spill, quantity_i - sold_i, floor(D g_i) - sold_i)`. Buyers
 *    turned away by a sold-out store go elsewhere only if they would pay the other store's price.
 * 3. Effective supply `S = Σ quantity_i min(1, g_i)` (what feeds tomorrow's imbalance).
 * 4. `unfilled_i = want_i - min(want_i, quantity_i)`: the buyers who came to offer `i` at its own
 *    price and found the shelf empty. Shares are split by `w_i / W`, so the entries are not double
 *    counted across offers; buyers who then bought elsewhere in the spill pass still count as
 *    unfilled for the store that turned them away. An offer that receives spill has 0.
 *
 * Bounds: `sold_i <= min(quantity_i, floor(D g_i))` for every offer (a seller with `g_i = 0` never
 * sells, whatever the others do), `sold_i + unfilled_i <= floor(D g_i)`, and
 * `Σ sold <= Σ want <= floor(D max_i g_i) <= floor(D maxCapture)`. Note `Σ sold` may exceed
 * `D` when a seller prices below reference (`g > 1`, up to `maxCapture`): cheaper goods create
 * demand. Float sums run in array order (ARCHITECTURE.md section 10).
 */
import { quantity, type Money, type Quantity } from '../schema/index.js';
import { captureFraction } from './pricing.js';

export interface ClearingOffer {
  /** >= 1. */
  readonly price: Money;
  /** Units on offer. */
  readonly quantity: Quantity;
}

export interface ClearingParams {
  /** Remaining baseline demand `D` at the reference price (integer >= 0). */
  readonly demand: Quantity;
  /** Today's reference price (>= 1). */
  readonly referencePrice: Money;
  /** Product elasticity `epsilon` (0..5). */
  readonly elasticity: number;
  /** Upper clamp of `g` (1..3). */
  readonly maxCapture: number;
}

export interface ClearingResult {
  /** Aligned with the offers; `sold[i] <= offers[i].quantity`. */
  readonly sold: Quantity[];
  /** `Σ sold`. */
  readonly totalSold: Quantity;
  /** `Σ quantity_i min(1, g_i)`: effective supply for the imbalance tally. */
  readonly effectiveSupply: number;
  /** `g_i` per offer (for previews and tests). */
  readonly capture: number[];
  /**
   * Aligned with the offers: demand at the offer's own price that its stock could not serve
   * (`want_i - sold_i` before the spill pass). `> 0` only if the offer sold out.
   */
  readonly unfilled: Quantity[];
}

export function clearOffers(
  params: ClearingParams,
  offers: readonly ClearingOffer[],
): ClearingResult {
  const capture: number[] = [];
  const weights: number[] = [];
  let weightSum = 0;
  let maxCapture = 0;
  let effectiveSupply = 0;
  for (const offer of offers) {
    const g = captureFraction(
      offer.price / params.referencePrice,
      params.elasticity,
      params.maxCapture,
    );
    const w = offer.quantity > 0 ? g : 0;
    capture.push(g);
    weights.push(w);
    weightSum += w;
    if (g > maxCapture) maxCapture = g;
    effectiveSupply += offer.quantity * Math.min(1, g);
  }

  const sold: number[] = offers.map(() => 0);
  const unfilled: number[] = offers.map(() => 0);
  let total = 0;
  if (weightSum > 0) {
    const demand = params.demand;
    let spill = 0;
    offers.forEach((offer, i) => {
      const g = capture[i] ?? 0;
      const w = weights[i] ?? 0;
      const want = Math.floor(demand * g * (w / weightSum));
      const s = Math.min(want, offer.quantity);
      sold[i] = s;
      unfilled[i] = want - s;
      total += s;
      spill += want - s;
    });
    for (let i = 0; i < offers.length && spill > 0; i++) {
      const already = sold[i] ?? 0;
      const room = (offers[i]?.quantity ?? 0) - already;
      // The seller's own curve: nobody buys from it beyond floor(D g_i), spill or not.
      const curveLeft = Math.floor(demand * (capture[i] ?? 0)) - already;
      const take = Math.min(spill, room, curveLeft);
      if (take <= 0) continue;
      sold[i] = already + take;
      total += take;
      spill -= take;
    }
  }

  return {
    sold: sold.map((s) => quantity(s)),
    totalSold: quantity(total),
    effectiveSupply,
    capture,
    unfilled: unfilled.map((u) => quantity(u)),
  };
}
