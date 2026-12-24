# ADR-020: Lots carry quality as integer quality points; one lot implementation lives in accounting

**Status:** Accepted (Milestone 2 design). Amends ADR-012.

## Context

M2 needs a quality attribute that survives production, storage, transport and sale. A float average
per lot would be recomputed on every merge in an order-dependent way and could not be conserved or
reconciled. Separately, manufacturing and retail each carry their own copy of the lot arithmetic,
and logistics would add a third.

## Decision

- `InventoryLot` gains `qualityPoints: number`, a non-negative safe integer equal to
  `Σ units × unitQuality` with `unitQuality` an integer in `0..100`. Invariant:
  `0 ≤ qualityPoints ≤ 100 × quantity`; an empty lot has 0.
- Quality points move exactly like value. Receipt adds them. Issue of `n` units removes
  `allocateMoney`-style `apportion(qualityPoints, [n, quantity − n])[0]` (largest remainder, ties to
  the lowest index), so issuing everything moves every point and nothing is created or lost. That
  split is the contract; the one implementation uses an allocation-free two-way split (`splitTwo`,
  `m2-accounting-subsidiaries.md` section 4) proven equal to it by a property test, because lot
  issues are on the hot path of every goods movement.
- Displayed and offered quality is the derived average `qualityPoints / quantity` (float, never
  stored). Goods bought from the NPC source carry `content.economy.wholesale.importQuality` per unit.
- **One implementation.** Accounting exports the lot helpers (`emptyLot`, `receiveLot`, `issueLot`,
  `issueCostOf`, `lotAverageQuality`, `lotInvariantErrors`); manufacturing, retail and logistics
  delete their copies. Lot valuation is accounting policy (ADR-012), and accounting is the earliest
  module every holder already imports.
- Schema v3 migration sets `qualityPoints = 50 × quantity` on every existing lot.

## Consequences

- Quality is conserved across every movement; qa can assert `Σ qualityPoints` conservation the same
  way it asserts value conservation.
- Mixing lots blends quality by quantity, which is the intended behaviour of a weighted-average lot.
- No float enters inventory state.
- Per-unit quality distributions (premium and budget units in one lot) are not representable.
  Accepted; separate products model that.
