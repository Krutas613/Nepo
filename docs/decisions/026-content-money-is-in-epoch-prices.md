# ADR-026: Authored money amounts are epoch-year prices; systems index them with `EconomyApi.inflate`

**Status:** Accepted (Milestone 2 design)

## Context

M1 has zero inflation. From M2 `priceIndex` moves (about 2% a year, 1.5x over twenty years). Consumer
anchors and commodity prices already scale with it; build costs, operating costs, labour, freight,
rent, storage fees, R&D costs and bank thresholds are fixed `Money` in content. Left alone, revenue
inflates and costs do not, so margins grow without limit and every balance target drifts.

## Decision

- Every `Money` in the content pack is a price in epoch-year terms.
- A system that **spends or thresholds** an authored amount first indexes it:
  `EconomyApi.inflate(amount: Money): Money = scaleMoney(amount, macro.priceIndex)`. This applies to
  build cost, daily operating cost, labour per batch, freight and fixed shipment cost, rent, storage
  fees, marketing saturation constants, tech level costs, bank `minPrincipal`, `minEquity` and
  `overdraftLimit`, and (M4) wages.
- **Not indexed:** anything already posted (historical cost, depreciation, loan balances, contract
  prices, which are nominal by agreement), and ratios.
- The index used is the one current when the amount is charged; a construction started today costs
  today's indexed build cost and is depreciated on that historical figure.
- When the economy system is not registered (unit tests), systems use the identity
  (`priceIndex = 1`), obtained the same way finance obtains the policy-rate fallback.

## Consequences

- Real margins are stable over a twenty-year run; balance notes can reason in epoch prices.
- One rounding per charged amount (`scaleMoney`), no accumulated drift.
- Fixed-rate debt and fixed-price contracts gain or lose real value with inflation, which is
  intended and gives the policy rate meaning.
- Every domain system depends on `EconomyApi` (already true for manufacturing, retail and finance;
  logistics adds it).
