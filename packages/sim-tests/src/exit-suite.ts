/**
 * The exit-criteria runs, one test file per group so Vitest spreads them over the cores. Each seed
 * is one `runSeed`: invariants every tick, a repeat run, snapshot/restore from the midpoint, and (for
 * a pinned scenario) the regression hash, so no run is simulated twice for two tests.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createWorld, hashState, step, type World } from '@nepo/sim/engine';
import { runSeed } from './runner.js';
import type { ScenarioSpec } from './scenarios.js';
import { HASHES_PATH, type RegressionFile } from './snapshots.js';
import { SEEDS } from './helpers.js';

type Spec = Pick<ScenarioSpec, 'scenario' | 'systems' | 'driver'>;

const pinnedHashes = (name: string): Record<string, string> =>
  (JSON.parse(readFileSync(HASHES_PATH, 'utf8')) as RegressionFile).scenarios[name] ?? {};

function sweepSeed(seed: number, spec: Spec, years: number) {
  const r = runSeed(seed, {
    seeds: [seed],
    years,
    scenario: spec.scenario,
    systems: spec.systems,
    ...(spec.driver === undefined ? {} : { driver: spec.driver }),
  });
  expect(r.violations).toEqual([]);
  expect(r.ticks).toBe(years * 360);
  expect(r.hashes).toHaveLength(years * 360 + 1);
  expect(r.yearEndChecks).toBe(years);
  return r;
}

export function exitCriteria(
  label: string,
  spec: Spec,
  { pinnedAs, years = 5 }: { pinnedAs?: string; years?: number } = {},
): void {
  describe(`exit criteria: ${label}, 5 seeds x ${years} years`, () => {
    it.each(SEEDS)(
      'seed %i: zero violations, stable hashes',
      (seed) => {
        const r = sweepSeed(seed, spec, years);
        // A changed hash means observable behaviour changed: see README before updating.
        if (pinnedAs !== undefined) expect(r.finalHash).toBe(pinnedHashes(pinnedAs)[String(seed)]);
      },
      900_000,
    );
  });
}

/**
 * For an expensive scenario that draws no random numbers: all seeds play one game, differing only
 * in `state.seed`, so one full run stands for all five, including their pinned hashes. The premise
 * is asserted; once it stops holding, use `exitCriteria`. The CLI sweep in CI runs every seed.
 */
export function exitCriteriaOneGame(label: string, spec: Spec, pinnedAs: string): void {
  const playFor = (seed: number, ticks: number): World => {
    const world = createWorld({ seed, scenario: spec.scenario, systems: spec.systems });
    for (let i = 0; i < ticks; i++) {
      spec.driver?.(world);
      step(world);
    }
    return world;
  };

  describe(`exit criteria: ${label}, 5 years, one game for all seeds`, () => {
    it('seed 1: zero violations, stable hashes; pinned hashes of all five seeds', () => {
      // The first world the driver sees is the one the sweep steps to the end.
      let final: World | undefined;
      const driver = (world: World): void => {
        final ??= world;
        spec.driver?.(world);
      };
      const r = sweepSeed(1, { ...spec, driver }, 5);
      if (final === undefined) throw new Error('driver never ran');
      expect(final.state.tick).toBe(1800);
      expect(final.state.rng).toEqual({});
      expect(hashState(final.state)).toBe(r.finalHash);
      for (const seed of SEEDS) {
        expect(hashState({ ...final.state, seed }), `seed ${seed}`).toBe(
          pinnedHashes(pinnedAs)[String(seed)],
        );
      }
    }, 900_000);

    it('seed 5 really is the same game as seed 1', () => {
      const [a, b] = [playFor(1, 360), playFor(5, 360)];
      expect(hashState({ ...b.state, seed: 1 })).toBe(hashState(a.state));
    });
  });
}
