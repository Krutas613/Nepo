/**
 * Versioned snapshot save/load (ARCHITECTURE.md section 11, docs/design/engine.md section 5).
 *
 * A snapshot is self-contained (REQ-001): it carries the scenario the world was created from next to
 * the state, so `restore` needs nothing but the snapshot and the system objects.
 *
 * `snapshot` deep-copies via `JSON.parse(canonicalJson(state))`, which also proves the state is
 * serializable. `hash` covers `state` only, so regression hashes do not depend on the scenario;
 * `scenarioHash` covers the scenario and `systems` records the registered system ids.
 *
 * `restore` checks a save in the order of ARCHITECTURE.md section 11 (save integrity): envelope and
 * version, `hash` over the state exactly as stored, `scenarioHash`, `systems`, and only then migrates,
 * deep-validates, compares epochs and resolves content references. It rebuilds the world (services
 * included) WITHOUT calling any system's `init`. Snapshots written before `scenarioHash` and `systems`
 * existed load with those two checks skipped.
 */
import {
  SCHEMA_VERSION,
  SNAPSHOT_FORMAT,
  SnapshotEnvelopeSchema,
  SnapshotError,
  SnapshotSchema,
  formatSchemaIssues,
  type Scenario,
  type Snapshot,
  type SystemId,
  type WorldState,
} from '../schema/index.js';
import { canonicalJson } from './canonical.js';
import { checkContentReferences } from './content-references.js';
import { coreSystem } from './core.js';
import { hashState, hashValue } from './hash.js';
import { migrateSnapshot, MIGRATIONS, type MigrationTable } from './migrations.js';
import type { AnySystem } from './system.js';
import { buildWorld, isWorldPoisoned, type World } from './world.js';

/** Informational version of the engine that wrote a snapshot; never gates loading. */
export const ENGINE_VERSION = '0.1.0';

/** Test overrides only; a snapshot needs nothing else to restore. */
export interface RestoreOptions {
  /** Migration table override (tests). Defaults to `MIGRATIONS`. */
  migrations?: MigrationTable;
}

/** Self-contained, plain-JSON copy of the world. */
export function snapshot(world: World): Snapshot {
  if (isWorldPoisoned(world)) {
    throw new SnapshotError('poisoned', 'cannot snapshot a world whose step threw');
  }
  const state = JSON.parse(canonicalJson(world.state)) as WorldState;
  // Copied too, so mutating the snapshot cannot reach the live world's scenario.
  const scenario = JSON.parse(canonicalJson(world.scenario)) as Scenario;
  return {
    format: SNAPSHOT_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    hash: hashState(state),
    scenario,
    scenarioHash: hashValue(scenario),
    systems: world.systems.map((system) => system.id),
    state,
  };
}

/**
 * Compares a stored hash with that of `value`, which is untrusted and still as stored. A value that
 * cannot be canonicalised (or is nested too deeply to walk) is `invalid`, not a mismatch.
 */
function verifyHash(value: unknown, expected: string, what: string, code: string): void {
  let actual: string;
  try {
    actual = hashValue(value);
  } catch (error) {
    throw new SnapshotError('invalid', `snapshot ${what} cannot be serialised`, {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  if (actual !== expected.toLowerCase()) {
    throw new SnapshotError(code, `stored ${what} hash ${expected} != actual ${actual}`, {
      expected,
      actual,
    });
  }
}

/** Order is ignored: `SYSTEM_ORDER` may differ between the build that wrote the save and this one. */
function verifySystems(saved: readonly SystemId[], systems: readonly AnySystem[]): void {
  const registered: SystemId[] = [coreSystem.id, ...systems.map((system) => system.id)];
  const missing = saved.filter((id) => !registered.includes(id));
  const unexpected = registered.filter((id) => !saved.includes(id));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new SnapshotError('systems_mismatch', 'snapshot was written with another system set', {
      missing,
      unexpected,
    });
  }
}

/**
 * Rebuilds a world from a `Snapshot` (accepts untrusted input, e.g. `JSON.parse` of a save file).
 * The scenario is read from the snapshot (there is no caller-supplied scenario). Throws
 * `SnapshotError` with code `invalid`, `too_new`, `hash_mismatch`, `scenario_hash_mismatch`,
 * `systems_mismatch`, `no_migration`, `scenario_mismatch` or `content_reference`, and the
 * `InvariantError` system-validation codes of `createWorld`. `InvariantError('restore.missing_slice')`
 * remains only for a snapshot without `systems` whose state lacks a registered untyped slice.
 */
export function restore(
  input: unknown,
  systems: readonly AnySystem[],
  options: RestoreOptions = {},
): World {
  // 1. Envelope and version.
  const envelope = SnapshotEnvelopeSchema.safeParse(input);
  if (!envelope.success) {
    throw new SnapshotError('invalid', 'snapshot envelope failed validation', {
      issues: formatSchemaIssues(envelope.error),
    });
  }
  const { schemaVersion, hash, scenarioHash, systems: savedSystems } = envelope.data;
  if (schemaVersion > SCHEMA_VERSION) {
    throw new SnapshotError('too_new', `snapshot schema v${schemaVersion} > v${SCHEMA_VERSION}`, {
      schemaVersion,
    });
  }
  // 2. The state exactly as stored, whatever version it claims.
  verifyHash(envelope.data.state, hash, 'state', 'hash_mismatch');
  // 3. The scenario as stored: the parsed one has validator defaults filled in.
  if (scenarioHash !== undefined) {
    const stored = (input as { scenario: unknown }).scenario;
    verifyHash(stored, scenarioHash, 'scenario', 'scenario_hash_mismatch');
  }
  // 4. The system set.
  if (savedSystems !== undefined) verifySystems(savedSystems, systems);
  // 5. Migrate, deep-validate, match epochs.
  const migrated = migrateSnapshot(
    envelope.data.state,
    schemaVersion,
    SCHEMA_VERSION,
    options.migrations ?? MIGRATIONS,
  );
  const parsed = SnapshotSchema.safeParse({
    ...envelope.data,
    schemaVersion: SCHEMA_VERSION,
    state: migrated.state,
  });
  if (!parsed.success) {
    throw new SnapshotError('invalid', 'snapshot state failed validation', {
      issues: formatSchemaIssues(parsed.error),
    });
  }
  // Re-canonicalise so the live state and scenario are fresh plain copies independent of the input.
  const state = JSON.parse(canonicalJson(parsed.data.state)) as WorldState;
  const scenario = JSON.parse(canonicalJson(parsed.data.scenario)) as Scenario;
  if (scenario.epochYear !== state.epochYear) {
    throw new SnapshotError('scenario_mismatch', 'scenario epochYear differs from the snapshot', {
      scenarioEpochYear: scenario.epochYear,
      stateEpochYear: state.epochYear,
    });
  }
  // 6. Every authored id the state uses resolves in the save's own content.
  const paths = checkContentReferences(state, scenario.content);
  if (paths.length > 0) {
    throw new SnapshotError('content_reference', `undefined content at ${paths.join(', ')}`, {
      paths,
    });
  }
  // 7. Services, without `init`.
  return buildWorld(state, scenario, systems, false);
}
