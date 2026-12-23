# Schema request: Milestone 3 (REQ-006, consolidated)

Requested by: architect, for finance, ai-competitors, hr (typed ahead of M4), engine, accounting,
game-design, ui, qa. Type: **breaking** (`SCHEMA_VERSION` 3 -> 4). Conventions as REQ-005. Slice
interfaces are specified in the system documents and are part of this request: `m3-finance.md`
section 3, `ai-competitors.md` section 3, `hr.md` section 3.

## 1. `ids.ts`

```ts
type AiProfileId, AiDifficultyId, SkillId; // authored slugs, + cast helpers + *Schema
const HOLDER_KEY_PATTERN = /^(founder|public|co_[0-9]{6,})$/; // ShareRegister.holders keys
```

No new `EntityKind`: registers, ratings, valuations and offers are keyed by `CompanyId`.

## 2. `content.ts`

Types exactly as in `m3-finance.md` section 2 (`RatingGrade`, `RATING_ORDER`, `Bank.ratingSpreads`,
`EquityTunables`, `RatingTunables`, `MergerTunables`, `BankruptcyTunables`, `FinanceContent`),
`ai-competitors.md` section 2 (`AiProfile`, `AiDifficulty`, `AiDecisionClass`, `AiTunables`,
`AiContent`) and `hr.md` section 2 (`Skill`, `StaffRequirement`, `HrTunables`, `HrContent`, and the
optional `staff` on `FacilityType`, `StoreFormat`, `WarehouseType`), plus:

```ts
interface ContentPack {
  /* v3 */ ai: AiContent;
  hr: HrContent;
}
interface ContentFiles {
  /* v3 keys */ equity: unknown;
  rating: unknown;
  merger: unknown;
  bankruptcy: unknown;
  aiProfiles: unknown;
  aiDifficulties: unknown;
  aiTunables: unknown;
  skills: unknown;
  hrTunables: unknown;
}
```

Files: `data/finance/{equity,rating,merger,bankruptcy}.json`,
`data/ai/{profiles,difficulty,tunables}.json`, `data/hr/{skills,tunables}.json`.

Neutral defaults (a v3 pack is a valid v4 pack): `finance.equity`, `rating`, `merger`, `bankruptcy`
take the values written beside each field in `m3-finance.md` section 2; `Bank.ratingSpreads`
defaults to the bank's last spread tier for every grade from `AAA` to `B`, `null` for `CCC` and `D`;
`ai` is `{ profiles: {}, difficulties: {}, tunables: <values in ai-competitors.md section 2> }`;
`hr` is `{ skills: {}, tunables: <values in hr.md section 2> }`. Cross-references: every profile and
difficulty id used by a scenario exists; `entrantNames` distinct; `StaffRequirement.skill` exists.

## 3. `company.ts` and `scenario.ts`

```ts
interface Company {
  /* v3 */ aiProfileId?: AiProfileId;
} // set for AI roots; absent otherwise

interface ScenarioCompany {
  name: string;
  controller: ScenarioController;
  startingCash: Money;
  homeCity?: CityId; // existing
  aiProfileId?: AiProfileId; // required when controller === 'ai' and content.ai.profiles is non-empty
}
interface EntrantRule {
  enabled: boolean;
  minActiveAiGroups: number;
  delayDays: number;
  startingCash: Money;
  profileIds: AiProfileId[];
}
interface ScenarioRules {
  aiDifficulty: AiDifficultyId | null; //   null = AI corporations are inert (no `ai` content)
  entrants: EntrantRule;
  playerTakeoverEndsGame: boolean; //       read by the UI; the sim keeps running either way
}
interface ScenarioFeatures {
  hr: boolean;
}
interface ScenarioGoal {
  id: string;
  kind: 'net_worth' | 'revenue_share' | 'survive' | 'market_cap';
  target: number;
  byTick: number | null;
} // evaluated by the UI and game-design tools, never by a system
interface Scenario {
  /* existing */ rules: ScenarioRules;
  features: ScenarioFeatures;
  goals: ScenarioGoal[];
}
```

Defaults when absent: `rules = { aiDifficulty: null, entrants: { enabled: false, minActiveAiGroups: 0, delayDays: 360, startingCash: 0, profileIds: [] }, playerTakeoverEndsGame: true }`,
`features = { hr: false }`, `goals = []`. Refinements: an AI company's `homeCity` is required when
profiles exist; `aiDifficulty` and every `profileId` resolve; at most one `player` company; total
starting cash including `entrants.startingCash` stays under the ADR-002 ceiling. Scenarios with
several companies are already expressible (the array); core sets `Company.aiProfileId` from the
scenario entry.

Fixtures: `M3_CONTENT_PACK` (three products in a chain, two cities, two profiles, one difficulty)
and `DUEL_SCENARIO` (player plus two AI companies) for unit tests without file I/O.

## 4. `world.ts`

`TypedSliceSystemId` gains `ai` and `hr`; `WorldState` gains `ai: AiState` and `hr: HrState`;
`EMPTY_AI_STATE = { corps: {}, nextOrdinal: 0 }`, `EMPTY_HR_STATE = { markets: {}, staff: {}, managers: {} }`
join `EMPTY_TYPED_SLICES`. `UntypedSlices` becomes empty: after v4 every `SystemId` has a typed
slice and `WorldStateSchema` accepts no untyped key (test systems register under `hr` or `ai` with
the typed empty value, or use the engine testkit's own keyless systems).

`finance.ts`: the v4 `FinanceState`, `ShareRegister`, `Valuation`, `CreditRating`, `TenderOffer`,
`Loan.restructured`, `Loan.defaultedTick`; refinements: `Σ holders === outstanding`, holder keys
match `HOLDER_KEY_PATTERN`, `price >= 1`, histories bounded.

## 5. `commands.ts` (additive)

```ts
'equity.ipo'              { companyId: CompanyId; shares: Quantity }
'equity.issue'            { companyId: CompanyId; shares: Quantity }
'equity.buyback'          { companyId: CompanyId; shares: Quantity }
'equity.declare_dividend' { companyId: CompanyId; perShare: Money }
'ma.tender_offer'         { acquirerId: CompanyId; targetId: CompanyId; pricePerShare: Money }
'ma.respond'              { targetId: CompanyId; accept: boolean }
'ma.withdraw_offer'       { targetId: CompanyId }
'hr.set_wage_offer'       { siteId: HolderId; multiplier: number }
'hr.set_managers'         { companyId: CompanyId; headcount: Quantity }
```

Handlers: finance (`equity.*`, `ma.*`), hr (`hr.*`). The AI handles none.

## 6. `events.ts` (additive)

```ts
'equity.listed'          { companyId: CompanyId; shares: Quantity; price: Money; proceeds: Money }
'equity.issued'          { companyId: CompanyId; shares: Quantity; price: Money; proceeds: Money }
'equity.bought_back'     { companyId: CompanyId; shares: Quantity; cost: Money }
'equity.dividend_paid'   { companyId: CompanyId; perShare: Money; total: Money }
'ma.offer_made'          { targetId: CompanyId; acquirerId: CompanyId; pricePerShare: Money; resolvesTick: number }
'ma.offer_answered'      { targetId: CompanyId; accept: boolean }
'ma.offer_succeeded'     { targetId: CompanyId; acquirerId: CompanyId; shares: Quantity; paid: Money; ownershipBps: number }
'ma.offer_failed'        { targetId: CompanyId; acquirerId: CompanyId; reason: 'insufficient_acceptance' | 'unfunded' | 'withdrawn' | 'target_gone' }
'credit.rating_changed'  { companyId: CompanyId; from: RatingGrade; to: RatingGrade }
'loan.restructured'      { loanId: LoanId; outstanding: Money; monthsRemaining: number; annualRate: number }
'company.bankrupt'       { companyId: CompanyId; proceeds: Money; debtForgiven: Money; distributed: Money }
'company.entered'        { companyId: CompanyId; aiProfileId: AiProfileId; cityId: CityId }
'hr.wage_offer_set'      { siteId: HolderId; multiplier: number }
'hr.managers_set'        { companyId: CompanyId; headcount: Quantity }
'hr.understaffed'        { siteId: HolderId }
'hr.staffed'             { siteId: HolderId }
```

## 7. `snapshot.ts`: `SCHEMA_VERSION = 4` and the v3 -> v4 migration note (engine `MIGRATIONS[3]`)

State only; the scenario re-parses with the defaults of sections 2 and 3.

1. **ai:** `state.ai = EMPTY_AI_STATE`, replacing any untyped value (the AI's reconcile step creates
   corps on the first `decide`).
2. **hr:** `state.hr = EMPTY_HR_STATE`, replacing any untyped value.
3. **finance:** every loan gains `restructured: false`, `defaultedTick: null` (a v3 loan with
   `status: 'defaulted'` gets `defaultedTick: state.tick`, starting its grace period at load); state
   gains `equity` with one register per `active` company
   (`{ companyId, outstanding: 1000000, holders: parentId === null ? { founder: 1000000 } : { [parentId]: 1000000 }, listed: false, listedTick: null, price: 1, idio: 0, issuedThisYear: 0, boughtBackThisYear: 0, lastIssueTick: null, dividendsPaid: 0, priceHistory: [] }`),
   `valuations: {}`, `ratings: {}`, `offers: {}`, `bidCooldowns: {}`, `sentiment: { value: 1, noise: 0 }`,
   `entrantDueTick: null`. Finance treats a root without a rating as `initialGrade` and without a
   valuation as unvalued until the next quarterly review.
4. **accounting:** per ledger add chart rows `a1850` Goodwill (asset) and `a3200` Share Buybacks
   (equity), balance 0, openings 0.
5. **companies:** unchanged (`aiProfileId` is optional; v3 worlds have no AI corporations with
   brains, and an `ai` company without a profile stays inert).

Result: balances and every M2 invariant unchanged. Regression hashes regenerate once for v4.

Follow-ups by owner: **engine**: `MIGRATIONS[3]`, `decide` write guard and issuer-controller check,
core copies `aiProfileId`. **accounting**: chart rows; `shareIssue`, `shareBuyback`,
`interestCapitalised`, `debtForgiveness`, `overdraftForgiven`, `investmentLiquidated` builders;
`3200` in the financing cash-flow list, `1850` in investing. **manufacturing, retail, logistics**:
`liquidateOwner`; manufacturing's research merge for non-roots. **qa**: M3 invariants and the
20 x 20 sweep. **ui**: equity, M&A and rating views; `playerTakeoverEndsGame`.

## 8. Scenario brief for `game-design` (M3)

Ship at least: `rivals` (player plus 10 AI corporations, mixed profiles, `normal`, entrants enabled
with `minActiveAiGroups 6`), the M3 exit scenario; `duel` (player plus one aggressive expander);
`boardroom` (player starts listed with a 40% float, two financial engineers; takeover ends the
game); and keep `vertical_slice` and `sandbox` valid. AI companies start with cash only and build
from tick 0, staggered by their ordinal; give the player about the median starting cash. State the
goals as `ScenarioGoal`s. Tune profiles in `data/ai/profiles.json`, never in code.
