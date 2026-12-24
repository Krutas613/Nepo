/**
 * Ledger invariant checker for tests and sim-tests (ARCHITECTURE.md section 13, design doc section 6).
 * Read-only and stateless: every call replays the whole journal once,
 * O(accounts + journal lines + reports x accounts).
 *
 * The replay is what ties money to the ledger rule: an account balance, a period opening or a
 * report figure that the journal does not explain is a violation, whoever wrote it. It relies on
 * the full journal being in state (Milestone 1) and on the engine's phase order (every posting of a
 * day precedes that day's `close`; only the year-end closing entry follows the reports).
 */
import type {
  AccountCode,
  AccountingState,
  CompanyId,
  EntityLedger,
  JournalEntry,
  JournalEntryId,
  Money,
  PeriodReport,
} from '../schema/index.js';
import { DAYS_PER_MONTH, MONTHS_PER_QUARTER, MONTHS_PER_YEAR } from '../engine/calendar.js';
import { CLOSING_MEMO } from './builders.js';
import { cashFlowSectionOf, incomeLineOf, type CashFlowSection, type IncomeLine } from './chart.js';

export type LedgerInvariantCode =
  | 'entity.unbalanced'
  | 'entry.unbalanced'
  | 'entry.invalid_line'
  | 'entry.unknown_account'
  | 'entry.out_of_order'
  | 'balance.unsafe'
  | 'balance.journal_mismatch'
  | 'opening.journal_mismatch'
  | 'report.cashflow_mismatch'
  | 'report.identity_mismatch'
  | 'report.ledger_mismatch'
  | 'report.discontinuous';

export interface LedgerInvariantViolation {
  code: LedgerInvariantCode;
  entityId?: CompanyId;
  entryId?: JournalEntryId;
  message: string;
}

/** One account of a replay: running balance and the replayed balance at each period's start. */
interface ReplayAccount {
  readonly code: AccountCode;
  readonly line: IncomeLine | null;
  readonly section: CashFlowSection | null;
  balance: number;
  month: number;
  quarter: number;
  year: number;
}

/** One entity's books rebuilt from the journal alone. Transient: lives for one check. */
interface Replay {
  readonly entityId: CompanyId;
  readonly ledger: EntityLedger;
  /** Ascending code order. */
  readonly accounts: ReplayAccount[];
  /** Lookup only, never iterated. */
  readonly byCode: Map<AccountCode, ReplayAccount>;
  /** Index of the first report not yet compared. */
  nextReport: number;
  /** The last compared report, until the period openings are rolled past it. */
  closed: PeriodReport | null;
  firstEntryTick: number | null;
}

function isNonNegSafeInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function describeReport(entityId: CompanyId, r: PeriodReport): string {
  return `${entityId} ${r.kind} report ${r.year}-${r.month} (tick ${r.tick})`;
}

function startReplay(entityId: CompanyId, ledger: EntityLedger): Replay {
  const accounts = (Object.keys(ledger.accounts).sort() as AccountCode[]).map((code) => ({
    code,
    line: incomeLineOf(code),
    section: cashFlowSectionOf(code),
    balance: 0,
    month: 0,
    quarter: 0,
    year: 0,
  }));
  return {
    entityId,
    ledger,
    accounts,
    byCode: new Map(accounts.map((a) => [a.code, a])),
    nextReport: 0,
    closed: null,
    firstEntryTick: null,
  };
}

/** Compares every figure of `r` with the replayed books, which stand where `r` was built. */
function checkReport(replay: Replay, r: PeriodReport, out: LedgerInvariantViolation[]): void {
  const diffs: string[] = [];
  const compare = (name: string, actual: number, expected: number): void => {
    if (actual !== expected) diffs.push(`${name} ${actual}, ledger ${expected}`);
  };
  // Σ movement per income line and Σ balance per type, all debit-normal signed.
  const line: Record<IncomeLine, number> = { revenue: 0, cogs: 0, opex: 0, other: 0, tax: 0 };
  const section: Record<CashFlowSection, number> = {
    cash: 0,
    operating: 0,
    investing: 0,
    financing: 0,
  };
  let assets = 0;
  let liabilities = 0;
  let rest = 0;
  let openingCash = 0;
  let closingCash = 0;
  for (const a of replay.accounts) {
    const movement = a.balance - a[r.kind];
    if (a.code.startsWith('a1')) assets += a.balance;
    else if (a.code.startsWith('a2')) liabilities += a.balance;
    else rest += a.balance;
    if (a.line !== null) {
      line[a.line] += movement;
      compare(`income.byAccount ${a.code}`, r.income.byAccount[a.code] ?? 0, movement);
    } else {
      compare(`balance.byAccount ${a.code}`, r.balance.byAccount[a.code] ?? 0, a.balance);
    }
    if (a.section !== null) section[a.section] += movement;
    if (a.section === 'cash') {
      openingCash += a[r.kind];
      closingCash += a.balance;
    }
  }
  const netIncome = -(line.revenue + line.cogs + line.opex + line.other + line.tax);
  const { income, balance, cashFlow } = r;
  compare('revenue', income.revenue, -line.revenue);
  compare('cogs', income.cogs, line.cogs);
  compare('grossProfit', income.grossProfit, -line.revenue - line.cogs);
  compare('opex', income.opex, line.opex);
  compare('operatingIncome', income.operatingIncome, -line.revenue - line.cogs - line.opex);
  compare('otherIncome', income.otherIncome, -line.other);
  compare('pretaxIncome', income.pretaxIncome, netIncome + line.tax);
  compare('incomeTax', income.incomeTax, line.tax);
  compare('netIncome', income.netIncome, netIncome);
  compare('assets', balance.assets, assets);
  compare('liabilities', balance.liabilities, -liabilities);
  compare('equity', balance.equity, -rest);
  compare('cashFlow.netIncome', cashFlow.netIncome, netIncome);
  compare('operating', cashFlow.operating, netIncome - section.operating);
  compare('investing', cashFlow.investing, -section.investing);
  compare('financing', cashFlow.financing, -section.financing);
  compare('netChange', cashFlow.netChange, section.cash);
  compare('openingCash', cashFlow.openingCash, openingCash);
  compare('closingCash', cashFlow.closingCash, closingCash);
  if (diffs.length > 0) {
    out.push({
      code: 'report.ledger_mismatch',
      entityId: replay.entityId,
      message:
        `${describeReport(replay.entityId, r)}: ${diffs.length} figure(s) differ from the journal: ` +
        diffs.slice(0, 4).join('; '),
    });
  }
}

/** Rolls the period openings past the last compared report, if any. */
function rollOpenings(replay: Replay): void {
  const closed = replay.closed;
  if (closed === null) return;
  replay.closed = null;
  const quarterEnd = closed.month % MONTHS_PER_QUARTER === 0;
  const yearEnd = closed.month === MONTHS_PER_YEAR;
  for (const a of replay.accounts) {
    a.month = a.balance;
    if (quarterEnd) a.quarter = a.balance;
    if (yearEnd) a.year = a.balance;
  }
}

/** Compares every pending report dated `tick` or earlier with the books as replayed so far. */
function settleReports(replay: Replay, tick: number, out: LedgerInvariantViolation[]): void {
  const reports = replay.ledger.reports;
  for (let r = reports[replay.nextReport]; r !== undefined; r = reports[replay.nextReport]) {
    if (r.tick > tick) return;
    if (replay.closed !== null && replay.closed.tick !== r.tick) rollOpenings(replay);
    checkReport(replay, r, out);
    replay.closed = r;
    replay.nextReport += 1;
  }
}

/** Closes every period that ended before `entry`, so its lines land in the right one. */
function advanceTo(replay: Replay, entry: JournalEntry, out: LedgerInvariantViolation[]): void {
  replay.firstEntryTick ??= entry.tick;
  // The closing entry is posted right after its day's reports; every other entry precedes them.
  const isClosing = entry.source === 'accounting' && entry.memo === CLOSING_MEMO;
  settleReports(replay, isClosing ? entry.tick : entry.tick - 1, out);
  if (replay.closed !== null && replay.closed.tick < entry.tick) rollOpenings(replay);
}

function checkJournal(
  state: AccountingState,
  replays: ReadonlyMap<CompanyId, Replay>,
  out: LedgerInvariantViolation[],
): void {
  let previous: JournalEntry | null = null;
  for (const entry of state.journal) {
    const base = { entityId: entry.entityId, entryId: entry.id };
    if (previous !== null) {
      // Ids come from one counter, zero-padded and longer past the padding: length, then text.
      const idAscends =
        entry.id.length === previous.id.length
          ? entry.id > previous.id
          : entry.id.length > previous.id.length;
      if (!idAscends || entry.tick < previous.tick) {
        out.push({
          ...base,
          code: 'entry.out_of_order',
          message: `${entry.id} (tick ${entry.tick}) follows ${previous.id} (tick ${previous.tick})`,
        });
      }
    }
    previous = entry;
    const replay = replays.get(entry.entityId);
    if (replay === undefined) {
      out.push({
        ...base,
        code: 'entry.unknown_account',
        message: `${entry.id}: entity ${entry.entityId} has no ledger`,
      });
      continue;
    }
    advanceTo(replay, entry, out);
    let debit = 0;
    let credit = 0;
    for (const line of entry.lines) {
      const oneSided =
        isNonNegSafeInt(line.debit) &&
        isNonNegSafeInt(line.credit) &&
        (line.debit === 0) !== (line.credit === 0);
      if (!oneSided) {
        out.push({
          ...base,
          code: 'entry.invalid_line',
          message: `${entry.id}: line ${line.account} debit ${String(line.debit)} credit ${String(line.credit)}`,
        });
      }
      const account = replay.byCode.get(line.account);
      if (account === undefined) {
        out.push({
          ...base,
          code: 'entry.unknown_account',
          message: `${entry.id}: unknown account ${line.account}`,
        });
      } else {
        account.balance += line.debit - line.credit;
      }
      debit += line.debit;
      credit += line.credit;
    }
    if (debit !== credit) {
      out.push({
        ...base,
        code: 'entry.unbalanced',
        message: `${entry.id}: debits ${debit} !== credits ${credit}`,
      });
    }
  }
}

/** Balances against the finished replay, and Σ balance === 0. */
function checkBalances(replay: Replay, out: LedgerInvariantViolation[]): void {
  const { entityId, ledger } = replay;
  let sum = 0;
  let safe = true;
  for (const a of replay.accounts) {
    const balance = ledger.accounts[a.code]?.balance ?? 0;
    if (!Number.isSafeInteger(balance) || Object.is(balance, -0)) {
      safe = false;
      out.push({
        code: 'balance.unsafe',
        entityId,
        message: `${entityId} ${a.code} balance ${String(balance)} is not a safe integer`,
      });
      continue;
    }
    sum += balance;
    if (balance !== a.balance) {
      out.push({
        code: 'balance.journal_mismatch',
        entityId,
        message: `${entityId} ${a.code} balance ${balance}, journal ${a.balance}`,
      });
    }
  }
  if (safe && sum !== 0) {
    out.push({
      code: 'entity.unbalanced',
      entityId,
      message: `${entityId}: Σ balance === ${sum}, expected 0`,
    });
  }
}

/** `monthOpening` / `yearOpening` against the replayed balances after the last such close. */
function checkOpenings(replay: Replay, out: LedgerInvariantViolation[]): void {
  const { entityId, ledger } = replay;
  const compare = (
    name: string,
    a: ReplayAccount,
    stored: Money | undefined,
    want: number,
  ): void => {
    if ((stored ?? 0) === want) return;
    out.push({
      code: 'opening.journal_mismatch',
      entityId,
      message: `${entityId} ${name} ${a.code} is ${String(stored)}, journal ${want}`,
    });
  };
  for (const a of replay.accounts) {
    compare('monthOpening', a, ledger.monthOpening[a.code], a.month);
    compare('yearOpening', a, ledger.yearOpening[a.code], a.year);
  }
}

/** Identities inside each report, which need no journal. */
function checkReportIdentities(replay: Replay, out: LedgerInvariantViolation[]): void {
  const { entityId, ledger } = replay;
  for (const r of ledger.reports) {
    const cf = r.cashFlow;
    if (
      cf.netChange !== cf.closingCash - cf.openingCash ||
      cf.netChange !== cf.operating + cf.investing + cf.financing
    ) {
      out.push({
        code: 'report.cashflow_mismatch',
        entityId,
        message:
          `${describeReport(entityId, r)}: netChange ${cf.netChange}, ` +
          `closing - opening ${cf.closingCash - cf.openingCash}, ` +
          `sections ${cf.operating + cf.investing + cf.financing}`,
      });
    }
    const bs = r.balance;
    if (bs.assets !== bs.liabilities + bs.equity) {
      out.push({
        code: 'report.identity_mismatch',
        entityId,
        message:
          `${describeReport(entityId, r)}: assets ${bs.assets} !== ` +
          `liabilities ${bs.liabilities} + equity ${bs.equity}`,
      });
    }
  }
}

/** The report `closePeriod` appends after `r`: the same day's quarter or year, or next month's. */
function reportAfter(r: PeriodReport): { kind: PeriodReport['kind']; tick: number } {
  if (r.kind === 'month' && r.month % MONTHS_PER_QUARTER === 0) {
    return { kind: 'quarter', tick: r.tick };
  }
  if (r.kind === 'quarter' && r.month === MONTHS_PER_YEAR) return { kind: 'year', tick: r.tick };
  return { kind: 'month', tick: r.tick + DAYS_PER_MONTH };
}

/**
 * Exactly one report per elapsed period, in close order, dated by the calendar. A close covers every
 * entity, so the latest month end in state is common to all entities open by then. The current tick
 * is not in this slice: a close that ran for no entity at all shows up only once a later month's
 * entry or report exists. A ledger that was never closed (unit fixtures) is not judged.
 */
function checkContinuity(
  replays: readonly Replay[],
  journal: readonly JournalEntry[],
  out: LedgerInvariantViolation[],
): void {
  const reports = replays.flatMap((p) => p.ledger.reports);
  const first = reports[0];
  if (first === undefined) return;
  const monthsSinceTickZero = (r: PeriodReport): number =>
    r.year * MONTHS_PER_YEAR + r.month - 1 - Math.floor(r.tick / DAYS_PER_MONTH);
  const epochMonths = monthsSinceTickZero(first);
  const lastEntryTick = journal[journal.length - 1]?.tick ?? 0;
  // Last month end strictly before the newest entry, or the newest report, whichever is later.
  let latest = Math.floor(lastEntryTick / DAYS_PER_MONTH) * DAYS_PER_MONTH - 1;
  for (const r of reports) latest = Math.max(latest, r.tick);

  for (const { entityId, ledger, firstEntryTick } of replays) {
    const flag = (message: string): void => {
      out.push({ code: 'report.discontinuous', entityId, message });
    };
    let next: { kind: PeriodReport['kind']; tick: number } | null = null;
    for (const r of ledger.reports) {
      const where = describeReport(entityId, r);
      const isMonthEnd = r.tick % DAYS_PER_MONTH === DAYS_PER_MONTH - 1;
      if (
        !isMonthEnd ||
        monthsSinceTickZero(r) !== epochMonths ||
        epochMonths % MONTHS_PER_YEAR !== 0
      ) {
        flag(`${where}: year and month do not match the tick`);
      }
      if (next === null) {
        const opened = firstEntryTick ?? r.tick;
        if (r.kind !== 'month' || r.tick - opened >= DAYS_PER_MONTH) {
          flag(`${where}: first report, but the books start at tick ${opened}`);
        }
      } else if (r.kind !== next.kind || r.tick !== next.tick) {
        flag(`${where}: expected the ${next.kind} report of tick ${next.tick}`);
      }
      next = reportAfter(r);
    }
    if (next === null) {
      if (firstEntryTick !== null && firstEntryTick <= latest) {
        flag(`${entityId}: no reports, but tick ${latest} was closed`);
      }
    } else if (next.tick <= latest) {
      flag(`${entityId}: the ${next.kind} report of tick ${next.tick} is missing`);
    }
  }
}

/**
 * Returns `[]` when the slice is consistent, otherwise every violation found:
 *
 * - `balance.unsafe`: an account balance is not a safe integer (or is `-0`).
 * - `balance.journal_mismatch`: an account balance is not Σ(debit - credit) of its journal lines.
 * - `entity.unbalanced`: Σ balance over an entity !== 0 (equivalently A !== L + E).
 * - `entry.invalid_line`: a journal line without exactly one positive safe-integer side.
 * - `entry.unbalanced`: a journal entry with Σ debit !== Σ credit.
 * - `entry.unknown_account`: a journal entry for an entity without a ledger, or naming an account
 *   that entity's chart does not have.
 * - `entry.out_of_order`: an entry whose id is not above the previous one's (so ids are unique) or
 *   whose tick is below it.
 * - `opening.journal_mismatch`: `monthOpening` / `yearOpening` is not the replayed balance after the
 *   last month / year close (0 before the first).
 * - `report.cashflow_mismatch`: `netChange !== closingCash - openingCash` or
 *   `netChange !== operating + investing + financing`.
 * - `report.identity_mismatch`: `assets !== liabilities + equity` in a report's balance sheet.
 * - `report.ledger_mismatch`: any figure of a report differs from the journal replayed up to its
 *   tick (one violation per report). Covers `openingCash` === the previous `closingCash`, the income
 *   subtotals, and quarters and years being the sum of their months.
 * - `report.discontinuous`: a missing, repeated, misplaced or misdated report.
 */
export function checkLedgerInvariants(state: AccountingState): LedgerInvariantViolation[] {
  const out: LedgerInvariantViolation[] = [];
  const replays: Replay[] = [];
  const byEntity = new Map<CompanyId, Replay>();
  for (const entityId of Object.keys(state.entities).sort() as CompanyId[]) {
    const ledger = state.entities[entityId];
    if (ledger === undefined) continue;
    const replay = startReplay(entityId, ledger);
    replays.push(replay);
    byEntity.set(entityId, replay);
  }

  checkJournal(state, byEntity, out);
  for (const replay of replays) {
    settleReports(replay, Infinity, out);
    rollOpenings(replay);
    checkBalances(replay, out);
    checkOpenings(replay, out);
    checkReportIdentities(replay, out);
  }
  checkContinuity(replays, state.journal, out);
  return out;
}
