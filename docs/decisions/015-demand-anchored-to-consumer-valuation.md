# ADR-015: Consumer demand responds to price relative to the anchor, not the reference price; clearing is segmented and share-weighted

**Status:** Accepted (Milestone 2 design). Amends ADR-011 (the relaxation itself is unchanged).
Amended after the M2 proving round (ECON-1, ECON-2, ECON-7): the spill pass, the supply tally and
the rounding of wants below replace the first draft's, which a prototype refuted.

## Context

In M1 the demand response is `g(price / referencePrice)` and the baseline demand `D` is "demand at
the reference price". The reference price drifts up to `1 + κ` when a market is undersupplied, so:

1. the drift is a pure windfall: consumers want the same `D` units at a reference 24% higher
   (balance-notes section 4.1; UI pass 2 evidence: 5% above reference still sells out);
2. a seller who overprices shrinks effective supply `S = Σ qty × min(1, g)`, which raises the
   reference, which raises the price he can charge for the same `g`: a positive feedback, bounded
   only by `κ`.

Both are design defects, independent of the elasticity value. M2 also needs rival stores, income
segments, quality and brand, none of which fit a single `g`.

## Decision

- **Willingness to pay is anchored.** Every `(market, product)` has an anchor
  `A = scaleMoney(basePrice, group.retailMarkup × priceFactor × priceIndex)`. The demand response of
  segment `s` to an offer is a clamped linear utility in `price / (A × τ_s)`, quality and brand
  (`docs/design/m2-economy.md` section 6). The reference price is no longer the yardstick of demand;
  it is the published market price: default shelf price (`price: null`), AI pricing baseline, chart.
- **Reference price still follows ADR-011** (two cascaded first-order filters, level in
  `[1 − κ, 1 + κ]`), fed by `x = (W − S) / max(W, S, D, 1)` where `W` is what consumers wanted at
  the prices actually offered. Because `W` now falls when prices rise, the loop has negative
  feedback with gain `κ × ε`; content validation requires `κ × ε_max < 1/α + 1/β − 1` (stable) and
  warns above `(β − α)² / (4αβ)` (complex poles, damped ringing).
- **Supply `S` is a daily flow, not the shelf.** Each offer counts
  `max(min(quantity, want), quantity × min(1, ḡ) / coverDays)`: what it was asked for, or its stock
  spread over `pricing.coverDays` when that is more. Lead times force stores to hold several days
  of stock; counting the whole shelf against one day's wants made the reference report inventory
  cover (every normally stocked market about 22% under its anchor, and no shortage signal until
  shelves were nearly empty).
- **Clearing is one call per `(market, product)` per day**, simultaneous over income segments:
  `want_is = D_s × g_is × w_is / W_s` with share weight `w_is = reach_i × g_is^σ` (`σ ∈ {1, 2, 3}`,
  integer power). Whole units are apportioned over the offers by largest remainder (flooring each
  offer's wants destroyed demand in small markets with many stores). Then one spill pass in which
  **spilled customers re-evaluate price**: the customers whose first store ran short are offered
  to the stores with room through the same response `g_is` and the same share weights, scaled by
  `spillover`. A spill that ignores price makes overpricing dominant whenever any offer sells out
  (a one-unit bait store beside a store at three times the anchor earned up to 4.2 times the
  honest profit). `demandRemaining` and multiple clearings per day are removed.
- M1 is not re-engineered: its data fix is bread `elasticity 0.6 → 1.5` (game-design's lever 1).

## Consequences

- Undersupply raises the reference price and reduces quantity demanded at that price, so the drift
  is self-limiting instead of a windfall; a sole seller can still price above reference in a starved
  market, which is scarcity pricing, not an exploit. Its size is accepted: a sole seller with stock
  for 0.2 D is best at 1.4 to 2.8 times the anchor; a player who leaves `price: null` there gives
  that up.
- Overpricing with ample stock is not dominant: the measured symmetric equilibrium is 0.82 A with
  two sellers and about 0.74 A with ten (cost 0.45 A); beside a sold-out rival the best price is
  within 6% of the anchor.
- Competition is real: capture depends on price, quality, brand, location and format, per segment.
- `pricing.coverDays` and the restocking targets of rules are one decision: stock beyond
  `coverDays` of sales is surplus by definition.
- Regression hashes change in M2 (expected). `MarketOffer` gains `reach`; `quality`/`brand` become live.
- `shareExponent` must stay an integer: no `Math.pow` (ARCHITECTURE.md section 10).
