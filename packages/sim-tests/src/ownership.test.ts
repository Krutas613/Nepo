import { describe, expect, it } from 'vitest';
import { createWorld, findNonFinite, step } from '@nepo/sim/engine';
import { scenarioByName } from './scenarios.js';

// The assembled five-system game, with commands: each system writes only its own slice.
describe('slice ownership + finite checks', () => {
  it.each(['human', 'fuzz'])('%s: 1 year with checkSliceOwnership and checkFinite', (name) => {
    const spec = scenarioByName(name);
    expect(spec.systems.map((s) => s.id)).toEqual(
      expect.arrayContaining(['accounting', 'economy', 'manufacturing', 'retail', 'finance']),
    );
    const world = createWorld({ seed: 1, scenario: spec.scenario, systems: spec.systems });
    expect(() => {
      for (let i = 0; i < 360; i++) {
        spec.driver?.(world);
        step(world, { checkSliceOwnership: true, checkFinite: true });
      }
    }).not.toThrow();
    expect(world.state.tick).toBe(360);
    expect(findNonFinite(world.state)).toEqual([]);
  });
});
