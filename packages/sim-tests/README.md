# @nepo/sim-tests

Headless sweeps, the invariant suite, property tests and regression snapshots for the Nepo sim.
Owned by the `qa` agent. Node-only: it may use `performance.now`, `node:fs` etc. It depends only on
`@nepo/sim`.

## Running the sweep

```
pnpm sweep -- --seeds 5 --years 5 --scenario human
```

| Flag                   | Meaning                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- |
| `--seeds N` / `a,b,c`  | `N` seeds `1..N`, or an explicit comma list. Default `5`.                         |
| `--years N`            | Simulated years (360 ticks each). Default `5`.                                    |
| `--scenario`           | `smoke` (default), `empty`, `vertical`, `human` or `fuzz`.                        |
| `--data`               | `vertical`/`human` only: use the real `data/` pack instead of the schema fixture. |
| `--scenario-file path` | With `--data`. Default `data/scenarios/vertical_slice.json`.                      |
| `--hash-every N`       | Hash state every N ticks (default `1`; `0` = final hash only).                    |
| `--check-ownership`    | Enable the engine's slice-ownership check on every step (slower).                 |
| `--no-repeat`          | Skip the second run per seed (the repeat-run hash comparison is on by default).   |
| `--json <path>`        | Write the full result, including metrics, as JSON.                                |
| `--update-snapshots`   | Rewrite that scenario's hashes (pinned scenarios, 5 years, no `--data`, clean).   |

Per seed the sweep: (1) runs the world with every active invariant checked after init and after every
tick, hashing as configured, and keeps a snapshot of the midpoint; (2) runs it again and compares the
hash sequences and final hash; (3) restores that snapshot (through JSON text), steps to the end and
compares with run 1 at every hashed tick and at the end. A step that throws is reported as
`step-threw`. Exit code is 1 on any violation, and the last line is `PASS` or `FAIL`. `--years` below
one tick, a non-integer `--hash-every` and an empty seed list are errors, not passes.

Hashing and the ledger checks walk the whole journal every tick, and journal retention is deferred, so
cost grows quadratically with simulated time. If a longer or busier sweep becomes too slow, a
relaxation (`--hash-every 30`) is an option to propose, not the default.

## Scenarios

| Name       | World                     | Systems              | Commands           |
| ---------- | ------------------------- | -------------------- | ------------------ |
| `smoke`    | `SMOKE_SCENARIO`          | `[accountingSystem]` | none               |
| `empty`    | `EMPTY_SCENARIO`          | `[accountingSystem]` | none               |
| `vertical` | `VERTICAL_SLICE_SCENARIO` | `DEFAULT_SYSTEMS`    | none               |
| `human`    | `VERTICAL_SLICE_SCENARIO` | `DEFAULT_SYSTEMS`    | `src/human-run.ts` |
| `fuzz`     | `FUZZ_SCENARIO`           | `DEFAULT_SYSTEMS`    | `src/fuzz.ts`      |

`src/human-run.ts` is the scripted human run of `docs/design/player-flow.md`; its header lists the
commands by day. It is a pure function of the world, so it continues identically after a restore.
It reads ids and costs from the content pack, so it also runs on `--data`. Plant _i_ supplies store
_i_, at two different prices.

M1 systems draw no random numbers, so in every scenario but `fuzz` all seeds play the same game.
`fuzz` is the one that varies: a command driver with its own RNG, derived from (seed, tick) and never
stored in the world, plays three companies (two short of cash) over a richer content pack (by-product
recipe, shrinkage, inflation, two markets, a city without one), including deliberately wrong
commands.

## Invariants (ARCHITECTURE.md section 13)

| Id                     | Check                                                                                                                                                           | Status                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `1-ledger`             | Entries balanced, Σ balance === 0; balances, openings and reports equal the journal, also tick by tick                                                          | active                       |
| `2-balance-sheet`      | A = L + E (helper and raw balances); cash flow adds up; the latest month, quarter and year closes exist                                                         | active                       |
| `3-non-negative`       | No negative quantity (lots, shelves, WIP, tallies); cash < 0 only if the credit record says overdrawn                                                           | active                       |
| `4-goods-conservation` | `received - issued === quantity` per lot; withdrawn === received; lot counters === events; consumption and output === recipes; day tallies === the tick's sales | active (no transit until M2) |
| `5-finite`             | No `NaN`, `Infinity` or `-0` (same walk as the tick's hash)                                                                                                     | active                       |
| `6-hash-stability`     | Identical hash sequence across repeat runs; snapshot/restore equivalence                                                                                        | active                       |
| `7-economic-sanity`    | Bounded volatility, no collapse, no runaway inflation                                                                                                           | stubbed until M2             |
| `8-year-end-close`     | On the first tick after a year end, every 4xxx-7xxx account is 0                                                                                                | active                       |
| `9-ppe`                | Σ facility + store cost === a1500; Σ accumulated depreciation === -a1590, per entity                                                                            | active                       |
| `10-seller-capture`    | No store sells more than `floor(demandToday x g(price / reference))`                                                                                            | active                       |
| `d-economy`            | `checkEconomyInvariants` (price level bands, demand and tally bounds)                                                                                           | active                       |
| `d-manufacturing`      | `checkManufacturingInvariants` (lots, capacity, storage, a1200/a1205/a1210)                                                                                     | active                       |
| `d-retail`             | `checkRetailInvariants` (shelves, capacity, a1230)                                                                                                              | active                       |
| `d-finance`            | `checkFinanceInvariants` (a2500, a2100, loans, credit flags)                                                                                                    | active                       |

Stubs are reported as SKIPPED, never green. Invariants must never be weakened or deleted to make a
run pass: a failure is routed to the `owner` of the invariant and the entity in the violation.

The event side of `4-goods-conservation` (`src/goods.ts`) and the tick-by-tick side of `1-ledger`
(`src/ledger-tally.ts`) accumulate from tick 0, so they run in sweeps and tests that observe every
tick, not on an arbitrary restored world.

## Metrics

Per seed (`metrics` in `--json`; printed for worlds with `DEFAULT_SYSTEMS`):

- `referencePrice`, `priceLevel` per market/product and `commodityPrice`: min, max, last,
  `volatility` = standard deviation of the daily log change.
- `utilisation`: batches started / capacity over operating facility-days.
- `unitsSold`: total, mean per day with an operating store, best day.
- `cash` per company: start, min (and its tick), max, last, loan debt.
- `events`: counts by type; rejections and production starvation also by code.
- `payback`: first tick at which the player's cumulative operating cash flow (cash change excluding
  capex and loan principal) reaches cumulative capex, with the month counted from tick 0.
- `totalCash`, `journalEntries`, `reports`, `companies`.

## Tests

`pnpm --filter @nepo/sim-tests test`: exit criteria (one `exit-*.test.ts` per group so they run in
parallel, pinned hashes included), the scripted human run's M1 assertions, snapshot equivalence,
slice ownership, corruption tests (`invariants.test.ts`) and mutation tests (`mutations.test.ts`)
proving the invariants can fail, the fuzz scenario's reach, the runner's own guards, fast-check
determinism properties and a one-year `--data` check.

The exit criteria cover 5 seeds x 5 years on `smoke`, `empty`, `smoke` with `DEFAULT_SYSTEMS` and
`vertical`. `human` runs one seed for 5 years and derives the other four pinned hashes, after
asserting that the seeds play one game; `fuzz` runs 5 seeds x 1 year. The CI sweep job runs every
scenario at 5 seeds x 5 years and compares the pinned hashes. The sweep of one seed for 5 years takes
about 55 s (`human`) and 100 s (`fuzz`) on a shared 4-core machine.

## Regression hashes

`src/regression/hashes.json` holds the final state hash per scenario (`smoke`, `vertical`, `human`,
`fuzz`) and seed (1..5, 5 years). A changed hash means observable sim behaviour changed. That is
sometimes intended, but it must be a deliberate, reviewed update: state the cause, then run
`pnpm sweep -- --seeds 5 --years 5 --scenario <name> --update-snapshots`, which refuses a run with any
violation. Without that flag, a 5-year sweep on the default content reports a differing hash as a
`regression-hash` violation. Never update it to silence an unexplained change.

| Update       | Cause                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1           | REQ-002: schema v2 (typed slices, `aNNNN` codes) changed every hash. Added `vertical`, `human`.                                                                                                               |
| M1 follow-up | `human`: retail `unmetToday` from per-offer unfilled demand (ops-3), manufacturing no longer sets `starvedReason: capacity` (ops-10), and the script builds a second store (ops-11). Added `fuzz` (engine-1). |

The content of the schema fixtures is part of the `vertical`, `human` and `fuzz` hashes, so a change
to `M1_CONTENT_PACK` also moves them. `data/` does not (`--data` runs are never snapshotted).
