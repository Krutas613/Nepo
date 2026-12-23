import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RegressionFile } from './cli.js';
import { runSeed } from './runner.js';
import { scenarioByName } from './scenarios.js';
import { SEEDS } from './helpers.js';

const path = new URL('./regression/hashes.json', import.meta.url);
const update = process.env['UPDATE_SNAPSHOTS'] === '1';

// A hash change means sim behaviour changed. It needs a deliberate, reviewed update (see README).
describe('regression: final state hash per scenario and seed (5 years)', () => {
  const file = JSON.parse(readFileSync(path, 'utf8')) as RegressionFile;
  const observed: RegressionFile['scenarios'] = {};

  describe.each(['smoke', 'vertical', 'human'])('%s', (name) => {
    it.each(SEEDS)('seed %i', (seed) => {
      const spec = scenarioByName(name);
      const r = runSeed(seed, {
        seeds: [seed],
        years: 5,
        scenario: spec.scenario,
        systems: spec.systems,
        ...(spec.driver === undefined ? {} : { driver: spec.driver }),
        hashEvery: 0,
        repeat: false,
        snapshotCheck: false,
      });
      (observed[name] ??= {})[String(seed)] = r.finalHash;
      if (!update) expect(r.finalHash).toBe(file.scenarios[name]?.[String(seed)]);
    });
  });

  it.runIf(update)('rewrites hashes.json (UPDATE_SNAPSHOTS=1)', () => {
    writeFileSync(path, JSON.stringify({ ...file, scenarios: observed }, null, 2) + '\n');
  });
});
