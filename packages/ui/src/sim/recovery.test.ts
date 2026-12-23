import { accountingSystem } from '@nepo/sim/accounting';
import type { System } from '@nepo/sim/engine';
import { SMOKE_SCENARIO } from '@nepo/sim/schema';
import { describe, expect, it, vi } from 'vitest';
import type { FrameScheduler } from './clock.js';
import type * as Saves from './saves.js';
import { createMemoryStorage, serializeWorld } from './saves.js';
import { playerCompany, playerCompanyId } from './selectors.js';
import { GameStore } from './store.js';

vi.mock('./saves.js', async (original) => {
  const actual = await original<typeof Saves>();
  return { ...actual, serializeWorld: vi.fn(actual.serializeWorld) };
});

const noFrames: FrameScheduler = { request: () => 0, cancel: () => undefined };

function bombAt(tick: number): System<{ n: number }> {
  return {
    id: 'ai',
    handles: [],
    init: () => ({ n: 0 }),
    phases: {
      apply(ctx) {
        if (ctx.tick === tick) throw new Error('bomb');
      },
    },
  };
}

function makeStore(failAt: number): GameStore {
  return new GameStore({
    scheduler: noFrames,
    storage: createMemoryStorage(),
    scenario: SMOKE_SCENARIO,
    systems: [accountingSystem, bombAt(failAt)],
    seed: 9,
  });
}

function rename(store: GameStore, name: string): void {
  const issuer = playerCompanyId(store.getWorld().state);
  if (issuer === null) throw new Error('no player');
  store.dispatch({ type: 'company.rename', issuer, payload: { name } });
}

describe('crash recovery', () => {
  it('serialises nothing while the game runs', () => {
    const store = makeStore(-1);
    vi.mocked(serializeWorld).mockClear();
    for (let i = 0; i < 200; i++) store.stepOnce();
    store.stepMany(400);
    expect(serializeWorld).not.toHaveBeenCalled();
  });

  it('rebuilds the day before the failure, with the commands that had run', async () => {
    const store = makeStore(250);
    store.stepMany(100);
    rename(store, 'Acme');
    store.stepMany(150);
    const straight = makeStore(-1);
    straight.stepMany(100);
    rename(straight, 'Acme');
    straight.stepMany(150);
    rename(store, 'Never ran');
    store.stepMany(5);
    expect(store.getView().poisoned?.tick).toBe(250);

    // The step from day 250 failed, so the command queued for it is left out.
    const text = await store.recoverSnapshot();
    const healthy = makeStore(-1);
    expect(healthy.loadFromText(text)).toEqual({ ok: true });
    expect(healthy.getView().tick).toBe(250);
    expect(playerCompany(healthy.getWorld().state)?.name).toBe('Acme');
    expect(healthy.getWorld().state.pendingCommands).toHaveLength(0);
    expect(healthy.stateHash()).toBe(straight.stateHash());
  });

  it('replays from the latest save, including commands queued when it was made', async () => {
    const store = makeStore(60);
    store.stepMany(40);
    rename(store, 'Queued at save');
    await store.saveSlot('a', 1);
    expect(store.getView().recoveryBaseTick).toBe(40);
    store.stepMany(100);
    const healthy = makeStore(-1);
    expect(healthy.loadFromText(await store.recoverSnapshot())).toEqual({ ok: true });
    expect(healthy.getView().tick).toBe(60);
    expect(playerCompany(healthy.getWorld().state)?.name).toBe('Queued at save');
  });
});

describe('async slot loading', () => {
  it('does not load over a game started while the slot was being read', async () => {
    const store = makeStore(-1);
    store.stepMany(10);
    await store.saveSlot('a', 1);
    const pending = store.loadSlot('a');
    store.newGame({ seed: 2 });
    expect(await pending).toMatchObject({ ok: false, code: 'superseded' });
    expect(store.getView().tick).toBe(0);
    expect(store.getView().seed).toBe(2);
  });

  it('writes the game as it was when Save was pressed', async () => {
    const store = makeStore(-1);
    store.stepMany(10);
    const pending = store.saveSlot('a', 1);
    store.newGame({ seed: 2 });
    expect(await pending).toMatchObject({ tick: 10, seed: 9 });
    expect(await store.loadSlot('a')).toEqual({ ok: true });
    expect(store.getView().tick).toBe(10);
  });
});
