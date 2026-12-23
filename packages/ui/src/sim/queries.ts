/** Ledger-derived read helpers (pure, public accounting API only). */
import { ACCOUNTS, buildReport, getLedger } from '@nepo/sim/accounting';
import type { DeepReadonly } from '@nepo/sim/engine';
import { calendarFromTick } from '@nepo/sim/engine';
import type {
  CompanyId,
  EntityLedger,
  JournalEntry,
  PeriodKind,
  PeriodReport,
  WorldState,
} from '@nepo/sim/schema';
import { cashOf } from './selectors.js';
import type { SeriesPoint } from './series.js';

export type LedgerView = DeepReadonly<EntityLedger>;

export function ledgerOf(state: WorldState, id: CompanyId | null): LedgerView | null {
  if (id === null || !Object.hasOwn(state.accounting.entities, id)) return null;
  return getLedger(state.accounting, id);
}

/**
 * The live "period to date" report: month-to-date income and cash flow, balance sheet as of now.
 * Cheap (one pass over ~30 accounts), so it is safe to call from selectors every tick.
 */
export function liveReport(state: WorldState, id: CompanyId | null): PeriodReport | null {
  const ledger = ledgerOf(state, id);
  if (ledger === null) return null;
  const date = calendarFromTick(state.tick, state.epochYear);
  return buildReport(ledger, ledger.monthOpening, 'month', date);
}

/** Newest closed report of `kind`, or `null`. */
export function latestReport(
  reports: readonly PeriodReport[],
  kind: PeriodKind,
): PeriodReport | null {
  for (let i = reports.length - 1; i >= 0; i--) {
    const r = reports[i];
    if (r?.kind === kind) return r;
  }
  return null;
}

function cashDelta(entry: DeepReadonly<JournalEntry>): number {
  let delta = 0;
  for (const line of entry.lines) {
    if (line.account === ACCOUNTS.CASH) delta += line.debit - line.credit;
  }
  return delta;
}

/**
 * The closing cash of each of the last `limit` days, rebuilt from the journal, oldest first. The
 * point at tick `t` excludes everything posted on tick `t` or later, as the live series does.
 */
export function cashHistory(state: WorldState, id: CompanyId, limit: number): SeriesPoint[] {
  let balance: number | null = cashOf(state, id);
  if (balance === null) return [];
  const journal = state.accounting.journal;
  const first = Math.max(0, state.tick - limit + 1);
  const points: SeriesPoint[] = [];
  let i = journal.length - 1;
  for (let tick = state.tick; tick >= Math.max(1, first); tick--) {
    points.push({ tick, value: balance });
    for (; i >= 0; i--) {
      const entry = journal[i];
      if (entry === undefined || entry.tick < tick - 1) break;
      if (entry.entityId === id) balance -= cashDelta(entry);
    }
  }
  if (first === 0 && state.tick > 0) {
    // Day 0 is the opening position: the founding capital, before the first day's trading.
    let opening = 0;
    for (const entry of journal) {
      if (entry.tick > 0) break;
      if (entry.entityId !== id) continue;
      if (entry.lines.some((l) => l.account === ACCOUNTS.SHARE_CAPITAL))
        opening += cashDelta(entry);
    }
    points.push({ tick: 0, value: opening });
  }
  return points.reverse();
}
