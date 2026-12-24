# ADR-022: B2B is factory-gate listings plus contracts; the NPC source sells everything at a premium and buys nothing

**Status:** Accepted (Milestone 2 design). Amended after the M2 proving round (ECON-3, ECON-4,
LOG-2, LOG-3, LOG-6, C7): import parity, the wholesale tallies and the sharing of scarce stock
below replace the first draft's.

## Context

Companies must be able to buy intermediate goods from rivals. A full order book with bids and asks
needs matching rules, partial fills and price-time priority, and an AI able to quote both sides. An
NPC buyer of last resort (an export sink) would bound prices from below but creates a money machine
whenever a recipe's variable cost is below the sink price; a missing seller of last resort lets a
single absent supplier collapse a whole chain permanently.

## Decision

- **Sellers post listings** (`logistics.set_listing`): stock of one product at one facility or
  warehouse, an ask price (or `null` = wholesale reference) and a reserve quantity kept for own use.
  **Buyers do not post bids**: a supply rule with a `market` source and an optional `maxUnitPrice`
  buys the cheapest _delivered_ unit (ask plus freight) each day. Trades execute at the ask.
- **Contracts** (`contract.propose`/`accept`) fix price, daily quantity, duration and a per-unit
  penalty between two named companies and deliver through the same shipment pipeline.
- **The NPC source is the seller of last resort for every product**: raw materials at the commodity
  price, everything else at `scaleMoney(basePrice, priceIndex × importPremium)`: a **fixed
  multiple of the indexed base price, independent of the wholesale level**, unlimited quantity,
  `region.importLeadTicks` lead time, mediocre quality. A listing that undercuts import parity wins
  the order; one that does not sells nothing. Content must satisfy
  `1 + wholesale.kappa ≤ importPremium` (a listing at the reference ceiling still beats imports)
  and, in the shipped pack, `importPremium ≤ 0.85 × retailMarkup × priceLevel` for every consumer
  group and city (a store can retail an imported good at a margin). The first draft priced imports
  at `reference × importPremium`; the reference climbs to `1 + κ` exactly when makers are missing,
  so the seller of last resort charged 1.69 × base against a consumer anchor of 1.5 × base × 0.85,
  and consumer markets without a local maker stayed dead for years.
- **There is no NPC buyer.** Households are the only final sink. A company that overproduces fills
  its storage, idles and pays operating cost until it cuts output, lists cheaper or closes.
- **Economy owns the wholesale reference price** per product (ADR-011 relaxation fed by tallies
  that logistics reports through `EconomyApi.recordWholesale`); logistics owns listings, matching
  and fulfilment. The tallies are flows, smoothed before their ratio is taken: `wanted` is units
  **actually bought** through market sources (listings plus NPC), never units requested, so an
  unaffordable or low-ball order and an insolvent buyer cannot move the price; `listed` is, per
  listing, the larger of what it sold and its pre-sale stock above reserve spread over
  `wholesale.coverDays`. (Stock tallies taken after the day's picks and a daily ratio made the
  reference follow order timing and cycle across almost its whole band.)
- **Scarce stock is split pro rata among the day's claimants.** Rules are served in rounds in
  which every rule claims its next-best option; a source that cannot serve all claims is split by
  `apportionInteger` over the wants, and only the rounding units rotate by tick. (Walking the
  rules from a start index rotated by tick is not fair: with 60 rules the later of two competitors
  got 3% of the stock, and a periodic order pattern could starve one buyer for ever.)
- **Liquidation never pays more than a fraction of market value**
  (`goodsSalvageFraction × min(carrying value, wholesale value)`), so the NPC liquidator is not a
  buyer of last resort for marked-up stock (ADR-021).

## Consequences

- No product, input or finished, is ever unobtainable or priced out of its own consumer market, so
  no chain and no consumer market can collapse permanently; import parity is a fixed price ceiling
  for every listed good. (Losing an input maker for good was already harmless in the prototype;
  losing the makers of a finished good was not, until import parity was detached from the
  wholesale level and the retail markups of food and electronics were raised to 1.8.)
- No arbitrage loop through NPC actors exists, because nothing can be sold to one.
- Raw-material producers (farms, mines) earn by replacing purchases and by undercutting the NPC
  source for rivals, not by dumping.
- Export markets and bid-side order books are out of scope (revisit in M4 if surplus management
  proves dull).
