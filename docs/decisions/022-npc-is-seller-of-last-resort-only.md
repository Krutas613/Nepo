# ADR-022: B2B is factory-gate listings plus contracts; the NPC source sells everything at a premium and buys nothing

**Status:** Accepted (Milestone 2 design)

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
  buys the cheapest *delivered* unit (ask plus freight) each day. Trades execute at the ask.
- **Contracts** (`contract.propose`/`accept`) fix price, daily quantity, duration and a per-unit
  penalty between two named companies and deliver through the same shipment pipeline.
- **The NPC source is the seller of last resort for every product**: raw materials at the commodity
  price, everything else at `wholesale reference × importPremium` (> 1), unlimited quantity,
  `region.importLeadTicks` lead time, mediocre quality. A listing that undercuts import parity wins
  the order; one that does not sells nothing.
- **There is no NPC buyer.** Households are the only final sink. A company that overproduces fills
  its storage, idles and pays operating cost until it cuts output, lists cheaper or closes.
- **Economy owns the wholesale reference price** per product (ADR-011 relaxation fed by tallies
  that logistics reports through `EconomyApi.recordWholesale`); logistics owns listings, matching
  and fulfilment.
- Market sourcing is processed in an order rotated by tick so no buyer has standing priority.

## Consequences

- No input is ever unobtainable, so no chain can collapse permanently; import parity is a price
  ceiling for every listed good.
- No arbitrage loop through NPC actors exists, because nothing can be sold to one.
- Raw-material producers (farms, mines) earn by replacing purchases and by undercutting the NPC
  source for rivals, not by dumping.
- Export markets and bid-side order books are out of scope (revisit in M4 if surplus management
  proves dull).
