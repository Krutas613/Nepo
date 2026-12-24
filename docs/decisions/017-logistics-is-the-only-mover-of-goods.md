# ADR-017: Logistics is the only mover of goods; `SYSTEM_ORDER` places retail before logistics

**Status:** Accepted (Milestone 2 design). Supersedes the last consequence of ADR-013.

## Context

ADR-013 planned that M2 logistics would land goods with `RetailApi.receive`. But `SYSTEM_ORDER` is
`..., manufacturing, logistics, retail, ...` and a system may call only services of systems
**earlier** in that order (ARCHITECTURE.md section 6.2). Logistics calling retail would be a
later-system call; the alternative (retail pulling arrivals, manufacturing being pushed) is
asymmetric. Separately, M1 has two places that procure and move goods (manufacturing buys raw
materials just in time; retail withdraws from factories), and M2 adds warehouses, rivals' listings,
contracts and lead times.

## Decision

- **`SYSTEM_ORDER` becomes `core, accounting, economy, manufacturing, retail, logistics, finance,
ai, hr`** (schema v3). Logistics is after every holder of goods and may call
  `ManufacturingApi.withdraw`/`receiveInput` and `RetailApi.receive`. No M1 world has a logistics
  system, and RNG streams are name-based, so M1 hashes are unaffected by the reorder itself.
- **Logistics is the only system that moves goods between holders or buys them from the NPC source.**
  Manufacturing transforms (it no longer buys inputs); retail sells (it no longer restocks);
  economy prices. All movement happens in phase `logistics`: arrivals, contract deliveries, one-off
  transfer orders, standing supply rules, in that order, and then a **second arrivals pass** for
  the shipments those steps dispatched with lead time 0.
- **Supply rules replace restock policies.** One standing `SupplyRule` per `(destination, product)`
  with a reorder point, a target stock and an ordered source list. `store.set_restock_policy` and
  `ShelfLine.restock` are removed in schema v3; the migration converts existing policies.
- **The giver posts.** The system whose lot is credited posts the movement atomically with the lot
  change (manufacturing inside `withdraw`; logistics for warehouse stock, goods in transit and
  purchases). Receivers (`receive`, `receiveInput`) only mutate their lot.
- **Goods in transit are lots** on account `1220`, owned by the destination's company from dispatch
  (title passes at dispatch; freight is capitalised into the lot). Warehouse stock is `1215`.
- **Trade settles in cash at dispatch.** No trade receivables or payables exist.

## Consequences

- One pipeline (need, source, pick, ship, land) covers internal transfers, intercompany sales,
  spot purchases from rivals, NPC purchases and contract deliveries; one conservation identity
  covers all of it.
- Same-city, same-owner flow keeps M1 timing: lead time 0 lands in the same `logistics` phase,
  before `market`. This needs the second arrivals pass after the rules (`logistics.md` section 6
  step 5b); with arrivals only at the start of the phase a zero-lead shipment landed a day late
  and a migrated M1 restock policy sold every second day. The pass runs after all rules rather
  than inside `ship`, so goods cannot pass through two holders in one day.
- Capacity of a destination is shared by its products, so the pipeline reserves room against all
  goods on hand and all goods in transit to it, and scales rule targets that together exceed the
  capacity (`logistics.md` sections 5 and 6).
- Factories need a supply rule for inputs; logistics auto-creates a default market rule so a
  factory is never starved by omission.
- No receivables means a bankruptcy cannot propagate through unpaid invoices (ADR-024).
- UI and scripted tests that used `store.set_restock_policy` move to `logistics.set_supply_rule`.
