# ADR-018: Events report transitions, not flows; rejections carry structured parameters

**Status:** Accepted (applies from schema v3 / Milestone 2). Refines ADR-007.

## Context

M1 emits an event for every posting (`ledger.posted`), every store-product sale (`store.sold`), every
restock, purchase and completed batch. At target scale (500 facilities, 300 stores, 11 companies)
that is several thousand events per tick: allocation cost inside the 5 ms step budget, and a UI ring
buffer of 10,000 that turns over every two or three ticks. Every one of those events duplicates a
number already in state. Separately, `command.rejected.reason` is prose with raw minor units that
the UI rewrites by regex.

## Decision

- **An event reports a transition**: a command outcome, or a change in the discrete state of an
  entity (ordered, completed, closed, defaulted, rating changed, contract signed, rule started
  failing). A **flow** is anything that recurs per entity per day in steady state (a sale, a
  posting, a delivery, a purchase, a completed batch, an accrual). **Flows are never events.** They
  are recorded in state as today/month tallies and bounded history (ADR-019), which is also the only
  place the AI may read them.
- Retired in schema v3: `ledger.posted`, `store.sold`, `store.restocked`, `commodity.purchased`,
  `production.completed`. `production.starved` becomes edge-triggered (emitted when
  `starvedReason` changes to a non-null value). Status-like conditions use the same edge rule
  (`supply.rule_failed`).
- **Budget:** steady-state events per tick at target scale are `O(commands + transitions)`; qa
  asserts a mean below 200 and a hard cap of 5,000 per tick in sweeps.
- **Rejections are structured.** `command.rejected.payload` gains
  `params: Record<string, string | number>` (money as integer minor units, ids as strings).
  `code` is the stable key, `params` the data, `reason` remains developer prose and is not for
  display. `ctx.reject(command, code, reason, params?)`; every design doc's rejection table names
  the params of each code.
- **M1 meanwhile:** consumers filter. The UI drops `ledger.posted` from its ring buffer today.

## Consequences

- The UI event log becomes a readable history of things that happened; live figures come from state.
- Owner tests that asserted on flow events assert on tallies instead.
- `ctx.events` is small, so the AI reading it in `decide` is cheap; the AI needs no flow event
  because every flow has a tally.
- A subscriber that wants a per-sale feed derives it by diffing tallies between ticks.
