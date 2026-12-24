/**
 * Corruption tests for `checkLedgerInvariants`: an invariant that cannot fail is worthless, so every
 * way of moving money or restating a report without the journal must be reported. Fixture: two
 * entities, 410 days of postings through a year end, so all report kinds and a closing entry exist.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  InvariantError,
  companyId,
  money,
  type AccountCode,
  type AccountingState,
  type EntityLedger,
  type JournalEntry,
  type Money,
  type PeriodReport,
} from '../schema/index.js';
import {
  cashPurchase,
  cashSale,
  depreciation,
  interestAccrual,
  loanDrawdown,
  openingCapital,
  payroll,
} from './builders.js';
import { ACCOUNTS } from './chart.js';
import { closePeriod } from './close.js';
import { checkLedgerInvariants, type LedgerInvariantCode } from './invariants.js';
import {
  accountOf,
  createAccountingState,
  getLedger,
  openEntity,
  postEntryOrThrow,
} from './ledger.js';
import { makeTestEnv, testCloseDate } from './test-helpers.js';

const A = companyId('co_000001');
const B = companyId('co_000002');
const TICKS = 410;

function play(ticks: number): AccountingState {
  const state = createAccountingState();
  const env = makeTestEnv(0);
  for (const id of [A, B]) {
    openEntity(state, id);
    postEntryOrThrow(state, id, openingCapital(money(10_000_000), 'accounting'), env);
  }
  for (let tick = 0; tick < ticks; tick++) {
    env.tick = tick;
    for (const id of [A, B]) {
      const k = (tick % 7) + (id === A ? 1 : 2);
      const post = (e: Parameters<typeof postEntryOrThrow>[2]): void => {
        postEntryOrThrow(state, id, e, env);
      };
      post(cashPurchase(ACCOUNTS.INVENTORY_FINISHED, money(1_000 * k), 'manufacturing'));
      post(cashSale(money(1_500 * k), money(900 * k), 'retail'));
      post(payroll(money(100 + k), 'retail'));
      if (tick % 30 === 3) post(cashPurchase(ACCOUNTS.PPE, money(12_000), 'manufacturing'));
      if (tick % 30 === 29) post(depreciation(money(100), 'manufacturing'));
      if (tick % 30 === 29) post(interestAccrual(money(9), 'finance'));
      if (tick === 45) post(loanDrawdown(money(50_000), 'finance'));
    }
    closePeriod(state, testCloseDate(tick), env);
  }
  return state;
}

/** Moves money between two accounts without a journal entry: Σ balance stays 0. */
function moveSilently(ledger: EntityLedger, from: AccountCode, to: AccountCode, n: number): void {
  const f = accountOf(ledger, from);
  const t = accountOf(ledger, to);
  f.balance = money(f.balance - n);
  t.balance = money(t.balance + n);
}

function reportOf(ledger: EntityLedger, kind: PeriodReport['kind']): PeriodReport {
  const r = ledger.reports.filter((x) => x.kind === kind).at(-1);
  if (r === undefined) throw new InvariantError('test', `no ${kind} report`);
  return r;
}

function entryAt(state: AccountingState, index: number): JournalEntry {
  const e = state.journal.at(index);
  if (e === undefined) throw new InvariantError('test', `no entry ${index}`);
  return e;
}

function removeReport(ledger: EntityLedger, r: PeriodReport): void {
  ledger.reports.splice(ledger.reports.indexOf(r), 1);
}

/** Detached copy (the state is plain JSON). */
function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const plus = (m: Money, n: number): Money => money(m + n);

describe('checkLedgerInvariants ties the ledger to the journal', () => {
  let clean: AccountingState;
  beforeAll(() => {
    clean = play(TICKS);
  });

  it('accepts the uncorrupted books on every day around a year end', () => {
    expect(checkLedgerInvariants(clean)).toEqual([]);
    for (const ticks of [1, 29, 30, 31, 90, 359, 360, 361]) {
      expect(checkLedgerInvariants(play(ticks)), `after ${ticks} ticks`).toEqual([]);
    }
  });

  type Corruption = [
    name: string,
    code: LedgerInvariantCode,
    corrupt: (ledger: EntityLedger, state: AccountingState) => void,
  ];
  const corruptions: Corruption[] = [
    [
      'cash created against revenue without an entry',
      'balance.journal_mismatch',
      (l) => {
        moveSilently(l, ACCOUNTS.SALES, ACCOUNTS.CASH, 100_000);
      },
    ],
    [
      'cash created against retained earnings without an entry',
      'balance.journal_mismatch',
      (l) => {
        moveSilently(l, ACCOUNTS.RETAINED_EARNINGS, ACCOUNTS.CASH, 1_000_000);
      },
    ],
    [
      'latest entry deleted',
      'balance.journal_mismatch',
      (_l, s) => {
        s.journal.pop();
      },
    ],
    [
      'half of the journal deleted',
      'balance.journal_mismatch',
      (_l, s) => {
        s.journal.splice(0, s.journal.length >> 1);
      },
    ],
    [
      'journal wiped',
      'balance.journal_mismatch',
      (_l, s) => {
        s.journal = [];
      },
    ],
    [
      'every amount of one entry doubled',
      'balance.journal_mismatch',
      (_l, s) => {
        for (const line of entryAt(s, 100).lines) {
          line.debit = money(line.debit * 2);
          line.credit = money(line.credit * 2);
        }
      },
    ],
    [
      'duplicate journal id',
      'entry.out_of_order',
      (_l, s) => {
        entryAt(s, 101).id = entryAt(s, 100).id;
      },
    ],
    [
      'entry dated before its predecessor',
      'entry.out_of_order',
      (_l, s) => {
        entryAt(s, -1).tick -= 1;
      },
    ],
    [
      'monthOpening shifted',
      'opening.journal_mismatch',
      (l) => {
        l.monthOpening[ACCOUNTS.CASH] = plus(l.monthOpening[ACCOUNTS.CASH] ?? money(0), 5);
        l.monthOpening[ACCOUNTS.SALES] = plus(l.monthOpening[ACCOUNTS.SALES] ?? money(0), -5);
      },
    ],
    [
      'yearOpening shifted',
      'opening.journal_mismatch',
      (l) => {
        l.yearOpening[ACCOUNTS.CASH] = plus(l.yearOpening[ACCOUNTS.CASH] ?? money(0), 5);
      },
    ],
    [
      'an entry moved to another month',
      'report.ledger_mismatch',
      (_l, s) => {
        // Same balances, wrong period: the first day of month 2 pulled into month 1.
        const i = s.journal.findIndex((e) => e.tick === 30);
        entryAt(s, i).tick = 29;
      },
    ],
    [
      'last month report deleted',
      'report.discontinuous',
      (l) => {
        removeReport(l, reportOf(l, 'month'));
      },
    ],
    [
      'an early month report deleted',
      'report.discontinuous',
      (l) => {
        l.reports.splice(0, 1);
      },
    ],
    [
      'quarter report deleted',
      'report.discontinuous',
      (l) => {
        removeReport(l, reportOf(l, 'quarter'));
      },
    ],
    [
      'year report deleted',
      'report.discontinuous',
      (l) => {
        removeReport(l, reportOf(l, 'year'));
      },
    ],
    [
      'all reports of one entity deleted',
      'report.discontinuous',
      (l) => {
        l.reports = [];
      },
    ],
    [
      'last month report deleted for every entity at once',
      'report.discontinuous',
      (_l, s) => {
        for (const id of [A, B])
          removeReport(getLedger(s, id), reportOf(getLedger(s, id), 'month'));
      },
    ],
    [
      'month report duplicated',
      'report.discontinuous',
      (l) => {
        l.reports.push(copy(reportOf(l, 'month')));
      },
    ],
    [
      'report misdated',
      'report.discontinuous',
      (l) => {
        reportOf(l, 'month').year += 1;
      },
    ],
  ];
  for (const [name, code, corrupt] of corruptions) {
    it(`reports ${code}: ${name}`, () => {
      const state = copy(clean);
      corrupt(getLedger(state, A), state);
      const found = checkLedgerInvariants(state);
      expect(found.map((v) => v.code)).toContain(code);
    });
  }

  it('names the entity and account, and does not blame the other entity', () => {
    const state = copy(clean);
    moveSilently(getLedger(state, B), ACCOUNTS.SALES, ACCOUNTS.CASH, 7);
    const found = checkLedgerInvariants(state);
    expect(found.map((v) => [v.code, v.entityId])).toEqual([
      ['balance.journal_mismatch', B],
      ['balance.journal_mismatch', B],
    ]);
    expect(found[0]?.message).toContain(ACCOUNTS.CASH);
    expect(found[1]?.message).toContain(ACCOUNTS.SALES);
  });

  it('reports a change to any single figure of a month, quarter or year report', () => {
    for (const kind of ['month', 'quarter', 'year'] as const) {
      const sample = reportOf(getLedger(clean, A), kind);
      for (const part of ['income', 'balance', 'cashFlow'] as const) {
        for (const field of Object.keys(sample[part]).sort()) {
          const state = copy(clean);
          const figures = reportOf(getLedger(state, A), kind)[part] as unknown as Record<
            string,
            number | Record<string, number>
          >;
          const target = figures[field];
          if (typeof target === 'number') figures[field] = target + 1;
          else if (target !== undefined) {
            const code = part === 'income' ? ACCOUNTS.WAGES : ACCOUNTS.LOANS;
            target[code] = (target[code] ?? 0) + 1;
          }
          expect(
            checkLedgerInvariants(state).map((v) => v.code),
            `${kind}.${part}.${field}`,
          ).toContain('report.ledger_mismatch');
        }
      }
    }
  });

  it('reports a falsified report whose own identities still hold', () => {
    const state = copy(clean);
    const r = reportOf(getLedger(state, A), 'month');
    r.balance.assets = plus(r.balance.assets, 5_000_000);
    r.balance.equity = plus(r.balance.equity, 5_000_000);
    r.cashFlow.closingCash = plus(r.cashFlow.closingCash, 5);
    r.cashFlow.netChange = plus(r.cashFlow.netChange, 5);
    r.cashFlow.operating = plus(r.cashFlow.operating, 5);
    expect(checkLedgerInvariants(state).map((v) => v.code)).toEqual(['report.ledger_mismatch']);
  });

  it('does not judge report continuity on a ledger that was never closed', () => {
    const state = createAccountingState();
    const env = makeTestEnv(100);
    openEntity(state, A);
    postEntryOrThrow(state, A, openingCapital(money(5), 'accounting'), env);
    expect(checkLedgerInvariants(state)).toEqual([]);
  });
});
