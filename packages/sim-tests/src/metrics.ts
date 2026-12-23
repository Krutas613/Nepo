/**
 * Sweep metrics (docs/balance-notes.md section 6), accumulated after every tick. Observation only:
 * nothing here feeds back into the sim. Money is in minor units.
 */
import { ACCOUNTS } from '@nepo/sim/accounting';
import type { World } from '@nepo/sim/engine';
import type { CompanyId } from '@nepo/sim/schema';

export interface SeriesStats {
  min: number;
  max: number;
  last: number;
  /** Standard deviation of the daily log change. */
  volatility: number;
}

export interface CashStats {
  start: number;
  min: number;
  minTick: number;
  max: number;
  last: number;
  debt: number;
}

export interface SeedMetrics {
  ticks: number;
  totalCash: number;
  journalEntries: number;
  reports: number;
  companies: number;
  /** Per `market/product`. */
  referencePrice: Record<string, SeriesStats>;
  priceLevel: Record<string, SeriesStats>;
  commodityPrice: Record<string, SeriesStats>;
  /** Batches started / capacity over operating facility-days; `null` with no operating facility. */
  utilisation: number | null;
  unitsSold: { total: number; perOperatingDay: number; maxDay: number };
  cash: Record<string, CashStats>;
  /** Events counted by type; rejections and starvation also by code. */
  events: Record<string, number>;
  /**
   * First tick at which the player's cumulative operating cash flow (cash change excluding capex and
   * loan principal) reaches cumulative capex; months are counted from tick 0. `null` = never.
   */
  payback: { tick: number; months: number } | null;
}

class Series {
  private min = Infinity;
  private max = -Infinity;
  private last = 0;
  private n = 0;
  private mean = 0;
  private m2 = 0;

  push(x: number): void {
    if (this.last > 0 && x > 0) {
      const d = Math.log(x / this.last);
      this.n += 1;
      const delta = d - this.mean;
      this.mean += delta / this.n;
      this.m2 += delta * (d - this.mean);
    }
    this.min = Math.min(this.min, x);
    this.max = Math.max(this.max, x);
    this.last = x;
  }

  stats(): SeriesStats {
    return {
      min: this.min,
      max: this.max,
      last: this.last,
      volatility: this.n > 0 ? Math.sqrt(this.m2 / this.n) : 0,
    };
  }
}

function push(map: Map<string, Series>, key: string, x: number): void {
  let s = map.get(key);
  if (s === undefined) map.set(key, (s = new Series()));
  s.push(x);
}

const statsOf = (map: Map<string, Series>): Record<string, SeriesStats> =>
  Object.fromEntries([...map.keys()].sort().map((k) => [k, map.get(k)!.stats()]));

export class MetricsCollector {
  private readonly reference = new Map<string, Series>();
  private readonly level = new Map<string, Series>();
  private readonly commodity = new Map<string, Series>();
  private readonly cash = new Map<string, CashStats>();
  private readonly events = new Map<string, number>();
  private batches = 0;
  private capacity = 0;
  private sold = 0;
  private maxDay = 0;
  private storeDays = 0;
  private payback: SeedMetrics['payback'] = null;

  /** Call once after `createWorld` and once after every `step`. */
  observe(world: World): void {
    const { state, scenario } = world;
    for (const [marketId, market] of Object.entries(state.economy.markets)) {
      for (const [productId, pm] of Object.entries(market.products)) {
        push(this.reference, `${marketId}/${productId}`, pm.referencePrice);
        push(this.level, `${marketId}/${productId}`, pm.level);
      }
    }
    for (const [productId, c] of Object.entries(state.economy.commodities)) {
      push(this.commodity, productId, c.unitPrice);
    }

    const executed = state.tick - 1;
    for (const f of Object.values(state.manufacturing.facilities)) {
      if (f.status !== 'operating') continue;
      this.capacity += scenario.content.facilityTypes[f.typeId]?.capacity ?? 0;
      for (const batch of f.wip) {
        if (batch.startedTick === executed) this.batches += batch.batches;
      }
    }

    let soldToday = 0;
    for (const e of world.lastEvents) {
      this.count(e.type);
      if (e.type === 'command.rejected') {
        this.count(`command.rejected:${e.payload.commandType}:${e.payload.code}`);
      } else if (e.type === 'production.starved') {
        this.count(`production.starved:${e.payload.reason}`);
      } else if (e.type === 'store.sold') {
        soldToday += e.payload.quantity;
      }
    }
    this.sold += soldToday;
    this.maxDay = Math.max(this.maxDay, soldToday);
    if (Object.values(state.retail.stores).some((s) => s.status === 'operating')) {
      this.storeDays += 1;
    }

    for (const id of Object.keys(state.accounting.entities).sort()) {
      const accounts = state.accounting.entities[id as CompanyId]?.accounts;
      const cash: number = accounts?.[ACCOUNTS.CASH]?.balance ?? 0;
      const debt = 0 - (accounts?.[ACCOUNTS.LOANS]?.balance ?? 0);
      let row = this.cash.get(id);
      if (row === undefined) {
        row = { start: cash, min: cash, minTick: state.tick, max: cash, last: cash, debt };
        this.cash.set(id, row);
      }
      if (cash < row.min) {
        row.min = cash;
        row.minTick = state.tick;
      }
      row.max = Math.max(row.max, cash);
      row.last = cash;
      row.debt = debt;

      if (this.payback === null && state.companies[id as CompanyId]?.controller === 'player') {
        const capex: number = accounts?.[ACCOUNTS.PPE]?.balance ?? 0;
        const operating = cash - row.start + capex - debt;
        if (capex > 0 && operating >= capex) {
          this.payback = { tick: state.tick, months: Math.ceil(state.tick / 30) };
        }
      }
    }
  }

  private count(key: string): void {
    this.events.set(key, (this.events.get(key) ?? 0) + 1);
  }

  result(world: World): SeedMetrics {
    const acc = world.state.accounting;
    let totalCash = 0;
    let reports = 0;
    for (const ledger of Object.values(acc.entities)) {
      totalCash += ledger.accounts[ACCOUNTS.CASH]?.balance ?? 0;
      reports += ledger.reports.length;
    }
    return {
      ticks: world.state.tick,
      totalCash,
      journalEntries: acc.journal.length,
      reports,
      companies: Object.keys(world.state.companies).length,
      referencePrice: statsOf(this.reference),
      priceLevel: statsOf(this.level),
      commodityPrice: statsOf(this.commodity),
      utilisation: this.capacity > 0 ? this.batches / this.capacity : null,
      unitsSold: {
        total: this.sold,
        perOperatingDay: this.storeDays > 0 ? this.sold / this.storeDays : 0,
        maxDay: this.maxDay,
      },
      cash: Object.fromEntries(this.cash),
      events: Object.fromEntries([...this.events].sort(([a], [b]) => (a < b ? -1 : 1))),
      payback: this.payback,
    };
  }
}
