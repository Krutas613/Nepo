import { SMOKE_SCENARIO, type ProductId } from '@nepo/sim/schema';
import { accountingSystem } from '@nepo/sim/accounting';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { DataTable, rowKeyAction } from '../components/DataTable.js';
import { buildFacility, buildStore, setPrice, setProduction } from '../sim/commands.js';
import { requestLoan, setRecipe, setRestockPolicy } from '../sim/commands.js';
import { GameProvider } from '../sim/hooks.js';
import { advisories, marketShortfalls, playerFacilityIds, playerStoreIds } from '../sim/ops.js';
import { createMemoryStorage } from '../sim/saves.js';
import { playerCompanyId } from '../sim/selectors.js';
import { changeOver } from '../sim/series.js';
import { GameStore } from '../sim/store.js';
import { Factories } from './Factories.js';
import { Overview } from './Overview.js';
import { ownsSpace } from './Shell.js';
import { Stores } from './Stores.js';

const noFrames = { request: () => 0, cancel: () => undefined };
const BREAD = 'bread' as ProductId;

function wrap(store: GameStore, view: ReactElement): string {
  return renderToStaticMarkup(<GameProvider store={store}>{view}</GameProvider>);
}

/** The `value` of the input that follows the label `text`. */
function inputAfter(html: string, text: string): string | undefined {
  return /<input[^>]*value="([^"]*)"/.exec(html.slice(html.indexOf(text)))?.[1];
}

function slice(storeCount = 1) {
  const store = new GameStore({ scheduler: noFrames, storage: createMemoryStorage(), seed: 1 });
  const player = playerCompanyId(store.getWorld().state);
  if (player === null) throw new Error('no player');
  const city = 'harbour_bay' as never;
  // Starting cash does not cover a plant and several stores.
  if (storeCount > 1) {
    store.dispatch(requestLoan(player, 15_000_000, 60));
    store.stepOnce();
  }
  store.dispatch(buildFacility(player, 'bread_plant' as never, city));
  for (let i = 0; i < storeCount; i++) {
    store.dispatch(buildStore(player, 'corner_store' as never, city));
  }
  store.stepMany(40);
  const state = store.getWorld().state;
  const facility = playerFacilityIds(state, player)[0];
  if (facility === undefined) throw new Error('no plant');
  return { store, player, facility, stores: playerStoreIds(state, player) };
}

describe('forms show what is set, including 0 and None, and queued values', () => {
  it('restocking keeps a stored or queued target of 0', () => {
    const { store, player, facility, stores } = slice();
    const shop = stores[0];
    if (shop === undefined) throw new Error('no store');
    const label = 'Keep the shelf stocked to';
    expect(inputAfter(wrap(store, <Stores />), label)).not.toBe('0');
    store.dispatch(setRestockPolicy(player, shop, BREAD, facility, 0));
    expect(inputAfter(wrap(store, <Stores />), label)).toBe('0');
    store.stepOnce();
    expect(inputAfter(wrap(store, <Stores />), label)).toBe('0');
    const content = store.getWorld().scenario.content;
    expect(advisories(content, store.getWorld().state, player).map((a) => a.text)).toEqual(
      expect.arrayContaining([expect.stringContaining('restock target of 0')]),
    );
  });

  it('a queued price is shown rather than the old one', () => {
    const { store, player, stores } = slice();
    const shop = stores[0];
    if (shop === undefined) throw new Error('no store');
    store.dispatch(setPrice(player, shop, BREAD, 321));
    expect(inputAfter(wrap(store, <Stores />), 'Your price per unit')).toBe('3.21');
  });

  it('production keeps a recipe of None and shows a queued target', () => {
    const { store, player, facility } = slice();
    const label = 'Production target (batches per day)';
    const recipe = Object.keys(store.getWorld().scenario.content.recipes).find((r) =>
      r.includes('bread'),
    );
    store.dispatch(setRecipe(player, facility, recipe as never));
    store.dispatch(setProduction(player, facility, 7));
    store.stepOnce();
    store.dispatch(setProduction(player, facility, 0));
    expect(inputAfter(wrap(store, <Factories />), label)).toBe('0');
    store.dispatch(setProduction(player, facility, 7));
    store.dispatch(setRecipe(player, facility, null));
    store.stepOnce();
    expect(wrap(store, <Factories />)).toContain('<option value="" selected="">None</option>');
  });
});

describe('unserved buyers', () => {
  it('counts demand at your price once per market and product', () => {
    const { store, player, facility, stores } = slice(3);
    const state = () => store.getWorld().state;
    const content = store.getWorld().scenario.content;
    const recipe = Object.keys(content.recipes).find((r) => r.includes('bread'));
    store.dispatch(setRecipe(player, facility, recipe as never));
    store.dispatch(setProduction(player, facility, 1_000));
    store.stepMany(5);
    const [market] = Object.values(state().economy.markets);
    if (market === undefined) throw new Error('no market');
    const reference = market.products[BREAD]?.referencePrice ?? 0;
    for (const shop of stores) {
      store.dispatch(setPrice(player, shop, BREAD, Math.round(reference * 1.3)));
      store.dispatch(setRestockPolicy(player, shop, BREAD, facility, 20));
    }
    store.stepMany(20);

    const [shortfall, ...others] = marketShortfalls(content, state(), player);
    expect(others).toEqual([]);
    const lines = stores.map((id) => {
      const line = state().retail.stores[id]?.shelves[BREAD];
      if (line === undefined) throw new Error('no shelf');
      return line;
    });
    const sold = lines.reduce((n, l) => n + l.soldToday, 0);
    const overstated = lines.reduce((n, l) => n + l.unmetToday, 0);
    const demand = state().economy.markets[market.id]?.products[BREAD]?.demandToday ?? 0;
    expect(sold).toBe(60);
    // Fewer buyers at 1.3x the reference price than the sim's reference-price remainder.
    expect(shortfall?.unserved).toBeGreaterThan(0);
    expect((shortfall?.unserved ?? 0) + sold).toBeLessThan(demand);
    expect(shortfall?.unserved).toBeLessThan(overstated);
    expect(Object.values(shortfall?.byStore ?? {}).reduce((n: number, v) => n + Number(v), 0)).toBe(
      shortfall?.unserved,
    );
    const advice = advisories(content, state(), player).filter((a) =>
      a.text.includes('buyers unserved'),
    );
    expect(advice).toHaveLength(1);
    expect(advice[0]?.text).toContain('3 stores sold out');
  });
});

describe('cash change over 30 days', () => {
  it('has no value until the series reaches back 30 days', () => {
    const points = Array.from({ length: 31 }, (_, tick) => ({ tick, value: tick * 10 }));
    expect(changeOver(points.slice(0, 30), 30)).toBeNull();
    expect(changeOver(points, 30)).toBe(300);
  });

  it('is the same after loading a save as before saving it', () => {
    const { store } = slice();
    store.stepMany(20);
    const before = store.getView().cashSeries;
    const overview = wrap(store, <Overview />);
    expect(store.loadFromText(store.serialize() ?? '')).toEqual({ ok: true });
    expect(store.getView().cashSeries).toEqual(before);
    expect(wrap(store, <Overview />)).toBe(overview);
  });

  it('is shown as a dash in a young game', () => {
    const store = new GameStore({
      scheduler: noFrames,
      storage: null,
      scenario: SMOKE_SCENARIO,
      systems: [accountingSystem],
      seed: 1,
    });
    store.stepMany(5);
    expect(wrap(store, <Overview />)).toContain('after 30 days');
  });
});

describe('keyboard access', () => {
  const table = (
    <DataTable
      rows={['a', 'b', 'c']}
      height={200}
      columns={[{ key: 'v', header: 'V', render: (r) => r }]}
      rowKey={(r) => r}
      selectedKey="b"
      onRowClick={() => undefined}
    />
  );

  it('selectable rows are a grid with one tab stop on the selected row', () => {
    const html = renderToStaticMarkup(table);
    expect(html).toContain('role="grid"');
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-selected="true" tabindex="0"/);
    expect(html.match(/aria-selected="false"/g)).toHaveLength(2);
  });

  it('maps keys to selection and movement', () => {
    expect(rowKeyAction('Enter', 1, 3)).toBe('select');
    expect(rowKeyAction(' ', 1, 3)).toBe('select');
    expect(rowKeyAction('ArrowDown', 2, 3)).toBe(2);
    expect(rowKeyAction('ArrowUp', 1, 3)).toBe(0);
    expect(rowKeyAction('End', 0, 3)).toBe(2);
    expect(rowKeyAction('a', 0, 3)).toBeNull();
  });

  it('leaves Space to a focused button, tab or row', () => {
    const focused = (matches: boolean) =>
      ({ closest: () => (matches ? {} : null) }) as unknown as EventTarget;
    expect(ownsSpace(focused(true))).toBe(true);
    expect(ownsSpace(focused(false))).toBe(false);
    expect(ownsSpace(null)).toBe(false);
  });
});
