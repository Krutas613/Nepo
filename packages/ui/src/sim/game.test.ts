/** The vertical slice played through the store, read back through the UI's selectors. */
import { describe, expect, it } from 'vitest';
import {
  buildFacility,
  buildStore,
  requestLoan,
  setPrice,
  setProduction,
  setRecipe,
  setRestockPolicy,
} from './commands.js';
import {
  advisories,
  dailyDemandAt,
  facilityName,
  facilityStatus,
  nextPayment,
  playerFacilityIds,
  playerLoans,
  playerStoreIds,
  runwayDays,
} from './ops.js';
import { CONTENT_FILES, ContentError, buildScenario, loadScenario } from './content.js';
import { EventLog, EVENT_BUFFER_CAP, ROUTINE_CAP } from './eventLog.js';
import { ledgerOf, liveReport } from './queries.js';
import { createMemoryStorage, serializeWorld } from './saves.js';
import { cashOf, playerCompanyId } from './selectors.js';
import { GameStore, marketPriceKey } from './store.js';
import { summarizeEvent } from '../views/eventFilter.js';
import { humanReason } from '../views/useCommand.js';

const noFrames = { request: () => 0, cancel: () => undefined };
const newStore = (): GameStore =>
  new GameStore({ scheduler: noFrames, storage: createMemoryStorage(), seed: 1 });

describe('content', () => {
  it('assembles the checked-in data and both scenarios', () => {
    expect(loadScenario('vertical_slice').companies[0]?.startingCash).toBe(18_000_000);
    expect(loadScenario('sandbox').companies[0]?.startingCash).toBe(180_000_000);
    expect(Object.keys(loadScenario('sandbox').content.products)).toContain('bread');
  });

  it('surfaces the issue list for a bad data file', () => {
    const bad = { ...CONTENT_FILES, products: [{ id: 'bread' }] };
    expect(() => buildScenario({}, bad)).toThrow(ContentError);
    try {
      buildScenario({}, bad);
    } catch (error) {
      expect((error as ContentError).issues.some((i) => i.startsWith('products.'))).toBe(true);
    }
  });
});

describe('vertical slice through the store', () => {
  const store = newStore();
  const player = playerCompanyId(store.getWorld().state);
  if (player === null) throw new Error('no player');
  const content = store.getWorld().scenario.content;
  const state = () => store.getWorld().state;

  it('builds, configures, borrows and sells, all visible through selectors', () => {
    store.dispatch(buildFacility(player, 'bread_plant' as never, 'harbour_bay' as never));
    store.stepOnce();
    const [plant] = playerFacilityIds(state(), player);
    if (plant === undefined) throw new Error('no plant');
    store.dispatch(setRecipe(player, plant, 'bread_batch' as never));
    store.dispatch(setProduction(player, plant, 200));
    store.dispatch(buildStore(player, 'corner_store' as never, 'harbour_bay' as never));
    store.stepOnce();
    const [shop] = playerStoreIds(state(), player);
    if (shop === undefined) throw new Error('no store');
    store.dispatch(setRestockPolicy(player, shop, 'bread' as never, plant, 1000));
    store.dispatch(requestLoan(player, 5_000_000, 12));
    store.stepOnce();

    const facility = state().manufacturing.facilities[plant];
    expect(facility && facilityStatus(facility, state().tick).label).toMatch(/^Building, \d+ days/);
    expect(facilityName(content, state(), plant)).toBe('Bread plant #1');
    expect(playerLoans(state(), player)).toHaveLength(1);

    store.stepMany(117);
    expect(state().tick).toBe(120);
    expect(store.getView().rejections).toEqual([]);
    expect(state().manufacturing.facilities[plant]?.status).toBe('operating');
    expect(state().retail.stores[shop]?.status).toBe('operating');
    expect(liveReport(state(), player)?.balance.equity).toBeGreaterThan(0);
    const reports = ledgerOf(state(), player)?.reports.filter((r) => r.kind === 'month') ?? [];
    expect(reports).toHaveLength(4);
    expect(reports.at(-1)?.income.revenue).toBeGreaterThan(0);
    expect(store.getView().events.some((e) => e.type === 'store.sold')).toBe(true);
    expect(store.getView().events.some((e) => e.type === 'loan.issued')).toBe(true);
    expect(store.priceHistory(marketPriceKey('harbour_bay', 'bread')).length).toBeGreaterThan(100);
    expect(runwayDays(content, state(), player)).toBeGreaterThan(0);
    const loan = playerLoans(state(), player)[0];
    expect(loan && nextPayment(state(), content, loan)?.principal).toBeGreaterThan(0);

    const shelf = state().retail.stores[shop];
    if (shelf === undefined) throw new Error('gone');
    const atMarket = state().economy.markets[shelf.marketId]?.products['bread' as never];
    expect(
      dailyDemandAt(content, state(), shelf, 'bread' as never, (atMarket?.referencePrice ?? 0) * 3),
    ).toBe(0);
  });

  it('summarizes every buffered event with names and no raw key=value fallback', () => {
    for (const event of store.getView().events) {
      const text = summarizeEvent(event, { content, state: state() });
      expect(text, event.type).not.toMatch(/(^| )\w+Id=/);
    }
  });

  it('raises an alert when a price is above what anyone pays, and surfaces rejections', () => {
    const [shop] = playerStoreIds(state(), player);
    const [plant] = playerFacilityIds(state(), player);
    if (shop === undefined || plant === undefined) throw new Error('missing');
    store.dispatch(setPrice(player, shop, 'bread' as never, 100_000));
    store.dispatch(requestLoan(player, 900_000_000, 12));
    store.stepOnce();
    expect(advisories(content, state(), player).some((a) => a.text.includes('nobody buys'))).toBe(
      true,
    );
    const rejection = store.getView().rejections.at(-1);
    expect(rejection?.code).toBe('principal_too_large');
    expect(humanReason(rejection?.code ?? '', rejection?.reason ?? '')).toContain('$9,000,000.00');
  });

  it('round-trips a save and keeps the content pack', () => {
    const copy = newStore();
    const loaded = copy.loadFromText(serializeWorld(store.getWorld()));
    expect(loaded).toEqual({ ok: true });
    expect(copy.stateHash()).toBe(store.stateHash());
    expect(cashOf(copy.getWorld().state, player)).toBe(cashOf(state(), player));
    copy.newGame({ seed: 2, scenarioId: 'sandbox' });
    expect(cashOf(copy.getWorld().state, player)).toBe(180_000_000);
  });
});

describe('event log', () => {
  const event = (type: string, tick: number, seq: number) => ({ type, tick, seq }) as never;

  it('does not let routine traffic push out rare events, and keeps order', () => {
    const log = new EventLog();
    log.push(event('loan.issued', 0, 0));
    for (let i = 0; i < ROUTINE_CAP * 3; i++) log.push(event('ledger.posted', 1 + i, 0));
    log.push(event('command.rejected', 10, 1));
    const out = log.snapshot();
    expect(out.length).toBeLessThanOrEqual(EVENT_BUFFER_CAP);
    expect(out[0]).toMatchObject({ type: 'loan.issued' });
    expect(out.some((e) => e.type === 'command.rejected')).toBe(true);
    for (let i = 1; i < out.length; i++) {
      expect((out[i]?.tick ?? 0) >= (out[i - 1]?.tick ?? 0)).toBe(true);
    }
  });
});
