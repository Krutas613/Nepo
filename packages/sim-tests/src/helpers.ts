import { createWorld, step, type World } from '@nepo/sim/engine';
import { accountingSystem } from '@nepo/sim/accounting';
import { SMOKE_SCENARIO, type Scenario } from '@nepo/sim/schema';
import { GoodsTracker } from './goods.js';
import { LedgerTally } from './ledger-tally.js';
import { scenarioByName, type ScenarioSpec } from './scenarios.js';

export const SYSTEMS = [accountingSystem];
export const SEEDS = [1, 2, 3, 4, 5];

export function makeWorld(seed: number, scenario: Scenario = SMOKE_SCENARIO): World {
  return createWorld({ seed, scenario, systems: SYSTEMS });
}

export function advance(
  world: World,
  ticks: number,
  opts?: { checkSliceOwnership?: boolean },
): void {
  for (let i = 0; i < ticks; i++) step(world, opts);
}

/** A world of a named sweep scenario advanced by `ticks`, with its goods and ledger tallies. */
export function played(
  name: string,
  ticks: number,
  seed = 1,
): { world: World; goods: GoodsTracker; ledger: LedgerTally; spec: ScenarioSpec } {
  const spec = scenarioByName(name);
  const world = createWorld({ seed, scenario: spec.scenario, systems: spec.systems });
  const goods = new GoodsTracker();
  const ledger = new LedgerTally();
  ledger.observe(world);
  for (let i = 0; i < ticks; i++) {
    spec.driver?.(world);
    step(world);
    goods.observe(world);
    ledger.observe(world);
  }
  return { world, goods, ledger, spec };
}
