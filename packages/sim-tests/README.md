# @nepo/sim-tests

Headless sweeps, the invariant suite, property tests and regression snapshots for the Nepo sim.
Owned by the `qa` agent. Node-only: it may use `performance.now`, `node:fs` etc. It depends only on
`@nepo/sim`.

## Running the sweep

```
pnpm sweep -- --seeds 5 --years 5 --scenario human
```

| Flag                   | Meaning                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| `--seeds N` / `a,b,c`  | `N` seeds `1..N`, or an explicit comma list. Default `5`.                                 |
| `--years N`            | Simulated years (360 ticks each). Default `5`.                                            |
| `--scenario`           | `smoke` (default), `empty`, `vertical` or `human`.                                        |
| `--data`               | `vertical`/`human` only: use the real `data/` pack instead of the schema fixture.         |
| `--scenario-file path` | With `--data`. Default `data/scenarios/vertical_slice.json`.                              |
| `--hash-every N`       | Hash state every N ticks (default `1`; `0` = final hash only).                            |
| `--check-ownership`    | Enable the engine's slice-ownership check on every step (slower).                         |
| `--no-repeat`          | Skip the second run per seed (the repeat-run hash comparison is on by default).           |
| `--json <path>`        | Write the full result, including metrics, as JSON.                                        |
| `--update-snapshots`   | Rewrite that scenario's hashes (`smoke`/`vertical`/`human`, 5 years, no `--data`, clean). |

Per seed the sweep: (1) runs the world with every active invariant checked after init and after every
tick, hashing as configured; (2) runs it again and compares the hash sequences and final hash;
(3) snapshots at the midpoint through JSON text, restores, and compares hashes tick by tick. A step
that throws is reported as `step-threw`. Exit code is 1 on any violation, and the last line is `PASS`
or `FAIL`.

Cost per seed for 5 years with per-tick hashing: about 2 s (`smoke`), 50 s (`human`). Hashing and the
ledger check walk the whole journal every tick, and journal retention is deferred, so cost grows
quadratically with simulated time. If a longer or busier sweep becomes too slow, a relaxation
(`--hash-every 30`) is an option to propose, not the default.

## Scenarios

| Name       | World                     | Systems              | Commands           |
| ---------- | ------------------------- | -------------------- | ------------------ |
| `smoke`    | `SMOKE_SCENARIO`          | `[accountingSystem]` | none               |
| `empty`    | `EMPTY_SCENARIO`          | `[accountingSystem]` | none               |
| `vertical` | `VERTICAL_SLICE_SCENARIO` | `DEFAULT_SYSTEMS`    | none               |
| `human`    | `VERTICAL_SLICE_SCENARIO` | `DEFAULT_SYSTEMS`    | `src/human-run.ts` |

`src/human-run.ts` is the scripted human run of `docs/design/player-flow.md`; its header lists the
commands by day. It is a pure function of the world, so it continues identically after a restore.
It reads ids and costs from the content pack, so it also runs on `--data`.

## Invariants (ARCHITECTURE.md section 13)

| Id                     | Check                                                                                                 | Status                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------- |
| `1-ledger`             | Per-entity Σ balance === 0; every entry balanced (`checkLedgerInvariants`)                            | active                       |
| `2-balance-sheet`      | A = L + E (helper and raw balances); `netChange === closing - opening` and identity on every report   | active                       |
| `3-non-negative`       | No negative quantity (lots, shelves, WIP, tallies); cash < 0 only if the credit record says overdrawn | active                       |
| `4-goods-conservation` | `received - issued === quantity` per lot; withdrawn === received on shelves; lot counters === events  | active (no transit until M2) |
| `5-finite`             | No `NaN`, `Infinity` or `-0` (same walk as the tick's hash)                                           | active                       |
| `6-hash-stability`     | Identical hash sequence across repeat runs; snapshot/restore equivalence                              | active                       |
| `7-economic-sanity`    | Bounded volatility, no collapse, no runaway inflation                                                 | stubbed until M2             |
| `8-year-end-close`     | On the first tick after a year end, every 4xxx-7xxx account is 0                                      | active                       |
| `9-ppe`                | Σ facility + store cost === a1500; Σ accumulated depreciation === -a1590, per entity                  | active                       |
| `d-economy`            | `checkEconomyInvariants` (price level bands, demand and tally bounds)                                 | active                       |
| `d-manufacturing`      | `checkManufacturingInvariants` (lots, capacity, storage, a1200/a1205/a1210)                           | active                       |
| `d-retail`             | `checkRetailInvariants` (shelves, capacity, a1230)                                                    | active                       |
| `d-finance`            | `checkFinanceInvariants` (a2500, a2100, loans, credit flags)                                          | active                       |

Stubs are reported as SKIPPED, never green. Invariants must never be weakened or deleted to make a
run pass: a failure is routed to the `owner` of the invariant and the entity in the violation.

The event side of `4-goods-conservation` (`src/goods.ts`) tallies `production.completed`,
`commodity.purchased`, `store.restocked` and `store.sold` from tick 0, so it runs in sweeps and tests
that observe every tick, not on an arbitrary restored world.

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

`pnpm --filter @nepo/sim-tests test`: exit criteria (5 seeds x 5 years on `smoke`, `empty`, `smoke`
with `DEFAULT_SYSTEMS`, `vertical`, `human`), the scripted human run's M1 assertions, snapshot
equivalence, slice ownership, corruption tests proving the invariants can fail, fast-check
determinism properties, a one-year `--data` check and the regression snapshot.

## Regression hashes

`src/regression/hashes.json` holds the final state hash per scenario (`smoke`, `vertical`, `human`)
and seed (1..5, 5 years). A changed hash means observable sim behaviour changed. That is sometimes
intended, but it must be a deliberate, reviewed update: state the cause, then run
`pnpm sweep -- --seeds 5 --years 5 --scenario <name> --update-snapshots` (or `UPDATE_SNAPSHOTS=1 pnpm
--filter @nepo/sim-tests test regression`). Never update it to silence an unexplained change.

| Update | Cause                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------- |
| M1     | REQ-002: schema v2 (typed slices, `aNNNN` codes) changed every hash. Added `vertical`, `human`. |

The content of the schema fixtures is part of the `vertical` and `human` hashes, so a change to
`M1_CONTENT_PACK` also moves them. `data/` does not (`--data` runs are never snapshotted).
