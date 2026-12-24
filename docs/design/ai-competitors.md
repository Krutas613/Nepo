# AI competitors design (Milestone 3)

Owner of the code: `ai-competitors` (`packages/sim/src/ai`). Companion ADRs: 025 (commands only,
read-only services, cadence, guard rails), 003, 021 (groups), 024 (bankruptcy, entrants), 018/019
(the AI reads tallies and history from state, never flow events). Types: `docs/design/schema-m3.md`.

## 1. Purpose and boundaries

An AI corporation is an ordinary company group whose root has `controller: 'ai'`. The `ai` system
gives each one a small memory (`state.ai`) and, in phase **`decide`**, turns what any player could
see into the same commands a player would issue (`ctx.submit`, issuer = the acting company of the
group). It has no other phase, handles no command, exposes no service and posts nothing.

Hard rules (engine-enforced, ADR-025): `ServiceHandle.slice()` throws in `decide`, so only read
methods of services are usable; `ctx.submit` rejects an issuer whose controller is not `ai`.
Difficulty never changes prices, costs, capital or information the UI does not show.

## 2. Content (`data/ai/`)

```ts
interface AiProfile {
  id: AiProfileId;
  name: string;
  hurdleRate: number; //      (0, 2]  minimum estimated annual ROI to build
  maxLeverage: number; //     [0, 3]  ceiling on group debt / equity for discretionary borrowing
  cashBufferDays: number; //  int >= 0, days of fixed cost kept in cash
  priceBias: number; //       [-0.15, 0.15] target price relative to the reference price
  minMargin: number; //       [0, 1]  price floor = unit cost x (1 + minMargin)
  shareCap: number; //        (0, 1]  stops expanding in a market above this revenue share
  exitLossMonths: number; //  int >= 3, consecutive losing months before closing a site
  sellPremium: number; //     [0, 2]  accepts a tender offer at perShare x (1 + sellPremium)
  weights: {
    stores: number;
    factories: number;
    rawMaterials: number;
    marketing: number;
    research: number;
    acquisition: number;
    payout: number;
  }; // >= 0
}
interface AiDifficulty {
  id: AiDifficultyId;
  name: string;
  cadenceScale: number; //         [0.5, 4]  multiplies every decision period (speed)
  estimateNoise: number; //        [0, 0.5]  relative error of ROI estimates (quality)
  pipelineAware: boolean; //       counts rivals' sites under construction (quality)
  reactionLagMonths: number; //    0..3      acts on figures this many months old (quality)
  maxBuildsPerDecision: number; // 1..3
}
type AiDecisionClass = 'operations' | 'pricing' | 'finance' | 'expansion' | 'strategy'; // run in this order
interface AiTunables {
  cadenceDays: Record<AiDecisionClass, number>; // 7 / 7 / 30 / 30 / 90
  priceStepMax: number; //      0.05  largest price change per decision
  priceChangeMin: number; //    0.01  smaller changes are not submitted
  undercutMax: number; //       0.03  never price more than this below the cheapest rival
  maxMarkup: number; //         1.6   ceiling as a multiple of the anchor
  coverHighDays: number; //     14
  stockoutHigh: number; //      0.2
  stealFactor: number; //       0.5   share of rivals' sales a new store is assumed to win, scaled by reach
  saturationCap: number; //     1.1   no build when capacity incl. pipeline >= cap x demand
  buildCooldownDays: number; // 180   per (city, product group)
  exitCooldownDays: number; //  360   before re-entering a market or product left
  maxClosuresPerDecision: number; // 2
  maxSitesPerGroup: number; //  80
  marketingShare: number; //    0.03  of market revenue at weight 1
  researchShare: number; //     0.01  of group revenue at weight 1
  entrantNames: string[]; //    >= 20 distinct names
}
interface AiContent {
  profiles: Record<AiProfileId, AiProfile>;
  difficulties: Record<AiDifficultyId, AiDifficulty>;
  tunables: AiTunables;
}
```

The four shipped profiles (starting values; game-design tunes):

| Profile               | hurdle | maxLev | buffer |  bias | minMargin | shareCap | exit | sell | stores / factories / raw / marketing / research / acquisition / payout |
| --------------------- | -----: | -----: | -----: | ----: | --------: | -------: | ---: | ---: | ---------------------------------------------------------------------- |
| `aggressive_expander` |   0.18 |    1.5 |     20 | −0.04 |      0.08 |     0.45 |    6 |  0.6 | 1.5 / 1.0 / 0.3 / 1.0 / 0.3 / 0.5 / 0.0                                |
| `conservative`        |   0.30 |    0.5 |     60 |  0.02 |      0.20 |     0.30 |    4 |  0.3 | 0.8 / 0.8 / 0.3 / 0.5 / 0.5 / 0.0 / 0.5                                |
| `vertical_integrator` |   0.22 |    1.0 |     40 |  0.00 |      0.12 |     0.35 |    8 |  0.5 | 0.6 / 1.5 / 1.5 / 0.3 / 1.0 / 0.2 / 0.2                                |
| `financial_engineer`  |   0.25 |    2.0 |     30 |  0.03 |      0.15 |     0.35 |    4 |  0.2 | 0.7 / 0.7 / 0.2 / 0.6 / 0.2 / 1.5 / 1.0                                |

Difficulties: `easy { 2, 0.3, false, 2, 1 }`, `normal { 1, 0.15, true, 1, 1 }`, `hard { 0.6, 0.05, true, 0, 2 }`
(cadenceScale, estimateNoise, pipelineAware, reactionLagMonths, maxBuildsPerDecision).

## 3. State (`AiState`, schema v4)

```ts
interface AiCorpState {
  companyId: CompanyId; //                  group root
  profileId: AiProfileId;
  difficultyId: AiDifficultyId;
  ordinal: number; //                       creation order, for staggering
  next: Record<AiDecisionClass, number>; // tick of the next run per class
  cooldowns: Record<string, number>; //     key -> first tick allowed; pruned when passed
  lossMonths: Record<string, number>; //    site id -> consecutive closed months with negative site profit
  lastReviewedMonth: number; //             floor(tick / 30) of the last loss review
  constrained: boolean; //                  the last expansion run found a project above the hurdle it could not fund
}
interface AiState {
  corps: Record<CompanyId, AiCorpState>;
  nextOrdinal: number;
}
```

Cooldown keys: `build:<cityId>:<productGroupId>`, `exit:<marketId>`, `exit:<productId>`, `bid`.
`init` creates a corp for every scenario company with `controller: 'ai'`.

**Reconcile** (first step of every `decide`): create a corp for every active root with
`controller: 'ai'` that has none (`profileId = company.aiProfileId`,
`difficultyId = scenario.rules.aiDifficulty`, `ordinal = nextOrdinal++`,
`next[class] = tick + 1 + (ordinal × 3 + classIndex) mod period(class)`); delete the corp of any
company that is no longer an active AI root (acquired, dissolved). This is how entrants gain a
brain and absorbed rivals lose theirs, with no call from finance.

## 4. Phase `decide`

```
reconcile
for corp in sortedKeys(corps):
  inbox(corp)                                              // every tick, cheap
  for class in ['operations', 'pricing', 'finance', 'expansion', 'strategy']:
    if tick >= corp.next[class]:
      xi = irwinHall4(ctx.rngFor('corp/' + corp.companyId))    // exactly 4 draws per run
      commands = decide[class](view, corp, profile, difficulty, tunables, xi)
      for c of commands: ctx.submit(c)
      corp.next[class] = tick + ceil(cadenceDays[class] × difficulty.cadenceScale)
prune passed cooldowns
```

Every `decide[class]` is a **pure function** returning `CommandInput[]` (plus the corp-memory
updates), so each is unit-tested without a world. `view` bundles `ctx.state`, the content and the
read-only service methods. Commands are submitted in the order produced; a `loan.request` produced
before a build is applied before it next tick (ascending `seq`).

Shared definitions (per group `G`, acting entity `e`):

```
fixedDaily(e)  = Σ over e's operating sites of inflate(dailyOperatingCost [+ rent])
buffer(e)      = profile.cashBufferDays × fixedDaily(e)
leverage(G)    = finance.groupDebt(root) / max(consolidated equity − NCI, 1)
lag            = difficulty.reactionLagMonths;  hist(site) = stats.history[length − 1 − lag]  (skip the rule if absent)
unitCost(lot)  = lot.value / lot.quantity
optimism       = 1 + difficulty.estimateNoise × xi           // one factor for all estimates of the run
ownShare(m)    = group's stores' revenue in market m last month / all stores' revenue there (0 if none)
```

### 4.1 Inbox (every tick)

- A pending tender offer on the corp's root with `founderResponse === 'pending'`: submit
  `ma.respond { accept }` with `accept = pricePerShare >= valuation.perShare × (1 + sellPremium)`,
  or `rating.grade ∈ {CCC, D} && pricePerShare >= 0.8 × valuation.perShare`.
- A `proposed` contract addressed to a company of the group: as **buyer** accept iff the destination
  it would choose has a rule for the product, `unitPrice + freight per unit <= 0.97 × importPrice`
  and the rule's daily need `>= dailyQuantity`; as **seller** accept iff
  `unitPrice >= unitCost × (1 + minMargin)` and last month's unsold output per day `>= dailyQuantity`;
  otherwise `contract.reject`. The AI proposes no contracts in M3 (listings cover its needs).

### 4.2 Operations (weekly)

- **Wire new sites** (a site with no rules or no recipe): a facility gets `facility.set_recipe`
  (the recipe chosen when it was built: the highest-ROI recipe of its type for the product) and
  `facility.set_production` at capacity; a listing for its output with
  `askPrice = max(ceil(unitCost × (1 + minMargin)), min(round(wholesalePrice × (1 + priceBias)), floor(0.97 × importPrice)))`
  (null before the first batch; import parity is a fixed multiple of the indexed base price since
  the M2 proving round, `m2-economy.md` section 7, and a listing above it sells nothing) and
  `reserve` = two days of the group's own pull. A store gets
  `store.set_price { price: null }` for its assortment (the `maxLines` allowed products with the
  highest `potentialDemand × (referencePrice − wholesalePrice)`), and one supply rule per line:
  sources = the group's holders that stock the product, nearest first (at most three), then
  `market`; `reorderPoint` = 3 days and `targetStock` = 7 days of `potentialDemand × reachShare`,
  capped at `shelfCapacity / lines`. (The 7-day target is tied to `pricing.coverDays 4`: shelf
  stock beyond `coverDays` of sales lowers the consumer reference price, `m2-economy.md` sections 2
  and 6.3. A longer target would cut order count, `performance.md` section 9, but must be moved
  together with `coverDays` and re-swept; the M2 proving round kept 3 and 7.)
- **Production targets** per facility: `pull = hist.units / 30`;
  `desired = ceil(1.1 × pull / outputPerBatch)`; output stock above `0.8 × storageCapacity`:
  `× 0.75`; below `0.2 ×` with no starvation: `+ max(1, ceil(0.1 × capacity))`; clamp to
  `[1, capacity]`; submit `facility.set_production` if it differs.
- **Supply rule upkeep** per store line: reset `reorderPoint`/`targetStock` from last month's sales
  (3 and 7 days) when they differ by more than 25%.
- **Marketing** per market with stores: `dailyBudget = round(weights.marketing × marketingShare × revenueLastMonth / 30)`.
  **Research**: `dailyBudget = round(weights.research × researchShare × groupRevenueLastMonth / 30)`
  on the track of the product group with the highest revenue; both only while `cash(e) > buffer(e)`,
  else 0. Submitted when changed by more than 10%.

### 4.3 Pricing (weekly), per stocked or listed store line

```
cost    = lot.quantity > 0 ? unitCost(lot) : last cost of the line's rule source (wholesalePrice if unknown)
floor   = ceil(cost × (1 + profile.minMargin))
cur     = line.price ?? referencePrice
cover   = lot.quantity / max(soldLastMonth / 30, 1);   so = stockoutDaysLastMonth / 30
desired = referencePrice × (1 + profile.priceBias)
if so > stockoutHigh:           desired = max(desired, cur × (1 + priceStepMax))     // scarce: raise
else if cover > coverHighDays:  desired = min(desired, cur × (1 − priceStepMax))     // overstocked: cut
p = clamp(desired, cur × (1 − priceStepMax), cur × (1 + priceStepMax))
p = max(p, lowestRivalPrice × (1 − undercutMax))        // rivals: other groups' stocked lines in the market
p = min(round(p), floor(anchorPrice × maxMarkup));  p = max(p, floor)              // the floor always wins
submit store.set_price iff |p − cur| >= priceChangeMin × cur
```

Listings are repriced with the same floor and
`desired = min(wholesalePrice × (1 + priceBias), 0.97 × importPrice)`.

### 4.4 Finance (monthly), per entity of the group

1. Working capital: `cash < 0.5 × buffer` and `leverage < maxLeverage` and `quoteLoan` accepts:
   `loan.request` for `buffer − cash`, 24 months.
2. Deleverage: `cash > 2 × buffer` and loans exist: `loan.repay` on the highest-rate loan,
   `min(outstanding + accrued, cash − 2 × buffer)`.
3. Group cash: a subsidiary below `0.5 × buffer` receives an intercompany loan from the root's
   surplus; a subsidiary above `3 × buffer` pays a dividend of the excess (limited by `distributable`).
4. Equity (root): `constrained` and not listed and the IPO preconditions hold: `equity.ipo` for a
   25% float. Listed, `weights.payout > 0`, `price < 0.8 × valuation.perShare`, `cash > 3 × buffer`,
   no loans: `equity.buyback` of `weights.payout × (cash − 3 × buffer)` worth. Else
   `cash > 4 × buffer`, no loans, not `constrained`: `equity.declare_dividend` with
   `perShare = floor(weights.payout × (cash − 3 × buffer) / outstanding)` if `>= 1`.

At most one command from step 4 per run.

### 4.5 Expansion (monthly)

Skipped when the group has `maxSitesPerGroup` sites, is rated `D`, or any member is overdrawn.
Candidates, each with an estimated annual ROI (profit per day × 360 / indexed build cost):

- **Store** in market `m` (cooldown and `ownShare(m) < shareCap` required), for each format and each
  location tier with a free site: assortment `A` as in 4.2; per product
  `gap_p = max(0, lastWanted − lastSold) + stealFactor × reachNew / (reachNew + Σ rival reach) × lastSold`,
  `units_p = min(shelfCapacity / |A|, gap_p)`,
  `profit = Σ units_p × (referencePrice_p − landed_p) − inflate(opex + rent) − buildCost / (usefulLifeMonths × 30)`,
  with `landed_p` the cheapest delivered cost from the group's holders or `importPrice`.
- **Factory** for product `p` that the group buys (its rules with a `market` source: daily need
  from last month's sales or `ManufacturingApi.inputNeed(facility, p, 1)`) or that the market lacks
  (`0.5 × max(0, wholesale.wantedEma − wholesale.listedEma)`: the smoothed excess of market
  purchases, imports included, over effective listed supply, `m2-economy.md` section 7), in the
  home city and each city where the group has a site (at most five), for each recipe and facility
  type:
  `capacityOut = capacity × outputPerBatch / durationTicks`, `util = min(1, demand / capacityOut)`,
  `sell = min(wholesalePrice(p), 0.95 × importPrice(p))` (import parity no longer follows the
  wholesale level, so the level must enter the estimate directly),
  `profit = util × capacityOut × (sell − unitVariableCost) − inflate(opex) − buildCost / (usefulLifeMonths × 30)`,
  inputs valued at the group's own cost when it makes them, else `importPrice`.
- **Raw producer**: the factory rule for raw inputs, only in cities whose region lists the resource.

Guards on every candidate: build cooldown for `(city, product group)`; exit cooldown for the market
or product; demand net of the group's own sites under construction, and of **all** companies' when
`pipelineAware`; skip when capacity serving the market or product (operating plus counted pipeline)
is at least `saturationCap ×` its demand.

Selection: `score = ROI × weight(kind)`; take candidates by descending score (ties: lower key) while
`ROI × optimism >= hurdleRate`, up to `maxBuildsPerDecision`. Funding per build: needs
`cash − cost >= buffer`; otherwise a 60-month `loan.request` for the shortfall, allowed only if
`leverage` after it `<= maxLeverage` and `quoteLoan` accepts; else set `constrained = true` and stop.
Submit the loan, then the build; set the cooldown. `constrained = false` when nothing above the
hurdle was left unfunded.

### 4.6 Strategy (quarterly)

- **Loss review.** For each site and each closed month since `lastReviewedMonth` (through the lag):
  negative `siteProfit` increments `lossMonths[site]`, otherwise the entry is deleted. A site older
  than 360 days with `lossMonths >= exitLossMonths` is closed (`store.close` / `facility.close` /
  `warehouse.close`), worst first, at most `maxClosuresPerDecision`, never the group's last store or
  last factory while group equity is positive; set the exit cooldown.
- **Acquisition** (`weights.acquisition > 0`, no `bid` cooldown, not rated below `BB`): targets are
  other active roots with `rating.grade` at or below `BB`, or listed with
  `price < 0.7 × valuation.perShare`, passing the antitrust test; bid
  `pricePerShare = ceil(ref × (1 + acceptPremiumMin + 0.3 × min(1, weights.acquisition)))`; fundable
  under the 4.5 rule; pick the highest `valuation.equityValue / cost`; submit `ma.tender_offer`;
  set `bid` cooldown to `rebidCooldownDays`.

## 5. Guard rails and the degenerate outcomes they prevent

| Outcome                 | Guard (in the decision functions)                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Price-war suicide       | floor at unit cost × (1 + minMargin) always wins; step cap; never more than `undercutMax` below the cheapest rival; exit rule removes losers |
| Bankruptcy spiral       | cash buffer before any discretionary spend; `maxLeverage`; no expansion while overdrawn or rated `D`; closures capped per decision; ADR-024  |
| Monopolising everything | `shareCap` per market; antitrust cap on bids; `maxSitesPerGroup`; entrants (scenario)                                                        |
| Overbuilding (cobweb)   | pipeline awareness; `saturationCap`; build cooldowns; one or two builds per month                                                            |
| Thrashing               | `priceChangeMin`, 25% and 10% hysteresis on rules and budgets, exit and bid cooldowns                                                        |
| Dead capital            | payout and deleverage rules when no project clears the hurdle                                                                                |

## 6. Determinism and performance

One stream per corporation, `ai/corp/<companyId>`, exactly four draws per decision-class run, none
in the inbox or reconcile. All iteration in `sortedKeys`; candidate ties broken by key. Floats are
used only for estimates that choose commands; every command payload is integers and ids.

Budget: mean `decide` cost at 10 corporations ≤ 0.3 ms per tick; a single expansion run ≤ 5 ms.
Per run, build each index once (sites by owner, stores by market, lowest rival price per product
market) rather than calling `storesOf`/`facilitiesOf` in loops.

## 7. Invariants qa will check (`checkAiInvariants(state: WorldState, content)`; sweep-level items use the command log qa records)

1. After every tick `corps` has exactly one entry per active root with `controller: 'ai'`, keyed by it.
2. Every command submitted in `decide` has an issuer in an AI-controlled group (engine guard) and the
   same group as the corp that produced it.
3. `decide` changes nothing but `state.ai`, `pendingCommands`, `commandSeq` and `rng` (ownership check).
4. `next[class] > tick` after `decide`; cooldown values `> tick`; `lossMonths` keys are existing
   sites of the group.
5. **Guard rails hold on the command log:** no `store.set_price` below the floor computable from
   state at submission; price change per command within `priceStepMax` (+1 minor unit); group
   leverage after any AI `loan.request` for a build `<= maxLeverage` (+0.01); at most
   `maxBuildsPerDecision` build commands per corp per expansion run; no build in a market at or above
   `shareCap`.
6. **M3 exit: no degenerate outcome, on 20 seeds x 20 years with 10 AI corporations:**
   - _Monopoly by tick N:_ no group's national retail revenue share exceeds 0.6 before tick 3,600 or
     0.75 at any time.
   - _Mass bankruptcy spiral:_ at most 3 AI bankruptcies in any 360-day window; at most half of the
     initial corporations bankrupt over the run; active AI groups never below 5 for more than 720 days.
   - _Price-war suicide:_ no product market where the volume-weighted sale price is below the
     volume-weighted unit cost for 90 consecutive days.
   - _Dead world:_ real consumer revenue in the final year is at least that of year 3; AI sites > 0.
   - Rejected-command rate of AI commands below 5% (a high rate means the AI misreads the rules).

## 8. Tests the owner must ship

- Each decision function over hand-built views: pricing table (scarce, overstocked, floor binding,
  rival undercut limit, step cap); production targets; expansion picks the best ROI, respects every
  guard and funds by loan only within `maxLeverage`; finance rules; exit after `exitLossMonths` and
  never the last site; bid selection; inbox answers.
- Reconcile: an entrant gets a corp; an acquired or dissolved root loses it.
- Staggering: over 90 ticks with 10 corps no tick runs more than 4 expansion decisions.
- Draw discipline: the corp stream advances by exactly 4 per class run; adding a corp leaves the
  others' command sequences unchanged in an otherwise independent fixture.
- Service writes are impossible: a test double calling a write method in `decide` throws
  `services.write_in_decide`.
- Difficulty: `hard` acts at least as often as `easy`, and with `estimateNoise 0` the same view
  always yields the same commands.
- Two-corp duel, 5 years, 5 seeds: both survive, prices stay above floors, shares stay below caps.
- Ten-corp sweep smoke (2 years, 3 seeds) inside the module's test budget; the 20 x 20 sweep is qa's.
- Determinism and snapshot/restore mid-run (same commands after restore).
