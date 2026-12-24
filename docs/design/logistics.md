# Logistics design (Milestone 2)

Owner of the code: `logistics` (`packages/sim/src/logistics`). Companion ADRs: 017 (only mover of
goods, system order, the giver posts), 022 (listings, contracts, NPC source), 020 (quality points,
shared lot helpers), 019 (coalescing, history), 018 (events), 026 (epoch prices). Types are
requested in `docs/design/schema-m2.md`.

Amended after the M2 proving round (issues LOG-1 to LOG-11, C4, C5, C7, C8, C10, C11, C13, ECON-3,
PERF-1, PERF-2, PERF-7): shared-capacity room and effective targets, sourcing in pro-rata rounds,
same-day arrivals, capped liquidation and transfer prices, auto-rule sizing, the wholesale tallies,
the housekeeping step, the goods tally and the nested rule record differ from the first draft.

## 1. Purpose and boundaries

Logistics owns warehouses, shipments (goods in transit), standing supply rules, one-off transfer
orders, listings (factory-gate offers to other companies), B2B contracts and every purchase from the
NPC source. It is the **only** system that moves goods between holders. It reads content
(`logistics`, `cities`, `regions`, `products`), calls `EconomyApi` (prices, `inflate`, `buyRaw`,
`buyImport`, `recordWholesale`), `ManufacturingApi` (`withdraw`, `receiveInput`, reads),
`RetailApi` (`receive`, reads) and `AccountingApi`. `SYSTEM_ORDER` places it after retail (ADR-017).

Phases: **`apply`** (commands) and **`logistics`** (section 6). No `market` handler.

Holders. A holder is identified by its entity id alone (`HolderId = FacilityId | WarehouseId | StoreId`;
the prefix gives the kind):

| Holder    | As a source                         | As a destination          | Ledger account | Capacity (shared by all products) | `size(P)`      |
| --------- | ----------------------------------- | ------------------------- | -------------- | --------------------------------- | -------------- |
| facility  | its finished-goods lots (`outputs`) | its input lots (`inputs`) | 1210 / 1200    | `inputStorageCapacity`            | 1              |
| warehouse | its lots                            | its lots                  | 1215 (new)     | `capacity` (bulk-units)           | `product.bulk` |
| store     | never                               | its shelf lots            | 1230           | `shelfCapacity`                   | 1              |

A destination **accepts** `P` when it is `operating` and: a facility has `P` as an input of its
current recipe; a store has a shelf line for `P`; a warehouse accepts every product.

## 2. Content (`data/logistics/`)

```ts
interface TransportMode {
  id: TransportModeId;
  name: string;
  universal: boolean; //             true = usable between any two cities (road)
  fixedCost: Money; //               per shipment, epoch prices
  costPerThousandUnitKm: Money; //   per 1,000 bulk-units per km
  speedKmPerDay: number; //          int >= 1
  minLeadTicks: number; //           int >= 0, applies when distance > 0
}
interface Route {
  from: CityId;
  to: CityId;
  mode: TransportModeId;
  distanceKm?: number;
} // symmetric; required for non-universal modes
interface WarehouseType {
  id: WarehouseTypeId;
  name: string;
  buildCost: Money;
  constructionTicks: number;
  dailyOperatingCost: Money;
  capacity: Quantity; //                       bulk-units: Σ quantity x product.bulk
  storageFeePerThousandUnitDays: Money;
  usefulLifeMonths: number;
  salvageFraction: number;
  cancelRefundFraction: number; // [0, 1]
}
interface LogisticsTunables {
  proposalTtlDays: number; //      14
  breachAfterDays: number; //      10 consecutive days with a shortfall
  terminationFeeDays: number; //   30
  maxWaitDays: number; //          14: a shipment that cannot land is liquidated after this
  goodsSalvageFraction: number; // 0.3: liquidation value of inventory, share of min(carrying value, wholesale value)
  autoInputRules: boolean; //      true
  autoCoverDays: number; //        7: days of input an auto rule fills to, beyond the lead
  autoMaxLeadTicks: number; //     4: int 0..30; longest supply lead an auto rule accepts and is sized for
  maxSourcesPerRule: number; //    4
}
interface LogisticsContent {
  modes: Record<TransportModeId, TransportMode>;
  routes: Route[];
  warehouseTypes: Record<WarehouseTypeId, WarehouseType>;
  tunables: LogisticsTunables;
}
```

Route arithmetic (pure, exported as `distanceKm`, `leadTicks`, `routeQuote`):

```
distance(a, b)   = a === b ? 0 : route(mode, a, b).distanceKm ?? ceil(sqrt((ax − bx)² + (ay − by)²))
modes(a, b)      = universal modes ∪ modes with a Route between a and b (either direction)
lead(mode, km)   = km === 0 ? 0 : max(mode.minLeadTicks, ceil(km / mode.speedKmPerDay))
variable(q)      = scaleMoney(inflate(mode.costPerThousandUnitKm), q × product.bulk × km / 1000)
fixed            = inflate(mode.fixedCost)          // charged once per shipment, to the line that opens it
```

`modeId: null` on a rule or order means the mode with the lowest `fixed + variable(q)`; ties go to
the shorter lead, then the lower `modeId`. For an **auto** rule the choice is restricted to modes
whose lead is at most `L` (section 6 step 5.1); a manual rule keeps the cheapest mode whatever its
lead (`quoteRoute` returns `leadTicks` for the UI to show). `Math.sqrt` is exactly specified.
Validation: at least one universal mode exists; every `Route` names existing cities and a
non-universal mode.

## 3. State (`LogisticsState`, schema v3)

```ts
type HolderId = FacilityId | WarehouseId | StoreId;
type SourceHolderId = FacilityId | WarehouseId;

interface Warehouse {
  id: WarehouseId;
  ownerId: CompanyId;
  typeId: WarehouseTypeId;
  cityId: CityId;
  status: 'under_construction' | 'operating';
  orderedTick: number;
  completesTick: number;
  lots: Record<ProductId, InventoryLot>; // account 1215
  cost: Money;
  accumulatedDepreciation: Money;
  stats: SiteStats; // schema-m2.md section 2; meaning per site kind in m2-manufacturing-retail.md section 1
}
interface Shipment {
  id: ShipmentId;
  ownerId: CompanyId; //            owner of the goods = owner of the destination
  originCityId: CityId | null; //   null = NPC source
  destinationId: HolderId;
  destinationCityId: CityId;
  modeId: TransportModeId | null; // null = NPC delivery
  dispatchedTick: number;
  arrivesTick: number;
  lots: Record<ProductId, InventoryLot>; // account 1220; quantity = units not yet landed; value includes freight
}
type SupplySource =
  | { kind: 'holder'; holderId: SourceHolderId } //        a holder of the same group
  | { kind: 'market'; maxUnitPrice: Money | null }; //     cheapest delivered: other groups' listings and the NPC source
type SupplyResult =
  'filled' | 'partial' | 'no_source' | 'no_cash' | 'no_room' | 'destination_unavailable';
interface SupplyRule {
  sources: SupplySource[]; //       1..maxSourcesPerRule, priority order
  reorderPoint: Quantity;
  targetStock: Quantity; // reorderPoint <= targetStock
  modeId: TransportModeId | null;
  enabled: boolean;
  auto: boolean; //                 created by logistics for a facility input; sized every day
  lastOrderTick: number | null;
  lastResult: SupplyResult | null;
} // destination and product are the record keys; the owner is the destination's owner
interface Listing {
  key: string; //                   `${holderId}:${productId}`
  ownerId: CompanyId;
  holderId: SourceHolderId;
  productId: ProductId;
  askPrice: Money | null; //        null = today's wholesale price
  reserve: Quantity; //             units never sold to others
  soldMonth: Quantity;
  soldLastMonth: Quantity;
  revenueMonth: Money;
  revenueLastMonth: Money;
}
interface SupplyContract {
  id: ContractId;
  sellerId: CompanyId;
  buyerId: CompanyId;
  proposedBy: CompanyId;
  productId: ProductId;
  unitPrice: Money;
  dailyQuantity: Quantity;
  durationDays: number;
  penaltyPerUnit: Money;
  sourceId: SourceHolderId | null;
  destinationId: HolderId | null; // each side names its own holder
  modeId: TransportModeId | null;
  status: 'proposed' | 'active'; // a terminal outcome deletes the record and emits an event
  proposedTick: number;
  startTick: number | null;
  endTick: number | null;
  delivered: Quantity;
  sellerShort: Quantity;
  buyerShort: Quantity;
  missedStreak: number;
}
interface TransferOrder {
  ownerId: CompanyId; //            owner of `toId` (the issuer): pays for goods and freight
  fromId: SourceHolderId;
  toId: HolderId;
  productId: ProductId;
  quantity: Quantity;
  modeId: TransportModeId | null;
  commandSeq: number;
}
interface GoodsTally {
  pickedUp: Quantity;
  boughtNpc: Quantity;
  landed: Quantity;
  liquidated: Quantity; // units liquidated out of shipments (never landed)
  disposed: Quantity; //   units liquidated out of warehouse lots (had landed) when a warehouse closes
} // cumulative
interface LogisticsState {
  warehouses: Record<WarehouseId, Warehouse>;
  shipments: Record<ShipmentId, Shipment>;
  rules: Record<HolderId, Record<ProductId, SupplyRule>>; // by destination, then product; an empty inner record is deleted
  listings: Record<string, Listing>;
  contracts: Record<ContractId, SupplyContract>;
  orders: TransferOrder[]; //             queued by `apply`, drained in `logistics` the same tick
  inbound: Record<string, Quantity>; //   `${destinationId}:${productId}` -> units in transit; entry deleted at 0
  tally: Record<ProductId, GoodsTally>;
}
```

`EMPTY_LOGISTICS_STATE`: every record empty, `orders: []`. Listing and inbound keys contain `:` so
they are never integer-like; rule records are keyed by entity ids and product slugs. The **rule
key** `${destinationId}:${productId}` is derived (pure export `ruleKey(destinationId, productId)`);
it appears in events and defines "rule-key order": destinations in `sortedKeys(rules)`, then
products in `sortedKeys`. A rule's owner is the owner of its destination, looked up when needed.
A shipment is "waiting" when `arrivesTick <= tick` and it still exists (derived).

## 4. Commands (phase `apply`, `ctx.commands` order)

Common leading rejections wherever a holder or record is named: `unknown_*`, then `not_owner`
(owner !== issuer). `not_owner` applies to the **destination** (`destinationId`, `toId`), to the
listed or contracted holder, to a named warehouse and to `companyId`. A **source** holder
(`fromId`, a `holder` source) is never checked with `not_owner`: it may belong to another company of
the group and is checked with `source_not_in_group` instead. Params in braces are the
`command.rejected` `params` (ADR-018).

| Type                           | Payload                                                                                                                                         | Further rejections (in order)                                                                                                                                                                                                                                                      | Effect / event                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `warehouse.build`              | `{ companyId, warehouseTypeId, cityId }`                                                                                                        | `not_owner` (`companyId` !== issuer), `unknown_warehouse_type`, `unknown_city`, `insufficient_cash {cost, cash}`                                                                                                                                                                   | `capex(inflate(buildCost))`; `under_construction`; `warehouse.ordered`                                                                                       |
| `warehouse.close`              | `{ warehouseId }`                                                                                                                               | none                                                                                                                                                                                                                                                                               | section 7; `warehouse.closed { warehouseId, proceeds, loss, cancelled }`                                                                                     |
| `logistics.set_supply_rule`    | `{ destinationId, productId, sources, reorderPoint, targetStock, modeId, enabled }`                                                             | `unknown_product`, `invalid_rule` (`reorderPoint > targetStock`, no sources, too many), `destination_rejects {code}` (store without a shelf line, product not an input of the facility's recipe), `unknown_source`, `source_not_in_group`, `source_is_destination`, `unknown_mode` | create or replace the rule (`auto: false`); `supply.rule_set`                                                                                                |
| `logistics.remove_supply_rule` | `{ destinationId, productId }`                                                                                                                  | `unknown_rule`                                                                                                                                                                                                                                                                     | delete; `supply.rule_removed`                                                                                                                                |
| `logistics.transfer`           | `{ fromId, toId, productId, quantity, modeId }`                                                                                                 | in full: `unknown_holder` (either id), `not_owner` (`toId`), `unknown_product`, `invalid_quantity`, `source_not_in_group`, `source_is_destination`, `unknown_mode`                                                                                                                 | append a `TransferOrder` (`ownerId` = owner of `toId`); executed today in section 6 step 4 (partial fill allowed; the result is in `supply.transfer_done`)   |
| `logistics.set_listing`        | `{ holderId, productId, askPrice, reserve }`                                                                                                    | `unknown_product`, `invalid_price` (`askPrice !== null && < 1`)                                                                                                                                                                                                                    | create or replace (month tallies kept); `listing.set`                                                                                                        |
| `logistics.remove_listing`     | `{ holderId, productId }`                                                                                                                       | `unknown_listing`                                                                                                                                                                                                                                                                  | delete; `listing.removed`                                                                                                                                    |
| `contract.propose`             | `{ companyId, counterpartyId, role: 'seller' \| 'buyer', productId, unitPrice, dailyQuantity, durationDays, penaltyPerUnit, holderId, modeId }` | `unknown_company`, `same_group`, `unknown_product`, `invalid_terms` (price < 1, quantity < 1, duration outside 30..1800, penalty < 0), `unknown_holder`, `holder_not_owner`, `holder_wrong_side` (a store offered as a source)                                                     | issue `ContractId`; `status 'proposed'`; `contract.proposed`                                                                                                 |
| `contract.accept`              | `{ contractId, holderId }`                                                                                                                      | `not_counterparty`, `not_proposed`, `unknown_holder`, `holder_not_owner`, `holder_wrong_side`                                                                                                                                                                                      | `status 'active'`, `startTick = tick`, `endTick = tick + durationDays`; `contract.accepted`                                                                  |
| `contract.reject`              | `{ contractId }`                                                                                                                                | `not_party`, `not_proposed`                                                                                                                                                                                                                                                        | delete; `contract.rejected` (the proposer may withdraw with the same command)                                                                                |
| `contract.terminate`           | `{ contractId }`                                                                                                                                | `not_party`, `not_active`, `insufficient_cash {fee, cash}`                                                                                                                                                                                                                         | fee `= mulMoney(penaltyPerUnit, dailyQuantity × min(endTick − tick, terminationFeeDays))` paid to the other party; delete; `contract.terminated { by, fee }` |

A `holder` source must belong to a company with the same group root as the destination's owner
(`AccountingApi.rootOf`). A rule may be set for a destination that is still under construction; it
orders nothing until the destination operates (`lastResult: destination_unavailable`).

**Removing a holder** (close, bankruptcy, or a facility or store closed by its own system):

- rules whose destination is the holder are deleted;
- from every other rule the `holder` source naming it is removed, and the rule is deleted only when
  no source remains (a rule `[own plant, market]` keeps buying from the market when the plant closes);
- listings on it are deleted; `proposed` contracts naming it are deleted (`contract.expired`);
  `active` ones are terminated without fee (`contract.terminated { by: null, fee: 0 }`);
- every deletion of a rule or listing emits `supply.rule_removed { key }` / `listing.removed { key }`.

`warehouse.close` and `liquidateOwner` do this at once; for holders removed by manufacturing or
retail, and for the other ways a reference can die, section 6 step 0 does it at the start of the
next `logistics` phase, which is the same tick (`apply` precedes `logistics`).

## 5. Moving goods: the four primitives

Every flow in section 6 is built from these. `P` is the product, `q` a quantity, `owner` the
destination's owner.

**need(dest, P)**: `onHand` (facility `inputs[P]`, warehouse `lots[P]`, store shelf) and `room`.
Capacity is shared by every product of the destination, so room is computed against **all** goods
on hand and **all** goods on the way:

```
free(dest)    = capacity − used − Σ over every product X of inbound[dest:X] × size(X)
room(dest, P) = dest accepts P (section 1) ? max(0, floor(free(dest) / size(P))) : 0
```

`used` is `Σ quantity × size` over the destination's lots (from `ManufacturingApi.inputRoom`,
`RetailApi.shelfRoom`, which report physical room, or the warehouse's used bulk). `free(dest)` is
computed once per destination per phase and reduced as shipments to it are created in the phase,
whatever the product (performance rule 4). `inbound` includes same-day units until step 5b lands
them. `room === 0` ends the flow with `no_room`, or with `destination_unavailable` when the
destination does not accept `P` (under construction, no shelf line, not an input). **Landing** uses
physical room (no inbound term).

Subtracting only `P`'s own inbound, as first drafted, let rules for different products reserve the
same space: the product that landed first locked the others out, they were liquidated after
`maxWaitDays` and reordered, and a factory with two inputs never started (utilisation 0.000 with
54.5% of input spend liquidated). The shared term alone removes the liquidations but not the
lock-out; the effective targets of step 5.1 remove that.

**pick(source, P, q, relation)** returns `{ quantity, cost, qualityPoints }` and makes the giver's
posting. `relation` decides the accounts:

| Relation of seller to `owner`           | Price `p` per order                                                                                        | Giver's cost entry (facility: inside `withdraw`; warehouse: logistics) | Seller's revenue entry  | Owner's entry             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------- | ------------------------- |
| same entity                             | none                                                                                                       | Dr 1220 / Cr 1210 or 1215 (cost)                                       | none                    | none                      |
| same group, other entity (intercompany) | `AccountingApi.transferPrice(sellerId, cost, marketValue)`, `marketValue = mulMoney(wholesalePrice(P), q)` | Dr 5900 / Cr 1210 or 1215 (cost)                                       | Dr 1000 / Cr 4900 (`p`) | Dr 1220 / Cr 1000 (`p`)   |
| other group (listing or contract)       | listing ask or contract `unitPrice`, times `q`                                                             | Dr 5000 / Cr 1210 or 1215 (cost)                                       | Dr 1000 / Cr 4000 (`p`) | Dr 1220 / Cr 1000 (`p`)   |
| NPC source                              | `EconomyApi.buyRaw` / `buyImport` quote                                                                    | none                                                                   | none                    | Dr 1220 / Cr 1000 (total) |

The lot value carried by the shipment is the owner's cost: giver's cost (same entity) or `p`.
Quality points travel with the units (ADR-020); NPC goods carry `importQuality × q`. The transfer
price is capped at the goods' wholesale value (never below cost), so repeated intercompany hops
cannot compound a markup beyond what the goods are worth (`m2-accounting-subsidiaries.md` section 10).

**ship(owner, originCity, dest, P, picked, mode)**: computes `lead` and freight, posts freight
Dr 1220 / Cr 1000 (capitalised), and adds the units to the open shipment with the same
`(owner, originCity, dest, mode, arrivesTick)` or creates one (`issueId('shipment')`, fixed cost
charged). `inbound[dest:P] += q`, `free(dest) −= q × size(P)`, `tally[P].pickedUp` or
`.boughtNpc += q`. NPC deliveries use `lead = region(dest).importLeadTicks`, no freight (the premium
covers it). A shipment created this tick with `arrivesTick === tick` is remembered in a local list
for step 5b.

**land(shipment, P)**: `q = min(lot.quantity, physical room of the destination for P)` (0 when the
destination does not accept `P`); issue `q` from the shipment lot (cost and quality points by the
ADR-020 split); call `receiveInput` / `receive` or add to the warehouse lot; post
Dr 1200 / 1230 / 1215, Cr 1220; `inbound[dest:P] −= q`, `tally[P].landed += q`. Units that cannot
land wait in the shipment.

**liquidate(lot, account, reason)**, used for a shipment lot whose destination **no longer exists
or changed owner**, for a remainder that has waited longer than `maxWaitDays`, and (with other
accounts and tallies) wherever inventory is liquidated in M2:

```
marketValue = mulMoney(economy.wholesalePrice(P), quantity)
proceeds    = scaleMoney(min(value, marketValue), goodsSalvageFraction)
post inventoryLiquidation(account, value, proceeds)        // Dr 1000 proceeds, Dr 6900 the rest, Cr account
```

For a shipment lot: `account = 1220`, `inbound[dest:P] −= quantity` (entry deleted at 0),
`tally[P].liquidated += quantity`, `shipment.liquidated`. A destination that exists, has the same
owner and merely does not accept `P` (line delisted, recipe changed) makes the goods **wait**; they
are liquidated only by the `maxWaitDays` rule. Nothing is ever dispatched to a destination that is
not operating (`room` is 0), so goods are not lost to a construction site.

The cap at wholesale value matters: liquidating at 30% of **carrying** value paid cash for markup
that intercompany transfers had written into the lot (20 hops at 30% turned 2.0M of goods into
71M of cash with every identity clean).

**Affordability (ADR-014).** Goods price and freight are discretionary. Before a pick, with
`total(q) = price(q) + variable(q) + (opens a shipment ? fixed : 0)`: if `total(q) > cash`, try
`q' = floor(q × cash / total(q))` and decrement while `total(q') > cash`; `q' = 0` gives `no_cash`.
Storage fees, warehouse operating cost, depreciation and contract penalties are non-discretionary.

**Delivered unit cost** of a listing for a rule, used only to order candidates:
`ask + (fixed + variable(u)) / u` with `u = min(want, stock − reserve)` at the time the option list
is built (freight per unit depends on the quantity); the NPC source: `importPrice(P)`.

## 6. Phase `logistics`, in this order

0. **Housekeeping.** On `isMonthStart`: roll every warehouse's `stats` and every listing's month
   tallies (before any sale of the new month). Then, in `sortedKeys` order of each record, drop
   dead references as in section 4 ("Removing a holder"):
   - a rule is deleted when its destination no longer exists, when the destination is a store
     without a shelf line for the product, or a facility whose current recipe does not use the
     product as an input (auto or manual; a facility with no recipe keeps no rules);
   - a `holder` source is removed when the holder no longer exists or its owner's group root
     differs from the destination owner's; a rule left without sources is deleted;
   - a listing is deleted when its holder no longer exists or is no longer owned by `ownerId`;
   - `proposed` contracts naming a missing holder are deleted (`contract.expired`); `active` ones
     are terminated (`contract.terminated { by: null, fee: 0 }`).
     Goods already in transit are not touched here (section 5, `land` and `liquidate`).
1. **Construction.** Warehouses with `tick >= completesTick` become `operating` (`warehouse.completed`).
2. **Arrivals.** Shipments in `sortedKeys` with `arrivesTick <= tick`: a shipment whose destination
   no longer exists or changed owner is liquidated; otherwise `land` each product in `sortedKeys`;
   delete the shipment when empty. Still not empty and `tick − arrivesTick > maxWaitDays`: liquidate
   the remainder.
3. **Contracts** (`sortedKeys`). `proposed` older than `proposalTtlDays`: delete, `contract.expired`.
   `active` with `tick >= endTick`: delete, `contract.completed { delivered, sellerShort, buyerShort }`.
   Otherwise, with `q0 = dailyQuantity`: `a = min(q0, available at source)`,
   `q = min(a, room, affordable)`; pick, ship; `sellerShort += q0 − a`, `buyerShort += a − q`.
   Penalties, non-discretionary: the short party pays `mulMoney(penaltyPerUnit, units short)`
   (payer Dr 6900 / Cr 1000, payee Dr 1000 / Cr 7300). `missedStreak` counts consecutive days with
   any shortfall; at `breachAfterDays` delete and emit `contract.breached { by }` (`by` = the party
   short on the last day, seller first).
4. **Transfer orders.** Drain `orders` in array order. An order whose `fromId` or `toId` no longer
   exists (closed later in the same `apply`) is dropped with
   `supply.transfer_done { shipped: 0, code: 'no_source' | 'destination_unavailable' }`. Otherwise
   `q = min(quantity, available, room, affordable)`; pick, ship;
   `supply.transfer_done { fromId, toId, productId, requested, shipped, code }`.
5. **Supply rules**, in three parts (5.1 to 5.3), followed by the same-day arrivals (5b).

   **5.1 Size and want** (rule-key order; one pass).
   - A facility with `autoInputRules` and a recipe gets an `auto` rule
     (`sources: [{ kind: 'market', maxUnitPrice: null }]`, `modeId: null`) for every input that has
     no rule.
   - `auto` rules are sized: `L = max(region.importLeadTicks, autoMaxLeadTicks)`;
     `reorderPoint = ManufacturingApi.inputNeed(facility, P, L + 1)`;
     `targetStock = ManufacturingApi.inputNeed(facility, P, L + autoCoverDays)`
     (`m2-manufacturing-retail.md` section 2.6: the most that can be consumed in that many
     consecutive days, in whole batches that fit the input store together with the other inputs).
   - **Effective targets**, per destination, over its enabled rules:
     `sumT = Σ targetStock × size(product)`; if `sumT > capacity`,
     `T' = floor(targetStock × capacity / sumT)`, else `T' = targetStock`;
     `R' = min(reorderPoint, T')`. `R'` and `T'` are used below; the stored rule is not changed.
     Targets that together exceed the shared capacity are thereby scaled down in proportion
     instead of letting the first product fill the store (a factory then runs at the fraction its
     storage allows: 0.33 / 0.66 / 0.83 / 0.99 at 1 / 2 / 2.5 / 3 days of storage in the prototype,
     nothing liquidated).
   - With `position = onHand + inbound[dest:P]`: if `position > R'` **or** `position >= T'`, the
     rule is skipped and `lastResult` is left unchanged (a full destination is not a failure).
     Otherwise `want = min(T' − position, room(dest, P))`; `want === 0` records `no_room` or
     `destination_unavailable` (section 5).
   - For every rule with `want > 0`, build its **option list**: its sources in priority order,
     where a `holder` source is one option and a `market` source expands to its candidates in
     ascending delivered unit cost (section 5; ties: lower listing key, the NPC source last):
     every listing of `P` whose owner is in another group, with `stock − reserve > 0` and
     `ask <= maxUnitPrice` (when set), and the NPC source (when `importPrice <= maxUnitPrice` or
     no limit is set). The list is cut after the NPC source, which is never short. For an `auto`
     rule a listing is a candidate only if some mode reaches the destination with lead `<= L`.
     An option with nothing available when the list is built is omitted.

   **5.2 Serve in rounds** (independent of key order). Repeat while some rule has `want > 0`
   and a remaining option; in each round every such rule **claims** its first remaining option:
   - Claims are grouped by `(holderId, productId)`; groups are processed in `sortedKeys` order of
     `${holderId}:${productId}`, NPC claims after them in rule-key order.
   - Within a group, **group-internal claims** (the option is a `holder` source) are served first,
     from `available = stock`; then **listing claims**, from
     `available = max(0, remaining stock − reserve)`. In each of the two sets: if
     `Σ want <= available`, every claimant is granted its `want`; otherwise the stock is split
     `apportionInteger(available, wants)` with the claimants taken in rule-key order rotated by
     `tick mod claimants.length`, so the rounding units rotate.
   - Each grant is executed in that order as `q = min(grant, room(dest, P), affordable)`; pick,
     ship; `want −= q`. NPC claims are served in full subject to room and cash.
   - Every claimant then drops the option it claimed, whether or not it was served in full. Stock
     that a cash-limited claimant did not take stays with the holder for tomorrow.

   The number of rounds is bounded by the longest option list. Scarce stock is thus **split pro
   rata among the day's claimants**. The first draft walked the rules from a start index
   `tick mod n`; that gave the later of two competitors the first turn on only (index gap)/n of
   the days (shares 0.967 / 0.033 with 60 rules, a buyer starved for 3,600 days with 2) and could
   resonate with periodic order days.

   **5.3 Results and tallies.** Per rule that ordered: `lastOrderTick = tick` when anything
   moved; `lastResult`: `filled`, `partial`, or the reason nothing moved (`no_source`, `no_cash`,
   `no_room`). When it changes to a failure, emit `supply.rule_failed { key, result }`; when it
   returns to `filled`/`partial`, `supply.rule_recovered { key }`. Wholesale tallies per non-raw
   product (transient sums, reported in step 7): `wanted` += units **actually bought** through
   `market` sources, from listings and from the NPC source; `traded` += the part bought from
   listings; per listing `soldToday` += units sold through it. Units requested but refused
   (`no_cash`, `no_room`, `maxUnitPrice`, nothing listed) are not counted anywhere.

   **5b. Same-day arrivals.** Every shipment created in steps 3 to 5 with `arrivesTick === tick`
   (the local list kept by `ship`, in `sortedKeys` order) is landed exactly as in step 2. This is
   what makes lead time 0 land before `market` (ADR-017): same-city restocking and NPC deliveries
   with `importLeadTicks 0` keep M1 timing. It runs after all rules, not inside `ship`, so goods
   cannot pass through two holders in one day and the result does not depend on rule order.

6. **Warehouse costs.** Per operating warehouse: `inflate(dailyOperatingCost)` plus
   `scaleMoney(inflate(storageFeePerThousandUnitDays), usedBulk / 1000)`, Dr 6500 / Cr 1000
   (accumulated per owner, one posting each); on `isMonthEnd` `straightLineCharge` depreciation;
   update `stats`.
7. **Report.** For every non-raw product with a listing or a market purchase today:
   `economy.recordWholesale(P, wanted, listed, traded)` with

   ```
   g_l      = clamp(1 − (ask_l / wholesalePrice(P) − 1) × 2, 0, 1)      // a listing far above the reference is not supply
   listed_l = max(soldToday_l, max(0, stockStart_l − reserve_l) × g_l / wholesale.coverDays)
   listed   = Σ over the listings l of P of listed_l
   ```

   where `stockStart_l` is the holder's stock of `P` when step 5.1 began (before the day's market
   picks) and `wholesale.coverDays` is the economy tunable (`m2-economy.md` section 7). A listing
   that sells out to demand counts what it sold, a listing holding normal cover counts what it
   sold, and only stock beyond `coverDays` of sales counts as surplus. This form (flows, pre-sale
   stock, purchases only) is the one measured in the full economy prototype: the median product's
   wholesale level range fell from 0.44 to 0.17. If traded products' mean level sits low when a
   few buyers order in large batches, the variant to test next is
   `listed_l = soldToday_l + max(0, stock − reserve) × g_l / 30` (measured only in single-chain
   models).

Transient indexes built once per phase (never stored): listings by product, city of each holder,
open shipment by merge key, `free(dest)`, inbound bulk per destination, claims per round.

## 7. Closing a warehouse; liquidation (M3)

`warehouse.close`: under construction: refund `scaleMoney(cost, cancelRefundFraction)`
(Dr 1000 refund, Dr 7500 rest / Cr 1500), `cancelled: true`. Operating: every lot is liquidated
with the rule of section 5 (`account = 1215`; `tally[P].disposed += quantity`, **not**
`liquidated`: these units had landed); the asset is sold at
`scaleMoney(cost − accumulatedDepreciation, salvageFraction)` with accounting's `assetDisposal`
builder; rules, listings and contracts naming it are removed as in section 4; inbound shipments are
liquidated on arrival. The record is deleted.

`LogisticsApi.liquidateOwner(ownerId): LiquidationResult` (called by finance in M3, ADR-024):
terminates the owner's contracts without fee or penalty, deletes the rules of its destinations and
removes its holders from other rules' sources, deletes its listings and queued orders, liquidates
its shipments (`tally.liquidated`) and closes its warehouses as above.

## 8. Service (`LOGISTICS_SERVICE: ServiceKey<LogisticsApi>`)

```ts
interface RouteQuote {
  modeId: TransportModeId;
  distanceKm: number;
  leadTicks: number;
  fixed: Money;
  variable: Money;
  total: Money;
}
interface LiquidationResult {
  proceeds: Money;
  loss: Money;
  units: Quantity;
}
interface LogisticsApi {
  // reads
  warehouse(id: WarehouseId): DeepReadonly<Warehouse> | null;
  warehousesOf(ownerId: CompanyId, cityId?: CityId): readonly WarehouseId[];
  rule(destinationId: HolderId, productId: ProductId): DeepReadonly<SupplyRule> | null;
  listingsFor(productId: ProductId): readonly DeepReadonly<Listing>[]; // sorted by key
  contractsOf(companyId: CompanyId): readonly DeepReadonly<SupplyContract>[];
  inbound(destinationId: HolderId, productId: ProductId): Quantity;
  inTransitValue(ownerId: CompanyId): Money;
  quoteRoute(
    fromCity: CityId,
    toCity: CityId,
    productId: ProductId,
    quantity: Quantity,
    modeId: TransportModeId | null,
  ): RouteQuote | null;
  // write (phase finance, M3)
  liquidateOwner(ownerId: CompanyId): LiquidationResult;
}
```

Pure exports: `distanceKm`, `leadTicks`, `routeQuote`, `ruleKey`, `effectiveTargets(rules, capacity, sizes)`
(step 5.1, for the UI to show what a rule will really fill to), `checkLogisticsInvariants`.

## 9. Events (transitions only)

`warehouse.ordered`, `warehouse.completed`, `warehouse.closed`; `supply.rule_set`,
`supply.rule_removed`, `supply.rule_failed`, `supply.rule_recovered`, `supply.transfer_done`;
`listing.set`, `listing.removed`; `contract.proposed`, `contract.accepted`, `contract.rejected`,
`contract.expired`, `contract.terminated`, `contract.breached`, `contract.completed`;
`shipment.liquidated { shipmentId, productId, quantity, proceeds, loss, reason }`. No event per
shipment, delivery or purchase.

## 10. Determinism notes

No RNG. `sortedKeys` everywhere; rule-key order for the passes of step 5; within a contested
claim group the claimant order is rotated by `tick mod claimants.length`, which only decides who
gets the rounding units. Transient `Map`s only as lookup tables whose iteration order is never
used. Floats appear only in `g`, the listed tally and route arithmetic; money through
`scaleMoney`/`mulMoney`; quantities and quality points are integers.

## 11. Invariants qa will check (`checkLogisticsInvariants(state: { logistics; accounting; manufacturing; retail; tick }, content)`)

1. Every warehouse and shipment lot satisfies the lot invariants (ADR-012/020).
2. Per entity: `Σ warehouse lot value === balance(1215)`; `Σ shipment lot value === balance(1220)`.
3. `inbound[dest:P] === Σ quantity of P over shipments to dest`, and no zero entries.
4. Per product: `pickedUp + boughtNpc === landed + liquidated + Σ shipment quantity` (shipments
   only; `disposed` is not part of it).
5. Warehouse `Σ quantity × bulk <= capacity`; `0 <= accumulatedDepreciation <= cost`; PP&E enters
   the combined `1500`/`1590` check.
6. Every rule's destination exists (a store destination has the shelf line, a facility
   destination's current recipe uses the product; the destination may still be under
   construction); its `holder` sources exist and share a group root with the destination's owner;
   no inner rule record is empty; every listing's holder exists and is owned
   by `ownerId`; every active contract's holders exist; `reorderPoint <= targetStock`.
7. `orders` is empty after every tick.
8. **Goods conservation (invariant 4), per product, world-wide:**

   ```
   manufacturing.tally.produced + logistics.tally.boughtNpc ===
       manufacturing.tally.consumed + manufacturing.tally.disposed
     + retail.tally.sold + retail.tally.shrunk + retail.tally.disposed
     + logistics.tally.liquidated + logistics.tally.disposed
     + Σ on hand (facility inputs and outputs, warehouses, shelves)
     + Σ in transit
   ```

   Every term on the right is added.

9. **Quality conservation:** the same identity holds for quality points wherever a movement, not a
   transformation, happened: `Σ qualityPoints issued by givers === Σ qualityPoints received`, checked
   per tick on shipments (`Σ lot.qualityPoints` in transit equals picked minus landed minus liquidated).
10. **No over-commitment:** for every operating destination,
    `used + Σ_X inbound[dest:X] × size(X) <= capacity`.

## 12. Tests the owner must ship

- Command table: every rejection code with its params, in order; a transfer from a subsidiary's
  warehouse to the issuer's store is accepted, one from another group is `source_not_in_group`.
- Route arithmetic table: same city, universal mode, authored route, mode choice ties.
- One-off transfer facility to store in another city: `1210 → 1220 → 1230` with freight capitalised;
  lead time honoured; ledger and lots reconcile every tick.
- Supply rule: reorder point and target; `inbound` prevents double ordering; a full destination
  gives `no_room`; an under-funded owner gets a reduced quantity then `no_cash`; events fire only on
  result changes; a rule with `reorderPoint === targetStock` on a destination emptied every second
  day emits one `supply.rule_failed` and one `supply.rule_recovered` at most in 100 days.
- Same-day arrivals: a same-city rule with `targetStock` = daily demand and
  `reorderPoint = targetStock − 1` (the migrated M1 policy) sells every day.
- Shared capacity: a facility with a two-input recipe and input storage for 1, 2, 2.5 and 3 days of
  consumption runs at a utilisation that rises with storage, never 0, with nothing liquidated; a
  1,000-unit shelf with a fast and a slow line whose targets sum above capacity keeps the fast
  line's fill rate above 0.95 whichever product sorts first; invariant 10 holds throughout.
- Market source: cheapest delivered listing wins; `maxUnitPrice` respected; `reserve` respected; a
  listing above import parity loses to the NPC source.
- Fair sourcing: competing buyers of one scarce source get equal long-run shares and no dry run
  longer than 2 days, in the cases 2 rules in the world, 60 rules with 2 and 3 buyers, 600 rules
  with 3 buyers, and buyers that reorder every second day.
- Auto input rules keep a factory supplied from the NPC source with no player command; with a
  rival's listing 14 days away by sea the factory still runs above 0.95 utilisation (the listing is
  not a candidate); for recipes of duration 1 to 5 the cover held is `inputNeed`, not
  `durationTicks ×` it.
- Intercompany pick posts `4900`/`5900` at the transfer price and the group's `1900 + 2900` stays 0;
  twenty hops between a parent's and a subsidiary's warehouses at the maximum markup followed by a
  close leave group cash lower than before the purchase and never raise the lot above its
  wholesale value.
- Contract life: propose, accept, 30 days of deliveries, completion; seller shortfall and buyer
  shortfall penalties; breach after `breachAfterDays`; termination fee; expiry of a proposal.
- Destination closed while goods are in transit: liquidation posts balance, the tally records it
  and `inbound` is released; a destination that stops accepting the product makes goods wait, then
  liquidate after `maxWaitDays`.
- Removing a holder: a store rule `[own plant, market]` keeps selling after the plant closes; a
  transfer order queued before a close in the same tick is dropped with `shipped: 0`.
- Warehouse: build, capacity in bulk-units, storage fee, depreciation, close (operating and under
  construction; closing with stock keeps invariants 4 and 8); a rule set on the order day
  liquidates nothing during construction.
- Wholesale tallies: a rule asking 100,000 units at `maxUnitPrice 1` changes no tally, and neither
  does a buyer without cash; a listing that sells each day exactly what is asked reports
  `wanted === listed`; pre-sale stock up to `coverDays` times the day's sales adds nothing to
  `listed`; a purchase from the NPC source raises `wanted` but not `listed` or `traded`.
- fast-check: random valid and hostile command sequences over a three-city, three-company,
  two-group fixture keep invariants 1 to 10 for 360 ticks, for cash-rich and cash-poor companies.
- Determinism and snapshot/restore mid-run with shipments in transit.
