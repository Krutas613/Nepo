/** The regression hash file. Only a clean, complete, default-content run may be recorded. */
import type { SweepResult } from './runner.js';

export const HASHES_PATH = new URL('./regression/hashes.json', import.meta.url);

/** Scenarios whose 5-year final hashes are pinned. */
export const PINNED_SCENARIOS = ['smoke', 'vertical', 'human', 'fuzz'] as const;

export interface RegressionFile {
  description: string;
  years: number;
  /** scenario name -> seed -> final state hash. */
  scenarios: Record<string, Record<string, string>>;
}

/** The file with `res`'s hashes replacing its scenario's; throws rather than record a bad run. */
export function recordHashes(file: RegressionFile, res: SweepResult): RegressionFile {
  if (!res.pass || res.results.some((r) => r.violations.length > 0)) {
    throw new Error('refusing to update snapshots while violations exist');
  }
  if (!(PINNED_SCENARIOS as readonly string[]).includes(res.scenario) || res.years !== file.years) {
    throw new Error(`snapshots cover ${PINNED_SCENARIOS.join('|')} at ${file.years} years`);
  }
  const hashes = Object.fromEntries(res.results.map((r) => [String(r.seed), r.finalHash]));
  return { ...file, scenarios: { ...file.scenarios, [res.scenario]: hashes } };
}

/**
 * `res` with a `regression-hash` violation on every seed whose final hash differs from the pinned
 * one. Runs the file does not cover (other length, scenario or seed) are returned unchanged.
 */
export function checkPinned(file: RegressionFile, res: SweepResult): SweepResult {
  if (res.years !== file.years) return res;
  const pinned = file.scenarios[res.scenario] ?? {};
  const results = res.results.map((r) => {
    const want = pinned[String(r.seed)];
    if (want === undefined || want === r.finalHash) return r;
    const violation = {
      invariant: 'regression-hash',
      seed: r.seed,
      tick: r.ticks,
      detail: `final hash ${r.finalHash} !== pinned ${want} (behaviour changed: see README)`,
    };
    return { ...r, violations: [...r.violations, violation] };
  });
  return { ...res, results, pass: results.every((r) => r.violations.length === 0) };
}
