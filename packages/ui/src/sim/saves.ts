/**
 * Save slots (`nepo/save/<slot>`) in IndexedDB. A save is `JSON.stringify(snapshot(world))`;
 * metadata lives under a sibling key so listing slots never reads a multi-megabyte snapshot. Both
 * keys are written in one transaction. Storage is injected so tests run in node.
 *
 * Saves written to `localStorage` by earlier builds are moved over on first use. A slot is removed
 * from `localStorage` only after its copy is committed; until then it stays listed and loadable.
 */
import { hashState, snapshot, type World } from '@nepo/sim/engine';
import { playerCompany } from './selectors.js';

export interface SaveStorage {
  get(key: string): Promise<string | null>;
  /** Writes every entry or none of them. */
  setAll(entries: readonly (readonly [string, string])[]): Promise<void>;
  removeAll(keys: readonly string[]): Promise<void>;
  keys(): Promise<string[]>;
  /** A standing problem the player should know about, in their words. */
  problem?(): Promise<string | null>;
}

/** The part of the DOM `Storage` interface the migration needs. */
export type LegacyStorage = Pick<Storage, 'getItem' | 'removeItem' | 'key' | 'length'>;

export const SAVE_PREFIX = 'nepo/save/';
export const META_PREFIX = 'nepo/save-meta/';
export const MAX_SLOT_NAME = 32;

const ADVICE = 'Export this game to a file (Export snapshot), then delete old saves and try again.';
export const STORE_FULL_TEXT = `Browser storage is full. ${ADVICE}`;
export const STORE_UNAVAILABLE_TEXT =
  'Browser storage is unavailable. Export this game to a file (Export snapshot) to keep it.';

export class StoreUnavailableError extends Error {
  override readonly name = 'StoreUnavailableError';
}

/** A failed save, load or delete in the player's words. */
export function saveErrorText(error: unknown): string {
  // `DOMException` is not an `Error` everywhere, so look at the name only.
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'QuotaExceededError') return STORE_FULL_TEXT;
  if (name === 'StoreUnavailableError') return STORE_UNAVAILABLE_TEXT;
  const detail = (error as { message?: unknown } | null)?.message;
  return `Browser storage failed${typeof detail === 'string' && detail !== '' ? ` (${detail})` : ''}. ${ADVICE}`;
}

export interface SaveMeta {
  slot: string;
  /** Wall-clock ms; UI bookkeeping only, never read by the sim. */
  savedAtMs: number;
  tick: number;
  seed: number;
  hash: string;
  company: string;
  bytes: number;
}

export function createMemoryStorage(): SaveStorage {
  const map = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(map.get(key) ?? null),
    setAll: (entries) => {
      for (const [key, value] of entries) map.set(key, value);
      return Promise.resolve();
    },
    removeAll: (keys) => {
      for (const key of keys) map.delete(key);
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...map.keys()].sort()),
  };
}

const DB_NAME = 'nepo';
const DB_STORE = 'saves';

/** One object store of string values. The connection is opened on demand and reopened if lost. */
export function createIndexedDbStorage(factory: IDBFactory): SaveStorage {
  let connection: Promise<IDBDatabase> | null = null;

  const open = (): Promise<IDBDatabase> => {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const fail = (cause: unknown): void => {
        connection = null;
        reject(new StoreUnavailableError('cannot open the save database', { cause }));
      };
      try {
        const request = factory.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(DB_STORE);
        };
        request.onsuccess = () => {
          const db = request.result;
          const forget = (): void => {
            connection = null;
          };
          db.onclose = forget;
          db.onversionchange = () => {
            forget();
            db.close();
          };
          resolve(db);
        };
        request.onerror = () => {
          fail(request.error);
        };
        request.onblocked = () => {
          fail(null);
        };
      } catch (error) {
        fail(error);
      }
    });
    return connection;
  };

  /** Runs `body` in one transaction and resolves once it has committed. */
  const run = async <T>(
    mode: IDBTransactionMode,
    body: (store: IDBObjectStore) => IDBRequest<T> | null,
  ): Promise<T | undefined> => {
    const db = await open();
    return new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      let request: IDBRequest<T> | null = null;
      tx.oncomplete = () => {
        resolve(request?.result);
      };
      tx.onabort = () => {
        reject(tx.error ?? request?.error ?? new Error('the transaction was aborted'));
      };
      try {
        request = body(tx.objectStore(DB_STORE));
      } catch (error) {
        tx.abort();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  return {
    get: async (key) => {
      const value: unknown = await run('readonly', (s) => s.get(key));
      return typeof value === 'string' ? value : null;
    },
    setAll: async (entries) => {
      await run('readwrite', (s) => {
        for (const [key, value] of entries) s.put(value, key);
        return null;
      });
    },
    removeAll: async (keys) => {
      await run('readwrite', (s) => {
        for (const key of keys) s.delete(key);
        return null;
      });
    },
    keys: async () => {
      const keys = await run('readonly', (s) => s.getAllKeys());
      return (keys ?? []).filter((k): k is string => typeof k === 'string').sort();
    },
  };
}

function legacyKeys(legacy: LegacyStorage): string[] {
  const out: string[] = [];
  for (let i = 0; i < legacy.length; i++) {
    const key = legacy.key(i);
    if (key?.startsWith(SAVE_PREFIX) || key?.startsWith(META_PREFIX)) out.push(key);
  }
  return out.sort();
}

/**
 * Moves every legacy slot into `target`, one slot at a time. Never overwrites a different save that
 * already has the name (the old one is kept as `<slot> (old)`), and never removes a legacy slot
 * whose copy did not commit. Returns the slots that are still in `legacy`, with the last error.
 */
export async function migrateLegacySaves(
  legacy: LegacyStorage,
  target: SaveStorage,
): Promise<{ failed: string[]; error: unknown }> {
  const failed: string[] = [];
  let lastError: unknown = null;
  for (const key of legacyKeys(legacy)) {
    if (!key.startsWith(SAVE_PREFIX)) continue;
    const slot = key.slice(SAVE_PREFIX.length);
    try {
      const text = legacy.getItem(key);
      if (text === null) continue;
      const meta = legacy.getItem(META_PREFIX + slot);
      let name = slot;
      let existing = await target.get(SAVE_PREFIX + name);
      for (let n = 1; existing !== null && existing !== text; n++) {
        name = `${slot} (old${n === 1 ? '' : ` ${String(n)}`})`;
        existing = await target.get(SAVE_PREFIX + name);
      }
      if (existing === null) {
        const entries: [string, string][] = [[SAVE_PREFIX + name, text]];
        if (meta !== null) entries.push([META_PREFIX + name, meta]);
        await target.setAll(entries);
      }
      legacy.removeItem(key);
      legacy.removeItem(META_PREFIX + slot);
    } catch (error) {
      failed.push(slot);
      lastError = error;
    }
  }
  return { failed, error: lastError };
}

/**
 * `primary` with the saves still in `legacy` visible through it. The first use runs the migration;
 * it is retried on the next page load for whatever it could not move.
 */
export function createMigratingStorage(
  primary: SaveStorage,
  legacy: LegacyStorage | null,
): SaveStorage {
  let migration: Promise<{ failed: string[]; error: unknown }> | null = null;
  const ready = (): Promise<{ failed: string[]; error: unknown }> => {
    migration ??=
      legacy === null
        ? Promise.resolve({ failed: [], error: null })
        : migrateLegacySaves(legacy, primary);
    return migration;
  };
  const old = (key: string): string | null => legacy?.getItem(key) ?? null;

  return {
    get: async (key) => {
      await ready();
      try {
        return (await primary.get(key)) ?? old(key);
      } catch (error) {
        const value = old(key);
        if (value === null) throw error;
        return value;
      }
    },
    setAll: async (entries) => {
      await ready();
      await primary.setAll(entries);
      // The slot now lives in `primary`; a stale legacy copy would only come back later.
      for (const [key] of entries) legacy?.removeItem(key);
    },
    removeAll: async (keys) => {
      await ready();
      const wasLegacy = keys.some((key) => old(key) !== null);
      for (const key of keys) legacy?.removeItem(key);
      try {
        await primary.removeAll(keys);
      } catch (error) {
        if (!wasLegacy) throw error;
      }
    },
    keys: async () => {
      await ready();
      const older = legacy === null ? [] : legacyKeys(legacy);
      let newer: string[] = [];
      try {
        newer = await primary.keys();
      } catch (error) {
        if (older.length === 0) throw error;
      }
      return [...new Set([...newer, ...older])].sort();
    },
    problem: async () => {
      const { failed, error } = await ready();
      try {
        await primary.keys();
      } catch (unavailable) {
        return saveErrorText(unavailable);
      }
      const left = failed.filter((slot) => old(SAVE_PREFIX + slot) !== null);
      return left.length === 0
        ? null
        : `Some older saves could not be moved yet and are still listed. ${saveErrorText(error)}`;
    },
  };
}

const unavailableStorage: SaveStorage = {
  get: () => Promise.reject(new StoreUnavailableError()),
  setAll: () => Promise.reject(new StoreUnavailableError()),
  removeAll: () => Promise.reject(new StoreUnavailableError()),
  keys: () => Promise.reject(new StoreUnavailableError()),
};

/** The page's save storage, or `null` outside a browser. */
export function createBrowserStorage(): SaveStorage | null {
  if (typeof window === 'undefined') return null;
  let legacy: LegacyStorage | null = null;
  try {
    legacy = window.localStorage;
  } catch {
    // Blocked: nothing to migrate.
  }
  // Reading the `indexedDB` property can itself throw where storage is blocked.
  let primary = unavailableStorage;
  try {
    const factory = (window as { indexedDB?: IDBFactory }).indexedDB;
    if (factory !== undefined) primary = createIndexedDbStorage(factory);
  } catch {
    // Keep `unavailableStorage`.
  }
  return createMigratingStorage(primary, legacy);
}

/** Trimmed slot name, or `null` if empty or too long. */
export function normalizeSlotName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_SLOT_NAME ? trimmed : null;
}

/** Plain-JSON snapshot text of a world. Throws `SnapshotError('poisoned')` for a poisoned world. */
export function serializeWorld(world: World): string {
  return JSON.stringify(snapshot(world));
}

/**
 * The world is serialised before this returns its promise, so later steps or a new game cannot
 * change what is written. `text` defaults to a fresh serialisation of `world`.
 */
export async function writeSave(
  storage: SaveStorage,
  slot: string,
  world: World,
  nowMs: number,
  text: string = serializeWorld(world),
): Promise<SaveMeta> {
  const meta: SaveMeta = {
    slot,
    savedAtMs: nowMs,
    tick: world.state.tick,
    seed: world.state.seed,
    hash: hashState(world.state),
    company: playerCompany(world.state)?.name ?? '',
    bytes: text.length,
  };
  await storage.setAll([
    [SAVE_PREFIX + slot, text],
    [META_PREFIX + slot, JSON.stringify(meta)],
  ]);
  return meta;
}

export function readSave(storage: SaveStorage, slot: string): Promise<string | null> {
  return storage.get(SAVE_PREFIX + slot);
}

export function deleteSave(storage: SaveStorage, slot: string): Promise<void> {
  return storage.removeAll([SAVE_PREFIX + slot, META_PREFIX + slot]);
}

function parseMeta(slot: string, text: string | null): SaveMeta | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as Partial<SaveMeta>;
    if (typeof raw.tick !== 'number' || typeof raw.savedAtMs !== 'number') return null;
    return {
      slot,
      savedAtMs: raw.savedAtMs,
      tick: raw.tick,
      seed: raw.seed ?? 0,
      hash: raw.hash ?? '',
      company: raw.company ?? '',
      bytes: raw.bytes ?? 0,
    };
  } catch {
    return null;
  }
}

/** Slots, newest first. A slot whose metadata is missing or corrupt is listed with blanks. */
export async function listSaves(storage: SaveStorage): Promise<SaveMeta[]> {
  const out: SaveMeta[] = [];
  for (const key of await storage.keys()) {
    if (!key.startsWith(SAVE_PREFIX)) continue;
    const slot = key.slice(SAVE_PREFIX.length);
    out.push(
      parseMeta(slot, await storage.get(META_PREFIX + slot)) ?? {
        slot,
        savedAtMs: 0,
        tick: 0,
        seed: 0,
        hash: '',
        company: '',
        bytes: 0,
      },
    );
  }
  return out.sort((a, b) => b.savedAtMs - a.savedAtMs || a.slot.localeCompare(b.slot));
}
