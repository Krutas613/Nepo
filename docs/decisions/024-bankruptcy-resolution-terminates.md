# ADR-024: Bankruptcy is an atomic liquidation with no contagion channel

**Status:** Accepted (Milestone 3 design)

## Context

M3 must run ten AI corporations for twenty years without a mass-bankruptcy spiral. M1 only flags
`credit.insolvent`; nothing resolves it, so an insolvent company accrues overdraft interest forever.
A resolution that sells assets over time, leaves receivables unpaid or charges contract penalties to
counterparties can push healthy companies under and chain.

## Decision

- **Trigger (per legal entity, liquidity-based only):** `insolventSince` set continuously for
  `bankruptcyGraceDays`, or a loan `defaulted` (after its one automatic restructuring) for the same
  period. Negative equity alone never triggers; a non-cash write-off therefore cannot bankrupt
  anyone.
- **Resolution is atomic, inside one `finance` phase**, children before parents:
  1. `liquidateOwner(companyId)` on logistics, retail and manufacturing (in that order): contracts
     terminate **without penalty to either side**, rules and listings are removed, shipments,
     inventory and sites are sold to the NPC liquidator at their content salvage fractions (goods:
     the fraction of the lower of carrying value and wholesale value, `logistics.md` section 5);
     each system posts its own proceeds and losses.
  2. Waterfall from the resulting cash: accrued interest and overdraft, loan principal pro rata,
     intercompany payables, then shareholders pro rata. Unpaid bank debt is forgiven (the NPC bank
     absorbs it); unpaid intercompany balances are written off on both sides.
  3. The ledger is closed with every balance at zero and deleted; the share register, credit record,
     AI state and research are removed; `Company.status = 'dissolved'`.
- A bankrupt **root** takes its subsidiaries with it; a bankrupt **subsidiary** is liquidated alone
  and its parent writes off the investment (limited liability).
- **Entrants.** If the scenario enables it, finance founds a new AI corporation with NPC-funded
  capital after a delay whenever the number of active AI groups is below the scenario minimum.

## Consequences

- Creditors of a failed company are NPCs, trade settles in cash at dispatch (ADR-017), and
  counterparties are released rather than penalised, so one failure cannot cause another. The number
  of bankruptcies is bounded by the number of companies ever founded.
- A failure removes capacity, which raises prices for survivors: the feedback is stabilising.
- Attrition cannot end in monopoly when entrants are enabled.
- Liquidating healthy subsidiaries of a failed root destroys value that a real receiver would sell
  as a going concern. Accepted for a clean, single-tick termination.
- Every system must ship `liquidateOwner`; it reuses the M2 close/disposal path.
