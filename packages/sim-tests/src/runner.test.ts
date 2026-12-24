import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { step } from '@nepo/sim/engine';
import { accountingSystem } from '@nepo/sim/accounting';
import { SMOKE_SCENARIO } from '@nepo/sim/schema';
import { parseHashEvery, parseSeeds, parseYears } from './cli-args.js';
import { runSeed, runSweep, type SweepOptions } from './runner.js';
import { HASHES_PATH, checkPinned, recordHashes, type RegressionFile } from './snapshots.js';
import { makeWorld, SYSTEMS } from './helpers.js';

const options = (extra: Partial<SweepOptions> = {}): SweepOptions => ({
  seeds: [1],
  years: 1,
  scenario: SMOKE_SCENARIO,
  systems: SYSTEMS,
  ...extra,
});

describe('a sweep that simulates nothing cannot pass (engine-10)', () => {
  it.each([Number.NaN, 0, 0.001, -1, Infinity])('years %s is refused', (years) => {
    expect(() => runSeed(1, options({ years }))).toThrow(RangeError);
  });

  it('a NaN or fractional hash cadence and an empty seed list are refused', () => {
    expect(() => runSeed(1, options({ hashEvery: Number.NaN }))).toThrow(RangeError);
    expect(() => runSeed(1, options({ hashEvery: 1.5 }))).toThrow(RangeError);
    expect(() => runSweep(options({ seeds: [] }))).toThrow(RangeError);
  });

  it('the CLI parsers reject typos', () => {
    for (const bad of ['abc', '0', '0.001', '', '-1']) expect(() => parseYears(bad)).toThrow();
    for (const bad of ['abc', '', '-1', '1.5']) expect(() => parseHashEvery(bad)).toThrow();
    for (const bad of ['abc', '0', '1,', '1,x']) expect(() => parseSeeds(bad)).toThrow();
    expect([parseYears('5'), parseHashEvery('0'), parseSeeds('2')]).toEqual([5, 0, [1, 2]]);
  });

  it('the CLI exits non-zero on --years abc', () => {
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    const run = () =>
      execFileSync('node', ['--import', 'tsx', 'src/cli.ts', '--years', 'abc'], {
        cwd,
        stdio: 'pipe',
      });
    expect(run).toThrow(/--years must be/);
  });
});

describe('snapshot/restore check reuses the first run', () => {
  it('steps the first run once and only the second half again', () => {
    let calls = 0;
    const driver = (): void => {
      calls += 1;
    };
    const r = runSeed(1, options({ repeat: false, driver }));
    expect(r.violations).toEqual([]);
    expect(calls).toBe(360 + 180);
  });

  it.each([
    [1, 181],
    [30, 210],
    [0, 360],
  ])('hashEvery %i: a divergence is reported at the first compared tick %i', (hashEvery, tick) => {
    // State kept outside the world, which a restore cannot bring back.
    let calls = 0;
    const r = runSeed(
      1,
      options({
        hashEvery,
        repeat: false,
        driver: (world) => {
          if (++calls > 360) world.state.commandSeq += 1;
        },
      }),
    );
    expect(r.violations.map((v) => [v.invariant, v.tick])).toEqual([['6-hash-stability', tick]]);
  });

  it('runs clean with a system whose snapshot is taken mid-run', () => {
    const world = makeWorld(1);
    step(world);
    expect(runSeed(1, options({ systems: [accountingSystem], hashEvery: 7 })).violations).toEqual(
      [],
    );
  });
});

describe('regression hashes are only recorded from a clean run (engine-11)', () => {
  const file = JSON.parse(readFileSync(HASHES_PATH, 'utf8')) as RegressionFile;

  it('refuses a violating run, another length or an unpinned scenario', () => {
    const clean = runSweep(options({ name: 'smoke', repeat: false, snapshotCheck: false }));
    const bad = {
      ...clean,
      years: 5,
      pass: false,
      results: clean.results.map((r) => ({
        ...r,
        violations: [{ invariant: '1-ledger', seed: 1, tick: 1, detail: 'x' }],
      })),
    };
    expect(() => recordHashes(file, bad)).toThrow(/violations/);
    expect(() => recordHashes(file, clean)).toThrow(/5 years/);
    expect(() => recordHashes(file, { ...clean, years: 5, scenario: 'empty' })).toThrow(/cover/);
    const written = recordHashes(file, { ...clean, years: 5 });
    expect(written.scenarios['smoke']).toEqual({ '1': clean.results[0]?.finalHash });
    expect(written.scenarios['human']).toEqual(file.scenarios['human']);
  });

  it('a sweep of the pinned length reports a changed final hash', () => {
    const res = {
      ...runSweep(options({ name: 'smoke', repeat: false, snapshotCheck: false })),
      years: 5,
    };
    const hash = res.results[0]!.finalHash;
    const pin = (h: string): RegressionFile => ({ ...file, scenarios: { smoke: { '1': h } } });
    expect(checkPinned(pin(hash), res).pass).toBe(true);
    const changed = checkPinned(pin('0000000000000000'), res);
    expect(changed.pass).toBe(false);
    expect(changed.results[0]?.violations[0]?.invariant).toBe('regression-hash');
    expect(checkPinned(pin('0000000000000000'), { ...res, years: 1 }).pass).toBe(true);
  });
});
