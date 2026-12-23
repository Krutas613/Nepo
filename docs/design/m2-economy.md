# Economy design (Milestone 2)

Owner of the code: `economy` (`packages/sim/src/economy`). Supersedes `economy.md` sections 2 to 8
where they differ; the ADR-011 relaxation is kept. Companion ADRs: 015 (anchored demand, segmented
clearing), 016 (bounded stochastic processes), 022 (wholesale and NPC source), 026 (epoch prices),
018/019 (events, history). Types live in `schema/` and are requested in `docs/design/schema-m2.md`.

## 1. Scope and what changes from M1

About 20 consumer markets (one per city), about 60 products in 6 groups, income segments, rival
stores, commodity shocks, a business cycle, inflation, a moving policy rate, a wholesale reference
price per product and an NPC source of last resort. Economy still holds no goods and no money.

Breaking changes for callers:

| M1                                           | M2                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| `g(price / referencePrice)`                  | utility in `price / anchor`, per segment, with quality and brand (section 6)          |
| several clearings per day, `demandRemaining` | exactly one clearing per `(market, product)` per day; `unservedToday`                 |
| `expectedCapture(market, product, price)`    | `previewCapture(market, product, offer)` against `demandToday`                        |
| `Market.demand` authored per product         | derived from `city.population × product.demandPerThousand`; `Market.demand` overrides |
| `basePrice` = consumer anchor                | `basePrice` = factory-gate anchor; consumer anchor = `× group.retailMarkup`           |
| constant macro                               | cycle, inflation, policy rate (section 4)                                             |
| `commodity.purchased` event                  | retired (ADR-018); volumes are tallies                                                |

Phases: `init` and **`macro`** only. Everything else is service calls made by retail (`market`) and
logistics (`logistics`). The `economy` RNG sub-streams are `cycle` and `commodity/<productId>`.

## 2. Content (`data/`)

```ts
interface Segment {
  id: SegmentId;
  name: string;
  priceSensitivity: number; // (0, 3]   multiplies the product's elasticity
  priceTolerance: number; //   [0.5, 2] tau: anchor multiplier this segment considers "normal"
  qualityWeight: number; //    [0, 2]
  brandWeight: number; //      [0, 2]
}
interface ProductGroup {
  id: ProductGroupId;
  name: string;
  elasticity: number; //         [0.5, 5]  default for products of the group
  cyclicality: number; //        [-1, 3]   demand multiplier = 1 + cyclicality x (cycle - 1)
  retailMarkup: number; //       [1, 5]    consumer anchor / factory-gate base price
  qualitySensitivity: number; // [0, 1]
  brandSensitivity: number; //   [0, 1]
  segmentAffinity: Record<SegmentId, number>; // >= 0, every segment present, at least one > 0
}
interface PricingTunables {
  alpha: number;
  beta: number;
  kappa: number;
  maxCapture: number; // M1
  shareExponent: 1 | 2 | 3; // sigma
  spillover: number; //        [0, 1] share of unserved wants that tries another store
}
interface MacroTunables {
  inflationAnnual: number; // M1 field, now the base rate
  policyRate: number; //      M1 field, now the neutral rate
  demandIndex: number; //     M1
  cycle: {
    periodDays: number;
    phaseDays: number;
    amplitude: number;
    noiseRho: number;
    noiseSigma: number;
    noiseBound: number;
  };
  inflationBand: { cycleSensitivity: number; min: number; max: number };
  monetary: {
    cycleSensitivity: number;
    inflationSensitivity: number;
    targetInflation: number;
    floor: number;
    ceiling: number;
    step: number;
  };
}
interface CommoditySource {
  product: ProductId;
  referenceDailyVolume: Quantity;
  alpha: number;
  kappa: number; // M1
  shockRho: number; //         [0, 0.999]
  shockSigma: number; //       [0, 0.1]
  shockBound: number; //       [0, 0.5]
  cycleSensitivity: number; // [-1, 2]
}
interface WholesaleTunables {
  alpha: number;
  beta: number;
  kappa: number; // as pricing, for the wholesale reference
  importPremium: number; // [1.05, 3]
  importQuality: number; // int 0..100, quality per unit of NPC goods
}
```

`Product` gains `group`, `demandPerThousand` (units per 1,000 inhabitants per day; 0 unless
`consumer`), `bulk` (int 1..1000) and makes `elasticity` an optional override. `City` gains `x`, `y`,
`priceLevel`, `segmentShares`. `MarketDemand` becomes `{ product; baseDailyDemand?; priceFactor? }`.
Files: `data/economy/segments.json`, `data/product_groups.json`, `data/economy/wholesale.json`, and
the extended `pricing.json`, `macro.json`, `commodities.json`.

Validation added to `assembleContentPack` (`cross_reference` unless noted):

- `Σ city.segmentShares === 1 ± 1e-6` and every key is a segment; every group lists every segment.
- `cycle.amplitude + cycle.noiseBound ≤ 0.5`; `inflationBand.min ≤ inflationAnnual ≤ inflationBand.max`,
  `max ≤ 0.25`; `monetary.floor ≤ policyRate ≤ monetary.ceiling`, `step > 0`.
- **Stability:** for every consumer product `p` and segment `s`, with
  `K = kappa × elasticity(p) × s.priceSensitivity / s.priceTolerance`:
  `K < 1/alpha + 1/beta − 1` (error). A pack where `K > (beta − alpha)² / (4 × alpha × beta)` is
  valid but `validate-data` prints a warning (damped ringing, section 10).
- Every non-raw product has a `basePrice` and is covered by `wholesale`; every raw product has a source.
- **Seeds must matter.** M1 draws nothing from the RNG, so every seed follows one trajectory. The
  shipped pack (`data/`, checked by `validate-data`, an error) must have `cycle.noiseSigma > 0` and
  `shockSigma > 0` for every commodity, large enough that seeds diverge visibly: `noiseSigma × D0 ≥ 1`
  for at least one product market (demand differs within days) and
  `shockSigma × basePrice ≥ 5` for at least one commodity (its price differs within a month). Test
  fixtures may set both to 0 for exact arithmetic tests.

Suggested values: segments `budget {1.4, 0.85, 0.3, 0.2}`, `mainstream {1.0, 1.0, 0.6, 0.5}`,
`premium {0.6, 1.3, 1.2, 1.0}` (sensitivity, tolerance, quality, brand); pricing
`alpha 0.05, beta 0.25, kappa 0.3, maxCapture 1.5, shareExponent 2, spillover 0.5`; cycle
`periodDays 1800, amplitude 0.06, noiseRho 0.98, noiseSigma 0.002, noiseBound 0.04`; inflation base
`0.02`, band `{0.5, 0, 0.08}`; monetary `{0.5, 1.0, 0.02, 0.005, 0.15, 0.0025}` with neutral `0.04`;
commodities `shockRho 0.97, shockSigma 0.01, shockBound 0.2, cycleSensitivity 0.5`; wholesale
`alpha 0.05, beta 0.25, kappa 0.25, importPremium 1.35, importQuality 40`.

## 3. State (`EconomyState`, schema v3)

```ts
const PRICE_HISTORY_MONTHS = 24; // schema constant

interface MacroSample {
  tick: number;
  priceIndex: number;
  policyRate: number;
  cycle: number;
}
interface MacroState {
  priceIndex: number;
  policyRate: number;
  demandIndex: number;
  lastMonthApplied: number; // M1
  cycle: number; //           1e-6 grid, within [1 - A - B, 1 + A + B]
  cycleNoise: number; //      |.| <= noiseBound
  inflationAnnual: number; // rate applied at the last month start
  history: MacroSample[]; //  month-end samples, oldest first, length <= PRICE_HISTORY_MONTHS
}
interface ProductMarketState {
  level: number;
  imbalanceEma: number;
  referencePrice: Money; // M1
  anchorPrice: Money; //      today's A, >= 1
  demandToday: Quantity; //   D: baseline demand at the anchor, all segments
  wantedToday: number; //     W: units consumers wanted at the offered prices (float, >= 0)
  offeredToday: number; //    S: effective supply (float, >= 0)
  soldToday: Quantity;
  unservedToday: Quantity; // max(0, floor(W) - sold)
  clearedTick: number; //     tick of the last clearing, -1 = never
  lastDemand: Quantity;
  lastWanted: number;
  lastOffered: number;
  lastSold: Quantity;
  soldMonth: Quantity;
  soldLastMonth: Quantity;
  revenueMonth: Money;
  revenueLastMonth: Money;
  history: Money[]; //        month-end referencePrice, oldest first, length <= PRICE_HISTORY_MONTHS
}
interface MarketState {
  id: MarketId;
  city: CityId;
  region: RegionId;
  products: Record<ProductId, ProductMarketState>;
}
interface CommodityState {
  level: number;
  volumeEma: number;
  unitPrice: Money;
  purchasedToday: Quantity;
  lastPurchased: Quantity; // M1
  shock: number; //   |.| <= shockBound
  history: Money[];
}
interface WholesaleState {
  level: number;
  imbalanceEma: number;
  referencePrice: Money;
  wantedToday: Quantity;
  listedToday: number;
  tradedToday: Quantity;
  lastWanted: Quantity;
  lastListed: number;
  lastTraded: Quantity;
  history: Money[];
}
interface EconomyState {
  macro: MacroState;
  markets: Record<MarketId, MarketState>;
  commodities: Record<ProductId, CommodityState>; // raw products
  wholesale: Record<ProductId, WholesaleState>; //   every non-raw product
}
```

`init`: as M1, plus `cycle = round6(1 + amplitude × wave(phase(0)))`, `cycleNoise 0`,
`inflationAnnual = macro.inflationAnnual`, empty histories, `clearedTick −1`, `shock 0`, one
`WholesaleState` per non-raw product at `level 1`. A `(market, product)` entry exists for every
`consumer` product whose baseline `D0 > 0` (section 6.1). No RNG draw happens in `init`.

**Lazy entries.** `restore` never calls `init`, and a migrated v2 state has no wholesale entries, so
the `macro` phase begins by creating, in `sortedKeys` order and with exactly the `init` values, any
`WholesaleState`, `CommodityState` or `ProductMarketState` that content implies and state lacks. On
a world created by `init` this pass finds nothing.

## 4. Macro layer (phase `macro`, first; ticks >= 1)

Helpers (pure, exported): `irwinHall4(rng) = (u1 + u2 + u3 + u4 − 2) × 1.7320508075688772`;
`round6(x) = Math.round(x × 1e6) / 1e6` (never `−0`); `clamp`.

```
// 4.1 cycle, every tick
phase = ((tick + cycle.phaseDays) mod cycle.periodDays) / cycle.periodDays
h     = phase < 0.5 ? phase : phase − 0.5
wave  = (phase < 0.5 ? 1 : −1) × 16 × h × (0.5 − h)                    // in [−1, 1]
cycleNoise ← clamp(noiseRho × cycleNoise + noiseSigma × irwinHall4(rngFor('cycle')), −noiseBound, noiseBound)
cycle      ← round6(1 + amplitude × wave + cycleNoise)
demandIndex ← macro.demandIndex × cycle                                // aggregate, for display

// 4.2 on isMonthStart (tick > 0), in this order
push MacroSample { tick − 1, priceIndex, policyRate, cycle(before 4.1) }; push each price history; trim to 24
soldLastMonth ← soldMonth; revenueLastMonth ← revenueMonth; soldMonth ← 0; revenueMonth ← 0   (every product market)
inflationAnnual ← clamp(macro.inflationAnnual + inflationBand.cycleSensitivity × (cycle − 1), min, max)
priceIndex      ← priceIndex × (1 + inflationAnnual / 12)
raw             = macro.policyRate + monetary.cycleSensitivity × (cycle − 1)
                  + monetary.inflationSensitivity × (inflationAnnual − monetary.targetInflation)
policyRate      ← clamp(round6(Math.round(raw / step) × step), floor, ceiling)
emit macro.month_applied { tick, priceIndex, policyRate, inflationAnnual, cycle }; emit macro.rate_changed { policyRate, previous } if it changed
```

The group demand multiplier is derived, not stored:
`demandIndexOf(group) = max(0.1, macro.demandIndex × (1 + group.cyclicality × (cycle − 1)))`.

`EconomyApi.inflate(amount) = scaleMoney(amount, priceIndex)` is the only way another system turns
an authored amount into today's money (ADR-026).

## 5. Commodities (phase `macro`, second; per raw product in `sortedKeys`)

```
shock     ← clamp(shockRho × shock + shockSigma × irwinHall4(rngFor('commodity/' + productId)), −shockBound, shockBound)
y         = (V − V0) / max(V, V0, 1)                 // V = purchasedToday of yesterday, V0 = referenceDailyVolume
volumeEma ← clamp(volumeEma + pricing.beta × (y − volumeEma), −1, 1)
cs        = |cycleSensitivity| × (cycle.amplitude + cycle.noiseBound)
target    = 1 + kappa × volumeEma + shock + cycleSensitivity × (cycle − 1)
level     ← clamp(level + alpha × (target − level), 1 − kappa − shockBound − cs, 1 + kappa + shockBound + cs)
unitPrice = max(1, scaleMoney(basePrice, priceIndex × level))
lastPurchased ← purchasedToday; purchasedToday ← 0
```

Four draws per commodity per tick, always. Quantity sold by the NPC source is unlimited and the
price is fixed for the day.

## 6. Consumer markets

### 6.1 Baseline and anchor

For market `m` in city `c` and consumer product `p` of group `G`, with `o` the optional override
line in `Market.demand`:

```
D0     = o.baseDailyDemand ?? floor(c.population × p.demandPerThousand / 1000)
factor = (o.priceFactor ?? 1) × c.priceLevel
A      = max(1, scaleMoney(p.basePrice, G.retailMarkup × factor × priceIndex))     // one rounding
eps    = p.elasticity ?? G.elasticity
```

Segments, in `sortedKeys(content.economy.segments)` order: `weight_s = c.segmentShares[s] × G.segmentAffinity[s]`,
`D_s = apportion(D, weights)[s]` so `Σ D_s === D`. `apportion(total, weights)` is the
largest-remainder split of an integer (same algorithm as `allocateMoney`, ties to the lowest index),
a pure helper exported by economy.

### 6.2 Daily update (phase `macro`, fourth; per market, per product, `sortedKeys`)

```
D = demandToday, level, A: yesterday's values
if clearedTick === tick − 1:  W = wantedToday;  S = offeredToday
else:                          W = potential(level);  S = 0               // nobody offered yesterday
x            = clamp((W − S) / max(W, S, D, 1), −1, 1)
imbalanceEma ← clamp(imbalanceEma + beta × (x − imbalanceEma), −1, 1)
level        ← clamp(level + alpha × (1 + kappa × imbalanceEma − level), 1 − kappa, 1 + kappa)
A            ← anchor of 6.1 with today's priceIndex
referencePrice ← max(1, scaleMoney(A, level))
lastDemand/lastWanted/lastOffered/lastSold ← today's tallies
demandToday ← floor(D0 × demandIndexOf(G));  wantedToday ← 0; offeredToday ← 0; soldToday ← 0; unservedToday ← 0
```

`potential(level) = Σ_s D_s × clamp(1 − eps_s × (level / tau_s − 1), 0, maxCapture)` is what a
neutral seller (reference quality, no brand) pricing at the reference would be asked for;
`eps_s = eps × s.priceSensitivity`, `tau_s = s.priceTolerance`. Using `D` in the denominator makes
the unserved case continuous in `level` (no chatter where `potential` reaches 0).

### 6.3 Clearing (`clearConsumerMarket`, called by retail once per `(market, product)` per tick)

Inputs: `offers[]` in the caller's order (retail builds it from `sortedKeys(stores)`), each
`{ price ≥ 1, quantity ≥ 1, quality ∈ [0, 100], brand ∈ [0, 1], reach > 0 }`. A second call for the
same pair in one tick is `InvariantError('economy.already_cleared')`; an empty `offers` is
`InvariantError('economy.no_offers')` (the caller skips the call).

```
for each segment s (sorted), each offer i (array order):
  u_is = 1 − eps_s × (price_i / (A × tau_s) − 1)
           + G.qualitySensitivity × s.qualityWeight × (quality_i − 50) / 50
           + G.brandSensitivity   × s.brandWeight   × brand_i
  g_is = clamp(u_is, 0, maxCapture)
  w_is = reach_i × g_is^shareExponent                    // integer power by repeated multiplication
W_s = Σ_i w_is;   want_is = W_s > 0 ? D_s × g_is × w_is / W_s : 0
want_i = Σ_s want_is                                      // float; segments in sorted order
sold_i = min(quantity_i, floor(want_i))
// one spill pass
U     = Σ_i (floor(want_i) − sold_i);   extra = floor(U × spillover)
room_i = quantity_i − sold_i;  e = apportion(extra, [room_i > 0 ? Σ_s w_is : 0])   // all zero weights: no spill
sold_i += min(e_i, room_i)                                // the capped remainder is lost
// tallies
gbar_i        = D > 0 ? Σ_s D_s × g_is / D : 0
wantedToday   = Σ_i want_i;      offeredToday = Σ_i quantity_i × min(1, gbar_i)
soldToday     = Σ_i sold_i;      unservedToday = max(0, floor(wantedToday) − soldToday)
soldMonth    += soldToday;       revenueMonth += Σ_i mulMoney(price_i, sold_i);   clearedTick = tick
return { sold, wanted: want, referencePrice, anchorPrice: A, demand: D, unserved: unservedToday }
```

Properties: `sold_i ≤ quantity_i`; `Σ_i want_is ≤ D_s × maxCapture`, hence
`soldToday ≤ floor(D × maxCapture)`; a sole offer wants `Σ_s D_s × g_s`; identical offers split
equally up to rounding; with `shareExponent 2` an offer at `g 0.5` beside one at `g 1` gets a fifth
of the weight, so competition on price, quality, brand and location is real.

## 7. Wholesale reference and the NPC source (ADR-022)

Per non-raw product, phase `macro`, third, from yesterday's tallies reported by logistics:

```
x            = clamp((wanted − listed) / max(wanted, listed, 1), −1, 1)     // 0 when nothing happened
imbalanceEma, level: as 6.2 with wholesale.alpha/beta/kappa
referencePrice = max(1, scaleMoney(basePrice, priceIndex × level))
last* ← today's; wantedToday ← 0; listedToday ← 0; tradedToday ← 0
```

`wholesalePrice(p)` is the commodity `unitPrice` for a raw product, else this reference.
`importPrice(p)` is `unitPrice` for a raw product, else `scaleMoney(referencePrice, importPremium)`.
The NPC source sells any quantity of any product at `importPrice`; `buyRaw` (raw) and `buyImport`
(non-raw) record the volume and return the quote; the caller (logistics) posts the money. Raw
purchases feed `purchasedToday`; import purchases are counted in the wholesale `wantedToday` only
through `recordWholesale`.

## 8. Service (`ECONOMY_SERVICE: ServiceKey<EconomyApi>`)

```ts
interface MarketOffer {
  sellerId: CompanyId;
  storeId: StoreId;
  productId: ProductId;
  price: Money;
  quantity: Quantity;
  quality: number; // 0..100, the shelf lot's average
  brand: number; //   0..1
  reach: number; //   > 0
}
interface MarketClearing {
  sold: readonly Quantity[];
  wanted: readonly number[];
  referencePrice: Money;
  anchorPrice: Money;
  demand: Quantity;
  unserved: Quantity;
}
type PreviewOffer = Pick<MarketOffer, 'price' | 'quality' | 'brand'>;
interface EconomyApi {
  // reads (handle.state())
  policyRate(): number;
  priceIndex(): number;
  cycle(): number;
  inflate(amount: Money): Money;
  marketOfCity(cityId: CityId): MarketId | null;
  referencePrice(marketId: MarketId, productId: ProductId): Money;
  anchorPrice(marketId: MarketId, productId: ProductId): Money;
  potentialDemand(marketId: MarketId, productId: ProductId): Quantity; // floor(potential(level)) today
  previewCapture(marketId: MarketId, productId: ProductId, offer: PreviewOffer): Quantity; // floor(Σ_s D_s g_s): sole seller, unlimited stock
  wholesalePrice(productId: ProductId): Money;
  importPrice(productId: ProductId): Money;
  quoteRaw(productId: ProductId, quantity: Quantity): RawQuote; // M1
  // writes (handle.slice())
  clearConsumerMarket(
    marketId: MarketId,
    productId: ProductId,
    offers: readonly MarketOffer[],
  ): MarketClearing; // phase market, retail
  buyRaw(buyerId: CompanyId, productId: ProductId, quantity: Quantity): RawQuote; //     phase logistics
  buyImport(buyerId: CompanyId, productId: ProductId, quantity: Quantity): RawQuote; //  phase logistics; unitPrice = importPrice
  recordWholesale(productId: ProductId, wanted: Quantity, listed: number, traded: Quantity): void; // adds to today's tallies
}
```

Pure exports for the UI and AI (same code the service runs): `consumerUtility`, `clearOffers`
(section 6.3 over plain inputs), `potentialDemandFor`, `previewCaptureFor(state, content, marketId,
productId, offer)`, `anchorPriceOf`, `demandIndexOf`, `apportion`, `wave`, `irwinHall4`,
`checkEconomyInvariants`. `expectedCaptureFor` is removed.

## 9. Events (transitions only, ADR-018)

`market.opened` (init), `macro.month_applied { tick, priceIndex, policyRate, inflationAnnual, cycle }`,
`macro.rate_changed { policyRate, previous }`. Nothing daily.

## 10. Stability arguments

1. **Every stored quantity has a hard band.** `cycle ∈ [1 − A − B, 1 + A + B]`; `inflationAnnual`
   and `policyRate` are clamped to content bands; `priceIndex(t) ≤ (1 + max/12)^(months)`; each
   level is clamped; every EMA is a convex combination of bounded inputs.
2. **Fast loop (price to demand).** With sellers at the reference and fixed supply, linearising 6.2
   around balance gives `δx = −K δlevel / κ` with `K = κ × ε_s / τ_s`. The two filters then have
   characteristic polynomial `z² − (2 − α − β) z + (1 − α)(1 − β) + αβK`. Jury's conditions reduce
   to `K < 1/α + 1/β − 1` (23 at the defaults; the schema caps `K` at `0.5 × 15 / 0.5 = 15`). Poles
   are real for `K ≤ (β − α)² / 4αβ` (0.8 at the defaults); beyond that the response rings with
   modulus `sqrt((1 − α)(1 − β) + αβK)` per day, e.g. 0.855 at `K = 1.5`: amplitude halves in under
   five days. The clamp on `level` bounds the nonlinear case regardless.
3. **No windfall.** Raising the reference reduces `W`, so an undersupplied market settles where
   `1 + κ x(level) = level` with quantity demanded already reduced (ADR-015).
4. **No permanent collapse.** Demand never reaches zero while `D0 > 0` (`demandIndexOf ≥ 0.1`); the
   NPC source guarantees every input at a bounded price; an unserved market shows a rising reference,
   which is the entry signal for the player and the AI.
5. **Slow loop (capacity).** Investment reacts to prices with construction lag, the classic cobweb.
   The economy bounds its amplitude (prices cannot leave the band; quantities cannot exceed
   capacity); damping is the AI's job (pipeline awareness and cool-downs, ADR-025).
6. **Markets are coupled only through companies.** No market reads another market's state.

## 11. Determinism notes

Fixed draw counts: 4 per tick on `economy/cycle`, 4 per commodity per tick on its own stream; none
in `init` or in service calls. No `Math.pow/exp/log/sin`. Float sums run in `sortedKeys` (segments,
markets, products) or caller array order (offers). `scaleMoney` is the only rounding to money.
Content is read from the scenario each call.

## 12. Invariants qa will check (`checkEconomyInvariants(state: { economy; tick }, content): EconomyInvariantViolation[]`)

1. Macro: `|cycle − 1| ≤ A + B + 1e-6`; `|cycleNoise| ≤ B`; `inflationBand.min ≤ inflationAnnual ≤ max`;
   `floor ≤ policyRate ≤ ceiling` and `policyRate / step` within `1e-6` of an integer unless clamped;
   `0 < priceIndex ≤ (1 + max/12)^(floor(tick/30))`; `history.length ≤ 24`, ticks ascending.
2. Product market: level in band; `|imbalanceEma| ≤ 1`; `referencePrice ≥ 1`; `anchorPrice ≥ 1`;
   `soldToday ≤ floor(demandToday × maxCapture)`; `wantedToday ≤ demandToday × maxCapture + 1e-6`;
   `unservedToday === max(0, floor(wantedToday) − soldToday)`; `clearedTick < tick`;
   `soldMonth ≥ soldToday`; history length ≤ 24.
3. Commodity: level within `[1 − κ − B_c − cs, 1 + κ + B_c + cs]`; `|shock| ≤ shockBound`; `unitPrice ≥ 1`.
4. Wholesale: level in band; `referencePrice ≥ 1`; tallies non-negative.
5. **Economic sanity (invariant 7, sweep-level; thresholds are data in `packages/sim-tests`):**
   - _Bounded volatility:_ daily `|Δ referencePrice| / referencePrice ≤ 2ακ / (1 − κ) + max/12 + 2/referencePrice`
     for every product market, every tick (exact bound: level step, monthly anchor step, rounding);
     annualised standard deviation of daily
     changes of `level` ≤ 0.35 (consumer), ≤ 0.6 (commodity), per series over the run.
   - _No runaway inflation:_ invariant 1 on `priceIndex`, plus mean annual inflation within the band.
   - _No permanent collapse:_ every product market keeps `demandToday ≥ 1` whenever `D0 ≥ 10`; in
     sweeps with sellers, no product market that sold in year 2 has `soldLastMonth === 0` for 12
     consecutive months while `potentialDemand > 0` and at least one company is solvent; real
     consumer revenue (`Σ revenueLastMonth / priceIndex`) in the final year is at least half of year 2.
   - M2 has no AI: qa drives sweeps with scripted, command-only companies (a follower, an expander
     and an integrator; `packages/sim-tests`), ten seeds, ten years.
   - _Seeds diverge:_ for any two distinct seeds of the sweep on the shipped pack, `macro.cycle`
     differs at tick 1, some product market's `demandToday` differs by tick 10, some commodity
     `unitPrice` differs by tick 60, and the final state hashes differ. A sweep in which two seeds
     produce the same hash sequence fails.

## 13. Tests the owner must ship

- Macro: `wave` table at phase `0, 0.125, 0.25, 0.5, 0.75`; cycle stays in band for 7,200 ticks on
  20 seeds; policy rate on grid and in band; `priceIndex` equals the product of monthly factors;
  same seed gives the same series, a different seed a different one.
- Commodity: shock and level bounded for 7,200 ticks (property over tunables in schema ranges);
  buying `2 × V0` raises the price; adding a second commodity leaves the first one's series unchanged.
- Clearing table: sole seller at anchor sells `min(stock, D)`; two identical offers split equally;
  price, quality, brand and reach each move share in the right direction (monotonicity property);
  segment shares respected (`premium` only market ignores price more); spill is capped by room and
  by `spillover`; `Σ sold ≤ floor(D × maxCapture)`; second call the same tick throws.
- Anchored demand: a sole seller with stock `0.2 D` selling at the reference: the level converges
  below `1 + κ` and the units wanted at that level are below `D` (the M1 windfall is gone).
- Convergence, shock and recovery, unserved market: the three M1 tests, re-based on section 6.2;
  additionally, with the default tunables and `K ∈ {0.5, 1.5, 5}`, the level after a step change
  settles within `1e-3` in under 200 ticks and overshoots by less than 15% of the step.
- fast-check: random offer books and tunables within schema ranges keep every invariant of section
  12 items 1 to 4 for 720 ticks.
- Wholesale: `recordWholesale` accumulates; no activity relaxes the level to 1; `importPrice`
  equals `scaleMoney(reference, importPremium)`.
- `inflate` equals `scaleMoney(x, priceIndex)`; preview equals a real clearing of a sole offer with
  unlimited stock.
- Determinism and snapshot/restore mid-run (RNG streams restored exactly); read methods never call
  `handle.slice()`.
