# ADR-021: Companies are legal entities in groups; the issuer is the acting entity; consolidation is computed, not posted

**Status:** Accepted (Milestone 2 design; M3 acquisitions use the same model)

## Context

M2 adds subsidiaries with consolidated statements; M3 adds acquisitions that turn a rival into a
subsidiary, possibly partly owned. Every command handler checks `owner === issuer`. `state.companies`
belongs to the engine's `core` system, which cannot import accounting. Accounting's `init` matches
opening capital to companies by scenario array index, which breaks once companies are founded
mid-game.

## Decision

- **A company is a legal entity** with its own ledger, cash, credit record and tax position.
  `Company.parentId` is the controlling parent; a **group** is a root and its descendants; a group
  shares one `controller` (`player`, `ai`).
- **The issuer of a command is the entity that acts.** A controller may issue as any active company
  in its group; handlers keep the plain `owner === issuer` check and never walk the parent chain.
  The engine rejects, at `ingest`, any issuer that is not `active` (`issuer_inactive`), and in
  `decide` accepts only issuers whose `controller` is `ai`. Which AI corporation issues for which
  group is the AI system's own discipline, asserted by qa.
- **Companies are created and re-parented only through the engine's `COMPANY_SERVICE`**
  (`create`, `setParent`, `setController`, `setStatus`, `rootOf`, `groupOf`), called by accounting
  (subsidiaries) and finance (acquisitions, entrants, dissolution). `Company` gains `status`,
  `homeCity`, `scenarioIndex` and (M3) `aiProfileId`. Accounting's `init` reads the scenario entry
  through `scenarioIndex`; a company founded later is capitalised by its founder's own postings.
- **Ownership** is `EntityLedger.ownershipBps` (integer basis points held by the parent), with
  `investmentCost` and `acquisitionEquity` recorded on the subsidiary's ledger. M2 creates only
  100% subsidiaries; M3 tender offers create partial ones.
- **Consolidation is computed at close, never posted.** A group report is the line-by-line sum of
  member reports minus eliminations identified by account: `1800` against subsidiary equity (with
  goodwill `= investmentCost − ownership × acquisitionEquity`), `1900` against `2900`, `4900`
  against cost of sales, `7210` intercompany dividends. Total equity is the residual, so
  `assets === liabilities + equity` holds exactly; non-controlling interest is reported inside it.
- **Accepted simplifications:** unrealised intercompany profit in inventory is not eliminated
  (bounded by the wholesale value of the goods, because `transferPrice` is capped there);
  consolidated cash-flow sections are plain sums of member sections; intercompany loans bear no
  interest; tax is per legal entity with no group relief.
- **Transfers cannot manufacture value.** The markup cap alone does not bound unrealised profit:
  it compounds with every hop (20 hops at 30% raised group assets by 311M on 2M of goods, and
  closing the holder then paid out 30% of that as cash). Two rules close this:
  `transferPrice(sellerId, cost, marketValue) = min(cost × (1 + markup), max(cost, marketValue))`
  with `marketValue` the wholesale value of the goods, and every liquidation of goods pays
  `goodsSalvageFraction × min(carrying value, wholesale value)`.
- **Group debt counts every member's overdraft.** The consolidated balance sheet reports
  `overdraft = Σ max(0, −cash(member))`; summing cash first would hide one member's overdraft
  behind another's cash while overdrafts stay per legal entity.

## Consequences

- No handler changes for authority; subsidiaries work with M1 command semantics.
- Transfer pricing between entities in different tax regions has a real, bounded effect.
- Finance underwrites from the group's consolidated balance sheet without private copies.
- A dissolved company stays in `state.companies` as a tombstone (`status: 'dissolved'`); its ledger
  and every other record are deleted, so state stays bounded.
