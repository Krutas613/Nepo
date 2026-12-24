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
  sine `±16·h·(0.5 − h)` on the phase of a fixed period. `cycle` is rounded to `1e-6`. **The phase
  offset is drawn per seed:** `MacroState.cyclePhase = rngFor('cycle_phase').int(0, periodDays − 1)`,
  one draw in `init`, added to the authored `phaseDays`. With a phase fixed by content and noise of
  about 1%, ten seeds were one macro history (mean pairwise correlation of `cycle` 0.949): booms
  and recessions fell on the same days in every game and the 10-seed exit criterion tested one
  trajectory ten times. With the drawn phase and a larger noise share the correlation was 0.060.
- **Inflation** is a clamped affine function of the cycle, applied monthly to `priceIndex`.
  **Policy rate** is a clamped affine function of cycle and inflation, changed monthly, on a
  step grid (default 25 bp). Both have hard `[min, max]` bands in content.
- **Commodity price level** relaxes toward `1 + κ·y + shock + cycleSensitivity·(cycle − 1)` and is
  clamped to the sum of those bounds, where `y ∈ [−1, 1]` is the relative excess of the **smoothed**
  daily volume over the reference volume (smooth first, then take the ratio: a ratio taken on each
  day's volume prices batched orders as low demand).
- **Streams.** One sub-stream per process and per entity: `economy/cycle`, `economy/cycle_phase`,
  `economy/commodity/<productId>`; M3 `finance/sentiment`, `finance/stock/<companyId>`. Each draws a
  fixed number of values per day (four), whatever else happens; `cycle_phase` draws once, in `init`,
  always (also when the amplitude is 0), and never again. A state migrated from v2 has `cyclePhase 0`.

## Consequences

- Every macro quantity has a closed-form band that qa asserts exactly; "bounded volatility" is a
  property of the equations, not of tuning. Because the bands hold by construction, a sweep gate
  must measure what can actually go wrong inside them (the range and mean of each level series,
  and that seeds give different histories: `m2-economy.md` section 12.5), not a quantity the
  filters already cap.
- No transcendental function appears in the tick path.
- State grows by one `RngStreamState` (four u32) per stochastic entity: about 15 commodities plus
  about 12 listed companies. Negligible.
- Real-world shapes (log-normal prices, true sinusoid) are approximated. Accepted.
