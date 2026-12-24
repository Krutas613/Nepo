import { describe, expect, it } from 'vitest';
import { ACCOUNTS } from '@nepo/sim/accounting';
import { createWorld, hashState, restore, snapshot, step, type World } from '@nepo/sim/engine';
import type { CompanyId, Event } from '@nepo/sim/schema';
import { GoodsTracker } from './goods.js';
import { HUMAN_DAYS } from './human-run.js';
import { runInvariants, type Violation } from './invariants.js';
import { scenarioByName } from './scenarios.js';
import { LedgerTally } from './ledger-tally.js';
import { SEEDS } from './helpers.js';

// The 5 seeds x 5 years sweeps are in `exit-*.test.ts` (exit-suite.ts).

interface HumanRun {
  world: World;
  events: Event[];
  hashes: string[];
  violations: Violation[];
}

/** The scripted run to day 360, every invariant checked after every tick. */
function humanRun(seed: number, restoreAt?: number): HumanRun {
  const spec = scenarioByName('human');
  let world = createWorld({ seed, scenario: spec.scenario, systems: spec.systems });
  const goods = new GoodsTracker();
  const ledger = new LedgerTally();
  ledger.observe(world);
  const run: HumanRun = { world, events: [], hashes: [], violations: [] };
  while (world.state.tick < HUMAN_DAYS.end) {
    if (world.state.tick === restoreAt) {
      const text = JSON.stringify(snapshot(world));
      world = restore(JSON.parse(text) as unknown, spec.systems);
    }
    spec.driver?.(world);
    step(world);
    goods.observe(world);
    ledger.observe(world);
    run.events.push(...world.lastEvents);
    run.hashes.push(hashState(world.state));
    run.violations.push(...runInvariants(world, { seed, goods, ledger }).violations);
  }
  run.world = world;
  return run;
}

describe('M1 exit criteria: scripted human run', () => {
  const player = 'co_000001' as CompanyId;

  it.each(SEEDS)('seed %i: build, borrow, run a year, read the books', (seed) => {
    const { world, events, violations } = humanRun(seed);
    expect(violations).toEqual([]);
    const of = <T extends Event['type']>(type: T): Extract<Event, { type: T }>[] =>
      events.filter((e): e is Extract<Event, { type: T }> => e.type === type);
    expect(of('command.rejected').map((e) => e.payload)).toEqual([]);

    const plants = Object.values(world.state.manufacturing.facilities);
    const stores = Object.values(world.state.retail.stores);
    expect(plants.map((p) => p.status)).toEqual(['operating', 'operating']);
    expect(stores.map((s) => s.status)).toEqual(['operating', 'operating']);
    expect(of('production.completed').length).toBeGreaterThan(0);
    expect(of('store.restocked').length).toBeGreaterThan(0);
    const sold = of('store.sold');
    expect(sold.reduce((n, e) => n + e.payload.quantity, 0)).toBeGreaterThan(0);
    // Both supply paths work: each plant supplies its own store, at a different price.
    const restocks = of('store.restocked');
    for (const [i, plant] of plants.entries()) {
      expect(Object.values(plant.outputs).every((lot) => lot.issued > 0)).toBe(true);
      const fed = restocks.filter((e) => e.payload.facilityId === plant.id);
      expect([...new Set(fed.map((e) => e.payload.storeId))]).toEqual([stores[i]?.id]);
    }
    expect(new Set(sold.map((e) => e.payload.storeId))).toEqual(new Set(stores.map((s) => s.id)));
    const prices = stores.map((s) => Object.values(s.shelves)[0]?.price);
    expect(new Set(prices).size).toBe(2);
    expect(of('store.price_set').some((e) => e.payload.price !== null)).toBe(true);

    expect(of('loan.issued')).toHaveLength(1);
    const payments = of('loan.payment').length;
    expect(payments).toBeGreaterThan(0);
    expect(payments).toBeLessThanOrEqual(12);
    expect(of('loan.payment_missed')).toHaveLength(0);

    const ledger = world.state.accounting.entities[player];
    if (ledger === undefined) throw new Error('no player ledger');
    const months = ledger.reports.filter((r) => r.kind === 'month');
    expect(months.map((r) => r.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const store = stores[0];
    if (store === undefined) throw new Error('no store');
    const firstFullMonth = Math.floor(store.completesTick / 30) + 1;
    for (const r of months.slice(firstFullMonth)) {
      expect(r.income.revenue).toBeGreaterThan(0);
    }
    const years = ledger.reports.filter((r) => r.kind === 'year');
    expect(years).toHaveLength(1);
    const year = years[0];
    if (year === undefined) throw new Error('no year report');
    expect(year.income.revenue).toBeGreaterThan(0);
    expect(year.balance.assets).toBe(year.balance.liabilities + year.balance.equity);
    expect(year.cashFlow.netChange).toBe(year.cashFlow.closingCash - year.cashFlow.openingCash);
    expect(year.cashFlow.closingCash).toBe(ledger.accounts[ACCOUNTS.CASH]?.balance);
  });

  it('two runs are hash-identical at every tick', () => {
    expect(humanRun(3).hashes).toEqual(humanRun(3).hashes);
  });

  it.each([17, 60, 61, 62, 200])('snapshot/restore before tick %i continues identically', (at) => {
    const straight = humanRun(4);
    const resumed = humanRun(4, at);
    expect(resumed.violations).toEqual([]);
    expect(resumed.hashes).toEqual(straight.hashes);
  });
});
