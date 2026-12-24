# Schema request: Milestone 2 (REQ-005, consolidated)

Requested by: architect, for economy, manufacturing, retail, logistics, accounting, finance, engine,
ui, content, qa. Type: **breaking** (`SCHEMA_VERSION` 2 -> 3). To be transcribed by `schema` into
`packages/sim/src/schema`; names are final unless schema counter-proposes in
`docs/schema-requests.md`. Conventions as REQ-002: hand-written interfaces are the truth, zod
validators `satisfies z.ZodType<T>`, `strictObject`, branded ids, `EMPTY_<SLICE>` constants,
no integer-like record keys.

Slice interfaces are specified once, in the system documents, and are part of this request:
`m2-economy.md` section 3, `m2-manufacturing-retail.md` sections 1, 2.2 and 3.2, `logistics.md`
section 3, `m2-accounting-subsidiaries.md` section 3.2. This document adds everything else.

**Amended after the M2 proving round** (before transcription started). Changes against the first
draft that schema must pick up, all reflected below and in the system documents:
`PricingTunables.coverDays`; `WholesaleTunables.coverDays`; `LogisticsTunables.autoMaxLeadTicks`
and `autoCoverDays 7`; `MacroState.cyclePhase`; `CommodityState.volumeSmooth` (replaces
`volumeEma`); `WholesaleState.wantedEma`/`listedEma` (replace `imbalanceEma`);
`LogisticsState.rules` nested by destination and product, with `key`, `ownerId`, `destinationId`
and `productId` removed from `SupplyRule`; `GoodsTally.disposed`; optional `byAccount` on
`IncomeStatement` and `BalanceSheet`; `ConsolidatedBalanceSheet.overdraft`;
`facility.recipe_set` payload; envelope and migration-table rules (sections 0 and 7); migration
step 9 for queued commands; the corrected neutral defaults.

## 0. M1 follow-up (additive, no version bump; land first)

```ts
// snapshot.ts
interface Snapshot {
  /* existing fields */
  scenarioHash?: string; // hash of canonicalJson(scenario AS STORED in the file), same function as `hash`; written always, verified when present, before the scenario is parsed
  systems?: SystemId[]; //  ids registered when the save was written, in SYSTEM_ORDER; written always, verified when present, as a set
}
// SnapshotEnvelopeSchema parses `scenario` as z.unknown(): the raw value is hashed first, then parsed with ScenarioSchema
// new SnapshotError codes: 'scenario_hash_mismatch', 'systems_mismatch', 'content_reference'

// content.ts
/** Every authored id that `state` refers to and `content` does not define, as JSON paths. Empty = sound. */
function checkContentReferences(state: WorldState, content: ContentPack): string[];
```

Both envelope fields are **required when `schemaVersion >= 3` and optional when it is lower**
(a refinement on the envelope, not a plain required field): v2 saves written before the fields
existed must keep loading. Two consequences of landing the fields before v3, both handled in
ARCHITECTURE.md section 11: the scenario hash is checked against the raw stored scenario, because
parsing a v2 scenario under v3 fills the new neutral defaults and changes its canonical form; and
`systems` is compared as a set after adding the systems each pending migration introduces
(`MIGRATIONS[2].addsSystems = ['logistics']`), because v3 adds a system and reorders `SYSTEM_ORDER`.
Engine behaviour is in ARCHITECTURE.md section 11.
`checkContentReferences` covers every authored id stored in a slice (facility `typeId`/`recipeId`,
lot and shelf product keys, store `formatId`/`marketId`/`cityId`, loan `bankId`, economy market and
product keys, and from v3 the ids added below); schema owns it because schema owns the slice types.

## 1. `ids.ts`

```ts
// authored slugs
type SegmentId, ProductGroupId, TransportModeId, WarehouseTypeId, LocationTierId, TechTrackId; // + cast helpers + *Schema
// holders
type HolderId = FacilityId | WarehouseId | StoreId;
type SourceHolderId = FacilityId | WarehouseId;
const HolderIdSchema, SourceHolderIdSchema; // unions of the entity-id schemas
const HOLDER_PRODUCT_KEY_PATTERN = /^(fa|wh|st)_[0-9]{6,}:[a-z][a-z0-9_]*$/; // listing and inbound keys, and the derived rule key in events
const PAIR_KEY_PATTERN = /^co_[0-9]{6,}:co_[0-9]{6,}$/; //                     intercompany loan keys
```

No new `EntityKind` (warehouse, contract and shipment exist).

## 2. Shared types (`inventory.ts`, new `stats.ts`)

```ts
interface InventoryLot {
  quantity: Quantity;
  value: Money;
  received: Quantity;
  issued: Quantity;
  qualityPoints: number;
} // 0 <= qualityPoints <= 100 x quantity
const PRICE_HISTORY_MONTHS = 24;
const SITE_HISTORY_MONTHS = 12;
interface SitePeriod {
  units: Quantity;
  revenue: Money;
  cost: Money;
  opex: Money;
} // all >= 0
interface SiteStats {
  month: SitePeriod;
  history: SitePeriod[];
} //                  history.length <= SITE_HISTORY_MONTHS
const EMPTY_SITE_STATS: SiteStats;
interface LiquidationResult {
  proceeds: Money;
  loss: Money;
  units: Quantity;
} //     service return type, not state
```

## 3. `content.ts`

New and changed types are exactly those in `m2-economy.md` section 2 (`Segment`, `ProductGroup`,
`PricingTunables`, `MacroTunables`, `CommoditySource`, `WholesaleTunables`),
`m2-manufacturing-retail.md` sections 2.1 and 3.1 (`FacilityType`, `Recipe`, `Region`, `TechLevel`,
`TechTrack`, `ProductionContent`, `StoreFormat`, `LocationTier`, `BrandTunables`, `RetailContent`),
`logistics.md` section 2 (`TransportMode`, `Route`, `WarehouseType`, `LogisticsTunables`,
`LogisticsContent`) and `m2-accounting-subsidiaries.md` section 3.2 (`TaxRule`, `RetentionPolicy`,
`AccountingContent`), plus:

```ts
interface Product {
  id: ProductId;
  name: string;
  category: ProductCategory;
  unit: string;
  basePrice: Money; // M1; basePrice is now the factory-gate anchor
  group: ProductGroupId;
  elasticity?: number; //         override of group.elasticity (was required)
  demandPerThousand: number; //   >= 0; consumer products only
  bulk: number; //                int 1..1000
}
interface City {
  id: CityId;
  name: string;
  region: RegionId;
  population: Quantity; // M1
  x: number;
  y: number; //        integers, km
  priceLevel: number; //          [0.5, 2]
  segmentShares: Record<SegmentId, number>;
  siteCapacity?: Record<LocationTierId, number>;
}
interface MarketDemand {
  product: ProductId;
  baseDailyDemand?: Quantity;
  priceFactor?: number;
} // overrides
interface EconomyContent {
  pricing: PricingTunables;
  macro: MacroTunables;
  commodities: Record<ProductId, CommoditySource>;
  segments: Record<SegmentId, Segment>;
  wholesale: WholesaleTunables;
}
interface ContentPack {
  products;
  recipes;
  facilityTypes;
  storeFormats;
  regions;
  cities;
  markets;
  economy;
  finance; // M1
  productGroups: Record<ProductGroupId, ProductGroup>;
  production: ProductionContent;
  retail: RetailContent;
  logistics: LogisticsContent;
  accounting: AccountingContent;
}
interface ContentFiles {
  /* M1 keys */ productGroups: unknown;
  segments: unknown;
  wholesale: unknown;
  techTracks: unknown;
  locationTiers: unknown;
  brand: unknown;
  transportModes: unknown;
  routes: unknown;
  warehouseTypes: unknown;
  logisticsTunables: unknown;
  tax: unknown;
  accountingTunables: unknown;
}
```

Files: `data/product_groups.json`, `data/economy/{segments,wholesale}.json`,
`data/production/tech_tracks.json`, `data/retail/{location_tiers,brand}.json`,
`data/logistics/{transport_modes,routes,warehouse_types,tunables}.json`,
`data/accounting/{tax,tunables}.json`. A missing file is its default (below).

**Neutral defaults: an M1 pack is a valid M2 pack.** Every v3 addition has a validator default
chosen so that a pack without it behaves as in M1. This keeps M1 fixtures, tests and v2 saves
(whose scenario travels in the envelope) loadable with no scenario migration.

| Addition                                        | Default                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `productGroups`                                 | `{ general: { elasticity 1, cyclicality 0, retailMarkup 1, qualitySensitivity 0, brandSensitivity 0, segmentAffinity { all: 1 } } }`                                                  |
| `economy.segments`                              | `{ all: { priceSensitivity 1, priceTolerance 1, qualityWeight 0, brandWeight 0 } }`                                                                                                   |
| `Product.group / demandPerThousand / bulk`      | `'general'` / `0` / `1`                                                                                                                                                               |
| `City.x, y / priceLevel / segmentShares`        | `0, 0` / `1` / `{ all: 1 }`                                                                                                                                                           |
| `Region.resources / importLeadTicks`            | `[]` / `0`                                                                                                                                                                            |
| `pricing.shareExponent / spillover / coverDays` | `1` / `1` / `1`                                                                                                                                                                       |
| `macro.cycle / inflationBand / monetary`        | amplitude, noise 0, period 1800 / `{ cycleSensitivity 0, min -0.5, max 1 }` (the full range of the M1 `inflationAnnual` validator) / sensitivities 0, floor 0, ceiling 1, step 0.0025 |
| `CommoditySource` shock fields                  | `shockRho 0, shockSigma 0, shockBound 0, cycleSensitivity 0`                                                                                                                          |
| `economy.wholesale`                             | `{ alpha 0.05, beta 0.25, kappa 0.2, coverDays 4, importPremium 1.25, importQuality 50 }`                                                                                             |
| `FacilityType` additions                        | `inputStorageCapacity 1_000_000, salvageFraction 0.5, cancelRefundFraction 0.8`                                                                                                       |
| `Recipe` additions                              | `baseQuality 50, inputQualityWeight 0, techTrack null`                                                                                                                                |
| `StoreFormat` additions                         | `trafficWeight 1, maxLines 50, groups ['general'], salvageFraction 0.5, cancelRefundFraction 0.8`                                                                                     |
| `production.techTracks`                         | `{}`                                                                                                                                                                                  |
| `retail.locationTiers / brand`                  | `{ standard: { reach 1, buildCostFactor 1, dailyRent 0 } }` / gains 0.02, decays 0.005, weights 0.4 / 0.6, saturation 6, half-saturation 1, baseTrust 0.5, value weights 0.5          |
| `logistics.modes / routes / warehouseTypes`     | `{ road: { universal true, fixedCost 0, costPerThousandUnitKm 0, speedKmPerDay 1000, minLeadTicks 0 } }` / `[]` / `{}`                                                                |
| `logistics.tunables`                            | `{ 14, 10, 30, 14, 0.3, true, 7, 4, 4 }` in the order of `logistics.md` section 2 (`autoCoverDays 7`, `autoMaxLeadTicks 4`, `maxSourcesPerRule 4`)                                    |
| `accounting`                                    | `{ tax: {}, defaultTax { rate 0, lossCarryforwardYears null }, taxPaymentDay 15, retention { 3, 360, 13, 8, 20 }, maxTransferMarkupBps 3000, maxGroupSize 16 }`                       |

Exported constants: `DEFAULT_PRODUCT_GROUP_ID = 'general'`, `DEFAULT_SEGMENT_ID = 'all'`,
`DEFAULT_LOCATION_TIER_ID = 'standard'`, `DEFAULT_TRANSPORT_MODE_ID = 'road'`. `EMPTY_CONTENT_PACK`
carries the defaults. Note the M1 price semantics: a default pack has `retailMarkup 1`, so
`basePrice` remains the consumer anchor.

Cross-reference rules added (all `cross_reference`): the validation lists in `m2-economy.md`
section 2, `m2-manufacturing-retail.md` section 2.1 and `logistics.md` section 2; every `group`,
`techTrack`, tier, mode, segment, region and product id resolves; `siteCapacity` keys are tiers;
`tax` keys are regions.

**The defaults must pass the rules.** `checkContentPack` runs inside `ContentPackSchema.superRefine`
and `ScenarioSchema` prefaults the content, so a cross-reference rule that rejects a neutral default
breaks `createWorld`, `restore` and every M1 fixture, not only `assembleContentPack`. Schema ships
the test: `EMPTY_CONTENT_PACK`, `SMOKE_SCENARIO`, every Milestone 1 fixture and the scenario inside
a v2 save parse under v3. Rules that are only meaningful for the shipped pack are **not** in
`checkContentPack`; `validate-data` applies them to `data/` as errors: `inflationBand.max ≤ 0.25`,
"seeds must matter", and the retail side of import parity
(`importPremium ≤ 0.85 × retailMarkup × priceLevel`; the default pack has `retailMarkup 1`). The
input-storage sizing rule (`m2-manufacturing-retail.md` section 2.1) is a warning.

Warnings (not errors) are reported by `validate-data` through a second
return channel: `assembleContentPack(files): Result<{ pack: ContentPack; warnings: string[] }, ContentValidationError>`
(**breaking** for `packages/tools` and the UI loader).

## 4. `company.ts`, `system.ts`, `world.ts`

```ts
type CompanyStatus = 'active' | 'dissolved';
interface Company {
  id: CompanyId;
  name: string;
  controller: CompanyController;
  parentId: CompanyId | null;
  foundedTick: number; // M1
  status: CompanyStatus;
  homeCity: CityId | null;
  scenarioIndex: number | null; // index into scenario.companies; null for companies founded later
}
const SYSTEM_ORDER = [
  'core',
  'accounting',
  'economy',
  'manufacturing',
  'retail',
  'logistics',
  'finance',
  'ai',
  'hr',
] as const; // retail now precedes logistics (ADR-017)
type TypedSliceSystemId =
  'core' | 'accounting' | 'economy' | 'manufacturing' | 'retail' | 'logistics' | 'finance';
interface WorldState {
  /* ... */ logistics: LogisticsState;
}
```

`EMPTY_LOGISTICS_STATE`, added to `EMPTY_TYPED_SLICES`; `untypedSliceShape` shrinks to `ai`, `hr`.
`EMPTY_*` constants of the changed slices gain the new empty records
(`research: {}`, `tally: {}`, `brands: {}`, `wholesale: {}`, `groups: {}`, `intercompanyLoans: {}`,
`journalPruned: 0`, `coalesce: { tick: -1, index: {} }`, macro `cycle: 1`, ...).

`accounting.ts` additionally: `JournalEntryInput.coalesce?: boolean` (carried onto `JournalEntry`);
`EntityLedger.journalOpening`; `IncomeStatement.byAccount?` and `BalanceSheet.byAccount?` become
**optional and sparse** (written on `month` reports and on each ledger's latest `year` report only,
`m2-accounting-subsidiaries.md` section 8); `ConsolidatedBalanceSheet.overdraft: Money` (a service
return type, section 10 there).

## 5. `commands.ts`

Removed: `store.set_restock_policy`. Changed: `store.build` gains `locationTierId: LocationTierId`.
Added (payloads; every one `extends CommandBase`):

```ts
'facility.close'                { facilityId: FacilityId }
'research.set_budget'           { companyId: CompanyId; trackId: TechTrackId; dailyBudget: Money }
'store.delist'                  { storeId: StoreId; productId: ProductId }
'store.close'                   { storeId: StoreId }
'brand.set_marketing'           { companyId: CompanyId; marketId: MarketId; dailyBudget: Money }
'warehouse.build'               { companyId: CompanyId; warehouseTypeId: WarehouseTypeId; cityId: CityId }
'warehouse.close'               { warehouseId: WarehouseId }
'logistics.set_supply_rule'     { destinationId: HolderId; productId: ProductId; sources: SupplySource[]; reorderPoint: Quantity; targetStock: Quantity; modeId: TransportModeId | null; enabled: boolean }
'logistics.remove_supply_rule'  { destinationId: HolderId; productId: ProductId }
'logistics.transfer'            { fromId: SourceHolderId; toId: HolderId; productId: ProductId; quantity: Quantity; modeId: TransportModeId | null }
'logistics.set_listing'         { holderId: SourceHolderId; productId: ProductId; askPrice: Money | null; reserve: Quantity }
'logistics.remove_listing'      { holderId: SourceHolderId; productId: ProductId }
'contract.propose'              { companyId: CompanyId; counterpartyId: CompanyId; role: 'seller' | 'buyer'; productId: ProductId; unitPrice: Money; dailyQuantity: Quantity; durationDays: number; penaltyPerUnit: Money; holderId: HolderId; modeId: TransportModeId | null }
'contract.accept'               { contractId: ContractId; holderId: HolderId }
'contract.reject'               { contractId: ContractId }
'contract.terminate'            { contractId: ContractId }
'company.create_subsidiary'     { companyId: CompanyId; name: string; capital: Money; homeCity: CityId }
'company.transfer_cash'         { fromId: CompanyId; toId: CompanyId; amount: Money; kind: 'equity' | 'loan' | 'loan_repayment' | 'dividend' }
'company.set_transfer_markup'   { companyId: CompanyId; markupBps: number }
```

Handlers: manufacturing (`facility.*`, `research.*`), retail (`store.*`, `brand.*`), logistics
(`warehouse.*`, `logistics.*`, `contract.*`), accounting (`company.create_subsidiary`,
`company.transfer_cash`, `company.set_transfer_markup`), core (`company.rename`). Shape validation
only (non-negative money, integer quantities, `sources.length >= 1`); semantics belong to handlers.

## 6. `events.ts`

Removed (ADR-018): `ledger.posted`, `store.sold`, `store.restocked`, `store.restock_failed`,
`store.restock_policy_set`, `commodity.purchased`, `production.completed`.

Changed:

```ts
type RejectionParams = Record<string, string | number>; // money as integer minor units, ids as strings; keys are not integer-like
'command.rejected'     { commandSeq: number; commandType: CommandType; issuer: CompanyId; code: string; reason: string; params: RejectionParams }
'production.starved'   { facilityId: FacilityId; reason: StarvedReason } // edge-triggered
'macro.month_applied'  { tick: number; priceIndex: number; policyRate: number; inflationAnnual: number; cycle: number }
'store.ordered'        { /* M1 */ locationTierId: LocationTierId }
'facility.recipe_set'  { facilityId: FacilityId; recipeId: RecipeId | null; units: Quantity; proceeds: Money; loss: Money } // liquidated old inputs; zeros when none
```

`supply.*` events carry the derived rule key `${destinationId}:${productId}` (`ruleKey`); rules are
no longer stored under it.

Added:

```ts
// engine / accounting
'company.subsidiary_created'  { companyId: CompanyId; parentId: CompanyId; capital: Money }
'company.cash_transferred'    { fromId: CompanyId; toId: CompanyId; amount: Money; kind: string }
'company.transfer_markup_set' { companyId: CompanyId; markupBps: number }
'period.group_closed'         { rootId: CompanyId; kind: PeriodKind; year: number; month: number }
// economy
'macro.rate_changed'          { policyRate: number; previous: number }
// manufacturing
'facility.closed'             { facilityId: FacilityId; proceeds: Money; loss: Money; cancelled: boolean }
'production.resumed'          { facilityId: FacilityId }
'research.budget_set'         { companyId: CompanyId; trackId: TechTrackId; dailyBudget: Money }
'research.level_reached'      { companyId: CompanyId; trackId: TechTrackId; level: number }
// retail
'store.delisted'              { storeId: StoreId; productId: ProductId; units: Quantity; proceeds: Money; loss: Money }
'store.closed'                { storeId: StoreId; proceeds: Money; loss: Money; cancelled: boolean }
'brand.marketing_set'         { companyId: CompanyId; marketId: MarketId; dailyBudget: Money }
// logistics
'warehouse.ordered'           { warehouseId: WarehouseId; companyId: CompanyId; warehouseTypeId: WarehouseTypeId; cityId: CityId; completesTick: number }
'warehouse.completed'         { warehouseId: WarehouseId }
'warehouse.closed'            { warehouseId: WarehouseId; proceeds: Money; loss: Money; cancelled: boolean }
'supply.rule_set'             { key: string; ownerId: CompanyId }
'supply.rule_removed'         { key: string }
'supply.rule_failed'          { key: string; result: SupplyResult }
'supply.rule_recovered'       { key: string }
'supply.transfer_done'        { fromId: SourceHolderId; toId: HolderId; productId: ProductId; requested: Quantity; shipped: Quantity; code: SupplyResult }
'listing.set'                 { key: string; askPrice: Money | null; reserve: Quantity }
'listing.removed'             { key: string }
'contract.proposed'           { contractId: ContractId; sellerId: CompanyId; buyerId: CompanyId; proposedBy: CompanyId; productId: ProductId }
'contract.accepted'           { contractId: ContractId; startTick: number; endTick: number }
'contract.rejected'           { contractId: ContractId; by: CompanyId }
'contract.expired'            { contractId: ContractId }
'contract.terminated'         { contractId: ContractId; by: CompanyId | null; fee: Money }
'contract.breached'           { contractId: ContractId; by: CompanyId }
'contract.completed'          { contractId: ContractId; delivered: Quantity; sellerShort: Quantity; buyerShort: Quantity }
'shipment.liquidated'         { shipmentId: ShipmentId; productId: ProductId; quantity: Quantity; proceeds: Money; loss: Money; reason: string }
```

## 7. `snapshot.ts`: `SCHEMA_VERSION = 3` and the v2 -> v3 migration note (engine `MIGRATIONS[2]`)

State only; the scenario needs no migration because of the neutral defaults (it is re-parsed, which
fills them). Apply in this order; every step is defensive and non-mutating as in `MIGRATIONS[1]`.

The migration table entry becomes
`{ migrate: (state: unknown) => unknown; addsSystems: readonly SystemId[] }`, with
`MIGRATIONS[2].addsSystems = ['logistics']` (used by the `systems` check of ARCHITECTURE.md
section 11 step 4).

1. **companies:** add `status: 'active'`, `homeCity: null`, and `scenarioIndex` = position of the
   company in ascending id order (every v2 company is a scenario company).
2. **lots:** every `InventoryLot` (facility `inputs`/`outputs`, shelf `lot`) gains
   `qualityPoints = 50 × quantity`.
3. **manufacturing:** every `WipBatch` gains `unitQuality: 50`, `yieldPerMille: 0`; every facility
   `stats: EMPTY_SITE_STATS`; state gains `research: {}` and, per product `p` found in any facility
   lot, `tally[p] = { produced: Σ outputs[p].received, consumed: Σ inputs[p].issued, disposed: 0 }`.
4. **logistics** (new slice, built before retail's `restock` is dropped): `EMPTY_LOGISTICS_STATE`,
   plus one rule per shelf line whose `restock.sourceFacilityId !== null`, stored at
   `rules[storeId][productId]`:
   `{ sources: [{ kind: 'holder', holderId: sourceFacilityId }], reorderPoint: max(0, targetStock − 1), targetStock, modeId: null, enabled: true, auto: false, lastOrderTick: null, lastResult: null }`;
   and per product `tally[p] = { pickedUp: Σ facility outputs[p].issued, boughtNpc: Σ facility inputs[p].received, landed: Σ shelf lot[p].received + Σ facility inputs[p].received, liquidated: 0, disposed: 0 }`.
   (With the same-day arrivals of `logistics.md` section 6 step 5b, such a rule restocks a
   same-city store every day, as the M1 policy did.)
5. **retail:** every store loses `brand`, gains `locationTierId: 'standard'` and
   `stats: EMPTY_SITE_STATS`; every shelf line loses `restock`, gains `soldMonth: 0`,
   `soldLastMonth: 0`, `stockoutDaysMonth: 0`, `stockoutDaysLastMonth: 0`; state gains `brands: {}`
   and `tally[p] = { sold: Σ (lot.issued − shrunk), shrunk: Σ shrunk, disposed: 0 }`.
6. **economy:** `macro` gains `cycle: 1`, `cycleNoise: 0`, `cyclePhase: 0`, `inflationAnnual: 0`, `history: []`;
   every product market loses `demandRemaining`, gains `anchorPrice: referencePrice`,
   `wantedToday: soldToday`, `unservedToday: 0`, `clearedTick: -1`, `lastWanted: lastSold`,
   `soldMonth: 0`, `soldLastMonth: 0`, `revenueMonth: 0`, `revenueLastMonth: 0`, `history: []`; every
   commodity loses `volumeEma`, gains `volumeSmooth: lastPurchased` (the migration cannot read
   content; the filter reaches the true value within days), `shock: 0`, `history: []`; state gains
   `wholesale: {}` (economy creates missing wholesale and product-market entries lazily in `macro`,
   with `wantedEma: 0`, `listedEma: 0`).
7. **accounting:** per ledger: add chart rows `a1215`, `a6400`, `a6500`, `a7200`, `a7210`, `a7300`
   (balance 0, openings 0; names and types from `m2-accounting-subsidiaries.md` section 2); add
   `ownershipBps: 10000`, `investmentCost: 0`, `acquisitionEquity: 0`, `transferMarkupBps: 0`,
   `tax: { regionId: null, provisionedYtd: 0, lossLayers: [] }`, `journalOpening: {}`; keep only
   the last 13/8/20 reports per kind; make `byAccount` sparse on `month` reports and on the latest
   `year` report and delete it from every other report. State: `groups: {}`,
   `intercompanyLoans: {}`, `coalesce: { tick: -1, index: {} }`. **Journal:** remove every entry with
   `tick <= state.tick − 3`, adding its lines to its entity's `journalOpening`; set `journalPruned`
   to the number removed. (v2 entries carry no `coalesce` flag; the one-off prune treats them all as
   flows.)
8. **finance:** unchanged.
9. **pendingCommands** (validated with `CommandSchema`; a save made after issuing an order and
   before the next tick is ordinary play), keeping `seq`, `tick`, `issuer` and order:
   - `store.build`: payload gains `locationTierId: 'standard'`;
   - `store.set_restock_policy` with a source becomes `logistics.set_supply_rule`
     `{ destinationId: storeId, productId, sources: [{ kind: 'holder', holderId: sourceFacilityId }], reorderPoint: max(0, targetStock − 1), targetStock, modeId: null, enabled: true }`;
   - `store.set_restock_policy` with a null source becomes `logistics.remove_supply_rule`
     `{ destinationId: storeId, productId }`.

   The M1 command also created the shelf line; if the line is absent the converted rule is
   rejected with `destination_rejects` at the next tick, which is acceptable. No other M1 command
   changes shape.

Result: per-entity `Σ balance` unchanged; the replay identity holds; the goods identity of
`logistics.md` section 11.8 holds (M1's direct transfers satisfy `pickedUp + boughtNpc === landed`).
Regression hashes regenerate once for v3.

Follow-ups by owner: **engine**: `MIGRATIONS[2]` with `addsSystems`, `COMPANY_SERVICE`,
`issuer_inactive`, `ctx.reject(..., params?)`, `scenarioHash`/`systems` required from
`schemaVersion 3` (optional below) with the raw-scenario hash and the set comparison, `sortedKeys`
fast path, `hashStateBySlice`, `canonicalJson` without per-node path strings (`performance.md`
section 5). **accounting**: chart rows, builders, lot helpers with `splitTwo`, coalescing,
`postFlow`, tax, consolidation, retention, `init` by `scenarioIndex`. **qa**: invariants of every M2 document; hashes.
**ui**: `store.set_restock_policy` → `logistics.set_supply_rule`; `store.build` tier; rejection
`params`; removed events. **tools**: `assembleContentPack` result shape; new files.

## 8. REQ-003 (income index on `City`)

Resolved by this request: **declined in favour of `City.segmentShares` and `City.priceLevel`**,
which state the same information in the form the clearing consumes.

## 9. Content authoring brief (for `content`; game-design tunes afterwards)

Target: about 60 products in chains across 6 groups; 20 cities in 5 regions; every number relative
and plausible, units chosen so every price is at least 100 minor units.

**Groups (6)** with starting parameters `elasticity / cyclicality / retailMarkup / quality / brand`:
`food 1.2 / 0.2 / 1.8 / 0.3 / 0.3`; `apparel 1.6 / 0.8 / 2.2 / 0.5 / 0.7`; `home 1.4 / 1.2 / 1.9 / 0.6 / 0.4`;
`electronics 1.8 / 1.5 / 1.8 / 0.8 / 0.7`; `personal_care 1.3 / 0.4 / 2.0 / 0.4 / 0.6`;
`leisure 1.7 / 1.3 / 2.0 / 0.5 / 0.5`. Raw and intermediate products take the group of their main
use. No consumer product has elasticity below 1. **No `retailMarkup` may be below
`importPremium / (0.85 × lowest priceLevel)`** = `1.25 / (0.85 × 0.85)` = 1.73 with the suggested
values (`validate-data` error, `m2-economy.md` section 2): a store must be able to sell an imported
finished good at a margin in the cheapest city, or consumer markets without a local maker die.
Food and electronics were 1.5 and 1.6 in the first draft and failed this.

**Products (60):**

- Raw (12), each with a `CommoditySource`: `wheat`, `cattle`, `sugar_cane`, `cocoa`, `cotton`,
  `timber`, `rubber`, `iron_ore`, `bauxite`, `copper_ore`, `silica`, `crude_oil`.
- Intermediate (16): `flour` (wheat), `sugar` (sugar_cane), `meat` (cattle), `leather` (cattle),
  `cloth` (cotton), `lumber` (timber), `paper` (timber), `steel` (iron_ore), `aluminium` (bauxite),
  `copper_wire` (copper_ore), `glass` (silica), `plastic` (crude_oil), `chemicals` (crude_oil),
  `foam` (chemicals), `packaging` (paper, plastic), `electronic_components` (copper_wire, plastic, glass).
- Consumer (32): food: `bread`, `pasta`, `biscuits`, `chocolate`, `canned_meat`, `frozen_meals`,
  `soft_drink`; apparel: `tshirt`, `jeans`, `jacket`, `shoes`, `handbag`; home: `chair`, `table`,
  `sofa`, `mattress`, `cookware`, `glassware`; electronics: `phone`, `laptop`, `television`,
  `headphones`, `microwave`; personal care: `soap`, `shampoo`, `toothpaste`, `paper_towels`,
  `cosmetics`; leisure: `toy_car`, `bicycle`, `football`, `board_game`.

**Recipes:** at least one per non-raw product, two to four inputs, chain depth at most three from a
raw material; one `farm` or `mine` recipe (no inputs) per raw product. Margin rule (validator
warning outside it): input cost plus labour between 30% and 90% of output value at base prices;
aim for 55% to 70%. `durationTicks` 1 to 5. `baseQuality` 40 to 60; `inputQualityWeight` 0.3 to 0.7.

**Facility types (about 10):** `farm`, `ranch`, `plantation`, `mine`, `oil_well`, and factories by
family (`food_plant`, `textile_mill`, `materials_plant`, `assembly_plant`, `chemical_plant`). Build
cost 5M to 80M, payback at 70% utilisation and base prices 3 to 6 years, operating cost 0.2% to 0.4%
of build cost per day, `usefulLifeMonths` 120 to 300. **`inputStorageCapacity` is shared by all
inputs and must be sized to the recipes the type runs:** at least
`capacity × ceil(11 / durationTicks) × Σ input line.quantity` for the hungriest recipe (11 =
`autoMaxLeadTicks 4` + `autoCoverDays 7`; `validate-data` warns below it, and the plant then runs
below capacity in proportion). Store `shelfCapacity` likewise holds every line: a store whose
rules' targets sum above it gets them scaled down (`logistics.md` section 6 step 5.1).

**Tech tracks (6):** one per group, five levels each, costs 2M, 5M, 12M, 25M, 50M; per level about
+4 quality, +20 yield per mille, +30 labour discount per mille (cumulative totals authored).

**Segments (3):** `budget`, `mainstream`, `premium` with the values in `m2-economy.md` section 2.

**Regions (5) and cities (20):** four cities per region inside a 2,000 x 1,500 km box (integer
`x`, `y`), populations from 200,000 to 8,000,000 with one large city per region, `priceLevel` 0.85
to 1.25 rising with city size, `segmentShares` from `{0.5, 0.4, 0.1}` (poor) to `{0.2, 0.45, 0.35}`
(rich). Each raw product is a resource of one or two regions, and no region has more than five.
`importLeadTicks` 1 to 4. Tax rate 0.15 to 0.35 with carryforward 5 to 10 years, one region at 0.12
as the low-tax domicile.

**Demand:** `demandPerThousand` so that a 1,000,000 city wants 200 to 5,000 units a day depending on
the product (staples high, durables low); do not author `Market.demand` except to switch a product
off in a city (`baseDailyDemand: 0`; the product then has no market entry there and
`store.set_price` rejects it with `no_demand`).

**Store formats (5):** `kiosk`, `corner_store`, `supermarket`, `department_store`,
`specialty_store`: shelf capacity 300 to 20,000, `maxLines` 3 to 30, `trafficWeight` 0.5 to 4,
allowed groups by format. **Location tiers (3):** `budget 0.7 / 0.8 / low rent`,
`standard 1 / 1 / medium`, `prime 1.6 / 1.5 / high`, with `siteCapacity.prime` of 1 per 500,000
inhabitants.

**Logistics:** modes `road` (universal, 500 km a day), `rail` (authored routes between the large
cities, a third of road's variable cost, 300 km a day, `minLeadTicks 2`, higher fixed cost), `sea`
(coastal city pairs, a tenth of road's variable cost, 150 km a day, `minLeadTicks 4`). Freight for a
typical product over 500 km by road should be 3% to 8% of its base price. Warehouse types `small`,
`regional`, `hub`.

**Seeds must matter:** `cycle.noiseSigma` and every `shockSigma` strictly positive, sized per
`m2-economy.md` section 2. **Bulk:** 1 for small goods up to 50 for furniture.

Run `validate-data` and fix every error; list every warning in `data/README.md` with a reason or a fix.
