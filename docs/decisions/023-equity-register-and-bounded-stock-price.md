# ADR-023: Equity is a share register with founder, public and parent holders; stock price is a bounded relaxation toward a fundamentals value; bonds are deferred

**Status:** Accepted (Milestone 3 design)

## Context

M3 needs share issuance, buybacks, dividends, a stock market, valuation, acquisitions and credit
ratings. A simulated order-driven stock market with investor agents is far beyond what the gameplay
needs and is a notorious source of instability.

## Decision

- **Register.** Each company has `ShareRegister { outstanding, holders, listed, price }`. Holders are
  `'founder'` (the controller's stake in a root company), `'public'` (the NPC float) or a parent
  `CompanyId`. Control is holding more than half of `outstanding`. Cash paid to `founder` or
  `public` leaves the simulated economy; cash raised from `public` enters it.
- **Valuation** (`Valuation`, recomputed quarterly from consolidated reports, cached in state):
  earnings value `max(0, E_ttm) × clamp(1 / (r − g), mMin, mMax)` blended with book equity, floored
  at a fraction of book. Only `+ − × ÷` and clamps.
- **Price** of a listed share relaxes daily toward `valuePerShare × sentiment × (1 + idiosyncratic)`
  with a per-day move cap. Sentiment and idiosyncratic terms are ADR-016 bounded processes. The
  public float is a price-taker: IPO, issuance and buyback execute at the current price with a
  content discount or premium; there is no order book.
- **Acquisitions are conditional tender offers** for control: public acceptance is a clamped linear
  function of the premium, the target's controller answers by command, and nothing is bought unless
  the bidder ends above 50%. A successful offer makes the target a subsidiary (ADR-021). An
  antitrust cap on combined national retail share rejects offers that would create a dominant group.
- **Credit ratings** are a weighted score of ratios from consolidated reports mapped to eight
  grades, moved at most one notch per quarter (straight to `D` on default); the grade sets the loan
  spread.
- **Deferred:** bonds (rated term loans already price credit risk; a bond market adds a second
  price process and little play), minority share purchases in rivals, squeeze-outs, share-for-share
  mergers.

## Consequences

- Every equity figure is bounded by construction: price by the move cap and the bounded target,
  multiples by `[mMin, mMax]`, ratings by the notch limit.
- Dilution, buybacks and dividends act on price only through per-share fundamentals; no hidden
  market-impact model.
- Finance consumes accounting's consolidated statements for valuation and ratings, never private
  copies.
- A player who lists more than half of the company can be taken over; scenarios decide whether that
  ends the game.
