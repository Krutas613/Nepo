# Finance design (Milestone 3): equity, stock market, valuation, M&A, ratings, bankruptcy

Owner of the code: `finance` (`packages/sim/src/finance`). Extends `finance.md` (including its
section 6a rulings) and the M2 delta in `m2-accounting-subsidiaries.md` section 10. Companion ADRs:
023 (equity and price), 024 (bankruptcy), 021 (groups), 016 (bounded processes), 014 as corrected,
026 (epoch prices). Types: `docs/design/schema-m3.md`. **Bonds are deferred** (ADR-023): rated term
loans already price credit risk, and a bond market would add a second price process for little play.

## 1. Scope and boundaries

Finance owns loans and credit (M1), and from M3 the share registers, stock prices, valuations,
credit ratings, tender offers, bankruptcy resolution and the founding of entrants. It reads
consolidated statements from `AccountingApi` (never private copies), the policy rate and cycle from
`EconomyApi`, and retail sales tallies from `ctx.state.retail` (antitrust test). It calls
`COMPANY_SERVICE`, `AccountingApi`, and, for liquidation only, `LogisticsApi`, `RetailApi` and
`ManufacturingApi.liquidateOwner` (all earlier in `SYSTEM_ORDER`).

Phases: `apply` (commands) and `finance` (section 5). RNG sub-streams: `sentiment`,
`stock/<companyId>`, `entrants`.

**Debt everywhere in this document** is `bs.liabilities + overdraft`, where `overdraft` is
`Σ max(0, −cash)` over the group's members (finance.md R2; from M2 this is
`ConsolidatedBalanceSheet.overdraft`, `m2-accounting-subsidiaries.md` section 10, never
`max(0, −Σ cash)`); `groupDebt(rootId)` is the one helper.

## 2. Content (`data/finance/`)

```ts
type RatingGrade = 'AAA' | 'AA' | 'A' | 'BBB' | 'BB' | 'B' | 'CCC' | 'D';
const RATING_ORDER: readonly RatingGrade[]; // best to worst, schema constant
interface Bank {
  /* M1 fields */ ratingSpreads: Record<RatingGrade, number | null>;
} // null = no new lending at this grade
interface EquityTunables {
  initialShares: Quantity; // 1,000,000 per company at founding
  ipo: {
    minEquity: Money;
    minQuartersReported: number;
    discount: number;
    maxFloatFraction: number;
  }; // 20,000,000 / 4 / 0.1 / 0.49
  issue: { discount: number; maxFractionPerYear: number; cooldownDays: number }; //                      0.05 / 0.2 / 90
  buyback: { premium: number; maxFractionPerYear: number }; //                                           0.05 / 0.1
  valuation: {
    equityRiskPremium: number;
    leveragePremium: number;
    growthWeight: number;
    growthMax: number;
    minSpread: number;
    multipleMin: number;
    multipleMax: number;
    earningsWeight: number;
    bookFloor: number;
  }; // 0.06 / 0.02 / 0.5 / 0.06 / 0.03 / 4 / 25 / 0.7 / 0.5
  price: {
    lambda: number;
    maxDailyMove: number;
    sentimentCycleSensitivity: number;
    sentimentRho: number;
    sentimentSigma: number;
    sentimentBound: number;
    idioRho: number;
    idioSigma: number;
    idioBound: number;
  }; // 0.1 / 0.08 / 1.5 / 0.97 / 0.01 / 0.25 / 0.95 / 0.01 / 0.2
}
interface RatingTunables {
  weights: { leverage: number; coverage: number; liquidity: number; margin: number }; // sum 1: 0.35 / 0.3 / 0.15 / 0.2
  ranges: {
    leverage: [number, number];
    coverage: [number, number];
    liquidity: [number, number];
    margin: [number, number];
  }; // [bad, good]: [3, 0.25] / [1, 8] / [0, 3] / [-0.05, 0.2]
  minScore: Record<Exclude<RatingGrade, 'D'>, number>; // 90 / 80 / 70 / 58 / 45 / 30 / 0
  initialGrade: RatingGrade; // 'BB' until two quarter reports exist
}
interface MergerTunables {
  offerPeriodDays: number;
  acceptPremiumMin: number;
  acceptPremiumFull: number;
  rebidCooldownDays: number;
  antitrustShareCap: number;
} // 30 / 0.1 / 0.5 / 180 / 0.4
interface BankruptcyTunables {
  graceDays: number;
  restructureExtensionMonths: number;
} // 90 / 24
interface FinanceContent {
  banks: Record<BankId, Bank>;
  equity: EquityTunables;
  rating: RatingTunables;
  merger: MergerTunables;
  bankruptcy: BankruptcyTunables;
}
```

Validation: `multipleMin >= 1`, `multipleMax <= 100`, `minSpread > 0`, `maxDailyMove <= 0.2`, every
bound in `[0, 0.5]`, `acceptPremiumMin < acceptPremiumFull`, `minScore` strictly descending,
`ratingSpreads` non-decreasing from `AAA` to `CCC` where not null; the shipped pack has
`sentimentSigma > 0` and `idioSigma > 0` (seeds must matter).

## 3. State additions (`FinanceState`, schema v4)

```ts
type HolderKey = string; // a CompanyId (the parent), 'founder' or 'public'
interface ShareRegister {
  companyId: CompanyId;
  outstanding: Quantity; //                  >= 1
  holders: Record<HolderKey, Quantity>; //   Σ === outstanding; zero entries deleted
  listed: boolean;
  listedTick: number | null;
  price: Money; //                           per share, >= 1; unlisted: the last valuation per share
  idio: number; //                           |.| <= idioBound
  issuedThisYear: Quantity;
  boughtBackThisYear: Quantity;
  lastIssueTick: number | null;
  dividendsPaid: Money; //                   cumulative
  priceHistory: Money[]; //                  month-end price, oldest first, length <= PRICE_HISTORY_MONTHS
}
interface Valuation {
  tick: number;
  earningsTtm: Money;
  bookEquity: Money;
  growth: number;
  requiredReturn: number;
  multiple: number;
  equityValue: Money;
  perShare: Money;
}
interface CreditRating {
  grade: RatingGrade;
  implied: RatingGrade;
  score: number;
  updatedTick: number;
  leverage: number;
  coverage: number;
  liquidity: number;
  margin: number;
}
interface TenderOffer {
  targetId: CompanyId;
  acquirerId: CompanyId;
  pricePerShare: Money;
  submittedTick: number;
  resolvesTick: number;
  founderResponse: 'pending' | 'accept' | 'reject';
}
interface Loan {
  /* M1 fields */ restructured: boolean;
  defaultedTick: number | null;
}
interface FinanceState {
  loans: Record<LoanId, Loan>;
  credit: Record<CompanyId, CreditState>;
  equity: Record<CompanyId, ShareRegister>; //    every active company
  valuations: Record<CompanyId, Valuation>; //    group roots
  ratings: Record<CompanyId, CreditRating>; //    group roots
  offers: Record<CompanyId, TenderOffer>; //      keyed by target; at most one per target
  bidCooldowns: Record<string, number>; //        `${acquirerId}:${targetId}` -> first tick a new bid is allowed; pruned when passed
  sentiment: { value: number; noise: number };
  entrantDueTick: number | null;
}
```

`init`: every root company gets `{ outstanding: initialShares, holders: { founder: initialShares } }`,
unlisted, `price = 1` until the first valuation; `ratings[root] = initialGrade`; `sentiment { 1, 0 }`.
A subsidiary's register is `{ [parentId]: initialShares }`. Finance creates the register of a company
founded later the first time it sees it in the `finance` phase (same lazy rule as `creditOf`).
Closed loans are deleted 360 ticks after closing (bounded state).

## 4. Commands (phase `apply`)

`loan.request` changes: the spread is `bank.ratingSpreads[rating(root).grade]` (rejection
`rating_too_low {grade}` when null); `spreadTiers` remains only as the leverage cap (its last
`maxLeverage`) and `principal_too_large` is unchanged. `loan.repay` is unchanged.

| Type                      | Payload                                   | Rejections (in order; `{params}`)                                                                                                                                                                                                                                              | Effect / event                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `equity.ipo`              | `{ companyId, shares }`                   | `not_owner`, `not_group_root`, `already_listed`, `invalid_shares` (< 1), `insufficient_equity {equity, min}`, `too_few_reports {have, need}`, `float_too_large {maxShares}` (`shares / (outstanding + shares) > maxFloatFraction`)                                             | price `p = max(1, floor(valuation.perShare × (1 − ipo.discount)))`; `shareIssue(p × shares)` Dr 1000 / Cr 3000; `holders.public += shares`; `listed`; `price = valuation.perShare`; `equity.listed { companyId, shares, price: p, proceeds }`     |
| `equity.issue`            | `{ companyId, shares }`                   | `not_owner`, `not_listed`, `invalid_shares`, `cooldown {untilTick}`, `annual_limit {remaining}`                                                                                                                                                                                | `p = max(1, floor(price × (1 − issue.discount)))`; as above; `equity.issued`                                                                                                                                                                      |
| `equity.buyback`          | `{ companyId, shares }`                   | `not_owner`, `not_listed`, `invalid_shares`, `exceeds_float {public}`, `annual_limit {remaining}`, `insufficient_retained_earnings {distributable}`, `insufficient_cash {cost, cash}`                                                                                          | `cost = ceil(price × (1 + buyback.premium)) × shares`; `shareBuyback(cost)` Dr 3200 / Cr 1000; `outstanding −= shares`; `holders.public −= shares`; `equity.bought_back`                                                                          |
| `equity.declare_dividend` | `{ companyId, perShare }`                 | `not_owner`, `invalid_amount` (< 1), `insufficient_retained_earnings {distributable, total}`, `insufficient_cash {total, cash}`                                                                                                                                                | `total = perShare × outstanding`; payer `dividendPaid(total)`; the parent holder (if any) `dividendReceived(perShare × held, 7210)`; founder and public shares are paid out of the economy; `equity.dividend_paid { companyId, perShare, total }` |
| `ma.tender_offer`         | `{ acquirerId, targetId, pricePerShare }` | `not_owner`, `not_group_root` (acquirer), `unknown_company`, `target_not_root`, `same_group`, `offer_pending`, `cooldown {untilTick}`, `invalid_price` (< 1), `antitrust {share, cap}`, `insufficient_cash {needed, cash}` (`pricePerShare × shares not held by the acquirer`) | store the offer, `resolvesTick = tick + offerPeriodDays`; `ma.offer_made`                                                                                                                                                                         |
| `ma.respond`              | `{ targetId, accept }`                    | `not_owner` (issuer !== `targetId`), `no_offer`, `no_founder_stake`                                                                                                                                                                                                            | set `founderResponse`; `ma.offer_answered`                                                                                                                                                                                                        |
| `ma.withdraw_offer`       | `{ targetId }`                            | `no_offer`, `not_owner` (issuer !== offer's `acquirerId`)                                                                                                                                                                                                                      | delete; cooldown; `ma.offer_failed { reason: 'withdrawn' }`                                                                                                                                                                                       |

Antitrust share: `(R_a + R_t) / R_all`, where `R_x` is last month's store revenue
(`stats.history` last entry) of every store owned by group `x` and `R_all` the total over all
stores; computed by a pure function over `state.retail` and `state.companies`.

## 5. Phase `finance`, in this order

1. **M1 steps** (as corrected by finance.md 6a): overdraft, month-end accrual and scheduled
   payments, with one change: a loan that would become `defaulted` and has `restructured === false`
   is **restructured** instead: `interestCapitalised(accruedInterest)` (Dr 2100 / Cr 2500),
   `outstanding += accruedInterest`, `accruedInterest = 0`,
   `monthsRemaining += restructureExtensionMonths`, `consecutiveMissed = 0`,
   `annualRate += latePenaltySpread` (rounded to the rate grid), `restructured = true`;
   `loan.restructured`. A second failure sets `status 'defaulted'`, `defaultedTick = tick`.
2. **Sentiment** (daily): `noise ← clamp(sentimentRho × noise + sentimentSigma × irwinHall4(rngFor('sentiment')), ±sentimentBound)`;
   `value = round6(1 + sentimentCycleSensitivity × (economy.cycle() − 1) + noise)`.
3. **Quarterly review**, on `date.day === 1` of months 1, 4, 7, 10 (`tick > 0`; the day after the
   quarter's reports closed), per root in `sortedKeys`: valuation (section 6), rating (section 7).
   In month 1 also reset `issuedThisYear` and `boughtBackThisYear`. Unlisted roots take
   `price = valuation.perShare`. On every `isMonthStart` push `price` to `priceHistory` (trim to 24).
4. **Prices** (daily), per listed company in `sortedKeys(equity)`:

```
idio   ← clamp(idioRho × idio + idioSigma × irwinHall4(rngFor('stock/' + companyId)), −idioBound, idioBound)
target = valuation.perShare × sentiment.value × (1 + idio)
next   = price + lambda × (target − price)
price  ← max(1, Math.round(clamp(next, price × (1 − maxDailyMove), price × (1 + maxDailyMove))))
```

5. **Tender offers** with `resolvesTick <= tick` (section 8).
6. **Bankruptcy** (section 9).
7. **Entrants** (section 10).
8. **Flags** re-checked for every company (M1 step 4).

## 6. Valuation (pure `valueCompany`, also behind `FinanceApi.valuation`)

Inputs for root `c`: `Q = accounting.groupReports(c, 'quarter', 8)`, live
`bs = accounting.consolidatedBalanceSheet(c)`, `debt = groupDebt(c)`, `policyRate`, `outstanding`.

```
n   = min(4, Q.length)
E   = n === 0 ? 0 : scaleMoney(Σ netIncomeToParent over the last n quarters, 4 / n)          // TTM, annualised when young
B   = bs.equity − bs.nonControllingInterest
g0  = Q.length === 8 ? (R1 − R0) / max(R0, 1) : 0            // R1, R0: revenue of the last and the previous four quarters
L   = B > 0 ? debt / B : 3
r   = policyRate + equityRiskPremium + leveragePremium × clamp(L − 1, 0, 3)
g   = min(clamp(growthWeight × g0, 0, growthMax), r − minSpread)
multiple    = clamp(1 / (r − g), multipleMin, multipleMax)
equityValue = max(scaleMoney(max(0, B), bookFloor),
                  scaleMoney(scaleMoney(max(0, E), multiple), earningsWeight) + scaleMoney(max(0, B), 1 − earningsWeight))
perShare    = max(1, floor(equityValue / outstanding))
```

`r − g >= minSpread > 0`, so the division is safe; every output is bounded by the clamps. The
`Valuation` record is the due-diligence output shown to a bidder.

## 7. Credit rating (pure `rateCompany`)

With `lin(x, bad, good) = clamp((x − bad) / (good − bad), 0, 1)` and TTM figures from the last four
consolidated quarter reports (fewer than two reports: keep `initialGrade`):

```
leverage  = B > 0 ? debt / B : ranges.leverage[0]     coverage = interestTtm > 0 ? EBIT / interestTtm : ranges.coverage[1]
liquidity = Σ max(0, cash) of the group / max(opexTtm / 12, 1)       margin = EBIT / max(revenueTtm, 1)
score     = 100 × Σ weights.k × lin(k, ranges.k)
implied   = best grade with score >= minScore[grade]
```

`EBIT` is `operatingIncome`, `interestTtm` the movement of `7000`. `grade` moves **at most one notch
per quarterly review** toward `implied`. It becomes `D` immediately (any day) when a loan of the
group is `defaulted` or a member is insolvent, and leaves `D` for `CCC` at the first review after
the cause is cured. `credit.rating_changed { companyId, from, to }`.

## 8. Tender offers (ADR-023)

At resolution, with `ref = target.listed ? register.price : valuations[target].perShare`:

```
premium   = pricePerShare / ref − 1
a         = clamp((premium − acceptPremiumMin) / (acceptPremiumFull − acceptPremiumMin), 0, 1)
tendered  = floor(holders.public × a) + (founderResponse === 'accept' ? holders.founder : 0)
stake     = (holders[acquirerId] ?? 0) + tendered
success   = stake × 2 > outstanding  &&  cash(acquirer) >= pricePerShare × tendered
```

Failure (`insufficient_acceptance`, `unfunded`, or either company no longer an active root:
`target_gone`): nothing is bought, the offer is deleted, the cooldown starts; `ma.offer_failed`.
Success, atomically:

1. Acquirer posts `subsidiaryInvestment(pricePerShare × tendered)`; tendered shares move to
   `holders[acquirerId]`. Sellers are founder or public, so the cash leaves the economy.
2. `companies.setParent(target, acquirer)`; `setController` to the acquirer's controller for the
   target and every descendant.
3. `accounting.setParent(target, acquirer, floor(stake × 10000 / outstanding), investmentCost, acquisitionEquity)`
   with `investmentCost` = everything the acquirer paid for its stake and `acquisitionEquity` = the
   target's consolidated equity attributable to its shareholders at this tick.
4. The target is delisted (`listed = false`; remaining public holders keep their shares and
   dividends as non-controlling interest); its `valuations`/`ratings` entries and pending offers
   are removed.
5. `ma.offer_succeeded { targetId, acquirerId, shares, paid, ownershipBps }`.

Other systems adjust from state on their next phase, with no call from finance: manufacturing merges
a non-root's research into its new root (per track: the higher level, then the higher progress);
the AI drops the absorbed corporation's state (`ai-competitors.md` section 3).

## 9. Bankruptcy (ADR-024)

**Trigger**, per legal entity `e`, checked daily in `sortedKeys`:
`credit[e].insolventSince !== null && tick − insolventSince >= graceDays`, or a loan of `e` with
`defaultedTick !== null && tick − defaultedTick >= graceDays`. This is the bound ADR-014 lacked: an
entity's cash can be below `−overdraftLimit` for at most `graceDays`.

**Resolution** `resolve(e)`, inside this phase, recursive (children of `e` in `sortedKeys` first,
whether or not they triggered):

1. `logistics.liquidateOwner(e)`, `retail.liquidateOwner(e)`, `manufacturing.liquidateOwner(e)`, in
   this order. Afterwards `e` holds no site, stock, shipment, rule, listing or contract.
2. Intercompany loans involving `e` are written off on both sides (creditor Dr 6900 / Cr 1900;
   debtor Dr 2900 / Cr 7300).
3. Bank claims. `C = max(0, cash(e))`. Accrue loan interest to today (`accrueTo`), then pay accrued
   interest (loans and overdraft) and then principal from `C`, pro rata by `allocateMoney` across
   loans; forgive the rest with `debtForgiveness` (Dr 2100 / 2500 / Cr 7300). Negative cash is the
   overdraft itself: `overdraftForgiven` (Dr 1000 / Cr 7300) brings cash to 0. A tax balance in 2200
   is forgiven or written off the same way.
4. Residual cash `R >= 0` is distributed to shareholders by `allocateMoney(R, holdings)`:
   `e` posts Dr 3000 / Cr 1000 `R`; a parent holder posts `investmentLiquidated(investmentCost, received)`
   (Dr 1000 received, Dr 7500 the shortfall or Cr 7500 the excess, Cr 1800 `investmentCost`); founder
   and public shares leave the economy.
5. `accounting.closeEntity(e)`; delete `e`'s loans, credit record, register, valuation, rating, and
   every offer naming `e` (`ma.offer_failed { reason: 'target_gone' }`); `companies.setStatus(e, 'dissolved')`;
   `company.bankrupt { companyId, proceeds, debtForgiven, distributed }`.

A root takes its whole group with it; a subsidiary that triggers alone is resolved alone and its
parent books the loss in step 4. The procedure cannot fail part-way: every posting is
non-discretionary and every service call is total.

## 10. Entrants

When `scenario.rules.entrants.enabled` and the number of active groups with `controller: 'ai'` is
below `minActiveAiGroups`: set `entrantDueTick = tick + delayDays` if null; when due, with three
draws from `rngFor('entrants')` (profile, city, name): `companies.create({ controller: 'ai', parentId: null, homeCity, aiProfileId })`,
`accounting.openEntity`, `openingCapital(inflate(startingCash))`, register, credit record, rating;
`company.entered`; `entrantDueTick = null`. One entrant per due date.

## 11. Service additions

```ts
interface FinanceApi {
  /* M1 + nextPayment */
  register(companyId: CompanyId): DeepReadonly<ShareRegister> | null;
  valuation(rootId: CompanyId): DeepReadonly<Valuation> | null; // last quarterly valuation
  rating(rootId: CompanyId): DeepReadonly<CreditRating> | null;
  offerFor(targetId: CompanyId): DeepReadonly<TenderOffer> | null;
  sentiment(): number;
  marketCap(companyId: CompanyId): Money; // price × outstanding
  groupDebt(rootId: CompanyId): Money; //    consolidated liabilities + Σ member overdrafts
}
```

Pure exports (UI, AI, tests): `valueCompany`, `rateCompany`, `tenderAcceptance(premium, tunables)`,
`antitrustShare(retail, companies, aId, tId)`, `ipoPrice`, `effectiveDebt`, `previewNextPayment`.

## 12. Events (transitions only)

`equity.listed`, `equity.issued`, `equity.bought_back`, `equity.dividend_paid`, `ma.offer_made`,
`ma.offer_answered`, `ma.offer_succeeded`, `ma.offer_failed`, `credit.rating_changed`,
`loan.restructured`, `company.bankrupt`, `company.entered`, plus the M1 loan and credit events.
No daily price event: prices are state.

## 13. Determinism notes

Four draws per tick on `finance/sentiment`, four per listed company per tick on its own stream,
three per entrant; none elsewhere. `Math.round` on price only. Iteration in `sortedKeys`; the
recursion in section 9 visits children in `sortedKeys`. All ratios are floats fed to
`scaleMoney`/clamps; shares, money and counts are integers.

## 14. Invariants qa will check (`checkFinanceInvariants(state: WorldState, content)`)

1. M1 invariants 1 to 4 (`2500`, `2100`, loan bounds, credit flags) and the 6a accrual invariant.
2. Register: `Σ holders === outstanding >= 1`; holder keys are `founder`, `public` or the company's
   `parentId`; `parentId !== null ⇔ holders[parentId] × 2 > outstanding`; accounting's
   `ownershipBps === floor(holders[parentId] × 10000 / outstanding)`; `listed ⇒ parentId === null`;
   `price >= 1`; `|idio| <= idioBound`; `priceHistory.length <= 24`.
3. Price path (qa keeps the previous tick): `|price_t − price_{t−1}| <= maxDailyMove × price_{t−1} + 1`.
4. Valuation: `multipleMin <= multiple <= multipleMax`; `perShare >= 1`; `requiredReturn − growth >= minSpread − 1e-9`.
5. `|sentiment.value − 1| <= sentimentCycleSensitivity × (A + B) + sentimentBound + 1e-6`.
6. Rating: valid grade; between two consecutive reviews it moves at most one notch, except to `D`.
7. Offers: acquirer and target are active roots of different groups; `resolvesTick > submittedTick`;
   no offer survives its `resolvesTick`.
8. **Dissolution is total:** a `dissolved` company has no ledger, loan, credit record, register,
   facility, store, warehouse, shipment, rule, listing, contract, brand, research or AI state; a
   company is never `dissolved` and a parent or holder at once.
9. **Termination and the overdraft bound:** `company.bankrupt` count `<=` companies ever founded; no
   entity satisfies the trigger of section 9 after the `finance` phase; hence
   `insolventSince === null || tick − insolventSince < graceDays` for every entity.
10. Equity accounts: `−balance(3000)` changes only by `shareIssue`, opening capital and liquidation
    (qa checks the IPO test run: proceeds equal the `3000` movement).

## 15. Tests the owner must ship

- Valuation table: profitable, loss-making (book floor), young company (annualised), high leverage
  including an overdrawn group, growth capped by `r − minSpread`; monotone in earnings and in the
  policy rate.
- Price: converges to a constant target within tolerance; never moves more than the cap; stays
  `>= 1`; bounded for 7,200 ticks over random tunables; adding a listed company leaves another's
  series unchanged; two seeds give different price series.
- IPO, issue, buyback, dividend: every rejection with params; ledger effects; register sums;
  dividend to a parent posts 7210 and consolidation eliminates it.
- Rating: grade table at the thresholds; one notch per review; immediate `D` and recovery; the loan
  spread follows the grade and `null` refuses.
- Restructuring once, then default.
- Tender offer: acceptance curve at the corners; conditional failure buys nothing; success makes the
  target a subsidiary with the right `ownershipBps`, goodwill and non-controlling interest in the
  next group report; antitrust rejection; cooldown; hostile success against a rejecting founder with
  a majority float.
- Bankruptcy: a lone company (assets liquidated, bank paid pro rata, remainder forgiven, ledger
  closed at zero, tombstone left); a subsidiary alone (parent books the loss, stays solvent); a root
  with two subsidiaries; a counterparty with an active contract is released without penalty; world
  invariants, including the replay identity, hold on the same tick.
- Chain test: ten companies with contracts and intercompany loans, three forced into insolvency:
  exactly three bankruptcies, no other company's cash changes except by released contracts.
- Entrant founded after the delay with capital, register and rating.
- fast-check: random valid equity and M&A command sequences over 1,440 ticks keep invariants 1 to 9.
- Determinism and snapshot/restore mid-run, including a pending offer.
