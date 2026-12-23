# ADR-015: Consumer demand responds to price relative to the anchor, not the reference price; clearing is segmented and share-weighted

**Status:** Accepted (Milestone 2 design). Amends ADR-011 (the relaxation itself is unchanged).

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
- **Clearing is one call per `(market, product)` per day**, simultaneous over income segments:
  `want_is = D_s × g_is × w_is / W_s` with share weight `w_is = reach_i × g_is^σ` (`σ ∈ {1, 2, 3}`,
  integer power), then one proportional spill pass. `demandRemaining` and multiple clearings per day
  are removed.
- M1 is not re-engineered: its data fix is bread `elasticity 0.6 → 1.5` (game-design's lever 1).

## Consequences

- Undersupply raises the reference price and reduces quantity demanded at that price, so the drift
  is self-limiting instead of a windfall; a sole seller can still price above reference in a starved
  market, which is scarcity pricing, not an exploit.
- Competition is real: capture depends on price, quality, brand, location and format, per segment.
- Regression hashes change in M2 (expected). `MarketOffer` gains `reach`; `quality`/`brand` become live.
- `shareExponent` must stay an integer: no `Math.pow` (ARCHITECTURE.md section 10).
