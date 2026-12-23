# Performance budget and rules (Milestones 2 to 4)

Owner: `architect`; enforced by `qa` (benchmarks in `packages/sim-tests`) and by review. Companion
ADRs: 019 (journal, reports, history), 018 (events), 017 (logistics pipeline). This document turns
the scale target of BUILD_INSTRUCTIONS section 2 into budgets each system must meet.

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

## 2. Target scale

11 groups (1 player, 10 AI), about 30 legal entities; 500 facilities; 300 stores; 50 warehouses;
20 markets x about 35 consumer products = 700 product markets; 60 products; about 3,500 supply
rules; about 800 live shipments; about 300 listings; about 50 contracts.

## 3. Budgets

| Quantity                                         | Budget at target scale                            |
| ------------------------------------------------ | ------------------------------------------------- |
| `step()` mean (no flags)                         | **< 5 ms**                                        |
| `step()` p99, non-month-end                      | < 10 ms                                           |
| `step()` on a month end (reports, consolidation) | < 25 ms                                           |
| Canonical state size                             | **≤ 5 MB**, flat after year 2 (ring buffers full) |
| `hashState`                                      | ≤ 30 ms                                           |
| `snapshot()` / `restore()`                       | ≤ 100 ms / ≤ 400 ms (restore validates with zod)  |
| Journal entries created per tick                 | ≤ 500 (after coalescing)                          |
| `post` calls per tick                            | ≤ 1,500                                           |
| Events per tick                                  | mean < 200; hard cap 5,000 (invariant)            |
| Invariant suite per tick (qa)                    | ≤ 5 ms                                            |
| 20-year seed, one run, invariants every tick     | ≤ 2 minutes                                       |

Per-phase step budget (ms, mean): `apply` 0.1; `macro` 0.15; `production` 1.0; `logistics` 1.6;
`market` 1.0; `finance` 0.2; `close` 0.2 (daily prune) and up to 15 on month ends; `decide` 0.3;
engine overhead 0.3. A system that exceeds its line files a note here before merging.

State budget (canonical JSON, MB): manufacturing 0.75; retail 1.1; logistics 1.5; economy 0.35;
accounting 1.0 (ledgers 0.15, reports 0.5, journal 0.35); finance + ai + hr + core 0.2. Total 4.9.

## 4. What every system must do to stay O(entities) per tick

1. **One pass per record per phase.** Call `sortedKeys(record)` once per phase and reuse the array.
   Never scan a whole record inside a loop over another (`facilitiesOf`, `storesOf`, `loansOf`,
   `marketOfCity`, `listingsFor` are O(n): fine for the UI, forbidden inside per-entity loops).
   Build a transient index once per phase instead (owner to sites, market to stores, product to
   listings, city of holder). Indexes are locals, never state, and their iteration order is never used.
2. **Post per owner, not per site.** Accumulate recurring amounts (operating cost, depreciation,
   sales, COGS, freight, fees) in a local record keyed by owner and post once per owner in
   `sortedKeys` order after the loop. Coalescing is the safety net for what remains.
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

## 6. Journal, reports and history (ADR-019)

- Flow postings coalesce per `(entity, source, memo)` per day; with about 30 entities and about 15
  flow kinds this is about 450 entries per day.
- Flow entries live `flowDays = 3`; discrete entries `discreteDays = 360`; pruning is daily with
  carried-forward openings and the replay identity. Retained: about 1,400 flow entries plus a few
  hundred discrete ones, about 0.35 MB and about 2 ms of hash. For comparison, thirty days coalesced
  at target scale would be about 13,500 entries and about 20 ms per hash; thirty days uncoalesced at
  the measured 522 per tick was 15,700 entries and 24 ms at one third of target scale.
- Reports: 13 months, 8 quarters, 20 years per entity and per group, `byAccount` sparse: about
  0.6 KB per report, about 0.5 MB in total.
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
  afterwards, plus the final tick. Determinism is two runs per seed compared at those points;
  snapshot/restore equivalence at two cut points per seed.
- **Invariants every tick**, as the qa charter requires. Each checker is O(entities) with small
  constants; the replay identity is one pass over the retained journal. Checks that need the previous
  tick keep only the handful of numbers they compare, never a state copy.
- **Seeds run in parallel processes.** Expected wall-clock for M3 (20 seeds, 20 years, two runs
  each): 40 runs x about 100 s = about 70 minutes of CPU, about 10 minutes on eight cores.
- **Benchmarks as tests.** qa keeps the synthetic world generator and adds, as a non-flaky gate with
  2x headroom: mean `step` < 10 ms, state < 10 MB and flat between years 2 and 5, `snapshot()` does
  not throw at tick 7,200, events per tick < 5,000. The tighter numbers of section 3 are reported,
  not gated, until M4 profiling.
- **Seeds must diverge** (`m2-economy.md` section 12): identical hash sequences for two seeds fail.

## 9. Known risks

- The logistics phase is the largest line and the least proven; if rule evaluation exceeds its
  budget, the first lever is evaluating store rules every second day by rule-key parity (a
  deterministic stagger), not caching.
- Month-end closes are spikes by design (reports, consolidation, tax): acceptable for a game clock
  that already pauses the UI for a frame; they are budgeted separately above.
- `restore` validation with zod on a 5 MB state is the slowest operation (hundreds of ms). Loading
  is rare; do not optimise it at the cost of validation.
