# ADR-016: Macro and commodity dynamics are bounded mean-reverting processes built from exact arithmetic

**Status:** Accepted (Milestone 2 design)

## Context

M2 needs a business cycle, inflation, a moving policy rate and commodity price dynamics. They must
be deterministic across JS engines (no `sin`/`exp`/`log`/`pow`, ARCHITECTURE.md section 10), must
never run away (M2 exit: bounded volatility, no permanent collapse, no runaway inflation), and adding
a product must not perturb another product's random sequence.

## Decision

- **Noise primitive.** `ξ = (u1 + u2 + u3 + u4 − 2) × 1.7320508075688772` with four `nextFloat()`
  draws (Irwin-Hall, mean 0, variance 1, `|ξ| ≤ 3.4642`). Bounded by construction, only `+ − ×`.
- **Mean reversion.** Every stochastic state is `s ← clamp(ρ·s + σ·ξ, −B, B)` (AR(1), `0 ≤ ρ < 1`)
  with the bound `B` in content. The clamp is a real bound, not a no-op.
- **Business cycle.** `cycle = 1 + amplitude × wave(phase) + noise`, where `wave` is the parabolic
  sine `±16·h·(0.5 − h)` on the phase of a fixed period. `cycle` is rounded to `1e-6`.
- **Inflation** is a clamped affine function of the cycle, applied monthly to `priceIndex`.
  **Policy rate** is a clamped affine function of cycle and inflation, changed monthly, on a
  step grid (default 25 bp). Both have hard `[min, max]` bands in content.
- **Commodity price level** relaxes toward `1 + κ·volumeEma + shock + cycleSensitivity·(cycle − 1)`
  and is clamped to the sum of those bounds.
- **Streams.** One sub-stream per process and per entity: `economy/cycle`,
  `economy/commodity/<productId>`; M3 `finance/sentiment`, `finance/stock/<companyId>`. Each draws a
  fixed number of values per day (four), whatever else happens.

## Consequences

- Every macro quantity has a closed-form band that qa asserts exactly; "bounded volatility" is a
  property of the equations, not of tuning.
- No transcendental function appears in the tick path.
- State grows by one `RngStreamState` (four u32) per stochastic entity: about 15 commodities plus
  about 12 listed companies. Negligible.
- Real-world shapes (log-normal prices, true sinusoid) are approximated. Accepted.
