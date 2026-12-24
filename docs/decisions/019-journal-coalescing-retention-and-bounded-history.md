# ADR-019: The journal is a short audit window with carried-forward openings; flow postings coalesce; reports and history are bounded rings

**Status:** Accepted (Milestone 2 design; measured inputs from the M1 review)

## Context

State size drives hash, snapshot and save cost. Measured on M1: `step` takes 0.05 to 0.1 ms, about
90% of sweep time is re-hashing the journal, and the journal is 97% of state after five years. A
synthetic world of 10 companies, 200 plants and 100 stores posts 522 entries per tick; `step` stays
at 2 to 3 ms but `snapshot()` throws `RangeError` at tick 4,200 of 7,200 and an M3 sweep
extrapolates to about 17 days. Sealing closed days out of state brought a 20-year seed to about
90 s with a hash on every tick, and daily sealing hashed about six times faster than monthly.
15,700 retained entries cost about 24 ms per hash (roughly 1.5 µs per entry).

Separately, nothing ties balances to the journal today: a balance changed with no entry passed the
whole invariant suite. Pruning must not make "money moves only through the ledger" untestable.
Finally, systems keep only "today" figures: no sales or output history, no per-site profit, and UI
charts restart after a load.

## Decision

- **Carried-forward openings.** Every ledger has `journalOpening: Record<AccountCode, Money>`: the
  net effect of every entry of that entity that has been pruned. The **replay identity** holds for
  every entity and account after every tick:
  `journalOpening[a] + Σ over retained entries of (debit − credit on a) === accounts[a].balance`.
  qa checks it every tick; it is what makes a balance changed outside `post` detectable.
- **Daily pruning, two retention classes.** In `close`, every tick, entries older than their
  retention are removed and their lines added to `journalOpening`. _Flow_ entries are kept
  `retention.flowDays` (default 3); _discrete_ entries `retention.discreteDays` (default 360).
  `journalPruned` counts removals.
- **Coalescing.** A posting from a _flow_ builder (sales, purchases, production, transfers,
  operating cost, depreciation, accruals, freight, payroll, marketing, R&D) merges into the day's
  existing entry with the same `(entityId, source, memo)`: lines summed per `(account, side)`,
  balances updated immediately, no new id, `ref` dropped. _Discrete_ builders (capex, disposals,
  loan draw and repay, tax, dividends, equity, intercompany funding, closing entry) always create
  their own entry and keep `ref`. No API change for callers.
- **Reports** per entity and per group: the last 13 `month`, 8 `quarter` and 20 `year` reports
  (tunable), and `byAccount` records are **sparse** (zero amounts omitted; a missing code means 0)
  and kept only on `month` reports and on each ledger's latest `year` report (quarters and group
  years are combined from months, which keep the detail).
- **Bounded history in state**, monthly resolution only: reference price per product market,
  wholesale and commodity prices and macro indices keep 24 month-end samples; each facility, store
  and warehouse keeps the current month and 12 closed months of `SitePeriod`. Daily-resolution
  series stay a UI buffer that the UI may persist beside the snapshot, never inside `WorldState`.
- **Targets** (`docs/design/performance.md`, re-based on the target-scale prototype of the M2
  proving round): canonical state at target scale ≤ 8 MB at year 20; journal about 0.65 MB of it.
  From year 2 the journal length, the month and quarter report counts and every history length
  are constant for a constant set of entities and sites; **the one permitted growth is one year
  report per ledger per year until `yearReports` is reached** (the year ring fills at year 20, not
  at year 2).

## Consequences

- Sizing at target scale (30 legal entities and 11 groups, measured): 5,380 postings a day
  coalesce into about 490 entries, so 3 days of flows is about 1,565 entries; about 1,230 discrete
  entries are retained as well (monthly loan repayments live 360 days); together about 2,790
  entries and 0.64 MB, flat from year 1 to year 20. Thirty-day flow retention would be about
  14,000 entries even coalesced, which is why the default is 3.
- State is bounded by entity counts, not by years played, in the sense defined under Targets
  (measured: 6.35 MB at year 2, 7.25 MB at year 20, the difference being year reports);
  `snapshot()` cannot outgrow a string.
- The replay identity is exact under coalescing and pruning, with any retention.
- Discrete entries, the ones a player wants to look back on, survive a year at negligible cost.
- Coalesced entries carry no per-site `ref`; per-site figures come from `SitePeriod`.
- A UI ledger view older than `flowDays` is built from the UI's own buffer or from reports.
