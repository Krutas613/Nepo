# Manufacturing and retail design (Milestone 2)

Owners of the code: `manufacturing` (`packages/sim/src/manufacturing`) and `retail`
(`packages/sim/src/retail`). Extends `manufacturing.md` and `retail.md`; where this document
differs it wins. Companion ADRs: 017 (logistics moves goods), 020 (quality points, shared lots),
015 (clearing inputs), 018/019 (events, history), 026 (epoch prices). Types: `docs/design/schema-m2.md`.

Amended after the M2 proving round (issues LOG-1, LOG-3, LOG-4, LOG-8, LOG-9, C6, C8, C9, C13):
liquidation value, recipe changes, `inputNeed`, input storage sizing, the `no_demand` rejection and
the marketing cash check differ from the first draft.

## 1. What changes from M1 (both systems)

- **Neither system procures or moves goods.** Manufacturing no longer calls `quoteRaw`/`buyRaw`;
  retail no longer calls `withdraw`. Logistics fills input lots and shelves and empties output lots
  (`docs/design/logistics.md`). `store.set_restock_policy` and `ShelfLine.restock` are removed.
- **Lots** use accounting's shared helpers and carry `qualityPoints` (ADR-020). Delete the local
  `lots.ts` copies.
- **Depreciation** uses accounting's `straightLineCharge`.
- **Authored money is indexed** with `EconomyApi.inflate` when charged (build cost, operating cost,
  labour, rent, tech cost, marketing constants).
- **Flow events are retired** (`production.completed`, `store.sold`, `store.restocked`);
  `production.starved` is edge-triggered. Tallies and `SiteStats` carry the numbers.
- **Postings are per owner, not per site**, wherever a phase repeats one posting kind over many
  sites (operating cost, depreciation, sales): accumulate in a local record keyed by owner and post
  once per owner in `sortedKeys` order after the loop. (Coalescing in accounting is the safety net,
  not the plan; `docs/design/performance.md`.)
- **Sites can be closed, and a construction cancelled** (sections 2.5 and 3.5); shelf lines can be
  removed. Selling a site to another company is not offered (see section 5).
- Shared schema types used below:

```ts
const SITE_HISTORY_MONTHS = 12;
interface SitePeriod {
  units: Quantity;
  revenue: Money;
  cost: Money;
  opex: Money;
}
interface SiteStats {
  month: SitePeriod;
  history: SitePeriod[];
} // closed months, oldest first, length <= 12
interface LiquidationResult {
  proceeds: Money;
  loss: Money;
  units: Quantity;
}
```

`SitePeriod` meaning per site kind: **store**: units sold, sales revenue, COGS, operating cost +
rent + depreciation + shrinkage. **facility**: units shipped out, their value at the day's
`wholesalePrice` (notional revenue), their carrying cost, operating cost + depreciation.
**warehouse**: units landed, 0, 0, fees + operating cost + depreciation. Site profit is
`revenue − cost − opex`. On `isMonthStart` each system pushes `month` to `history`, trims to 12 and
zeroes `month`, before any other work of its phase.

**Liquidating goods** (one rule for facilities, stores, delisted lines, warehouses and shipments;
`logistics.md` section 5): for a lot of `quantity` units of `P` carried at `value`,

```
marketValue = mulMoney(economy.wholesalePrice(P), quantity)
proceeds    = scaleMoney(min(value, marketValue), content.logistics.tunables.goodsSalvageFraction)
post inventoryLiquidation(account, value, proceeds)     // Dr 1000 proceeds, Dr 6900 value − proceeds / Cr account value
```

The salvage fraction applies to the lower of carrying value and wholesale value, so a lot whose
cost was raised by intercompany transfers cannot be turned into cash by closing its holder.

## 2. Manufacturing

### 2.1 Content

```ts
interface FacilityType {
  /* M1 fields */ inputStorageCapacity: Quantity;
  salvageFraction: number;
  cancelRefundFraction: number;
}
interface Recipe {
  /* M1 fields */ baseQuality: number /* int 0..100 */;
  inputQualityWeight: number /* [0, 1] */;
  techTrack: TechTrackId | null;
}
interface Region {
  id: RegionId;
  name: string;
  resources: ProductId[];
  importLeadTicks: number; /* int 0..30 */
}
interface TechLevel {
  cost: Money;
  qualityBonus: number /* int 0..50 */;
  yieldPerMille: number /* int 0..500 */;
  laborDiscountPerMille: number; /* int 0..500 */
} // bonuses are cumulative totals at this level
interface TechTrack {
  id: TechTrackId;
  name: string;
  levels: TechLevel[];
} // levels[0] is reached at level 1
interface ProductionContent {
  techTracks: Record<TechTrackId, TechTrack>;
}
```

Recipe chains need no new mechanism: a recipe's inputs may be `raw` or `intermediate`, its outputs
any category; a `farm` or `mine` runs recipes with `inputs: []` whose outputs are `raw`. Validation
(`assembleContentPack`): every non-raw product is the output of at least one recipe; every raw
output of a `farm`/`mine` recipe appears in at least one `region.resources`; the recipe graph is
acyclic; tech levels are non-decreasing in every bonus; **margin sanity** per recipe at base prices:
`0.3 × Σ out.quantity × basePrice ≤ Σ in.quantity × basePrice + laborCostPerBatch ≤ 0.9 × Σ out.quantity × basePrice`
(warning, not error: game-design may override deliberately).

**Input storage sizing** (warning from `validate-data`): `inputStorageCapacity` is shared by all
inputs of the running recipe, and an auto rule fills each input to what can be consumed in
`L + autoCoverDays` days (`logistics.md` section 6 step 5.1). For every recipe `r` of a facility
type `F`, with `L = max(max over regions of importLeadTicks, autoMaxLeadTicks)`:

```
F.inputStorageCapacity ≥ F.capacity × ceil((L + autoCoverDays) / r.durationTicks) × Σ over inputs of line.quantity
```

Below this the plant still runs, at a utilisation that falls in proportion (the effective targets
of logistics scale the rules down; a plant with storage for one day of a two-input recipe ran at
0.33), so it is a warning: the author either accepts the lower ceiling or enlarges the store.
With the defaults (`L 4`, `autoCoverDays 7`) a one-day recipe needs 11 days of input.

### 2.2 State

```ts
type StarvedReason = 'no_recipe' | 'off' | 'capacity' | 'storage_full' | 'no_inputs' | 'no_cash'; // no_cash: labour only
interface WipBatch {
  /* M1 fields */ unitQuality: number /* int 0..100 */;
  yieldPerMille: number;
}
interface Facility {
  /* M1 fields */ stats: SiteStats;
}
interface ResearchTrackState {
  level: number;
  progress: Money;
  dailyBudget: Money;
}
interface ProductionTally {
  produced: Quantity;
  consumed: Quantity;
  disposed: Quantity;
} // cumulative, per product
interface ManufacturingState {
  facilities: Record<FacilityId, Facility>;
  research: Record<CompanyId, Record<TechTrackId, ResearchTrackState>>; // keyed by group root
  tally: Record<ProductId, ProductionTally>;
}
```

Technology belongs to the **group root**: every facility of the group uses
`research[rootOf(ownerId)]`, and the root's ledger bears the cost.

### 2.3 Commands (phase `apply`)

| Type                      | Payload                               | Rejections (in order; `{params}`)                                                                                                            | Effect / event                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `facility.build`          | as M1                                 | as M1; `insufficient_cash {cost, cash}` uses `inflate(buildCost)`                                                                            | as M1, capitalised at the indexed cost                                                                                                                                                                                                                                                                                                                                                                         |
| `facility.set_recipe`     | as M1                                 | as M1, then `resource_unavailable {productId, regionId}` (a `farm`/`mine` recipe with a raw output not in the facility's `region.resources`) | as M1 (zero lots for inputs and outputs); with a non-null `recipeId`, every input lot whose product is not an input of the new recipe is liquidated (section 1 rule, account 1200, `tally.disposed += quantity`) and its record deleted; `facility.recipe_set { facilityId, recipeId, units, proceeds, loss }`. With `recipeId: null` the lots are kept (and liquidated when a later recipe does not use them) |
| `facility.set_production` | as M1                                 | as M1                                                                                                                                        | as M1                                                                                                                                                                                                                                                                                                                                                                                                          |
| `facility.close`          | `{ facilityId }`                      | `unknown_facility`, `not_owner`                                                                                                              | section 2.5; `facility.closed { facilityId, proceeds, loss, cancelled }`                                                                                                                                                                                                                                                                                                                                       |
| `research.set_budget`     | `{ companyId, trackId, dailyBudget }` | `not_owner`, `not_group_root`, `unknown_track`, `invalid_budget` (< 0), `track_complete`                                                     | set `dailyBudget` (creating the track state at level 0); `research.budget_set`                                                                                                                                                                                                                                                                                                                                 |

### 2.4 Phase `production`

On `isMonthStart`: roll `stats`. Then per facility in `sortedKeys`:

1. **Construction** as M1.
2. **Complete WIP** (FIFO, `completesTick <= tick`): for output line `j`,
   `qty_j = floor(batches × line.quantity × (1000 + batch.yieldPerMille) / 1000)`; cost split by
   `allocateMoney(value, weights)` as M1; receive with `qualityPoints = qty_j × batch.unitQuality`;
   `productionComplete(value)`; `tally[product].produced += qty_j`.
3. **Plan** as M1 (`off`, `capacity`, `storage_full`), with yield-adjusted output quantities for
   the storage test.
4. **Start from stock.** `want = min(want, floor(inputs[p].quantity / line.quantity))` over the
   inputs (`no_inputs`). Tech of the recipe's track: `T = levels[level − 1]` of the root (zero
   bonuses at level 0 or `techTrack: null`). Labour per batch
   `L = scaleMoney(inflate(laborCostPerBatch), (1000 − T.laborDiscountPerMille) / 1000)`; reduce
   `want` to what cash affords (`no_cash`, `canSpend(SPEND_CLASS.productionStart, ...)`). If
   `want > 0`: issue the inputs (summing `materials` and their quality points and units;
   `tally[input].consumed`), then
   `avgQ = inputUnits > 0 ? inputPoints / inputUnits : 50`,
   `unitQuality = clamp(Math.round(recipe.baseQuality + recipe.inputQualityWeight × (avgQ − 50)) + T.qualityBonus, 0, 100)`,
   post `productionStart(materials, labor)`, push the batch with `unitQuality` and
   `yieldPerMille = T.yieldPerMille`.
   `starvedReason` is set every day; `production.starved { facilityId, reason }` is emitted only when
   the reason becomes non-null and differs from yesterday's, `production.resumed { facilityId }` when
   it returns to null.
5. **Operating cost** `inflate(dailyOperatingCost)` and, on `isMonthEnd`, **depreciation**: accumulate
   per owner; add to `stats.month.opex`.

After the facility loop, post the per-owner operating cost and depreciation entries, then
**research**, per root company in `sortedKeys(research)`, per track in `sortedKeys`: if
`dailyBudget > 0`, `level < levels.length` and `cash >= dailyBudget`: post `researchSpend(dailyBudget)`
(Dr 6400 / Cr 1000), `progress += dailyBudget`; while `progress >= inflate(levels[level].cost)`:
subtract it, `level += 1`, emit `research.level_reached { companyId, trackId, level }`; at the last
level set `dailyBudget = 0` and `progress = 0`. No cash: skip the day silently.

Unit quality and yield are fixed when a batch starts, so a tech level reached mid-batch applies to
later batches only.

### 2.5 Closing a facility

- `under_construction`: refund `scaleMoney(cost, cancelRefundFraction)`; post Dr 1000 refund,
  Dr 7500 remainder / Cr 1500 cost; `cancelled: true`.
- `operating`: WIP is written off (`inventoryWriteOff(1205, Σ wip.value)`); every input and output
  lot is liquidated by the rule of section 1 (accounts 1200 and 1210; `tally.disposed += quantity`);
  the asset is sold
  with `assetDisposal(cost, accumulatedDepreciation, scaleMoney(cost − accumulatedDepreciation, salvageFraction))`.
- The record is deleted. Logistics' housekeeping step (`logistics.md` section 6 step 0, the same
  tick) deletes the rules that supplied it, its listings and its contracts, and removes it as a
  **source** from other rules, which survive while they have another source; goods in transit to
  it are liquidated on arrival.

A recipe change strands nothing: inputs the new recipe does not use are liquidated by the command
(section 2.3), logistics deletes the rules for them in step 0, and goods of those products still
in transit wait and are liquidated after `maxWaitDays`. Without this the old inputs filled the
shared input store for ever and the plant never ran the new recipe.

### 2.6 Service

```ts
interface Withdrawal {
  facilityId: FacilityId;
  productId: ProductId;
  quantity: Quantity;
  cost: Money;
  qualityPoints: number;
}
type ReceiveInputErrorCode =
  'unknown_facility' | 'not_operating' | 'not_an_input' | 'invalid_quantity' | 'over_capacity';
interface ManufacturingApi {
  // reads
  facility(facilityId: FacilityId): DeepReadonly<Facility> | null;
  availableOutput(facilityId: FacilityId, productId: ProductId): Quantity;
  facilitiesOf(ownerId: CompanyId, cityId?: CityId): readonly FacilityId[];
  inputQuantity(facilityId: FacilityId, productId: ProductId): Quantity;
  inputRoom(facilityId: FacilityId, productId: ProductId): Quantity; // physical room: 0 unless operating and an input of the current recipe; inputStorageCapacity − Σ input units (all products). Logistics subtracts goods in transit itself
  inputNeed(facilityId: FacilityId, productId: ProductId, days: number): Quantity; // see below; 0 without a recipe or when not an input
  techLevel(companyId: CompanyId, trackId: TechTrackId): number; // of the company's group root
  // writes
  withdraw(
    ownerId: CompanyId,
    facilityId: FacilityId,
    productId: ProductId,
    quantity: Quantity,
    destinationAccount: AccountCode,
  ): Result<Withdrawal, WithdrawError>;
  receiveInput(
    facilityId: FacilityId,
    productId: ProductId,
    quantity: Quantity,
    cost: Money,
    qualityPoints: number,
  ): Result<Quantity, { code: ReceiveInputErrorCode; message: string }>;
  liquidateOwner(ownerId: CompanyId): LiquidationResult; // M3: section 2.5 for every facility of the owner; removes its research
}
```

`withdraw` is M1's (it posts Dr `destinationAccount` / Cr 1210) and additionally returns the quality
points and adds to `stats.month` (`units`, `cost`, `revenue = mulMoney(economy.wholesalePrice(p), quantity)`).
`receiveInput` posts nothing (the giver has posted, ADR-017) and rejects in the listed order.

`inputNeed` is the one place that turns a production target into input units (it replaces
`dailyInputNeed`, which ignored `durationTicks` and held up to 22.5 days of cover for a 5-day
recipe). For the facility's recipe with input line `line` for the product:

```
needBatches(n) = min(targetBatches × n, capacity × ceil(n / max(1, durationTicks)))   // most batches that can start in n consecutive days
fit            = floor(inputStorageCapacity / Σ over the recipe's inputs of line.quantity)   // whole batches the input store can hold
inputNeed(f, p, n) = min(needBatches(n), fit) × line.quantity
```

Batches in progress occupy capacity, so a recipe of duration `d` starts at most `capacity` batches
in any `d` days; starts can be bunched, which is why the window form is used and not a daily
average. Logistics sizes auto rules with `inputNeed(L + 1)` and `inputNeed(L + autoCoverDays)`.

## 3. Retail

### 3.1 Content

```ts
interface StoreFormat {
  /* M1 fields */ trafficWeight: number /* (0, 10] */;
  maxLines: number /* int >= 1 */;
  groups: ProductGroupId[] /* >= 1 */;
  salvageFraction: number;
  cancelRefundFraction: number;
}
interface LocationTier {
  id: LocationTierId;
  name: string;
  reach: number /* (0, 5] */;
  buildCostFactor: number /* [0.5, 5] */;
  dailyRent: Money;
}
interface BrandTunables {
  awarenessGain: number;
  awarenessDecay: number;
  loyaltyGain: number;
  loyaltyDecay: number; // (0, 1) per day
  presenceWeight: number;
  marketingWeight: number; // >= 0, sum <= 1
  presenceSaturation: number; //                       reach units at which presence is complete
  marketingHalfSaturationPerThousand: Money; //         daily spend per 1,000 inhabitants giving m = 0.5
  baseTrust: number; //                                 [0, 1]
  valueQualityWeight: number;
  valuePriceWeight: number; // [0, 1]
}
interface RetailContent {
  locationTiers: Record<LocationTierId, LocationTier>;
  brand: BrandTunables;
}
```

`City.siteCapacity?: Record<LocationTierId, number>` limits stores of a tier in the city, all owners
together (absent = unlimited): prime sites are scarce. Suggested brand tunables: gains `0.02`,
decays `0.005`, weights `0.4 / 0.6`, `presenceSaturation 6`, `baseTrust 0.5`, value weights `0.5 / 0.5`.

### 3.2 State

```ts
interface ShelfLine {
  lot: InventoryLot;
  price: Money | null;
  soldToday: Quantity;
  revenueToday: Money;
  unmetToday: Quantity;
  shrunk: Quantity; // M1
  soldMonth: Quantity;
  soldLastMonth: Quantity;
  stockoutDaysMonth: number;
  stockoutDaysLastMonth: number;
}
interface Store {
  /* M1 fields minus `brand` */ locationTierId: LocationTierId;
  stats: SiteStats;
}
interface BrandState {
  awareness: number;
  loyalty: number;
  dailyMarketing: Money;
} // both in [0, 1]
interface RetailTally {
  sold: Quantity;
  shrunk: Quantity;
  disposed: Quantity;
}
interface RetailState {
  stores: Record<StoreId, Store>;
  brands: Record<CompanyId, Record<MarketId, BrandState>>; // per legal entity that owns stores
  tally: Record<ProductId, RetailTally>;
}
```

`brandStrength(company, market) = awareness × (baseTrust + (1 − baseTrust) × loyalty)`, 0 without a
record. `reach(store) = format.trafficWeight × tier.reach` (derived from content, not stored).

### 3.3 Commands (phase `apply`)

| Type                  | Payload                                                | Rejections (in order; `{params}`)                                                                                                                                                                                    | Effect / event                                                                                                                                                    |
| --------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store.build`         | `{ companyId, storeFormatId, cityId, locationTierId }` | `not_owner`, `unknown_store_format`, `unknown_city`, `no_market`, `unknown_location_tier`, `no_site_available {tier, limit}`, `insufficient_cash {cost, cash}`                                                       | cost `= inflate(scaleMoney(buildCost, tier.buildCostFactor))`; creates the brand record if absent; `store.ordered`                                                |
| `store.set_price`     | as M1                                                  | as M1 with `category_not_allowed` covering category **or** group, then `no_demand {productId, marketId}` (`!economy.hasProductMarket`), then `invalid_price`, then `too_many_lines {max}` when the line would be new | as M1 (creates the line: this is how a product is listed)                                                                                                         |
| `store.delist`        | `{ storeId, productId }`                               | `unknown_store`, `not_owner`, `no_shelf_line`                                                                                                                                                                        | liquidate any stock on the line (section 1 rule, account 1230, `tally.disposed`), delete the line; `store.delisted { storeId, productId, units, proceeds, loss }` |
| `store.close`         | `{ storeId }`                                          | `unknown_store`, `not_owner`                                                                                                                                                                                         | section 3.5; `store.closed { storeId, proceeds, loss, cancelled }`                                                                                                |
| `brand.set_marketing` | `{ companyId, marketId, dailyBudget }`                 | `not_owner`, `unknown_market`, `invalid_budget` (< 0)                                                                                                                                                                | set `dailyMarketing` (creating the brand record); `brand.marketing_set`                                                                                           |

### 3.4 Phase `market`

On `isMonthStart`: roll `stats` and the lines' month tallies. Then:

1. **Construction and reset** as M1 (all stores).
2. **Sales.** A line whose product has no market entry (`!economy.hasProductMarket`; possible only
   for lines migrated from v2, since `store.set_price` now rejects them) is skipped in this step:
   no offer, `unmetToday 0`, no economy call. Group the other lines with `lot.quantity > 0` of
   operating stores by `(marketId, productId)`, stores in `sortedKeys`. Offer: `price = line.price ?? referencePrice`, `quantity = lot.quantity`,
   `quality = lot.qualityPoints / lot.quantity`, `brand = brandStrength(owner, market)`,
   `reach = reach(store)`. One `economy.clearConsumerMarket` per group, groups in
   `sortedKeys(market)` then `sortedKeys(product)`. For each `sold_i > 0`: issue from the lot
   (COGS and quality points), update the line, `stats.month`, `tally[p].sold`; accumulate revenue and
   COGS per owner.
   **Unmet demand:** every operating line of the group's product in that market, stocked or empty,
   gets `unmetToday = clearing.unserved` if it had no unsold stock left (`sold === offered`, which
   includes `0 === 0`), else 0. A `(market, product)` where no store had stock gets no clearing; its
   lines get `unmetToday = economy.potentialDemand(market, product)`. `unmetToday > 0` increments
   `stockoutDaysMonth`.
3. **Shrinkage** as M1 (`tally[p].shrunk`).
4. **Costs.** Per operating store: `inflate(dailyOperatingCost) + inflate(tier.dailyRent)`;
   `isMonthEnd` depreciation. Accumulate per owner.
5. **Post** per owner, `sortedKeys`: one `retailSale(revenue, cogs)`, one operating-cost entry
   (6000), one write-off entry, one depreciation entry. **Then marketing**, which is discretionary
   (ADR-014) and must be tested against cash after the day's sales and costs are booked, once per
   company and not once per market: `left = cash(owner)`; for the owner's brand records in
   `sortedKeys(market)` with `dailyMarketing > 0`: if `left >= dailyMarketing`, the record's spend
   is `dailyMarketing` and `left −= dailyMarketing`, else its spend today is 0; post one
   `marketingSpend(Σ spend)` (Dr 6300 / Cr 1000) when the sum is positive. (Testing every record
   against the same unposted cash let a company with 1,000 pay 800 in each of two markets.)
6. **Brand update**, per company and market in `sortedKeys`, with `spend` = today's marketing actually
   paid, `pop` = the city's population, and the company's offers of today in that market:

```
m        = spend / (spend + inflate(marketingHalfSaturationPerThousand) × pop / 1000)          // 0 when spend = 0
presence = min(1, Σ reach of the company's operating stores in the market / presenceSaturation)
targetA  = clamp(presenceWeight × presence + marketingWeight × m, 0, 1)
awareness ← awareness + (targetA > awareness ? awarenessGain : awarenessDecay) × (targetA − awareness)
service  = lines > 0 ? 1 − stockedOutLines / lines : 0                      // the company's lines in the market
avgQ     = Σ quality_i × quantity_i / Σ quantity_i       (50 when no offers)
avgR     = Σ (price_i / anchor_i) × quantity_i / Σ quantity_i   (1 when no offers)
value    = clamp(0.5 + valueQualityWeight × (avgQ − 50) / 50 − valuePriceWeight × (avgR − 1), 0, 1)
targetL  = service × value
loyalty  ← loyalty + (targetL > loyalty ? loyaltyGain : loyaltyDecay) × (targetL − loyalty)
```

Both updates are convex combinations toward a target in `[0, 1]`: bounded, monotone toward the
target, no oscillation. A record with no stores, no budget and `awareness < 1e-4` is deleted.
Float sums run over offers in store order.

### 3.5 Closing a store

`under_construction`: refund as for facilities. `operating`: every shelf lot is liquidated by the
rule of section 1 (Dr 1000 proceeds, Dr 6900 remainder / Cr 1230; `tally.disposed`), the asset is
sold with `assetDisposal`, the record is deleted. Brand records persist and decay. Logistics
deletes the store's rules in its step 0 the same tick.

### 3.6 Service

```ts
interface RetailApi {
  // reads
  store(storeId: StoreId): DeepReadonly<Store> | null;
  storesOf(ownerId: CompanyId, cityId?: CityId): readonly StoreId[];
  shelfQuantity(storeId: StoreId, productId: ProductId): Quantity;
  shelfRoom(storeId: StoreId, productId: ProductId): Quantity; // physical room: 0 unless operating and the line exists; shelfCapacity − Σ units (all lines). Logistics subtracts goods in transit itself
  brandStrength(companyId: CompanyId, marketId: MarketId): number;
  // writes
  receive(
    storeId: StoreId,
    productId: ProductId,
    quantity: Quantity,
    cost: Money,
    qualityPoints: number,
    source: { kind: 'shipment'; id: string },
  ): Result<Quantity, ReceiveError>;
  liquidateOwner(ownerId: CompanyId): LiquidationResult; // M3: section 3.5 for every store of the owner; removes its brand records
}
```

Pure exports for the UI and AI: `reachOf(content, store)`, `brandStrengthOf(state, content, companyId, marketId)`,
`storeSummary`, `siteProfit(period: SitePeriod): Money`, `check*Invariants`.

## 4. Events (transitions only)

Manufacturing: `facility.ordered`, `facility.completed`,
`facility.recipe_set { facilityId, recipeId, units, proceeds, loss }` (the last three 0 when
nothing was liquidated),
`facility.production_set`, `facility.closed`, `production.starved { facilityId, reason }`,
`production.resumed`, `research.budget_set`, `research.level_reached`.
Retail: `store.ordered`, `store.opened`, `store.price_set`, `store.delisted`, `store.closed`,
`brand.marketing_set`.

## 5. Declined for M2 and M3

**Selling a site to another company.** It needs a bilateral offer, a valuation of a single site and
the transfer of stock, rules and contracts across owners; whole-company acquisition (M3) already
moves sites between groups, and `close` already realises salvage value. Revisit in M4.

## 6. Determinism notes

No RNG in either system. `sortedKeys` for every loop that posts, emits, sums floats or issues ids.
`Math.round` only in `unitQuality`. Quality averages and brand values are floats in `[0, 100]` and
`[0, 1]`; everything that reconciles is an integer.

## 7. Invariants qa will check

`checkManufacturingInvariants(state: { manufacturing; accounting; tick }, content)`:

1. M1 invariants 1 to 4 (lots, `1200`/`1205`/`1210`, capacity, storage, PP&E), with yield-adjusted
   pending output, plus `Σ input units <= inputStorageCapacity`.
2. Every lot: `0 <= qualityPoints <= 100 × quantity`; every WIP batch `0 <= unitQuality <= 100`.
3. Per product: `tally.produced === Σ outputs[p].received over existing facilities + units of closed facilities`
   is not checkable from state alone, so the world-wide identity of `logistics.md` section 11.8 is
   the conservation check; here only `tally` fields are non-negative integers and never decrease
   between ticks (qa keeps the previous tick's values).
4. Research: `0 <= level <= levels.length`; `progress >= 0` and `< inflate(next cost)`; only group
   roots have entries; `dailyBudget >= 0`.
5. `stats.history.length <= 12`; all `SitePeriod` fields non-negative.

`checkRetailInvariants(state: { retail; accounting; tick }, content)`:

1. M1 invariants 1 to 4 (lots, capacity, price, `1230`, PP&E) without the restock checks.
2. Lines per store `<= format.maxLines`; every line's product is allowed by category and group.
3. Every brand value in `[0, 1]`; `dailyMarketing >= 0`.
4. Per city and tier: stores `<= siteCapacity` when set.
5. `soldMonth >= soldToday`; `stockoutDaysMonth <= 30`; history bounds as above.

## 8. Tests the owners must ship

Manufacturing:

- A three-stage chain (farm, mill, bakery) fed by scripted logistics calls: outputs, costs and
  quality points flow through; ledger reconciles every tick.
- Quality table: `baseQuality`, input quality above and below 50, tech bonus, clamps at 0 and 100.
- Yield and labour discount by tech level; a level reached mid-batch does not change that batch.
- Research: budget spent only when affordable; level-up at the indexed cost; stops at the last level;
  non-root rejected.
- `resource_unavailable` for a mine in a region without the ore.
- Starvation: `no_inputs` when the input lot is short; events fire on change only.
- `receiveInput` error table; `inputRoom` honours capacity and recipe.
- `inputNeed` table: durations 1, 2 and 5; `targetBatches` below and at capacity; the `fit` cap;
  property: no schedule of starts allowed by section 2.4 consumes more than `needBatches(n)`
  batches of input in any `n` consecutive days.
- Recipe change with a full input store: the old inputs are liquidated (ledger and tally
  reconcile, event carries units, proceeds and loss) and the new recipe reaches its target
  utilisation; `recipeId: null` keeps the lots.
- Close: operating (WIP written off, lots liquidated, asset disposed, balances reconcile) and
  cancel (refund fraction); liquidation proceeds never exceed
  `goodsSalvageFraction × wholesale value`, whatever the lot's carrying value.
- fast-check: random receive/start/complete/withdraw/close sequences keep all invariants and the
  per-product identity `produced − consumed − disposed − withdrawn === on hand`.
- Determinism and snapshot/restore mid-run.

Retail:

- Two rival stores in one market: lower price, higher quality, stronger brand and better location
  each win share (four monotonicity cases against the real economy).
- Unmet demand: sold-out line, empty line with a clearing, and a product with no stock in the whole
  market (`potentialDemand`).
- Brand: awareness rises with stores and marketing and decays without; loyalty falls under
  stockouts and overpricing; values stay in `[0, 1]` (property over random tunables and inputs).
- Formats: `maxLines`, group restriction, `trafficWeight` in the offer; site capacity rejection.
- `store.set_price` for a product with no market entry in the store's market is rejected with
  `no_demand`; a migrated line of such a product is skipped by the sales step without throwing.
- Marketing: a company with cash for one of its two market budgets pays exactly one (the first in
  market order) and its cash never goes negative because of marketing.
- Delist and close: liquidation postings reconcile `1230`; cancel refund.
- One `retailSale` entry per owner per day regardless of store count.
- `SiteStats` month roll and 12-month trim; `siteProfit`.
- fast-check: random receive/sale/shrink/delist/close sequences keep invariants and
  `Σ cogs + Σ write-offs + Σ liquidated value + shelf value === Σ received cost`.
- Determinism and snapshot/restore mid-run.
