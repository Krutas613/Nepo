import { describe, expect, it } from 'vitest';
import { accountingSystem } from '../accounting/index.js';
import {
  InvariantError,
  SCHEMA_VERSION,
  SMOKE_SCENARIO,
  SnapshotError,
  SnapshotSchema,
  VERTICAL_SLICE_SCENARIO,
  bankId,
  companyId,
  loanId,
  money,
  productId,
  type Snapshot,
} from '../schema/index.js';
import { hashState, hashValue } from './hash.js';
import { migrateSnapshot } from './migrations.js';
import { ENGINE_VERSION, restore, snapshot } from './snapshot.js';
import type { AnySystem } from './system.js';
import { chaosSystem } from './testkit.js';
import { createWorld, step, submit, type World } from './world.js';

const SYSTEMS: readonly AnySystem[] = [chaosSystem];

function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function run(world: World, ticks: number): string[] {
  const hashes: string[] = [];
  for (let i = 0; i < ticks; i++) {
    step(world);
    hashes.push(hashState(world.state));
  }
  return hashes;
}

function snapshotCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SnapshotError);
    return (e as SnapshotError).code;
  }
  throw new Error('expected a throw');
}

function invariantCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InvariantError);
    return (e as InvariantError).code;
  }
  throw new Error('expected a throw');
}

/** The save with `hash` recomputed, to reach the checks behind it. */
function rehashed<T extends { state: unknown }>(snap: T): T {
  return { ...snap, hash: hashValue(snap.state) };
}

/** The save as written before `scenarioHash` and `systems` existed. */
function withoutNewFields(snap: Snapshot): Snapshot {
  const { scenarioHash: _hash, systems: _systems, ...old } = snap;
  return old;
}

describe('snapshot', () => {
  it('produces a valid, self-contained, deep-copied envelope', () => {
    const world = createWorld({ seed: 5, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    run(world, 10);
    const snap = snapshot(world);
    expect(snap).toMatchObject({
      format: 'nepo/snapshot',
      schemaVersion: SCHEMA_VERSION,
      engineVersion: ENGINE_VERSION,
    });
    expect(snap.hash).toBe(hashState(world.state));
    expect(snap.state).not.toBe(world.state);
    expect(snap.state).toEqual(world.state);
    expect(snap.scenario).toEqual(SMOKE_SCENARIO);
    expect(snap.scenario).toEqual(world.scenario);
    expect(snap.scenario).not.toBe(world.scenario);
    // The untyped `ai` slice of the chaos system is part of the saved state.
    expect(snap.state.ai).toEqual({ decisions: 10 });
    expect(SnapshotSchema.safeParse(snap).success).toBe(true);
  });

  it('the hash covers state only: a different scenario name does not change it', () => {
    const world = createWorld({ seed: 5, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    const renamed = createWorld({
      seed: 5,
      scenario: { ...SMOKE_SCENARIO, name: 'Another name' },
      systems: SYSTEMS,
    });
    expect(snapshot(renamed).hash).toBe(snapshot(world).hash);
    expect(snapshot(renamed).scenarioHash).not.toBe(snapshot(world).scenarioHash);
  });

  it('writes the scenario hash and the registered system ids in SYSTEM_ORDER', () => {
    const systems = [chaosSystem, accountingSystem];
    const snap = snapshot(createWorld({ seed: 5, scenario: SMOKE_SCENARIO, systems }));
    expect(snap.scenarioHash).toBe(hashValue(SMOKE_SCENARIO));
    expect(snap.systems).toEqual(['core', 'accounting', 'ai']);
  });

  it('mutating a snapshot does not reach the live world', () => {
    const world = createWorld({ seed: 5, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    const snap = snapshot(world);
    snap.scenario.name = 'mutated';
    snap.scenario.companies.length = 0;
    expect(world.scenario).toEqual(SMOKE_SCENARIO);
  });
});

describe('self-contained save', () => {
  it('restore(JSON.parse(JSON.stringify(snapshot(w))), systems) needs no options', () => {
    const world = createWorld({ seed: 77, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    run(world, 45);
    const restored = restore(JSON.parse(JSON.stringify(snapshot(world))) as unknown, SYSTEMS);
    expect(hashState(restored.state)).toBe(hashState(world.state));
    expect(restored.scenario).toEqual(world.scenario);
    expect(restored.scenario).toEqual(SMOKE_SCENARIO);
    expect(restored.scenario).not.toBe(world.scenario);
    expect(run(restored, 30)).toEqual(run(world, 30));
  });

  it('a snapshot without a scenario is invalid', () => {
    const world = createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: [] });
    const { scenario: _dropped, ...rest } = snapshot(world);
    expect(snapshotCode(() => restore(rest, []))).toBe('invalid');
    const bad = { ...snapshot(world), scenario: { ...SMOKE_SCENARIO, id: '' } };
    expect(snapshotCode(() => restore(bad, []))).toBe('invalid');
  });
});

describe('restore equivalence', () => {
  it.each([
    [100, 200],
    [73, 200],
    [0, 50],
  ])('snapshot at %i, restore, run to %i == uninterrupted run', (k, n) => {
    const uninterrupted = createWorld({ seed: 2024, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    const expected = run(uninterrupted, n);

    const original = createWorld({ seed: 2024, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    run(original, k);
    // Through text, as a save file would be.
    const text = JSON.stringify(snapshot(original));
    const restored = restore(JSON.parse(text) as unknown, SYSTEMS);
    expect(hashState(restored.state)).toBe(hashState(original.state));
    expect(restored.lastEvents).toEqual([]);

    const continuedOriginal = run(original, n - k);
    const continuedRestored = run(restored, n - k);
    expect(continuedRestored).toEqual(expected.slice(k));
    expect(continuedOriginal).toEqual(expected.slice(k));
  });

  it('carries queued commands (including optional fields) and does not call init', () => {
    const world = createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: SYSTEMS });
    submit(world, {
      type: 'company.rename',
      issuer: companyId('co_000001'),
      payload: { name: 'Queued' },
    });
    submit(world, {
      type: 'company.rename',
      issuer: companyId('co_000001'),
      payload: { name: 'Bad', companyId: companyId('co_000002') },
    });
    let inits = 0;
    const counting: AnySystem = {
      ...(chaosSystem as AnySystem),
      init: (ctx) => {
        inits += 1;
        return chaosSystem.init(ctx);
      },
    };
    const restored = restore(snapshot(world), [counting]);
    expect(inits).toBe(0);
    expect(restored.state.pendingCommands).toHaveLength(2);
    expect(restored.state.commandSeq).toBe(2);
    expect(restored.scenario).toEqual(SMOKE_SCENARIO);
    const { events } = step(restored);
    expect(events.map((e) => e.type)).toEqual(['company.renamed', 'command.rejected']);
    expect(restored.state.companies[companyId('co_000001')]?.name).toBe('Queued');
  });

  it('restored state is independent of the snapshot object', () => {
    const world = createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: [] });
    const snap = snapshot(world);
    const restored = restore(snap, []);
    step(restored);
    expect(snap.state.tick).toBe(0);
  });
});

describe('restore errors', () => {
  function base(): Snapshot {
    const world = createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: [] });
    run(world, 3);
    return snapshot(world);
  }

  it('hash_mismatch when state was tampered with', () => {
    const snap = base();
    snap.state.tick += 1;
    expect(snapshotCode(() => restore(snap, []))).toBe('hash_mismatch');
  });

  it('too_new for a newer schema version', () => {
    expect(snapshotCode(() => restore({ ...base(), schemaVersion: SCHEMA_VERSION + 1 }, []))).toBe(
      'too_new',
    );
  });

  it('invalid for garbage or bad state', () => {
    expect(snapshotCode(() => restore({ nope: true }, []))).toBe('invalid');
    expect(snapshotCode(() => restore(null, []))).toBe('invalid');
    const snap = base() as unknown as { state: Record<string, unknown> };
    snap.state['extra'] = 1;
    expect(snapshotCode(() => restore(rehashed(snap), []))).toBe('invalid');
  });

  it('scenario_mismatch when the saved scenario has another epoch', () => {
    const snap = base();
    snap.scenario.epochYear = 1990;
    snap.scenarioHash = hashValue(snap.scenario);
    expect(snapshotCode(() => restore(snap, []))).toBe('scenario_mismatch');
  });

  it('missing_slice and system validation apply on restore', () => {
    // `base()` has no systems, so its state has no `ai` slice; only a save without `systems` gets here.
    expect(invariantCode(() => restore(withoutNewFields(base()), SYSTEMS))).toBe(
      'restore.missing_slice',
    );
    const withAi = snapshot(createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: SYSTEMS }));
    const closer: AnySystem = { ...(chaosSystem as AnySystem), phases: { close: () => undefined } };
    expect(invariantCode(() => restore(withAi, [closer]))).toBe('systems.close_reserved');
  });
});

describe('save integrity (ARCHITECTURE.md section 11)', () => {
  function save(systems: readonly AnySystem[] = SYSTEMS): Snapshot {
    const world = createWorld({ seed: 9, scenario: VERTICAL_SLICE_SCENARIO, systems });
    run(world, 5);
    return snapshot(world);
  }

  it('the hash covers the state as stored, before any migration', () => {
    let migrations = 0;
    const table = {
      1: (s: unknown) => {
        migrations += 1;
        return s;
      },
    };
    const old = { ...save(), schemaVersion: 1 };
    expect(restore(old, SYSTEMS, { migrations: table }).state).toEqual(old.state);
    expect(migrations).toBe(1);
    const tampered = { ...old, state: { ...old.state, tick: 6 } };
    expect(snapshotCode(() => restore(tampered, SYSTEMS, { migrations: table }))).toBe(
      'hash_mismatch',
    );
    expect(migrations).toBe(1);
  });

  it('a raw state that cannot be canonicalised is invalid', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    for (const state of [undefined, { tick: NaN }, { tick: undefined }, cyclic]) {
      expect(snapshotCode(() => restore({ ...save(), state }, SYSTEMS))).toBe('invalid');
    }
  });

  it('scenario_hash_mismatch when a valid scenario was edited', () => {
    const snap = save();
    snap.scenario.content.products[productId('bread')]!.basePrice = money(2500);
    expect(snapshotCode(() => restore(snap, SYSTEMS))).toBe('scenario_hash_mismatch');
  });

  it('hashes the stored scenario, not the parsed one with defaults filled in', () => {
    const { content: _content, ...stored } = jsonCopy(SMOKE_SCENARIO);
    const snap = snapshot(createWorld({ seed: 1, scenario: SMOKE_SCENARIO, systems: [] }));
    const world = restore({ ...snap, scenario: stored, scenarioHash: hashValue(stored) }, []);
    expect(world.scenario).toEqual(SMOKE_SCENARIO);
  });

  it('systems_mismatch names the missing and the unexpected systems', () => {
    const snap = save([accountingSystem]);
    try {
      restore(snap, SYSTEMS);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SnapshotError);
      expect(e).toMatchObject({
        code: 'systems_mismatch',
        details: { missing: ['accounting'], unexpected: ['ai'] },
      });
    }
    expect(snapshotCode(() => restore(snap, []))).toBe('systems_mismatch');
    expect(snapshotCode(() => restore(snap, [accountingSystem, chaosSystem]))).toBe(
      'systems_mismatch',
    );
  });

  it('ignores the order of the saved and the registered systems', () => {
    const snap = save([accountingSystem, chaosSystem]);
    const reordered = { ...snap, systems: [...snap.systems!].reverse() };
    expect(restore(reordered, [chaosSystem, accountingSystem]).state).toEqual(snap.state);
  });

  it('content_reference when the state uses an id its content does not define', () => {
    const snap = save();
    snap.state.finance.loans[loanId('ln_000001')] = {
      id: loanId('ln_000001'),
      borrowerId: companyId('co_000001'),
      bankId: bankId('gone_bank'),
      principal: money(1),
      outstanding: money(1),
      accruedInterest: money(0),
      annualRate: 0.1,
      termMonths: 12,
      monthsRemaining: 12,
      drawnTick: 0,
      lastAccrualTick: 0,
      missedPayments: 0,
      consecutiveMissed: 0,
      status: 'active',
    };
    try {
      restore(rehashed(snap), SYSTEMS);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SnapshotError);
      expect(e).toMatchObject({
        code: 'content_reference',
        details: { paths: ['$.finance.loans.ln_000001.bankId'] },
      });
    }
  });

  it('a save without the new fields loads with those two checks skipped', () => {
    const old = withoutNewFields(save());
    expect(old).not.toHaveProperty('systems');
    old.scenario.name = 'edited';
    const world = restore(old, [chaosSystem, accountingSystem]);
    expect(world.state).toEqual(old.state);
    expect(snapshot(world)).toMatchObject({ systems: ['core', 'accounting', 'ai'] });
  });

  it('does not freeze or change its input', () => {
    const snap = save();
    const copy = jsonCopy(snap);
    restore(snap, SYSTEMS);
    expect(snap).toEqual(copy);
    expect(Object.isFrozen(snap.scenario)).toBe(false);
    expect(Object.isFrozen(snap.scenario.content.products)).toBe(false);
  });
});

describe('migration hook', () => {
  it('runs steps in order and reports how many ran', () => {
    const table = {
      1: (s: unknown) => ({ ...(s as object), v2: true }),
      2: (s: unknown) => ({ ...(s as object), v3: true }),
    };
    expect(migrateSnapshot({ a: 1 }, 1, 3, table)).toEqual({
      state: { a: 1, v2: true, v3: true },
      steps: 2,
    });
    expect(migrateSnapshot({ a: 1 }, 3, 3, table)).toEqual({ state: { a: 1 }, steps: 0 });
  });

  it('throws no_migration for a gap and too_new for a newer source', () => {
    expect(snapshotCode(() => migrateSnapshot({}, 1, 3, { 1: (s) => s }))).toBe('no_migration');
    expect(snapshotCode(() => migrateSnapshot({}, 4, 3, {}))).toBe('too_new');
  });

  it('the default table runs nothing for a current-version state', () => {
    expect(migrateSnapshot({ x: 1 }, SCHEMA_VERSION)).toEqual({ state: { x: 1 }, steps: 0 });
  });
});
