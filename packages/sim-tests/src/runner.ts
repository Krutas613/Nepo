/** Sweep runner: headless sim for N ticks per seed, invariants every tick, repeat-run hashing. */
import {
  DAYS_PER_YEAR,
  createWorld,
  hashState,
  restore,
  snapshot,
  step,
  type AnySystem,
  type World,
} from '@nepo/sim/engine';
import { InvariantError, type Scenario } from '@nepo/sim/schema';
import { GoodsTracker } from './goods.js';
import { LedgerTally } from './ledger-tally.js';
import {
  compareHashSequences,
  hashStabilityId,
  isFirstTickAfterYearEnd,
  runInvariants,
  skippedInvariants,
  type InvariantContext,
  type Violation,
} from './invariants.js';
import { MetricsCollector, type SeedMetrics } from './metrics.js';

export interface SweepOptions {
  seeds: readonly number[];
  years: number;
  scenario: Scenario;
  systems: readonly AnySystem[];
  /** Label in the result; defaults to the scenario id. */
  name?: string;
  /** Submits commands before each step; must be a pure function of the world. */
  driver?: (world: World) => void;
  /** Hash every N ticks (1 = every tick). 0 disables hashing except the final hash. */
  hashEvery?: number;
  checkSliceOwnership?: boolean;
  /** Run each seed a second time and compare hash sequences. Default true. */
  repeat?: boolean;
  /**
   * Check snapshot/restore equivalence: restore the first run's midpoint and compare at the hashed
   * ticks and at the end. Default true.
   */
  snapshotCheck?: boolean;
}

export interface SeedResult {
  seed: number;
  ticks: number;
  finalHash: string;
  hashes: string[];
  violations: Violation[];
  skipped: { invariant: string; reason: string }[];
  durationMs: number;
  /** Number of post-year-end ticks at which `8-year-end-close` was evaluated. */
  yearEndChecks: number;
  metrics: SeedMetrics;
}

export interface SweepResult {
  scenario: string;
  years: number;
  hashEvery: number;
  results: SeedResult[];
  pass: boolean;
}

interface Pass {
  world: World;
  hashes: string[];
  violations: Violation[];
  skipped: { invariant: string; reason: string }[];
  yearEndChecks: number;
  metrics: MetricsCollector;
  /** JSON text of the snapshot taken after `snapshotAt` ticks. */
  midpoint: string | null;
}

function stepWith(world: World, opts: SweepOptions): void {
  opts.driver?.(world);
  step(world, { checkSliceOwnership: opts.checkSliceOwnership ?? false });
}

function thrown(seed: number, tick: number, label: string, error: unknown): Violation {
  const code = error instanceof InvariantError ? `${error.code}: ` : '';
  const message = error instanceof Error ? error.message : String(error);
  return { invariant: 'step-threw', seed, tick, detail: `${label}: ${code}${message}` };
}

function onePass(
  seed: number,
  ticks: number,
  opts: SweepOptions,
  withInvariants: boolean,
  hashEvery: number,
  snapshotAt: number | null = null,
): Pass {
  const world = createWorld({ seed, scenario: opts.scenario, systems: opts.systems });
  const hashes: string[] = [];
  const violations: Violation[] = [];
  let skipped: { invariant: string; reason: string }[] = skippedInvariants();
  const goods = new GoodsTracker();
  const ledger = new LedgerTally();
  let midpoint: string | null = null;
  const metrics = new MetricsCollector();
  let yearEndChecks = 0;
  const after = (): void => {
    // One walk gives both the hash and the non-finite paths.
    const report =
      hashEvery > 0 && world.state.tick % hashEvery === 0
        ? hashState(world.state, { collectNonFinite: true })
        : null;
    if (report !== null) hashes.push(report.hash ?? 'non-finite');
    if (!withInvariants) return;
    goods.observe(world);
    ledger.observe(world);
    metrics.observe(world);
    if (isFirstTickAfterYearEnd(world)) yearEndChecks++;
    const ctx: InvariantContext = { seed, goods, ledger };
    if (report !== null) ctx.nonFinite = report.nonFinite;
    const run = runInvariants(world, ctx);
    violations.push(...run.violations);
    skipped = run.skipped;
  };
  after();
  for (let i = 0; i < ticks; i++) {
    try {
      stepWith(world, opts);
    } catch (error) {
      violations.push(thrown(seed, world.state.tick, 'step', error));
      break;
    }
    after();
    if (world.state.tick === snapshotAt) {
      try {
        midpoint = JSON.stringify(snapshot(world));
      } catch (error) {
        violations.push(thrown(seed, world.state.tick, 'snapshot', error));
      }
    }
  }
  return { world, hashes, violations, skipped, yearEndChecks, metrics, midpoint };
}

function finalHashOf(world: World): string {
  return hashState(world.state, { collectNonFinite: true }).hash ?? 'non-finite';
}

/**
 * Restores the first run's midpoint snapshot and steps it to the end, comparing with the first run
 * at every hashed tick and at the final tick.
 */
function restoredRun(seed: number, ticks: number, opts: SweepOptions, first: Pass): Violation[] {
  const hashEvery = opts.hashEvery ?? 1;
  const diverged = (tick: number, got: string, want: string): Violation => ({
    invariant: hashStabilityId,
    seed,
    tick,
    detail: `snapshot-restore: hash ${got} !== ${want} of the uninterrupted run`,
  });
  if (first.midpoint === null) return [];
  let tick = 0;
  try {
    const world = restore(JSON.parse(first.midpoint) as unknown, opts.systems);
    for (tick = world.state.tick; tick < ticks; tick = world.state.tick) {
      stepWith(world, opts);
      const at = world.state.tick;
      if (hashEvery > 0 && at % hashEvery === 0) {
        const got = finalHashOf(world);
        const want = first.hashes[at / hashEvery] ?? 'missing';
        if (got !== want) return [diverged(at, got, want)];
      }
    }
    const got = finalHashOf(world);
    const want = finalHashOf(first.world);
    return got === want ? [] : [diverged(ticks, got, want)];
  } catch (error) {
    return [thrown(seed, tick, 'snapshot-restore', error)];
  }
}

export function runSeed(seed: number, opts: SweepOptions): SeedResult {
  const t0 = performance.now();
  const ticks = Math.round(opts.years * DAYS_PER_YEAR);
  const hashEvery = opts.hashEvery ?? 1;
  // A run that simulates nothing, or never hashes by accident, must not be able to pass.
  if (!Number.isSafeInteger(ticks) || ticks < 1) {
    throw new RangeError(`years ${String(opts.years)} is not at least one tick`);
  }
  if (!Number.isSafeInteger(hashEvery) || hashEvery < 0) {
    throw new RangeError(`hashEvery ${String(hashEvery)} must be an integer >= 0`);
  }
  const snapshotAt = (opts.snapshotCheck ?? true) ? Math.floor(ticks / 2) : null;
  const first = onePass(seed, ticks, opts, true, hashEvery, snapshotAt);
  const violations = [...first.violations];
  const finalHash = finalHashOf(first.world);
  // A world whose step threw cannot be repeated or snapshotted meaningfully.
  const completed = first.world.state.tick === ticks;
  if ((opts.repeat ?? true) && completed) {
    const second = onePass(seed, ticks, opts, false, hashEvery);
    violations.push(...second.violations);
    violations.push(...compareHashSequences(first.hashes, second.hashes, seed, 'repeat-run'));
    const h2 = finalHashOf(second.world);
    if (h2 !== finalHash) {
      violations.push({
        invariant: hashStabilityId,
        seed,
        tick: ticks,
        detail: `repeat-run final hash ${h2} !== ${finalHash}`,
      });
    }
  }
  if (completed) violations.push(...restoredRun(seed, ticks, opts, first));
  return {
    seed,
    ticks,
    finalHash,
    hashes: first.hashes,
    violations,
    skipped: first.skipped,
    yearEndChecks: first.yearEndChecks,
    durationMs: performance.now() - t0,
    metrics: first.metrics.result(first.world),
  };
}

export function runSweep(opts: SweepOptions): SweepResult {
  if (opts.seeds.length === 0) throw new RangeError('a sweep needs at least one seed');
  const results = opts.seeds.map((s) => runSeed(s, opts));
  return {
    scenario: opts.name ?? opts.scenario.id,
    years: opts.years,
    hashEvery: opts.hashEvery ?? 1,
    results,
    pass: results.every((r) => r.violations.length === 0),
  };
}
