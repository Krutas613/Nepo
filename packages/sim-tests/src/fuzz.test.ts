import { describe, expect, it } from 'vitest';
import { createWorld, hashValue, step, type World } from '@nepo/sim/engine';
import type { Event } from '@nepo/sim/schema';
import { fuzzCommands } from './fuzz.js';
import { scenarioByName } from './scenarios.js';
import { SEEDS } from './helpers.js';

const TICKS = 360;

function play(seed: number): { world: World; events: Event[] } {
  const spec = scenarioByName('fuzz');
  const world = createWorld({ seed, scenario: spec.scenario, systems: spec.systems });
  const events: Event[] = [];
  for (let i = 0; i < TICKS; i++) {
    spec.driver?.(world);
    step(world);
    events.push(...world.lastEvents);
  }
  return { world, events };
}

describe('fuzz scenario (engine-1)', () => {
  const runs = SEEDS.map(play);
  const events = runs.flatMap((r) => r.events);
  const of = <T extends Event['type']>(type: T): Extract<Event, { type: T }>[] =>
    events.filter((e): e is Extract<Event, { type: T }> => e.type === type);

  it('different seeds are different games, not one game with a different label', () => {
    const withoutSeed = runs.map(({ world }) => hashValue({ ...world.state, seed: 0 }));
    expect(new Set(withoutSeed).size).toBe(SEEDS.length);
    const sold = runs.map((r) =>
      r.events.reduce((n, e) => n + (e.type === 'store.sold' ? e.payload.quantity : 0), 0),
    );
    expect(new Set(sold).size).toBe(SEEDS.length);
  });

  it('commands are a pure function of the world and never draw from it', () => {
    const { world } = runs[0]!;
    const before = hashValue(world.state);
    expect(fuzzCommands(world)).toEqual(fuzzCommands(world));
    expect(hashValue(world.state)).toBe(before);
  });

  it('reaches the branches the scripted run never does', () => {
    const codes = new Set(of('command.rejected').map((e) => e.payload.code));
    for (const code of [
      'not_owner',
      'unknown_city',
      'insufficient_cash',
      'principal_too_large',
      'no_market_demand',
      'invalid_price',
      'target_exceeds_capacity',
    ]) {
      expect(codes).toContain(code);
    }
    for (const type of [
      'credit.overdrawn',
      'credit.insolvent',
      'credit.restored',
      'loan.payment_missed',
      'loan.defaulted',
      'loan.repaid',
      'store.sold',
    ] as const) {
      expect(of(type).length, type).toBeGreaterThan(0);
    }
    expect(of('production.completed').some((e) => e.payload.outputs.length > 1)).toBe(true);
    for (const { world } of runs) {
      const stores = Object.values(world.state.retail.stores);
      expect(stores.length).toBeGreaterThan(1);
      expect(new Set(stores.map((s) => s.ownerId)).size).toBeGreaterThan(1);
      expect(world.state.economy.macro.priceIndex).toBeGreaterThan(1);
    }
    const shrunk = runs
      .flatMap(({ world }) => Object.values(world.state.retail.stores))
      .flatMap((s) => Object.values(s.shelves))
      .reduce((n, line) => n + line.shrunk, 0);
    expect(shrunk).toBeGreaterThan(0);
  });
});
