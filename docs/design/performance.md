# Performance budget and rules (Milestones 2 to 4)

Owner: `architect`; enforced by `qa` (benchmarks in `packages/sim-tests`) and by review. Companion
ADRs: 019 (journal, reports, history), 018 (events), 017 (logistics pipeline). This document turns
the scale target of BUILD_INSTRUCTIONS section 2 into budgets each system must meet.

Amended after the M2 proving round (issues PERF-1 to PERF-7): a target-scale prototype of every M2
phase, using the real `validateEntry`, `allocateMoney`, `buildReport` and hasher, replaced the
estimates of the first draft. Section 1a records what it measured; sections 2, 3, 5, 6, 8 and 9
are re-based on it.

## 1. Measured baseline (M1 review)

| Measurement                                                     | Value                                                                               |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `step()` on the M1 vertical slice                               | 0.05 to 0.1 ms                                                                      |
| Share of sweep time spent re-hashing the journal                | about 90%                                                                           |
| Journal share of state after 5 years                            | 97%                                                                                 |
| Synthetic world: 10 companies, 200 plants, 100 stores           | 522 journal entries per tick                                                        |
| `step()` on that world                                          | 2 to 3 ms                                                                           |
| `snapshot()` on that world, unbounded journal                   | `RangeError` at tick 4,200 of 7,200                                                 |
| M3 sweep (20 seeds x 20 years) extrapolated from that design    | about 17 days                                                                       |
| Same world with closed days moved out of state, hash every tick | about 90 s per 20-year seed                                                         |
| Hash cost                                                       | about 24 ms per 15,700 entries (1.5 µs per entry, about 175 MB/s of canonical JSON) |
| Daily versus monthly sealing                                    | daily hashes about 6 times faster                                                   |

Conclusions: stepping is not the problem, **state size is**; the journal must be a short window
(ADR-019); nothing in state may grow with elapsed time.

## 1a. Measured at target scale (M2 proving round, prototype, Node 22, shared machine)

World: 500 facilities, 300 stores, 50 warehouses, 3,617 rules, 700 product markets, 30 entities in
11 groups, constant number of sites, ample cash. Medians and CPU time; p99 was unreliable.

| Measurement                                                       | Value                                           |
| ----------------------------------------------------------------- | ----------------------------------------------- |
| `step` as first drafted (mean / median)                           | 18.1 / 16.9 ms                                  |
| ... with the two-way lot split (`splitTwo`)                       | 14.1 ms                                         |
| ... plus the two-line posting fast path (`postFlow`)              | 11.5 ms                                         |
| ... plus `autoCoverDays 7` and a 10-day store target              | 8.6 ms                                          |
| Rotating two-day stagger of rule evaluation                       | 11.0 against 11.2 ms: no gain                   |
| `post` calls per tick, first draft / with longer cover            | 5,380 / 3,567                                   |
| Journal entries created per tick (after coalescing)               | 491                                             |
| Orders, takes, shipments opened per tick                          | 939, 1,198, 975                                 |
| Demand clearing, 627 clearings with 2,294 offers                  | 0.7 to 1.0 ms                                   |
| Month-end step (30 entities, 11 groups)                           | 12.5 ms with the posting fixes                  |
| Canonical state at year 2 / 5 / 10 / 20                           | 6.35 / 6.52 / 6.76 / 7.25 MB                    |
| Reports at year 20                                                | 1,681 × 1,044 bytes = 1.76 MB (42% `byAccount`) |
| Retained journal                                                  | about 2,790 entries, 0.64 MB, flat from year 1  |
| Live shipments                                                    | about 2,240 to 2,300                            |
| `hashState` on live state, year 1 / 20                            | 41 / 56 ms                                      |
| `snapshot()` body / `restore()` body at year 20 (median)          | 245 / 400 ms                                    |
| `canonicalJson` with a key stack instead of path strings          | 105 ms against 182 ms, identical text           |
| Invariant suite per tick, with / without the full non-finite walk | 22.8 / 4.1 ms                                   |

Not measured: AI `decide`, events, service-handle overhead, commands, tax, research, contract
deliveries, the sourcing rounds and effective targets of `logistics.md` section 6 step 5 as
amended, browser performance. A real step will cost somewhat more than the prototype.

## 2. Target scale

11 groups (1 player, 10 AI), about 30 legal entities; 500 facilities; 300 stores; 50 warehouses;
20 markets x about 35 consumer products = 700 product markets; 60 products; about 3,500 supply
rules; about 1,300 to 2,300 live shipments (depending on how far apart reorder point and target
are); about 300 listings; about 50 contracts.

The M2 sweep itself runs far below this (three scripted groups; the prototype assumed 120
facilities and 100 stores and stepped in 2.8 to 5.1 ms). qa records the real scale of its scripted
sweep in `packages/sim-tests` when the companies exist.

## 3. Budgets

| Quantity                                         | Budget at target scale                           |
| ------------------------------------------------ | ------------------------------------------------ |
| `step()` mean (no flags)                         | **< 10 ms**                                      |
| `step()` p99, non-month-end                      | < 20 ms                                          |
| `step()` on a month end (reports, consolidation) | < 25 ms                                          |
| Canonical state size                             | **≤ 8 MB at year 20**; bounded as defined below  |
| `hashState`                                      | ≤ 60 ms                                          |
| `snapshot()` / `restore()`                       | ≤ 250 ms / ≤ 800 ms (restore validates with zod) |
| Journal entries created per tick                 | ≤ 500 (after coalescing)                         |
| `post` + `postFlow` calls per tick               | ≤ 4,000                                          |
| Events per tick                                  | mean < 200; hard cap 5,000 (invariant)           |
| Invariant suite per tick (qa)                    | ≤ 5 ms on ticks that are not hashed (section 8)  |
| 20-year seed, one run, invariants every tick     | ≤ 3 minutes                                      |

The first draft asked for a 5 ms mean step, 5 MB of state and 1,500 post calls; the prototype
shows those are out of reach for the documented rules (17 to 18 ms, 7.25 MB, 5,380) and still out
of reach with every fix measured (8.6 ms, about 5.4 MB with every shape change tried). The budgets
above are what the design with `splitTwo`, `postFlow` and `autoCoverDays 7` can meet. The step and
post budgets are tight: 8.6 ms and 3,567 posts were measured with store rules that also fill to 10
days, which this round did **not** adopt (it interacts with consumer pricing, section 9); with
store rules at 7 days the nearest measurements are 11.5 ms (no cover change at all) and 8.6 ms
(both changes). qa reports the real figure; the gate of section 8 has 2x headroom.

**Bounded state, defined.** From year 2, for a constant number of sites, entities and rules, the
journal length, the `month` and `quarter` report counts and every history length are constant; the
only permitted growth is one `year` report per ledger per year until `yearReports` (20) is reached.
Measured growth of the whole state with that ring filling: 2.6% from year 2 to 5, 14.1% to year 20.

Per-phase step budget (ms, mean): `apply` 0.1; `macro` 0.15; `production` 1.0; `logistics` 5.0;
`market` 3.0; `finance` 0.2; `close` 0.2 (daily prune) and up to 15 on month ends; `decide` 0.3;
engine overhead 0.25. A system that exceeds its line files a note here before merging.

State budget at year 20 (canonical JSON, MB): accounting 2.1 (ledgers 0.15, reports 1.3, journal
0.65); logistics 1.9; manufacturing 1.0; retail 1.2; economy 0.5; finance + ai + hr + core 0.3.
Total 7.0, budget 8. Two shape reductions are part of the design (0.52 and 0.38 MB at year 20):
`byAccount` only on month reports and the latest year report (`m2-accounting-subsidiaries.md`
section 8), and rules nested by destination and product without repeated ids (`logistics.md`
section 3). Held in reserve if the state must shrink further: `SitePeriod` history as tuples
(0.33 MB), `yearReports 5` (0.65), `discreteDays 90` (0.18), dropping
`Shipment.destinationCityId`.

## 4. What every system must do to stay O(entities) per tick

1. **One pass per record per phase.** Call `sortedKeys(record)` once per phase and reuse the array.
   Never scan a whole record inside a loop over another (`facilitiesOf`, `storesOf`, `loansOf`,
   `marketOfCity`, `listingsFor` are O(n): fine for the UI, forbidden inside per-entity loops).
   Build a transient index once per phase instead (owner to sites, market to stores, product to
   listings, city of holder). Indexes are locals, never state, and their iteration order is never used.
2. **Post per owner, not per site.** Accumulate recurring amounts (operating cost, depreciation,
   sales, COGS, freight, fees) in a local record keyed by owner and post once per owner in
   `sortedKeys` order after the loop. Coalescing is the safety net for what remains. What cannot
   be accumulated (the giver's posting must be atomic with the lot change, ADR-017) goes through
   `AccountingApi.postFlow` when it is one debit and one credit; `post` with a line array is for
   entries of three or more lines and for discrete entries. Lot issues use `issueCostOf` /
   `issueLot` (no `allocateMoney` on the hot path).
3. **No per-entity allocation that survives the loop.** Build the phase `env` object once; do not
   create closures per entity; do not build arrays of length `usefulLifeMonths` (use
   `straightLineCharge`); do not copy reports (`latestReport`) in loops.
4. **Compute per-store and per-facility aggregates once** (`freeCapacity`, used bulk, input units),
   then update the local value as the loop changes it.
5. **No deep copy, no zod, no hashing, no `JSON.*` in `step`.** They belong to `snapshot`, `restore`
   and tests.
6. **Monthly work happens monthly.** History pushes, month rolls, brand deletion, cooldown pruning,
   retention trimming run on `isMonthStart`/`isMonthEnd` only (the journal prune is the one daily ring).
7. **Rules are evaluated cheaply.** A supply rule that is above its reorder point costs two integer
   reads and one comparison; route arithmetic and listing scans happen only for rules that order.
8. **Bounded records.** Every record that gains entries over time has a documented deletion rule:
   closed sites, emptied shipments, finished contracts, zero `inbound` entries, closed loans (after
   360 ticks), expired cooldowns, faded brands, dissolved companies' data. qa asserts flat size.
9. **No O(entities²) work** without an ADR (ARCHITECTURE.md section 13). The known quadratic
   candidates are designed out: market sourcing scans listings of one product only; clearing is
   O(segments x offers); consolidation is O(members x accounts); AI expansion evaluates
   O(markets + products x cities) candidates once a month per corporation, staggered.

## 5. Engine items (engine agent, M2)

- **`sortedKeys` fast path.** `Object.keys(record)`, then one pass checking that the keys are already
  ascending; sort only when they are not. Records keyed by registry ids are appended in ascending
  order and come back sorted from `restore`, so the common case is O(n) with no allocation beyond
  the key array. The result is identical by construction.
- **`hashStateBySlice(state): Record<string, string>`**: one hash per top-level field, for
  `qa-triage` to name the slice that diverged. Not used in sweeps' hot path.
- **Events:** `emit` appends to a preallocated per-tick array; no event is constructed for a flow
  (ADR-018), so no "is anyone listening" check is needed.
- **`decide` write guard** (`services.write_in_decide`) and the `issuer_inactive` check are single
  field reads.
- **Scenario freezing** happens once in `createWorld`/`restore`; frozen objects cost nothing to read.
- **`canonicalJson` without path strings.** `write()` builds a path string for every node, over
  40% of its time, needed only when it throws. Keep a stack of keys, build the path on the error
  path only (as `canonical-hash.ts` already does), and append to one string instead of a parts
  array. Output must stay byte-identical (test: equal text on the regression fixtures and a random
  state property). Measured: 182 to 105 ms on the year-20 state. The hash algorithm does not
  change: at one hash per 30 ticks a 55 ms hash is under 2 ms per tick.
- **`hashState` with `collectNonFinite`.** One combined walk returns the hash and the list of
  non-finite paths, so qa's check 5 costs nothing extra on hashed ticks (section 8).

## 6. Journal, reports and history (ADR-019)

- Flow postings coalesce per `(entity, source, memo)` per day; measured: 5,380 postings became 491
  entries per day.
- Flow entries live `flowDays = 3`; discrete entries `discreteDays = 360`; pruning is daily with
  carried-forward openings and the replay identity (0.13 to 0.18 ms). Retained: about 1,565 flow
  entries plus about 1,230 discrete ones (monthly loan repayments are discrete and live 360 days),
  about 0.64 MB, flat from year 1 to year 20. For comparison, thirty days coalesced at target scale
  would be about 14,000 entries; thirty days uncoalesced at the measured 522 per tick was 15,700
  entries and 24 ms of hash at one third of target scale.
- Reports: 13 months, 8 quarters, 20 years per entity and per group: 41 ledgers × 41 reports =
  1,681 reports at year 20 (943 at year 2, 41 more each year). About 1 KB each with sparse
  `byAccount` everywhere (1.76 MB); with `byAccount` only on month reports and the latest year
  report, about 1.2 MB.
- History in state is monthly only: 24 samples per price series, 12 `SitePeriod`s per site.
- A scenario may raise retention for an audit run; the budgets above assume the defaults.

## 7. Event volume policy (ADR-018)

Events are transitions. The steady-state sources at target scale are command outcomes (tens per
tick, mostly AI), edge-triggered conditions (starved, rule failed, understaffed), and monthly items
(`period.closed` for about 40 entities and groups, loan payments, `macro.month_applied`). The UI's
10,000-entry ring then holds weeks of history rather than seconds. Consumers needing flows read
tallies; the UI may diff tallies between ticks for a ticker.

## 8. Sweeps (qa)

- **Hash cadence.** Hash every tick for the first 360 ticks and on small scenarios; every 30 ticks
  afterwards, plus the final tick.
- **Determinism and snapshot equivalence: `2 × N + 720` steps per seed.** Pass 1 runs the seed
  with invariants and records the hashes at the cadence. Pass 2 repeats it and is compared with
  pass 1 at those points; at each of two cut points (tick 400 and a month end in the second half)
  pass 2 is snapshotted, the snapshot is restored, and **only the restored world** is stepped for
  360 ticks, its hashes compared with pass 1 at the cadence points. `snapshotEquivalence` takes
  `expected: Map<tick, hash>` instead of stepping the original beside the copy, and hashes only at
  the cadence. (As built for M1 it runs a third world to the midpoint, steps two worlds to the end
  and hashes both every tick: 3.5 runs per seed, 5 with two cut points, plus thousands of 50 ms
  hashes.)
- **Invariants every tick**, as the qa charter requires. Each checker is O(entities) with small
  constants; the replay identity is one pass over the retained journal. Checks that need the previous
  tick keep only the handful of numbers they compare, never a state copy. **The non-finite scan is
  the exception:** `findNonFinite` over the whole state costs about 19 ms, four times the rest of
  the suite. It runs on every tick that is hashed (one combined walk, `hashState` with
  `collectNonFinite`) and on the final tick. On other ticks the runner passes `nonFinite: []` and
  checks finiteness of the float fields only: macro values, commodity, wholesale and
  product-market levels, EMAs and float tallies, and brand values. Integers are already covered
  by the lot, ledger and quantity checks, which reject a non-integer. The suite then costs about
  4 ms a tick.
- **Seeds run in parallel processes**: one process per seed (`--jobs`, default = cores).
  Projected from the measured unit costs with the world at full target scale throughout: M2 sweep
  (10 seeds × 10 years) about 130 s per seed, 22 minutes of CPU (about 7 minutes at the assumed
  scripted-company scale); M3 sweep (20 seeds × 20 years) about 225 s per seed, 75 minutes of CPU,
  about 19 minutes on four idle cores. As first drafted the M3 sweep would have taken about 5
  hours of CPU. These are projections; no full sweep has been run.
- **Benchmarks as tests.** qa keeps the synthetic world generator and adds, as a non-flaky gate with
  2x headroom: mean `step` < 20 ms, state < 10 MB, bounded state as below, `snapshot()` does not
  throw at tick 7,200, events per tick < 5,000. The tighter numbers of section 3 are reported, not
  gated, until M4 profiling.
- **Bounded state (invariant 12).** `canonicalSize(state without year reports)` at the end of the
  sweep is at most `1.03 ×` its size at the end of year 2, for a run with a constant number of
  sites; in sweeps where companies expand, both sizes are divided by the number of facilities,
  stores, warehouses and rules. Year reports are checked by count:
  `min(years closed, yearReports)` per ledger.
- **Seeds must diverge** (`m2-economy.md` section 12): identical hash sequences for two seeds
  fail, and the mean pairwise correlation of `macro.cycle` across the sweep's seeds must be below 0.5.

## 9. Known risks

- The logistics phase is the largest line. Its cost is in **orders** (pick, ship, post), not in
  rule evaluation, so the first lever is to **raise the gap between `reorderPoint` and
  `targetStock`** (fewer, larger orders); staggering rule evaluation does not reduce orders and
  was measured to gain nothing. `autoCoverDays 7` applies the lever to factory inputs. For store
  rules it is **not** free: shelf stock beyond `pricing.coverDays` of sales reads as surplus and
  lowers the consumer reference price (`m2-economy.md` sections 2 and 6.3). The economy prototype
  validated the pair "fill to 7 days, `coverDays 4`"; the performance prototype measured "fill to
  10 days" without prices. Moving store rules to 10 days therefore needs `coverDays` raised with
  it (about 6) and the economy sweep re-run; until then the AI and scripted defaults stay at 3 and
  7 days.
- The sourcing rounds, effective targets and housekeeping pass that the proving round added to
  the logistics phase (`logistics.md` section 6 steps 0 and 5) have not been measured at 3,500
  rules. They are O(rules + claims × rounds) with rounds bounded by the longest option list;
  logistics measures them against the 5 ms line before merging.
- Month-end closes are spikes by design (reports, consolidation, tax): acceptable for a game clock
  that already pauses the UI for a frame; they are budgeted separately above.
- `restore` validation with zod on a 7 MB state is the slowest operation (about 400 ms for the
  state alone, more with the scenario, which is validated twice). Loading is rare; do not optimise
  it at the cost of validation.
