# Logistics design (Milestone 2)

Owner of the code: `logistics` (`packages/sim/src/logistics`). Companion ADRs: 017 (only mover of
goods, system order, the giver posts), 022 (listings, contracts, NPC source), 020 (quality points,
shared lot helpers), 019 (coalescing, history), 018 (events), 026 (epoch prices). Types are
requested in `docs/design/schema-m2.md`.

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

| Holder    | As a source                         | As a destination          | Ledger account |
| --------- | ----------------------------------- | ------------------------- | -------------- |
| facility  | its finished-goods lots (`outputs`) | its input lots (`inputs`) | 1210 / 1200    |
| warehouse | its lots                            | its lots                  | 1215 (new)     |
| store     | never                               | its shelf lots            | 1230           |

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
  goodsSalvageFraction: number; // 0.3: liquidation value of inventory, share of carrying value
  autoInputRules: boolean; //      true
  autoCoverDays: number; //        3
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
the shorter lead, then the lower `modeId`. `Math.sqrt` is exactly specified. Validation: at least one
universal mode exists; every `Route` names existing cities and a non-universal mode.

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
  key: string; //                   `${destinationId}:${productId}`
  ownerId: CompanyId;
  destinationId: HolderId;
  productId: ProductId;
  sources: SupplySource[]; //       1..maxSourcesPerRule, priority order
  reorderPoint: Quantity;
  targetStock: Quantity; // reorderPoint <= targetStock
  modeId: TransportModeId | null;
  enabled: boolean;
  auto: boolean; //                 created by logistics for a facility input; sized every day
  lastOrderTick: number | null;
  lastResult: SupplyResult | null;
}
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
  ownerId: CompanyId;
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
  liquidated: Quantity;
} // cumulative
interface LogisticsState {
  warehouses: Record<WarehouseId, Warehouse>;
  shipments: Record<ShipmentId, Shipment>;
  rules: Record<string, SupplyRule>;
  listings: Record<string, Listing>;
  contracts: Record<ContractId, SupplyContract>;
  orders: TransferOrder[]; //             queued by `apply`, drained in `logistics` the same tick
  inbound: Record<string, Quantity>; //   `${destinationId}:${productId}` -> units in transit; entry deleted at 0
  tally: Record<ProductId, GoodsTally>;
}
```

`EMPTY_LOGISTICS_STATE`: every record empty, `orders: []`. Keys contain `:` so they are never
integer-like. A shipment is "waiting" when `arrivesTick <= tick` and it still exists (derived).

## 4. Commands (phase `apply`, `ctx.commands` order)

Common leading rejections wherever a holder or record is named: `unknown_*`, then `not_owner`
(owner !== issuer). Params in braces are the `command.rejected` `params` (ADR-018).

| Type                           | Payload                                                                                                                                         | Further rejections (in order)                                                                                                                                                                                                                                                      | Effect / event                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `warehouse.build`              | `{ companyId, warehouseTypeId, cityId }`                                                                                                        | `unknown_warehouse_type`, `unknown_city`, `insufficient_cash {cost, cash}`                                                                                                                                                                                                         | `capex(inflate(buildCost))`; `under_construction`; `warehouse.ordered`                                                                                       |
| `warehouse.close`              | `{ warehouseId }`                                                                                                                               | none                                                                                                                                                                                                                                                                               | section 7; `warehouse.closed { warehouseId, proceeds, loss, cancelled }`                                                                                     |
| `logistics.set_supply_rule`    | `{ destinationId, productId, sources, reorderPoint, targetStock, modeId, enabled }`                                                             | `unknown_product`, `invalid_rule` (`reorderPoint > targetStock`, no sources, too many), `destination_rejects {code}` (store without a shelf line, product not an input of the facility's recipe), `unknown_source`, `source_not_in_group`, `source_is_destination`, `unknown_mode` | create or replace the rule (`auto: false`); `supply.rule_set`                                                                                                |
| `logistics.remove_supply_rule` | `{ destinationId, productId }`                                                                                                                  | `unknown_rule`                                                                                                                                                                                                                                                                     | delete; `supply.rule_removed`                                                                                                                                |
| `logistics.transfer`           | `{ fromId, toId, productId, quantity, modeId }`                                                                                                 | `unknown_product`, `invalid_quantity`, `source_not_in_group`, `source_is_destination`, `unknown_mode`                                                                                                                                                                              | append a `TransferOrder`; executed today in section 6 step 4 (partial fill allowed; the result is in `supply.transfer_done`)                                 |
| `logistics.set_listing`        | `{ holderId, productId, askPrice, reserve }`                                                                                                    | `unknown_product`, `invalid_price` (`askPrice !== null && < 1`)                                                                                                                                                                                                                    | create or replace (month tallies kept); `listing.set`                                                                                                        |
| `logistics.remove_listing`     | `{ holderId, productId }`                                                                                                                       | `unknown_listing`                                                                                                                                                                                                                                                                  | delete; `listing.removed`                                                                                                                                    |
| `contract.propose`             | `{ companyId, counterpartyId, role: 'seller' \| 'buyer', productId, unitPrice, dailyQuantity, durationDays, penaltyPerUnit, holderId, modeId }` | `unknown_company`, `same_group`, `unknown_product`, `invalid_terms` (price < 1, quantity < 1, duration outside 30..1800, penalty < 0), `unknown_holder`, `holder_not_owner`, `holder_wrong_side` (a store offered as a source)                                                     | issue `ContractId`; `status 'proposed'`; `contract.proposed`                                                                                                 |
| `contract.accept`              | `{ contractId, holderId }`                                                                                                                      | `not_counterparty`, `not_proposed`, `unknown_holder`, `holder_not_owner`, `holder_wrong_side`                                                                                                                                                                                      | `status 'active'`, `startTick = tick`, `endTick = tick + durationDays`; `contract.accepted`                                                                  |
| `contract.reject`              | `{ contractId }`                                                                                                                                | `not_party`, `not_proposed`                                                                                                                                                                                                                                                        | delete; `contract.rejected` (the proposer may withdraw with the same command)                                                                                |
| `contract.terminate`           | `{ contractId }`                                                                                                                                | `not_party`, `not_active`, `insufficient_cash {fee, cash}`                                                                                                                                                                                                                         | fee `= mulMoney(penaltyPerUnit, dailyQuantity × min(endTick − tick, terminationFeeDays))` paid to the other party; delete; `contract.terminated { by, fee }` |

A `holder` source must belong to a company with the same group root as the destination's owner
(`AccountingApi.rootOf`). Removing a holder (close, bankruptcy) removes its rules, listings and
proposed contracts and terminates its active contracts without fee (`contract.terminated { by: null }`).

## 5. Moving goods: the four primitives

Every flow in section 6 is built from these. `P` is the product, `q` a quantity, `owner` the
destination's owner.

**need(dest, P)**: `onHand` (facility `inputs[P]`, warehouse `lots[P]`, store shelf) and
`room = min(capacity room of the holder for P, …) − inbound[dest:P]`, from
`ManufacturingApi.inputRoom`, `RetailApi.shelfRoom` or the warehouse's free bulk capacity
`floor((capacity − used) / P.bulk)`. `room <= 0` ends the flow with `no_room`.

**pick(source, P, q, relation)** returns `{ quantity, cost, qualityPoints }` and makes the giver's
posting. `relation` decides the accounts:

| Relation of seller to `owner`           | Price `p` per order                            | Giver's cost entry (facility: inside `withdraw`; warehouse: logistics) | Seller's revenue entry  | Owner's entry             |
| --------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- | ----------------------- | ------------------------- |
| same entity                             | none                                           | Dr 1220 / Cr 1210 or 1215 (cost)                                       | none                    | none                      |
| same group, other entity (intercompany) | `AccountingApi.transferPrice(sellerId, cost)`  | Dr 5900 / Cr 1210 or 1215 (cost)                                       | Dr 1000 / Cr 4900 (`p`) | Dr 1220 / Cr 1000 (`p`)   |
| other group (listing or contract)       | listing ask or contract `unitPrice`, times `q` | Dr 5000 / Cr 1210 or 1215 (cost)                                       | Dr 1000 / Cr 4000 (`p`) | Dr 1220 / Cr 1000 (`p`)   |
| NPC source                              | `EconomyApi.buyRaw` / `buyImport` quote        | none                                                                   | none                    | Dr 1220 / Cr 1000 (total) |

The lot value carried by the shipment is the owner's cost: giver's cost (same entity) or `p`.
Quality points travel with the units (ADR-020); NPC goods carry `importQuality × q`.

**ship(owner, originCity, dest, P, picked, mode)**: computes `lead` and freight, posts freight
Dr 1220 / Cr 1000 (capitalised), and adds the units to the open shipment with the same
`(owner, originCity, dest, mode, arrivesTick)` or creates one (`issueId('shipment')`, fixed cost
charged). `inbound[dest:P] += q`, `tally[P].pickedUp` or `.boughtNpc += q`. NPC deliveries use
`lead = region(dest).importLeadTicks`, no freight (the premium covers it).

**land(shipment, P)**: `q = min(lot.quantity, room of the destination)`; issue `q` from the
shipment lot (cost and quality points by the ADR-020 split); call `receiveInput` / `receive` or add
to the warehouse lot; post Dr 1200 / 1230 / 1215, Cr 1220; `inbound −= q`, `tally[P].landed += q`.
A destination that no longer exists, changed owner or is not operating makes the lot **liquidate**:
`proceeds = scaleMoney(value, goodsSalvageFraction)`, Dr 1000 proceeds, Dr 6900 the rest, Cr 1220;
`tally[P].liquidated += quantity`; `shipment.liquidated`.

**Affordability (ADR-014).** Goods price and freight are discretionary. Before a pick, with
`total(q) = price(q) + variable(q) + (opens a shipment ? fixed : 0)`: if `total(q) > cash`, try
`q' = floor(q × cash / total(q))` and decrement while `total(q') > cash`; `q' = 0` gives `no_cash`.
Storage fees, warehouse operating cost, depreciation and contract penalties are non-discretionary.

## 6. Phase `logistics`, in this order

1. **Construction.** Warehouses with `tick >= completesTick` become `operating` (`warehouse.completed`).
2. **Arrivals.** Shipments in `sortedKeys` with `arrivesTick <= tick`: `land` each product in
   `sortedKeys`; delete the shipment when empty. Still not empty and
   `tick − arrivesTick > maxWaitDays`: liquidate the remainder.
3. **Contracts** (`sortedKeys`). `proposed` older than `proposalTtlDays`: delete, `contract.expired`.
   `active` with `tick >= endTick`: delete, `contract.completed { delivered, sellerShort, buyerShort }`.
   Otherwise, with `q0 = dailyQuantity`: `a = min(q0, available at source)`,
   `q = min(a, room, affordable)`; pick, ship; `sellerShort += q0 − a`, `buyerShort += a − q`.
   Penalties, non-discretionary: the short party pays `mulMoney(penaltyPerUnit, units short)`
   (payer Dr 6900 / Cr 1000, payee Dr 1000 / Cr 7300). `missedStreak` counts consecutive days with
   any shortfall; at `breachAfterDays` delete and emit `contract.breached { by }` (`by` = the party
   short on the last day, seller first).
4. **Transfer orders.** Drain `orders` in array order: `q = min(quantity, available, room, affordable)`;
   pick, ship; `supply.transfer_done { fromId, toId, productId, requested, shipped, code }`.
5. **Supply rules.** Keys in `sortedKeys` order, starting at index `tick mod n` and wrapping (no
   buyer has standing priority). For each enabled rule:
   - `auto` rules are sized first: `daily = targetBatches × line.quantity` of the facility's recipe,
     `reorderPoint = daily × (lead + 1)`, `targetStock = daily × (lead + autoCoverDays)` with
     `lead = importLeadTicks` of the region; an auto rule whose product is no longer an input is deleted.
   - If `onHand + inbound > reorderPoint`: skip. Else `want = min(targetStock − onHand − inbound, room)`.
   - For each source in order while `want > 0`:
     `holder`: `q = min(want, available)` (the holder's own `reserve` does not apply inside the group).
     `market`: candidates are every listing of `P` whose owner is in another group, with
     `available = stock − reserve`, plus the NPC source; each has a delivered unit cost
     `(ask + freight per unit)` (NPC: `importPrice`); take them cheapest first (ties: lower listing
     key; the NPC source last) while `ask <= maxUnitPrice` (when set) and `want > 0`.
     Each take is pick + ship, reduced by affordability.
   - `lastResult`: `filled`, `partial`, or the reason nothing moved. When it changes to a failure,
     emit `supply.rule_failed { key, result }`; when it returns to `filled`/`partial`, `supply.rule_recovered`.
   - Wholesale tallies per product (transient sums, reported in step 7): `wanted` += units requested
     from `market` sources; `traded` += units bought from listings and the NPC source.
6. **Warehouse costs.** Per operating warehouse: `inflate(dailyOperatingCost)` plus
   `scaleMoney(inflate(storageFeePerThousandUnitDays), usedBulk / 1000)`, Dr 6500 / Cr 1000; on
   `isMonthEnd` `straightLineCharge` depreciation; update `stats`.
7. **Report.** For every non-raw product with activity or listings:
   `economy.recordWholesale(P, wanted, listed, traded)` where `listed = Σ over listings of
(stock − reserve) × min(1, g)` and `g = clamp(1 − (ask / wholesalePrice − 1) × 2, 0, 1)` (a listing
   far above the reference is not counted as supply). On `isMonthStart` roll the listings' month tallies.

Transient indexes built once per phase (never stored): listings by product, city of each holder,
open shipment by merge key. A facility with `autoInputRules` and a recipe gets an `auto` rule
(`sources: [{ kind: 'market', maxUnitPrice: null }]`) for every input that has no rule, in step 5.

## 7. Closing a warehouse; liquidation (M3)

`warehouse.close`: under construction: refund `scaleMoney(cost, cancelRefundFraction)`
(Dr 1000 refund, Dr 7500 rest / Cr 1500), `cancelled: true`. Operating: every lot is liquidated
(Dr 1000 proceeds, Dr 6900 rest / Cr 1215; `tally.liquidated`); the asset is sold at
`scaleMoney(cost − accumulatedDepreciation, salvageFraction)` with accounting's `assetDisposal`
builder; rules, listings and contracts naming it are removed as in section 4; inbound shipments are
liquidated on arrival. The record is deleted.

`LogisticsApi.liquidateOwner(ownerId): LiquidationResult` (called by finance in M3, ADR-024):
terminates the owner's contracts without fee or penalty, deletes its rules, listings and queued
orders, liquidates its shipments and closes its warehouses as above.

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

## 9. Events (transitions only)

`warehouse.ordered`, `warehouse.completed`, `warehouse.closed`; `supply.rule_set`,
`supply.rule_removed`, `supply.rule_failed`, `supply.rule_recovered`, `supply.transfer_done`;
`listing.set`, `listing.removed`; `contract.proposed`, `contract.accepted`, `contract.rejected`,
`contract.expired`, `contract.terminated`, `contract.breached`, `contract.completed`;
`shipment.liquidated { shipmentId, productId, quantity, proceeds, loss, reason }`. No event per
shipment, delivery or purchase.

## 10. Determinism notes

No RNG. `sortedKeys` everywhere, with the documented rotation in step 5. Transient `Map`s only as
lookup tables whose iteration order is never used. Floats appear only in `g`, the listed tally and
route arithmetic; money through `scaleMoney`/`mulMoney`; quantities and quality points are integers.

## 11. Invariants qa will check (`checkLogisticsInvariants(state: { logistics; accounting; manufacturing; retail; tick }, content)`)

1. Every warehouse and shipment lot satisfies the lot invariants (ADR-012/020).
2. Per entity: `Σ warehouse lot value === balance(1215)`; `Σ shipment lot value === balance(1220)`.
3. `inbound[dest:P] === Σ quantity of P over shipments to dest`, and no zero entries.
4. Per product: `pickedUp + boughtNpc === landed + liquidated + Σ shipment quantity`.
5. Warehouse `Σ quantity × bulk <= capacity`; `0 <= accumulatedDepreciation <= cost`; PP&E enters
   the combined `1500`/`1590` check.
6. Every rule's destination and `holder` sources exist and share a group root; every listing's
   holder exists and is owned by `ownerId`; every active contract's holders exist; `reorderPoint <= targetStock`.
7. `orders` is empty after every tick.
8. **Goods conservation (invariant 4), per product, world-wide:**
   `manufacturing.tally.produced + logistics.tally.boughtNpc ===
   manufacturing.tally.consumed + manufacturing.tally.disposed + retail.tally.sold + retail.tally.shrunk + retail.tally.disposed
   - logistics.tally.liquidated(of warehouse and shipment lots) + Σ on hand (facility inputs and outputs, warehouses, shelves) + Σ in transit`.
9. **Quality conservation:** the same identity holds for quality points wherever a movement, not a
   transformation, happened: `Σ qualityPoints issued by givers === Σ qualityPoints received`, checked
   per tick on shipments (`Σ lot.qualityPoints` in transit equals picked minus landed minus liquidated).

## 12. Tests the owner must ship

- Command table: every rejection code with its params, in order.
- Route arithmetic table: same city, universal mode, authored route, mode choice ties.
- One-off transfer facility to store in another city: `1210 → 1220 → 1230` with freight capitalised;
  lead time honoured; ledger and lots reconcile every tick.
- Supply rule: reorder point and target; `inbound` prevents double ordering; a full destination
  gives `no_room`; an under-funded owner gets a reduced quantity then `no_cash`; events fire only on
  result changes.
- Market source: cheapest delivered listing wins; `maxUnitPrice` respected; `reserve` respected; a
  listing above import parity loses to the NPC source; rotation gives two competing buyers of one
  scarce listing equal long-run shares.
- Intercompany pick posts `4900`/`5900` at the transfer price and the group's `1900 + 2900` stays 0.
- Contract life: propose, accept, 30 days of deliveries, completion; seller shortfall and buyer
  shortfall penalties; breach after `breachAfterDays`; termination fee; expiry of a proposal.
- Destination closed while goods are in transit: liquidation posts balance and the tally records it.
- Warehouse: build, capacity in bulk-units, storage fee, depreciation, close (operating and under
  construction).
- Auto input rules keep a factory supplied from the NPC source with no player command.
- fast-check: random valid command sequences over a three-city, two-company fixture keep invariants
  1 to 9 for 360 ticks.
- Determinism and snapshot/restore mid-run with shipments in transit.
