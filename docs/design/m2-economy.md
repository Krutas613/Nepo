# Economy design (Milestone 2)

Owner of the code: `economy` (`packages/sim/src/economy`). Supersedes `economy.md` sections 2 to 8
where they differ; the ADR-011 relaxation is kept. Companion ADRs: 015 (anchored demand, segmented
clearing), 016 (bounded stochastic processes), 022 (wholesale and NPC source), 026 (epoch prices),
018/019 (events, history). Types live in `schema/` and are requested in `docs/design/schema-m2.md`.

Amended after the M2 proving round (issues ECON-1 to ECON-8, LOG-3, LOG-6, C1, C6, C7): the spill
pass, the supply tallies, the wholesale filter, import parity, the cycle phase, the commodity volume
filter and the section 12.5 thresholds differ from the first draft. Values marked "suggested" were
swept on 6 seeds with all rules together; qa re-runs the 10-seed sweep and the `vanish`, `shock` and
`gouge` scenarios on the shipped pack before the exit gate (section 12.5).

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
logistics (`logistics`). The `economy` RNG sub-streams are `cycle`, `cycle_phase` (one draw, in
`init`) and `commodity/<productId>`.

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
  spillover: number; //        [0, 1] share of unserved customers who try another store
  coverDays: number; //        [1, 30] days of shelf stock that count as normal cover, not surplus (6.3)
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
  coverDays: number; //     [1, 30] days of listed stock that count as normal cover (section 7)
  importPremium: number; // [1.05, 3] NPC price of a non-raw product / indexed base price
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
- `cycle.amplitude + cycle.noiseBound ≤ 0.5`; `inflationBand.min ≤ inflationAnnual ≤ inflationBand.max`;
  `monetary.floor ≤ policyRate ≤ monetary.ceiling`, `step > 0`. (`inflationBand.max ≤ 0.25` is a
  `validate-data` error on the shipped pack only: the M1 validator allows `inflationAnnual` up to 1
  and the neutral default band is `[−0.5, 1]`, so the rule cannot live in `checkContentPack`.)
- **Neutral defaults pass.** No rule in `checkContentPack` may reject `EMPTY_CONTENT_PACK` or an M1
  pack filled with the neutral defaults of `schema-m2.md` section 3 (schema ships that test). Rules
  that only make sense for the shipped pack are `validate-data` errors.
- **Import parity.** `1 + wholesale.kappa ≤ wholesale.importPremium` (`cross_reference`: a listing at
  the reference ceiling still beats the NPC source). `validate-data` error on the shipped pack: for
  every group `G` with a consumer product and every market,
  `importPremium ≤ 0.85 × G.retailMarkup × city.priceLevel × (priceFactor ?? 1)`, so a store that
  imports a finished good keeps a gross margin of at least 15% of the anchor in the cheapest city
  (section 7).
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
`alpha 0.05, beta 0.25, kappa 0.3, maxCapture 1.5, shareExponent 2, spillover 0.5, coverDays 4`;
cycle `periodDays 1800, amplitude 0.05, noiseRho 0.98, noiseSigma 0.004, noiseBound 0.08`; inflation
base `0.02`, band `{0.5, 0, 0.08}`; monetary `{0.5, 1.0, 0.02, 0.005, 0.15, 0.0025}` with neutral
`0.04`; commodities `shockRho 0.97, shockSigma 0.01, shockBound 0.2, cycleSensitivity 0.5`; wholesale
`alpha 0.05, beta 0.25, kappa 0.2, coverDays 4, importPremium 1.25, importQuality 40`.

`pricing.coverDays` and the store restocking targets move together: with rules that reorder at 3
days and fill to 7 days of sales (`ai-competitors.md` section 4.2, the qa scripted companies),
`coverDays 4` keeps a balanced market's level at about 0.97. A longer target needs a
proportionally longer `coverDays` (roughly 0.6 × target days) and a new sweep.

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
  cyclePhase: number; //      int in [0, periodDays - 1]; drawn once in init, 0 in migrated v2 states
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
  volumeSmooth: number; // float >= 0: smoothed daily volume, initial value referenceDailyVolume (replaces volumeEma)
  unitPrice: Money;
  purchasedToday: Quantity;
  lastPurchased: Quantity; // M1
  shock: number; //   |.| <= shockBound
  history: Money[];
}
interface WholesaleState {
  level: number;
  wantedEma: number; //    float >= 0, initial 0: smoothed units bought through market sources
  listedEma: number; //    float >= 0, initial 0: smoothed effective listed supply
  referencePrice: Money;
  wantedToday: Quantity; // units bought through market sources today (listings plus NPC)
  listedToday: number; //   effective listed supply today (logistics.md section 6 step 7)
  tradedToday: Quantity; // of wantedToday, the units bought from listings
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

`init`: as M1, plus `cyclePhase = rngFor('cycle_phase').int(0, cycle.periodDays − 1)` (the one RNG
draw of `init`, always made, whatever the amplitude; with `amplitude 0` its value has no effect),
`cycle = round6(1 + amplitude × wave(phase(0)))`, `cycleNoise 0`,
`inflationAnnual = macro.inflationAnnual`, empty histories, `clearedTick −1`, `shock 0`,
`volumeSmooth = referenceDailyVolume`, one `WholesaleState` per non-raw product at `level 1` with
both EMAs 0. A `(market, product)` entry exists for every `consumer` product whose baseline
`D0 > 0` (section 6.1); **an entry is never removed once created**, and a product without an entry
cannot be put on a shelf in that market (`hasProductMarket`, section 8).

**Lazy entries.** `restore` never calls `init`, and a migrated v2 state has no wholesale entries, so
the `macro` phase begins by creating, in `sortedKeys` order and with exactly the `init` values, any
`WholesaleState`, `CommodityState` or `ProductMarketState` that content implies and state lacks. On
a world created by `init` this pass finds nothing.

## 4. Macro layer (phase `macro`, first; ticks >= 1)

Helpers (pure, exported): `irwinHall4(rng) = (u1 + u2 + u3 + u4 − 2) × 1.7320508075688772`;
`round6(x) = Math.round(x × 1e6) / 1e6` (never `−0`); `clamp`.

```
// 4.1 cycle, every tick
phase = ((tick + cycle.phaseDays + cyclePhase) mod cycle.periodDays) / cycle.periodDays   // cyclePhase: per seed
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
volumeSmooth ← volumeSmooth + pricing.beta × (V − volumeSmooth)   // V = purchasedToday of yesterday
y         = clamp((volumeSmooth − V0) / max(volumeSmooth, V0, 1), −1, 1)   // V0 = referenceDailyVolume
cs        = |cycleSensitivity| × (cycle.amplitude + cycle.noiseBound)
target    = 1 + kappa × y + shock + cycleSensitivity × (cycle − 1)
level     ← clamp(level + alpha × (target − level), 1 − kappa − shockBound − cs, 1 + kappa + shockBound + cs)
unitPrice = max(1, scaleMoney(basePrice, priceIndex × level))
lastPurchased ← purchasedToday; purchasedToday ← 0
```

The volume is smoothed **before** the ratio is taken, so a commodity bought in batches at its
reference volume (`4 × V0` every fourth day, the normal pattern of supply rules) prices like the
same volume bought daily; taking the ratio first read it as oversupply (level about 0.86).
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
`D_s = apportion(D, weights)[s]` so `Σ D_s === D`. `apportion(total, weights, start = 0)` is the
largest-remainder split of an integer over float weights (same algorithm as `allocateMoney`; all
zero weights give zeros), a pure helper exported by economy. Equal remainders go to the lowest
`(index − start) mod n`, so with `start 0` ties go to the lowest index.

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
W_s = Σ_i w_is;   share_is = W_s > 0 ? w_is / W_s : 0;   want_is = D_s × g_is × share_is
want_i = Σ_s want_is                                      // float; segments in sorted order
// first pass: whole units by largest remainder over the offers (n = offers.length)
base   = apportion(floor(Σ_i want_i), want, tick mod n)
sold_i = min(quantity_i, base_i)
// second pass, once: customers whose first store ran short re-evaluate price at stores with room
miss_i = want_i > 0 ? 1 − min(1, quantity_i / want_i) : 0
C_s    = Σ_i D_s × share_is × miss_i                      // customers of s not served
room_i = quantity_i − sold_i
R_s    = Σ over i with room_i > 0 of w_is
e_i    = room_i > 0 ? floor(spillover × Σ_s (R_s > 0 ? C_s × g_is × w_is / R_s : 0)) : 0
cap    = floor(D × maxCapture)
for i in offer order:  add = min(e_i, room_i, cap − Σ sold);  sold_i += add     // the remainder is lost
// tallies
gbar_i        = D > 0 ? Σ_s D_s × g_is / D : 0
wantedToday   = Σ_i want_i
offeredToday  = Σ_i max(min(quantity_i, want_i), quantity_i × min(1, gbar_i) / coverDays)
soldToday     = Σ_i sold_i;      unservedToday = max(0, floor(wantedToday) − soldToday)
soldMonth    += soldToday;       revenueMonth += Σ_i mulMoney(price_i, sold_i);   clearedTick = tick
return { sold, wanted: want, referencePrice, anchorPrice: A, demand: D, unserved: unservedToday }
```

Why these three rules (each replaced a first-draft rule that the prototype refuted):

- **Whole units are apportioned over the market, not floored per offer.** Flooring each `want_i`
  destroyed demand as stores were added (50 stores in a market of 40 units sold nothing). The tie
  rotation by `tick mod n` lets identical stores share the odd units over time.
- **Spilled customers re-evaluate price.** The second pass applies the same `g_is` and the same
  share weights to the unserved customers, restricted to offers with room. The first draft handed
  out unserved wants by weight alone, which made "one unit of bait at 0.3 A plus a store at 3 A" a
  dominant strategy (up to 4 times the honest profit) and paid any seller beside a sold-out rival
  for overpricing.
- **Supply is a flow, measured against cover.** `W` is one day's wants, so the shelf is counted as
  the larger of what it was asked for (capped by stock) and its stock spread over `coverDays`. A
  sold-out offer counts its stock, a normally stocked offer counts its wants (`x = 0`), and only
  stock beyond `coverDays` of own sales pushes the reference down. Counting the whole shelf made the
  reference report inventory cover: every normally stocked market sat about 22% under its anchor.

Properties: `sold_i ≤ quantity_i`; `Σ_i want_is ≤ D_s × maxCapture`, hence
`soldToday ≤ floor(D × maxCapture)` (the first pass by construction, the second by `cap`); a sole
offer wants `Σ_s D_s × g_s`; identical offers split equally up to rounding; with `shareExponent 2`
an offer at `g 0.5` beside one at `g 1` gets a fifth of the weight, so competition on price,
quality, brand and location is real. Measured with these rules (cost 0.45 A, ample stock): the
symmetric equilibrium price is 0.82 A with two sellers and about 0.74 A with ten; a sole seller's
best price is 0.90 A to 1.17 A without brand. Scarcity pricing by a seller with little stock
remains, as ADR-015 accepts.

## 7. Wholesale reference and the NPC source (ADR-022)

Per non-raw product, phase `macro`, third, from yesterday's tallies reported by logistics:

```
wantedEma ← wantedEma + beta × (wanted − wantedEma)          // wanted, listed: yesterday's tallies
listedEma ← listedEma + beta × (listed − listedEma)
x         = clamp((wantedEma − listedEma) / max(wantedEma, listedEma, 1), −1, 1)   // 0 when nothing happened
level     ← clamp(level + alpha × (1 + kappa × x − level), 1 − kappa, 1 + kappa)   // wholesale.alpha/beta/kappa
referencePrice = max(1, scaleMoney(basePrice, priceIndex × level))
last* ← today's; wantedToday ← 0; listedToday ← 0; tradedToday ← 0
```

The two flows are smoothed **before** the ratio is taken, because rules order every few days: a
ratio taken daily flips between `+1` on order days and `−1` between them, and the reference then
cycles over most of its band (measured: 0.44 of a possible 0.50). The tallies are defined in
`logistics.md` section 6 step 7: `wanted` counts units actually bought through market sources
(listings plus the NPC source), never units requested, so an unaffordable order, a low `maxUnitPrice`
or an insolvent buyer cannot move the price; `listed` counts, per listing, the larger of what it
sold and its pre-sale stock above reserve spread over `wholesale.coverDays`. Imports therefore read
as demand that listings did not meet (`wanted > listed` raises the reference), a maker who sells
what is asked reads as balance, and only stock beyond `coverDays` of sales reads as surplus.

`wholesalePrice(p)` is the commodity `unitPrice` for a raw product, else this reference.
`importPrice(p)` is `unitPrice` for a raw product, else
`max(1, scaleMoney(basePrice, priceIndex × importPremium))`: **import parity is a fixed multiple of
the indexed base price and does not follow the wholesale level.** In the first draft it was
`reference × importPremium`, which rose to `1.35 × 1.25 = 1.69 ×` base exactly when makers were
missing; stores importing finished goods then sold below cost and consumer markets without a
producer stayed dead for years. With the content rules of section 2
(`1 + kappa ≤ importPremium ≤ 0.85 × retailMarkup × priceLevel`), a listing at the reference
ceiling still undercuts imports and a store can always import at a margin.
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
  hasProductMarket(marketId: MarketId, productId: ProductId): boolean; // an entry exists (consumer product with D0 > 0 there)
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

`referencePrice`, `anchorPrice`, `potentialDemand`, `previewCapture` and `clearConsumerMarket` throw
`InvariantError('economy.unknown_market')` for a pair without an entry, as in M1; callers test
`hasProductMarket` first (retail rejects the listing with `no_demand` and skips such lines,
`m2-manufacturing-retail.md` sections 3.3 and 3.4).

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
   NPC source guarantees every product, input or finished, at `importPremium ×` the indexed base
   price whatever the wholesale level, and the content rule
   `importPremium ≤ 0.85 × retailMarkup × priceLevel` keeps retailing an imported good profitable
   before store costs in every city; an unserved market shows a rising reference (it settles at
   about 1.14 to 1.22, below the clamp), which is the entry signal for the player and the AI.
5. **Slow loop (capacity).** Investment reacts to prices with construction lag, the classic cobweb.
   The economy bounds its amplitude (prices cannot leave the band; quantities cannot exceed
   capacity) and no longer feeds it with order-timing noise (section 7: flows are smoothed before
   the ratio, and only purchases count as demand); the remaining damping is the AI's job (pipeline
   awareness and cool-downs, ADR-025). Section 12.5 gates the slow loop by the **range** of each
   level series, because a slow full-band swing scores low on any daily-change measure.
6. **Markets are coupled only through companies.** No market reads another market's state.

## 11. Determinism notes

Fixed draw counts: 4 per tick on `economy/cycle`, 4 per commodity per tick on its own stream; one
in `init`, on `economy/cycle_phase` (always, so the count does not depend on content); none in
service calls. `restore` and the v2 migration never draw (`cyclePhase 0` for a migrated state). No `Math.pow/exp/log/sin`. Float sums run in `sortedKeys` (segments,
markets, products) or caller array order (offers). `scaleMoney` is the only rounding to money.
Content is read from the scenario each call.

## 12. Invariants qa will check (`checkEconomyInvariants(state: { economy; tick }, content): EconomyInvariantViolation[]`)

1. Macro: `|cycle − 1| ≤ A + B + 1e-6`; `|cycleNoise| ≤ B`; `cyclePhase` an integer in
   `[0, periodDays − 1]` that never changes; `inflationBand.min ≤ inflationAnnual ≤ max`;
   `floor ≤ policyRate ≤ ceiling` and `policyRate / step` within `1e-6` of an integer unless clamped;
   `0 < priceIndex ≤ (1 + max/12)^(floor(tick/30))`; `history.length ≤ 24`, ticks ascending.
2. Product market: level in band; `|imbalanceEma| ≤ 1`; `referencePrice ≥ 1`; `anchorPrice ≥ 1`;
   `soldToday ≤ floor(demandToday × maxCapture)`; `wantedToday ≤ demandToday × maxCapture + 1e-6`;
   `unservedToday === max(0, floor(wantedToday) − soldToday)`; `clearedTick < tick`;
   `soldMonth ≥ soldToday`; history length ≤ 24.
3. Commodity: level within `[1 − κ − B_c − cs, 1 + κ + B_c + cs]`; `|shock| ≤ shockBound`;
   `volumeSmooth ≥ 0`; `unitPrice ≥ 1`.
4. Wholesale: level in band; `referencePrice ≥ 1`; tallies and both EMAs non-negative;
   `tradedToday ≤ wantedToday`.
5. **Economic sanity (invariant 7, sweep-level; thresholds are data in `packages/sim-tests`):**
   - _Bounded volatility, per tick:_ daily `|Δ referencePrice| / referencePrice ≤ 2ακ / (1 − κ) + max/12 + 2/referencePrice`
     for every product market, every tick (exact bound: level step, monthly anchor step, rounding).
   - _Bounded volatility, per series_ (over years 3 to 10, in runs without scripted shocks). A
     consumer series is **served** when its market was cleared on at least 90% of the days of the
     window; a wholesale series is **traded** when the product had a listing or a market purchase
     on at least 90% of them.
     - `max(level) − min(level) ≤ 0.30` for at least 95% of served consumer series and 95% of
       traded wholesale series;
     - mean `level` between 0.90 and 1.15 for at least 95% of served consumer series and 95% of
       traded wholesale series;
     - at most 5% of series-days (served and traded series) within 0.02 of a clamp;
     - every commodity series: `max(level) − min(level) ≤ 0.45`;
     - a consumer series never cleared in the window stays within `[1, 1 + κ]` and has
       `max − min ≤ 0.15` (an unserved market settles, at about 1.14 to 1.22; it does not chatter).
       Series between the two classes (cleared on some days but under 90%) are reported, not gated.

     The first draft gated the annualised standard deviation of daily level changes (≤ 0.35
     consumer, ≤ 0.6 commodity). That gate could not fail: the two cascaded filters cap it at 0.232
     and 0.340 under the worst possible input, and a full-band swing once a year scores 0.125.
     Expected values with the rules of this document: median range about 0.03 (consumer) and 0.14
     to 0.17 (wholesale).

   - _No runaway inflation:_ invariant 1 on `priceIndex`, plus mean annual inflation within the band.
   - _No permanent collapse:_ every product market keeps `demandToday ≥ 1` whenever `D0 ≥ 10`; in
     sweeps with sellers, no product market that sold in year 2 has `soldLastMonth === 0` for 12
     consecutive months while `potentialDemand > 0` and at least one company is solvent; real
     consumer revenue (`Σ revenueLastMonth / priceIndex`) in the final year is at least half of year 2.
   - M2 has no AI: qa drives sweeps with scripted, command-only companies (a follower, an expander
     and an integrator; `packages/sim-tests`), ten seeds, ten years. Their store rules reorder at 3
     days and fill to 7 days of sales (section 2, `coverDays`).
   - _Scripted scenarios_ (one seed each is enough; all must pass the no-collapse check, and the
     first two the per-series checks outside the shock window): **vanish** (every maker of four
     finished goods closes at the end of year 2 and never returns: stores must keep selling those
     goods from imports), **shock** (+20% on every commodity for 360 days from a cycle trough),
     **gouge** (a seller at 2.5 × reference beside a rival with stock for 0.3 D a day must earn less
     than the same seller at the reference).
   - _Seeds diverge:_ for any two distinct seeds of the sweep on the shipped pack, `macro.cycle`
     differs at tick 1, some product market's `demandToday` differs by tick 10, some commodity
     `unitPrice` differs by tick 60, and the final state hashes differ. A sweep in which two seeds
     produce the same hash sequence fails. **And the histories must differ, not only the bits:**
     the mean pairwise correlation of the daily `macro.cycle` series across the sweep's seeds is
     below 0.5 (the first draft, with a fixed phase, gave 0.949: ten seeds were one macro history;
     with `cyclePhase` drawn per seed the prototype gave 0.060).

## 13. Tests the owner must ship

- Macro: `wave` table at phase `0, 0.125, 0.25, 0.5, 0.75`; cycle stays in band for 7,200 ticks on
  20 seeds; policy rate on grid and in band; `priceIndex` equals the product of monthly factors;
  same seed gives the same series, a different seed a different one; `init` draws exactly once, on
  `cycle_phase`; twenty seeds give at least ten distinct `cyclePhase` values.
- Commodity: shock and level bounded for 7,200 ticks (property over tunables in schema ranges);
  buying `2 × V0` raises the price; buying `4 × V0` every fourth day with `shock 0` settles within
  0.03 of the level reached by buying `V0` daily; adding a second commodity leaves the first one's
  series unchanged.
- Clearing table: sole seller at anchor sells `min(stock, D)`; two identical offers split equally;
  price, quality, brand and reach each move share in the right direction (monotonicity property);
  segment shares respected (`premium` only market ignores price more); spill is capped by room, by
  `spillover` and by `floor(D × maxCapture)`; `Σ sold ≤ floor(D × maxCapture)`; second call the
  same tick throws.
- Small markets: `n` identical fully stocked offers at the anchor sell `floor(Σ want)` in total for
  every `n` from 1 to 50 at `D = 40`; over `n` consecutive ticks each sells the same number.
- Bait and gouge: with a second own offer of 1 unit at `0.3 A`, the profit-maximising price of the
  main offer is no higher than without it and total profit is lower; beside a rival at the
  reference with stock for `0.3 D`, the best price of an amply stocked seller is within 10% of `A`.
- Cover: with one seller at the reference, the settled level is `1 ± 0.01` for shelf cover between
  1 and `coverDays` days of sales, above 1 for cover 0.5, and below 0.95 for cover `3 × coverDays`.
- Anchored demand: a sole seller with stock `0.2 D` selling at the reference: the level converges
  below `1 + κ` and the units wanted at that level are below `D` (the M1 windfall is gone).
- Convergence, shock and recovery, unserved market: the three M1 tests, re-based on section 6.2;
  additionally, with the default tunables and `K ∈ {0.5, 1.5, 5}`, the level after a step change
  settles within `1e-3` in under 200 ticks and overshoots by less than 15% of the step.
- fast-check: random offer books and tunables within schema ranges keep every invariant of section
  12 items 1 to 4 for 720 ticks.
- Wholesale: `recordWholesale` accumulates; no activity relaxes the level to 1; `importPrice`
  equals `scaleMoney(basePrice, priceIndex × importPremium)` and does not move with the level; the
  same `wanted` and `listed` reported daily or as four times both every fourth day settle at the
  same level within 0.03; `wanted = listed` settles at 1, a standing 20% shortfall above 1, a standing
  20% surplus below 1.
- `hasProductMarket` is false for a consumer product with `D0 = 0` and for non-consumer products;
  the priced reads throw `economy.unknown_market` for such a pair.
- `inflate` equals `scaleMoney(x, priceIndex)`; preview equals a real clearing of a sole offer with
  unlimited stock.
- Determinism and snapshot/restore mid-run (RNG streams restored exactly); read methods never call
  `handle.slice()`.
