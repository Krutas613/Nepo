import { describe, expect, it } from 'vitest';
import { runSeed } from './runner.js';
import { DEFAULT_SCENARIO_FILE, scenarioByName } from './scenarios.js';

describe('--data: the real content pack', () => {
  it.each(['vertical', 'human'])('%s: one year with every invariant, no violations', (name) => {
    const spec = scenarioByName(name, { scenarioFile: DEFAULT_SCENARIO_FILE });
    expect(Object.keys(spec.scenario.content.facilityTypes).length).toBeGreaterThan(0);
    const r = runSeed(1, {
      seeds: [1],
      years: 1,
      scenario: spec.scenario,
      systems: spec.systems,
      ...(spec.driver === undefined ? {} : { driver: spec.driver }),
    });
    expect(r.violations).toEqual([]);
  });

  it('is refused for scenarios without content', () => {
    expect(() => scenarioByName('smoke', {})).toThrow(/--data/);
  });
});
