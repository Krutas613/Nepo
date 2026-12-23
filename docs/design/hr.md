# HR design (Milestone 4, short)

Owner of the code: `hr` (`packages/sim/src/hr`). Do not start before the orchestrator confirms
Phase 4. Types are requested with schema v4 (`docs/design/schema-m3.md` section 6) so that M4 needs
no breaking bump unless this design changes. Deliberately small: one labour market per region and
skill, staffing per site, monthly payroll, a management-capacity penalty. Unions and strikes are out.

## 1. Purpose, flag and boundaries

HR replaces the recipe labour placeholder with staff who are hired, paid and lost. It is **optional
per scenario**: `scenario.features.hr` (default `false`). When false the `hr` system does nothing
and keeps `EMPTY_HR_STATE`; manufacturing charges `recipe.laborCostPerBatch` as in M2 and every
efficiency is 1. When true, manufacturing charges no recipe labour and HR posts payroll.

HR is last in `SYSTEM_ORDER`. It reads sites from `ctx.state` (manufacturing, retail, logistics)
and calls `AccountingApi` and `EconomyApi.inflate`. Manufacturing and retail do **not** call HR:
they read `ctx.state.hr.staff[siteId]?.efficiency ?? 1` (a read of another slice, one day old because
HR runs after them). Phases: `apply` and `production`.

## 2. Content (`data/hr/`)

```ts
interface Skill {
  id: SkillId;
  name: string;
  baseMonthlyWage: Money;
  laborForceShare: number;
} // share of a city's population able to do this work
interface StaffRequirement {
  skill: SkillId;
  headcount: Quantity;
}
interface HrTunables {
  wageAlpha: number;
  wageKappa: number; // wage level relaxation, as ADR-011: level in [1 - kappa, 1 + kappa]
  hireRatePerDay: number; //             0.1  share of the vacancy filled per day when the pool allows
  attritionMonthly: number; //           0.02 at wage offer 1
  attritionWageSensitivity: number; //   1.0  attrition x (1 + s x (1 - wageOffer)), floored at 0
  managerSpan: number; //                5    sites one manager can run
  baseManagementCapacity: number; //     3    sites a company runs with no managers
  overloadPenalty: number; //            0.05 efficiency lost per site over capacity, floor 0.5
  managerMonthlyWage: Money;
}
interface HrContent {
  skills: Record<SkillId, Skill>;
  tunables: HrTunables;
}
// additive on existing content types:
//   FacilityType.staff?: StaffRequirement[]   StoreFormat.staff?: StaffRequirement[]   WarehouseType.staff?: StaffRequirement[]
```

Three shipped skills: `operator`, `specialist`, `clerk`. A site type without `staff` needs nobody.

## 3. State (`HrState`)

```ts
interface LaborMarketState {
  level: number;
  employed: Quantity;
  laborForce: Quantity;
} // per region and skill
interface SiteStaff {
  siteId: string;
  ownerId: CompanyId;
  regionId: RegionId;
  employed: Record<SkillId, Quantity>;
  wageOffer: number; //  [0.8, 1.5], default 1: multiplier on the market wage
  efficiency: number; // [0, 1]: min over required skills of employed / required, times the management factor
}
interface HrState {
  markets: Record<RegionId, Record<SkillId, LaborMarketState>>;
  staff: Record<string, SiteStaff>; //        keyed by facility, store or warehouse id
  managers: Record<CompanyId, Quantity>; //   per legal entity
}
```

## 4. Commands

| Type                | Payload                    | Rejections                                                       | Effect                               |
| ------------------- | -------------------------- | ---------------------------------------------------------------- | ------------------------------------ |
| `hr.set_wage_offer` | `{ siteId, multiplier }`   | `hr_disabled`, `unknown_site`, `not_owner`, `invalid_multiplier` | set `wageOffer`; `hr.wage_offer_set` |
| `hr.set_managers`   | `{ companyId, headcount }` | `hr_disabled`, `not_owner`, `invalid_headcount`                  | set `managers`; `hr.managers_set`    |

## 5. Phase `production` (after manufacturing; only when the flag is on)

1. **Reconcile** staff records with existing operating sites (create at zero staff; delete for
   closed sites, returning their staff to the market's `employed` count).
2. **Hire and lose, daily**, per site and skill in `sortedKeys`:
   `vacancy = required − employed`; `pool = laborForce − market.employed`;
   `hired = min(vacancy, pool, ceil(vacancy × hireRatePerDay))`. On `isMonthEnd`:
   `left = floor(employed × attritionMonthly × max(0, 1 + attritionWageSensitivity × (1 − wageOffer)))`.
   All integers; no RNG.
3. **Efficiency:** `staffing = min over required skills of employed / required` (1 with no
   requirement); `capacity = baseManagementCapacity + managers × managerSpan`;
   `management = max(0.5, 1 − overloadPenalty × max(0, sites − capacity))`;
   `efficiency = staffing × management`. Manufacturing uses `floor(capacity × efficiency)` batches;
   retail multiplies `reach` by it.
4. **Wage level, monthly** (`isMonthStart`), per region and skill:
   `x = clamp(2 × employed / laborForce − 1, −1, 1)`; `level ← level + wageAlpha × (1 + wageKappa × x − level)`,
   clamped to the band (one first-order filter: bounded, no oscillation).
5. **Payroll, `isMonthEnd`**, per owner: `Σ employed × inflate(baseMonthlyWage) × level × wageOffer`
   over its sites plus `managers × inflate(managerMonthlyWage)`, each product through `scaleMoney`;
   one `payroll(amount)` per owner (Dr 6100 / Cr 1000, non-discretionary).

## 6. Events

`hr.wage_offer_set`, `hr.managers_set`, `hr.understaffed { siteId }` and `hr.staffed { siteId }`
(edge-triggered on `efficiency < 0.8`).

## 7. Invariants qa will check (`checkHrInvariants(state, content)`)

1. Flag off: `state.hr` deep-equals `EMPTY_HR_STATE` and no `6100` posting has `source: 'hr'`.
2. Per region and skill: `market.employed === Σ site employed` and `<= laborForce`.
3. Per site: `0 <= employed <= required`; `0 <= efficiency <= 1`; `0.8 <= wageOffer <= 1.5`.
4. Wage level in `[1 − wageKappa, 1 + wageKappa]`.
5. Every staff record names an existing operating site with the same owner.

## 8. Tests the owner must ship

Flag off is inert (hash equal to a world without the system's effects); staffing ramps at the hire
rate and is capped by the pool; attrition rises when the wage offer falls; efficiency reduces
factory output the next day; wage level rises in a tight market and stays in band (property);
payroll equals the formula and is posted once per owner; management overload penalty; site closure
returns staff; determinism and snapshot/restore.
