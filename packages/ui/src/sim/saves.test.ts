import { describe, expect, it } from 'vitest';
import {
  createMemoryStorage,
  createMigratingStorage,
  deleteSave,
  listSaves,
  META_PREFIX,
  migrateLegacySaves,
  readSave,
  SAVE_PREFIX,
  saveErrorText,
  StoreUnavailableError,
  type LegacyStorage,
  type SaveStorage,
} from './saves.js';

function legacyWith(slots: Record<string, string>): LegacyStorage & { map: Map<string, string> } {
  const map = new Map<string, string>([['unrelated', 'x']]);
  let t = 0;
  for (const [slot, text] of Object.entries(slots)) {
    map.set(SAVE_PREFIX + slot, text);
    map.set(META_PREFIX + slot, JSON.stringify({ tick: 1, savedAtMs: ++t }));
  }
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

function quota(): Error {
  const error = new Error('full');
  error.name = 'QuotaExceededError';
  return error;
}

/** Accepts `room` writes, then behaves like a full store. */
function fillsUpAfter(room: number, target: SaveStorage = createMemoryStorage()): SaveStorage {
  let left = room;
  return {
    ...target,
    setAll: (entries) => (left-- > 0 ? target.setAll(entries) : Promise.reject(quota())),
  };
}

const slotNames = async (s: SaveStorage): Promise<string[]> =>
  (await listSaves(s)).map((m) => m.slot).sort();

describe('migration from localStorage', () => {
  it('moves every slot and its metadata once', async () => {
    const legacy = legacyWith({ a: 'A', b: 'B' });
    const target = createMemoryStorage();
    expect((await migrateLegacySaves(legacy, target)).failed).toEqual([]);
    expect([...legacy.map.keys()]).toEqual(['unrelated']);
    expect(await readSave(target, 'a')).toBe('A');
    expect(await slotNames(target)).toEqual(['a', 'b']);
    expect((await listSaves(target))[0]?.savedAtMs).toBeGreaterThan(0);
  });

  it('loses nothing when the store fills up partway, and finishes later', async () => {
    const legacy = legacyWith({ a: 'A', b: 'B', c: 'C' });
    const inner = createMemoryStorage();
    const first = createMigratingStorage(fillsUpAfter(1, inner), legacy);
    expect(await slotNames(first)).toEqual(['a', 'b', 'c']);
    for (const [slot, text] of [
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
    ] as const) {
      expect(await readSave(first, slot)).toBe(text);
    }
    expect(await first.problem?.()).toContain('delete old saves');
    expect(legacy.map.has(SAVE_PREFIX + 'a')).toBe(false);
    expect(legacy.map.has(SAVE_PREFIX + 'b')).toBe(true);

    const next = createMigratingStorage(inner, legacy);
    expect(await slotNames(next)).toEqual(['a', 'b', 'c']);
    expect([...legacy.map.keys()]).toEqual(['unrelated']);
    expect(await next.problem?.()).toBeNull();
  });

  it('keeps both when the name is already taken by a different save', async () => {
    const target = createMemoryStorage();
    await target.setAll([[SAVE_PREFIX + 'a', 'newer']]);
    await migrateLegacySaves(legacyWith({ a: 'older' }), target);
    expect(await readSave(target, 'a')).toBe('newer');
    expect(await readSave(target, 'a (old)')).toBe('older');
  });

  it('keeps old saves usable and deletable when the store is unavailable', async () => {
    const down = (): Promise<never> => Promise.reject(new StoreUnavailableError());
    const storage = createMigratingStorage(
      { get: down, setAll: down, removeAll: down, keys: down },
      legacyWith({ a: 'A' }),
    );
    expect(await slotNames(storage)).toEqual(['a']);
    expect(await readSave(storage, 'a')).toBe('A');
    expect(await storage.problem?.()).toContain('Export');
    await expect(storage.setAll([[SAVE_PREFIX + 'b', 'B']])).rejects.toThrow();
    await deleteSave(storage, 'a');
    expect(await storage.keys().catch(() => [])).toEqual([]);
  });
});

describe('storage error messages', () => {
  it.each([quota(), new StoreUnavailableError(), new Error('boom'), null])(
    'tells the player to export and delete old saves (%s)',
    (error) => {
      expect(saveErrorText(error)).toContain('Export');
      expect(saveErrorText(error)).toContain('delete old saves');
    },
  );
});
