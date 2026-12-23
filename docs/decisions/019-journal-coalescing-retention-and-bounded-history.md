# ADR-019: The journal coalesces flow postings per day and is pruned; reports and history are bounded rings

**Status:** Accepted (Milestone 2 design)

## Context

State size drives hash, snapshot and save cost. The M1 journal is append-only with one entry per
posting: at target scale about 5,000 entries per day, 36 million over 20 years. Reports are
append-only too (17 per entity per year, each with two per-account records). Meanwhile systems keep
only "today" figures, so there is no sales or output history, no per-site profit, and UI charts
restart after a load.

## Decision

- **Coalescing.** A posting whose builder is a *flow* builder (sales, purchases, production,
  transfers, operating cost, depreciation, accruals, freight, payroll, marketing, R&D) is merged
  into the day's existing entry with the same `(entityId, source, memo)`: lines are summed per
  `(account, side)`, balances update immediately, no new entry id is issued, `ref` is dropped.
  *Discrete* builders (capex, disposals, loan draw/repay, tax, dividends, equity, intercompany
  funding, closing entry) always create their own entry and keep `ref`. No API change for callers.
- **Journal retention.** At month-end close, entries older than
  `content.accounting.retention.journalDays` (default 30) are dropped; `journalPruned` counts them.
  Balances and reports are the durable record; the journal is a recent audit window.
- **Report retention** per entity and per group: the last 13 `month`, 8 `quarter` and 20 `year`
  reports (tunable). Older ones are dropped at close.
- **Bounded history in state**, monthly resolution only: reference price per product-market,
  wholesale and commodity prices and macro indices keep 24 month-end samples; each facility, store
  and warehouse keeps the current month, and 12 closed months of `SitePeriod` figures (units,
  revenue, cost, operating cost). Daily-resolution series stay a UI buffer; the UI may persist its
  buffer beside the snapshot in its own save envelope (M4), never inside `WorldState`.
- **Targets** (`docs/design/performance.md`): canonical state at target scale after 20 years
  ≤ 10 MB; it must not grow with elapsed time once every ring is full.

## Consequences

- State is bounded by entity counts, not by years played.
- `checkLedgerInvariants` checks every retained entry; older entries are covered by the per-entity
  `Σ balance === 0` identity and by the reports' reconciliation.
- Coalesced entries have no per-facility `ref`; per-site figures come from `SitePeriod`, not from
  the journal.
- The AI and valuation read monthly history from state, which keeps them deterministic across
  save/load.
