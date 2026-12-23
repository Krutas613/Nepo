# Accounting design (Milestone 2): tax, subsidiaries, consolidation, retention

Owner of the code: `accounting` (`packages/sim/src/accounting`), with one engine item (section 3.1)
and a short finance delta (section 10). Extends `accounting.md`. Companion ADRs: 019 (coalescing,
retention), 020 (shared lots), 021 (entities, groups, consolidation), 017 (the giver posts),
026 (epoch prices). Types: `docs/design/schema-m2.md`.

## 1. Scope

Corporate income tax with loss carryforward per region; subsidiaries with intercompany funding and
transfer pricing; consolidated statements with elimination; a journal that stays bounded for
twenty-year games; the shared lot helpers; the builders M2 systems need. Phases: **`apply`** (new:
the three `company.*` commands and tax payments) and **`close`** (tax provision, reports,
consolidation, retention).

## 2. Chart additions

| Code | Name                           | Type    | `ACCOUNTS.`             | Cash-flow section | Used by                                                              |
| ---- | ------------------------------ | ------- | ----------------------- | ----------------- | -------------------------------------------------------------------- |
| 1215 | Inventory - Warehoused         | asset   | INVENTORY_WAREHOUSE     | operating         | logistics (M2)                                                       |
| 6400 | Research and Development       | expense | RESEARCH                | -                 | manufacturing (M2)                                                   |
| 6500 | Logistics Expense              | expense | LOGISTICS               | -                 | logistics (M2)                                                       |
| 7200 | Dividend Income                | expense | DIVIDEND_INCOME         | -                 | finance (M3, non-group holdings)                                     |
| 7210 | Intercompany Dividend Income   | expense | INTERCO_DIVIDEND_INCOME | -                 | accounting (M2), finance (M3)                                        |
| 7300 | Other Income                   | expense | OTHER_INCOME            | -                 | logistics penalties (M2), debt forgiveness (M3)                      |
| 1850 | Goodwill (reporting only)      | asset   | GOODWILL                | investing         | M3: never posted; consolidated reports show goodwill under this code |
| 3200 | Share Buybacks (contra equity) | equity  | BUYBACKS                | financing         | finance (M3)                                                         |

7200 to 7300 are credit-balance accounts inside the `70xx..75xx` other-income range, like 7100.
The first six are added to `STANDARD_CHART` and to existing ledgers by the v2 to v3 migration; 1850
and 3200 by v3 to v4. Migration steps hard-code the rows from the schema note (the engine cannot
import accounting); accounting ships the test that each hard-coded row equals its `STANDARD_CHART`
row. This is the standing rule for chart additions.

## 3. Entities and groups (ADR-021)

### 3.1 Engine: `COMPANY_SERVICE` (engine agent)

```ts
// engine/core.ts, registered by the built-in core system
type CompanyStatus = 'active' | 'dissolved';
interface CreateCompanyInput {
  name: string;
  controller: CompanyController;
  parentId: CompanyId | null;
  homeCity: CityId | null;
  aiProfileId?: AiProfileId;
}
interface CompanyApi {
  create(input: CreateCompanyInput): DeepReadonly<Company>; // issues co_, foundedTick = tick, status 'active', scenarioIndex null; emits company.founded
  setParent(companyId: CompanyId, parentId: CompanyId | null): void; // InvariantError on a cycle
  setController(companyId: CompanyId, controller: CompanyController): void;
  setStatus(companyId: CompanyId, status: CompanyStatus): void;
  rootOf(companyId: CompanyId): CompanyId; //                  read
  groupOf(rootId: CompanyId): readonly CompanyId[]; //         read: root first, then descendants in sortedKeys order
}
const COMPANY_SERVICE: ServiceKey<CompanyApi>;
```

`Company` gains `status`, `homeCity`, `scenarioIndex: number | null` (index into
`scenario.companies`; set by core `init`) and, in v4, `aiProfileId`. `ingest` rejects a command whose
issuer is not `active` with `issuer_inactive`. `company.rename` is unchanged.

### 3.2 State

```ts
interface TaxLossLayer {
  year: number;
  amount: Money;
} // amount > 0
interface TaxState {
  regionId: RegionId | null;
  provisionedYtd: Money;
  lossLayers: TaxLossLayer[];
} // layers ascending by year
interface EntityLedger {
  /* M1 fields */
  journalOpening: Record<AccountCode, Money>; // net effect of this entity's pruned entries (section 9); sparse
  ownershipBps: number; //      share of this entity held by parentId, 1..10000; 10000 for a root
  investmentCost: Money; //     what the parent carries in 1800 for this entity; 0 for a root
  acquisitionEquity: Money; //  this entity's equity when it joined the group, plus later capital injections
  transferMarkupBps: number; // cost-plus markup this entity charges group members, 0..maxTransferMarkupBps
  tax: TaxState;
}
interface ConsolidatedReport extends PeriodReport {
  members: CompanyId[]; //            root first
  goodwill: Money;
  nonControllingInterest: Money;
  netIncomeToParent: Money;
  intercompanyRevenue: Money;
}
interface GroupLedger {
  rootId: CompanyId;
  reports: ConsolidatedReport[];
}
interface AccountingState {
  entities: Record<CompanyId, EntityLedger>;
  journal: JournalEntry[];
  groups: Record<CompanyId, GroupLedger>; //   only for roots that have at least one subsidiary
  intercompanyLoans: Record<string, Money>; // `${lenderId}:${borrowerId}` -> outstanding (> 0; entry deleted at 0)
  journalPruned: number; //                    entries dropped by retention so far
  coalesce: { tick: number; index: Record<string, number> }; // key -> journal array index, valid for `tick` only
}
```

Content (`data/accounting/`):

```ts
interface TaxRule {
  rate: number /* [0, 0.6] */;
  lossCarryforwardYears: number | null; /* int >= 0; null = unlimited */
}
interface RetentionPolicy {
  flowDays: number /* >= 1 */;
  discreteDays: number /* >= flowDays */;
  monthReports: number /* >= 13 */;
  quarterReports: number /* >= 8 */;
  yearReports: number; /* >= 5 */
}
interface AccountingContent {
  tax: Record<RegionId, TaxRule>;
  defaultTax: TaxRule;
  taxPaymentDay: number; //            1..30, day of the month after each quarter end
  retention: RetentionPolicy; //       defaults 3 / 360 / 13 / 8 / 20
  maxTransferMarkupBps: number; //     default 3000
  maxGroupSize: number; //             default 16 entities per group
}
```

`init`: for each company, the scenario entry is `scenario.companies[company.scenarioIndex]` (no
positional matching); `tax.regionId` is the region of `company.homeCity` or `null` (uses `defaultTax`).

### 3.3 Commands (phase `apply`; accounting is the handler)

| Type                          | Payload                                                                                | Rejections (in order; `{params}`)                                                                                                                                                                                                                                                                                                             | Effect / event                                                                                                                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `company.create_subsidiary`   | `{ companyId, name, capital, homeCity }`                                               | `not_owner`, `invalid_name`, `unknown_city`, `invalid_capital` (< 1), `group_too_large {max}`, `insufficient_cash {capital, cash}`                                                                                                                                                                                                            | `companies.create` (parent's controller); `openEntity`; parent `subsidiaryInvestment(capital)` Dr 1800 / Cr 1000; subsidiary `openingCapital(capital)`; `investmentCost = acquisitionEquity = capital`; `company.subsidiary_created` |
| `company.transfer_cash`       | `{ fromId, toId, amount, kind: 'equity' \| 'loan' \| 'loan_repayment' \| 'dividend' }` | `not_owner` (issuer !== `fromId`), `unknown_company`, `not_same_group`, `invalid_amount` (< 1), `wrong_direction {kind}`, `minority_holders` (dividend with `ownershipBps < 10000`: use M3 `equity.declare_dividend`), `exceeds_loan_balance {balance}`, `insufficient_retained_earnings {distributable}`, `insufficient_cash {amount, cash}` | below; `company.cash_transferred { fromId, toId, amount, kind }`                                                                                                                                                                     |
| `company.set_transfer_markup` | `{ companyId, markupBps }`                                                             | `not_owner`, `invalid_markup {max}`                                                                                                                                                                                                                                                                                                           | set `transferMarkupBps`; `company.transfer_markup_set`                                                                                                                                                                               |

`company.transfer_cash` by kind (both entries posted together; all discretionary):

- `equity` (`fromId` is the parent of `toId`): parent Dr 1800 / Cr 1000; subsidiary Dr 1000 / Cr 3000;
  `investmentCost += amount`, `acquisitionEquity += amount` (goodwill unchanged).
- `loan` (any two members): lender Dr 1900 / Cr 1000; borrower Dr 1000 / Cr 2900;
  `intercompanyLoans[from:to] += amount`. Interest-free.
- `loan_repayment` (`fromId` is the borrower): borrower Dr 2900 / Cr 1000; lender Dr 1000 / Cr 1900;
  reduces `intercompanyLoans[to:from]`.
- `dividend` (`toId` is the parent of `fromId`): subsidiary `dividendPaid` Dr 3100 / Cr 1000; parent
  Dr 1000 / Cr 7210. Limited by `distributable(fromId) = max(0, −balance(3100) − Σ balance(4xxx..7xxx))`.

Tax payment (also `apply`, before commands): on `date.day === taxPaymentDay` in months 1, 4, 7, 10,
for each entity in `sortedKeys`: `due = −balance(2200)`; `due > 0` posts `taxPayment(due)`
Dr 2200 / Cr 1000 (non-discretionary: it may overdraw, and finance sees it the same day);
`due < 0` posts the refund Dr 1000 / Cr 2200.

## 4. Lot helpers (ADR-020; exported from the accounting barrel)

```ts
function emptyLot(): InventoryLot; // { quantity 0, value 0, received 0, issued 0, qualityPoints 0 }
function receiveLot(lot: InventoryLot, quantity: number, cost: Money, qualityPoints: number): void; // InvariantError('lot.bad_receipt')
function issueCostOf(
  lot: Readonly<InventoryLot>,
  quantity: number,
): { cost: Money; qualityPoints: number }; // no mutation
function issueLot(lot: InventoryLot, quantity: number): { cost: Money; qualityPoints: number }; // InvariantError('lot.overissue')
function lotAverageQuality(lot: Readonly<InventoryLot>): number; // qualityPoints / quantity, 50 when empty
function lotInvariantErrors(lot: Readonly<InventoryLot>): string[];
function apportionInteger(total: number, weights: readonly number[]): number[]; // allocateMoney's algorithm for plain integers
function straightLineCharge(cost: Money, usefulLifeMonths: number, accumulated: Money): Money;
```

Issue of `n` from a lot of `q`: `cost = n === q ? value : allocateMoney(value, [n, q − n])[0]`, and
the same split for `qualityPoints`. Receipt requires `0 <= qualityPoints <= 100 × quantity` and no
cost or points without units.

## 5. New builders

All return `JournalEntryInput`. **Flow** builders set `coalesce: true` (section 6); **discrete**
ones do not.

| Builder (flow)                                    | Lines                                                                                                                                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inventoryMove(from, to, amount)`                 | Dr `to` / Cr `from` (any two inventory accounts, COGS or 5900)                                                                                                                                                  |
| `goodsRevenue(account, amount)`                   | Dr 1000 / Cr `account` (4000 or 4900)                                                                                                                                                                           |
| `transitPurchase(amount)`, `freight(amount)`      | Dr 1220 / Cr 1000                                                                                                                                                                                               |
| `logisticsExpense(amount)`                        | Dr 6500 / Cr 1000                                                                                                                                                                                               |
| `researchSpend(amount)`, `marketingSpend(amount)` | Dr 6400 or 6300 / Cr 1000                                                                                                                                                                                       |
| `penaltyPaid(amount)`, `penaltyReceived(amount)`  | Dr 6900 / Cr 1000; Dr 1000 / Cr 7300                                                                                                                                                                            |
| `inventoryLiquidation(account, value, proceeds)`  | Dr 1000 `proceeds`, Dr 6900 `value − proceeds` / Cr `account` `value` (zero legs omitted)                                                                                                                       |
| every M1 flow builder                             | `cashSale`, `retailSale`, `cashPurchase`, `inventoryPurchase`, `productionStart`, `productionComplete`, `internalTransfer`, `inventoryWriteOff`, `depreciation`, `interestAccrual`, `interestIncome`, `payroll` |

| Builder (discrete)                                                                                | Lines                                                                                      |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `assetDisposal(cost, accumulated, proceeds)`                                                      | Dr 1000 `proceeds`, Dr 1590 `accumulated`, Dr 7500 loss (or Cr 7500 gain) / Cr 1500 `cost` |
| `subsidiaryInvestment(amount)`                                                                    | Dr 1800 / Cr 1000                                                                          |
| `intercompanyLoan(amount, side)`, `intercompanyRepayment(amount, side)`                           | section 3.3                                                                                |
| `dividendPaid(amount)`, `dividendReceived(amount, account)`                                       | Dr 3100 / Cr 1000; Dr 1000 / Cr 7200 or 7210                                               |
| `taxProvision(amount)`, `taxProvisionReversal(amount)`, `taxPayment(amount)`, `taxRefund(amount)` | section 7                                                                                  |
| M1 discrete builders                                                                              | `openingCapital`, `capex`, `loanDrawdown`, `loanRepayment`, `closingEntry`                 |

New `SPEND_CLASS` keys: discretionary `freight`, `goodsPurchase`, `research`, `marketing`,
`intercompanyTransfer`, `contractTermination`; non-discretionary `logisticsExpense`, `rent`,
`contractPenalty`, `taxPayment`.

## 6. Journal coalescing (ADR-019)

`JournalEntryInput` gains `coalesce?: boolean`. In `post`, after the unchanged validation:

```
if input.coalesce !== true: append as in M1 (new id, keeps ref)
key = `${entityId}|${input.source}|${input.memo}`
if state.coalesce.tick !== tick: state.coalesce = { tick, index: {} }
i = state.coalesce.index[key]
if i === undefined: append without ref; state.coalesce.index[key] = journal.length − 1
else: for each input line: add its amount to the line of journal[i] with the same account and side, or push it
apply balance += debit − credit per input line (identical in both branches)
```

Balances are always current, so cash reads between postings stay exact and callers change nothing.
`post` returns the stored (possibly merged) entry. Every merged amount is re-checked as a safe
integer. `ledger.posted` is no longer emitted (ADR-018).

## 7. Corporate income tax

Per legal entity, rule `R = content.accounting.tax[tax.regionId] ?? defaultTax`. In `close`, on
`isQuarterEnd`, **before** the month report is built:

```
drop loss layers with year < date.year − R.lossCarryforwardYears     (never when null)
pretaxYtd = −Σ balance over 4000..7599                               // this year's result before tax
taxable   = max(0, pretaxYtd − Σ lossLayers.amount)
taxYtd    = scaleMoney(taxable, R.rate)
delta     = taxYtd − tax.provisionedYtd
delta > 0: post taxProvision(delta)            Dr 7900 / Cr 2200
delta < 0: post taxProvisionReversal(−delta)   Dr 2200 / Cr 7900
tax.provisionedYtd = taxYtd
```

On `isYearEnd`, after the provision and before the closing entry, with `P = pretaxYtd`:
`P < 0` appends `{ year, amount: −P }`; `P > 0` consumes layers oldest first by `min(P, Σ layers)`;
then `provisionedYtd = 0`. Cash moves on the payment day (section 3.3), never in `close`, so
finance's overdraft flags stay exact after every tick. There is no group relief and no deferred tax.

## 8. Period close with consolidation

`close` runs **every tick**: steps 1, 2 and 4 only on `isMonthEnd`, step 3 daily.

1. Per entity (`sortedKeys`): quarter-end tax provision; `month` report; `quarter` report;
   on `isYearEnd` the `year` report, loss layers, closing entry, `yearOpening`; `monthOpening`.
2. Per group root that has a subsidiary (`sortedKeys(groups)`, creating or deleting `GroupLedger`s as
   membership changed): the consolidated `month` report from the members' month reports just
   appended; on quarter and year ends the group's `quarter`/`year` report is `combineReports` of
   its own month reports in the period (membership may have changed; flows still add).
3. Journal pruning, daily; report trimming on month ends (section 9). Reset `coalesce`.
4. `period.closed` per appended entity report and `period.group_closed { rootId, kind, year, month }`
   per group report.

From v3 every `byAccount` record written into a report is **sparse**: accounts whose amount is 0
are omitted, and a missing code means 0 (the rule migrated reports already follow).

Consolidated month report, with `M_e` the member reports, `Σ` over members, `S` the subsidiaries
(members other than the root), `own(s) = s.ownershipBps / 10000`, and `eff(s)` the product of `own`
along the chain to the root (as integer basis points, floored at each step):

```
ICR = −Σ M_e.income.byAccount[4900]          ICD = −Σ M_e.income.byAccount[7210]
revenue = Σ revenue − ICR        cogs = Σ cogs − ICR        grossProfit = Σ grossProfit
opex = Σ opex                    operatingIncome = Σ operatingIncome
otherIncome = Σ otherIncome − ICD            pretaxIncome = Σ pretaxIncome − ICD
incomeTax = Σ incomeTax          netIncome = Σ netIncome − ICD
netIncomeToParent = netIncome − Σ_S (NI_s − scaleMoney(NI_s, eff(s)))
goodwill    = Σ_S (s.investmentCost − scaleMoney(s.acquisitionEquity, own(s)))
assets      = Σ assets − Σ balance[1800] − Σ balance[1900] + goodwill
liabilities = Σ liabilities − (−Σ balance[2900])
equity      = assets − liabilities                                   // total equity, the residual
nonControllingInterest = Σ_S (E_s − scaleMoney(E_s, eff(s)))          // E_s = M_s.balance.equity
cashFlow.* = Σ of the members' figures (no reclassification)
byAccount  = per-account sums, unadjusted, plus balance.byAccount[1850] = goodwill
```

Why it is exact: intercompany sales are eliminated against cost of sales at the transfer price, so
gross profit is the plain sum; `Σ 1900 + Σ 2900 = 0` within a group because every intercompany
posting is paired; equity is the residual, so `assets === liabilities + equity`; member cash flows
each reconcile, so their sum does. For a 100% subsidiary created with capital `C` that has since
earned `R`, `equity = parent equity + R` and goodwill is 0. Accepted simplifications are listed in
ADR-021.

`consolidatedBalanceSheet(rootId)` applies the balance part to live balances.

## 9. Retention (ADR-019)

**Journal, every tick** (step 3 of the close, after the day's last posting): one pass over
`journal`, keeping order. An entry is removed when `entry.tick <= tick − flowDays` (coalesced/flow
entries, `coalesce === true`) or `entry.tick <= tick − discreteDays` (all others). For every
removed entry and each of its lines: `entities[entry.entityId].journalOpening[line.account] += line.debit − line.credit`
(zero results deleted, so the record stays sparse). `journalPruned += removed`.

**Replay identity** (the reason openings are carried; checked by qa every tick):

```
for every entity e and account a:
  (e.journalOpening[a] ?? 0) + Σ over retained entries of e of (debit − credit on a) === e.accounts[a].balance
```

It holds at `init` (empty openings, every balance explained by an entry) and is preserved by `post`
(entry and balance change together, merged or not) and by pruning (what leaves the sum enters the
opening). A balance changed by anything other than `post` breaks it on the same tick, which is what
makes "money moves only through the ledger" testable under pruning. `closeEntity` deletes the
ledger together with its openings; entries of a deleted entity are removed in the same pass.

**Reports, month ends:** per entity and per group keep the last `monthReports`, `quarterReports`,
`yearReports` reports of each kind (order preserved).

Sizing (ADR-019, measured at about 1.5 µs of hash per entry): about 30 legal entities with about 15
flow kinds each give about 450 coalesced entries per day, so `flowDays 3` retains about 1,400
entries (about 2 ms of hash, about 0.35 MB); thirty days would be about 13,500 entries and about
20 ms, hence the default. Discrete entries number tens per company per year. The v2 to v3
migration prunes an existing journal once with the same rule, so old saves shrink on load.

## 10. Service additions and the finance delta

```ts
interface ConsolidatedBalanceSheet extends BalanceSheet {
  members: CompanyId[];
  goodwill: Money;
  nonControllingInterest: Money;
}
interface AccountingApi {
  /* M1 methods */
  openEntity(entityId: CompanyId, parentId?: CompanyId, options?: { ownershipBps?: number }): void;
  setParent(
    entityId: CompanyId,
    parentId: CompanyId | null,
    ownershipBps: number,
    investmentCost: Money,
    acquisitionEquity: Money,
  ): void; // M3 acquisitions
  closeEntity(entityId: CompanyId): void; // InvariantError('accounting.close_nonzero') unless every 1xxx and 2xxx balance is 0; posts one final entry clearing the remaining equity and income balances (they sum to 0), then deletes the ledger and its group
  rootOf(entityId: CompanyId): CompanyId; //                        read
  groupOf(rootId: CompanyId): readonly CompanyId[]; //              read
  consolidatedBalanceSheet(rootId: CompanyId): ConsolidatedBalanceSheet; // read; a single-entity group returns its own sheet
  latestGroupReport(rootId: CompanyId, kind: PeriodKind): ConsolidatedReport | null; // read; single entity: its report wrapped
  groupReports(rootId: CompanyId, kind: PeriodKind, count: number): ConsolidatedReport[]; // read; last `count`, oldest first
  transferPrice(sellerId: CompanyId, cost: Money): Money; //        read: scaleMoney(cost, 1 + transferMarkupBps / 10000)
  intercompanyBalance(lenderId: CompanyId, borrowerId: CompanyId): Money; // read
  distributable(entityId: CompanyId): Money; //                     read
  taxRuleOf(entityId: CompanyId): TaxRule; //                       read
}
```

**Finance in M2** (finance agent; no new document): `assessLoan` takes
`accounting.consolidatedBalanceSheet(rootOf(companyId))` (equity = total equity minus
`nonControllingInterest`), so a subsidiary borrows on the group's strength and group leverage is
what is capped; `minPrincipal`, `minEquity` and `overdraftLimit` are indexed with `inflate`; the
policy rate now moves monthly, and a loan keeps the rate of its issue day; `FinanceApi.nextPayment`
(finance.md) ships. Loans, credit flags and overdraft stay per legal entity.

## 11. Determinism notes

No RNG. `sortedKeys` over entities, groups and members. Integer arithmetic throughout; the only
floats are tax rates and basis-point ratios fed to `scaleMoney`. The coalesce index is state
(services keep nothing between calls, ARCHITECTURE.md section 11) and is valid for one tick.

## 12. Invariants qa will check (`checkLedgerInvariants(state: { accounting; companies; tick }, content)`)

1. M1 ledger invariants on every retained entry and every entity (`Σ balance === 0`).
2. At most one coalesced entry per `(entityId, source, memo)` per tick; every `coalesce.index` value
   points at an entry with that key and tick.
3. Per group: `Σ balance[1900] + Σ balance[2900] === 0`; per entity `balance[1900] === Σ intercompanyLoans[e:*]`
   and `−balance[2900] === Σ intercompanyLoans[*:e]`; both parties of every loan share a root.
4. Per parent: `balance[1800] === Σ investmentCost of its subsidiaries`.
5. `ledger.parentId === companies[entityId].parentId`; roots have `ownershipBps 10000`,
   `investmentCost 0`; `1 <= ownershipBps <= 10000`; `0 <= transferMarkupBps <= max`.
6. Every group report: `assets === liabilities + equity`; `netChange === closingCash − openingCash`;
   `revenue − cogs === grossProfit`; `0 <= nonControllingInterest` when every member's equity is
   non-negative.
7. Tax: `provisionedYtd >= 0`, and 0 after a year-end close; loss layers positive, ascending, inside
   the carryforward window; 4-7xxx balances are 0 after a year end (M1) with the tax entry included.
8. Retention: report counts within policy; no flow entry older than `flowDays` and no entry older
   than `discreteDays`; `journalPruned` never decreases; `byAccount` records hold no zero.
   **Replay identity** (section 9) for every entity and account, every tick. qa additionally keeps
   the previous tick's balances and asserts that every balance change equals the lines posted that
   tick (the journal entries with `tick === state.tick − 1`, read before they can be pruned:
   `flowDays >= 1` guarantees they are still present).
9. Every `active` company has a ledger and every ledger belongs to an `active` company.

## 13. Tests the owner must ship

- Coalescing: two flow postings with the same key merge and balances equal the unmerged result
  (property: any interleaving of flow and discrete postings gives the same balances as M1 posting);
  discrete entries never merge; the index resets across ticks and after pruning.
- Lot helpers: value and quality points are conserved under random receive/issue sequences; issuing
  all moves everything; bad receipts throw.
- `straightLineCharge` equals the `allocateMoney` schedule for random costs and lives.
- Tax: profit year (four provisions sum to `rate × pretax`), loss year (layer created, no tax),
  recovery (layers consumed oldest first), expiry after `lossCarryforwardYears`, mid-year reversal,
  payment and refund on the payment day, two regions with different rates.
- Subsidiary: create, fund by equity and loan, repay, dividend with the distributable limit; every
  rejection code with params.
- Consolidation: parent plus a 100% subsidiary trading at a transfer markup: revenue and COGS are
  eliminated, gross profit and net income equal the sums, `1800/1900/2900` vanish, identity holds;
  a hand-built 60% subsidiary: goodwill, non-controlling interest and `netIncomeToParent`.
- fast-check: random group structures (up to 6 entities, depth 3) and random paired postings keep
  invariants 3, 4 and 6.
- Retention: after 5 simulated years the journal length and report counts are constant from year 2
  on; reports still combine into quarters and years; canonical size of the accounting slice is flat
  between year 2 and year 5.
- Replay identity: holds every tick over 720 ticks of mixed flow and discrete postings with
  `flowDays 1`; a test that writes a balance directly (bypassing `post`) is caught on that tick;
  pruning an entity's last entry leaves `journalOpening === balances`.
- `init` capitalises companies through `scenarioIndex`; a company created mid-run gets no opening
  entry from accounting.
- Determinism and snapshot/restore mid-run, including a snapshot between two coalesced postings.
