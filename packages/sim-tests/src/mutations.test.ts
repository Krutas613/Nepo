/**
 * Mutation tests: a real system is wrapped to misbehave the way a bug would, and the sweep
 * (`runSeed`, the thing CI runs) must report it. State-poking corruption tests are in
 * `invariants.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SYSTEMS } from '@nepo/sim';
import { ACCOUNTS } from '@nepo/sim/accounting';
import type { AnySystem } from '@nepo/sim/engine';
import { money, quantity, type AccountCode, type WorldState } from '@nepo/sim/schema';
import type { Violation } from './invariants.js';
import { runSeed, type SweepOptions } from './runner.js';
import { scenarioByName } from './scenarios.js';

type Phase = 'apply' | 'production' | 'market' | 'close';

interface Ctx {
  tick: number;
  state: WorldState;
  scenario: { content: { products: Record<string, { basePrice: number }> } };
}

/** `DEFAULT_SYSTEMS` with `mutate` run before or after one phase of one system. */
function broken(
  id: string,
  phase: Phase,
  mutate: (ctx: Ctx) => void,
  when: 'before' | 'after' = 'after',
): AnySystem[] {
  return DEFAULT_SYSTEMS.map((system): AnySystem => {
    if (system.id !== id) return system;
    const original = (system.phases as Partial<Record<Phase, (ctx: unknown) => void>>)[phase];
    if (original === undefined) throw new Error(`${id} has no ${phase} phase`);
    const wrapped = (ctx: unknown): void => {
      if (when === 'before') mutate(ctx as Ctx);
      original(ctx);
      if (when === 'after') mutate(ctx as Ctx);
    };
    return { ...system, phases: { ...system.phases, [phase]: wrapped } };
  });
}

/** The scripted human run over `ticks` with the given systems, as the sweep runs it. */
function sweep(
  systems: readonly AnySystem[],
  ticks = 100,
  extra: Partial<SweepOptions> = {},
): Violation[] {
  const spec = scenarioByName('human');
  return runSeed(1, {
    seeds: [1],
    years: ticks / 360,
    scenario: spec.scenario,
    systems,
    driver: spec.driver!,
    repeat: false,
    snapshotCheck: false,
    ...extra,
  }).violations;
}

/** `invariant: detail` of the first violation of every kind, for readable assertions. */
const said = (violations: readonly Violation[]): string =>
  violations.map((v) => `${v.invariant}: ${v.detail}`).join('\n');

const ledgerOf = (ctx: Ctx) => Object.values(ctx.state.accounting.entities)[0]!;
const bump = (ctx: Ctx, code: AccountCode, by: number): void => {
  const account = ledgerOf(ctx).accounts[code]!;
  account.balance = money(account.balance + by);
};
const revenueCode = (ctx: Ctx): AccountCode =>
  (Object.keys(ledgerOf(ctx).accounts) as AccountCode[]).find((c) => c.startsWith('a4'))!;

describe('money outside the ledger (engine-2, accounting-finance-3)', () => {
  it('the unbroken sweep is clean', () => {
    expect(sweep(DEFAULT_SYSTEMS)).toEqual([]);
  });

  it.each<[string, (ctx: Ctx) => void]>([
    [
      'cash minted against revenue with no entry',
      (ctx) => {
        bump(ctx, ACCOUNTS.CASH, 100_000);
        bump(ctx, revenueCode(ctx), -100_000);
      },
    ],
    [
      'the journal emptied every day',
      (ctx) => {
        ctx.state.accounting.journal.length = 0;
      },
    ],
    [
      'half of the journal deleted',
      (ctx) => {
        if (ctx.tick === 50) ctx.state.accounting.journal.splice(0, 40);
      },
    ],
    [
      'every amount of one entry doubled',
      (ctx) => {
        if (ctx.tick !== 50) return;
        for (const line of ctx.state.accounting.journal[0]!.lines) {
          line.debit = money(line.debit * 2);
          line.credit = money(line.credit * 2);
        }
      },
    ],
    [
      'a duplicate journal id',
      (ctx) => {
        const { journal } = ctx.state.accounting;
        if (ctx.tick === 50) journal[journal.length - 1]!.id = journal[0]!.id;
      },
    ],
  ])('%s', (_name, mutate) => {
    expect(said(sweep(broken('retail', 'market', mutate), 60))).toContain('1-ledger:');
  });

  it('history rewritten together with the balances: only the tick-by-tick tally sees it', () => {
    const rewrite = broken('retail', 'market', (ctx) => {
      if (ctx.tick !== 10) return;
      for (const line of ctx.state.accounting.journal[0]!.lines) {
        const extra = line.debit - line.credit;
        bump(ctx, line.account, extra);
        line.debit = money(line.debit * 2);
        line.credit = money(line.credit * 2);
      }
    });
    const found = sweep(rewrite, 15).filter((v) => v.invariant === '1-ledger');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((v) => v.detail.startsWith('tally:'))).toBe(true);
  });
});

describe('falsified closes (engine-4)', () => {
  const atClose = (mutate: (ctx: Ctx) => void) =>
    broken('accounting', 'close', (ctx) => {
      if (ctx.tick === 29 || ctx.tick === 59) mutate(ctx);
    });
  const newest = (ctx: Ctx) => ledgerOf(ctx).reports.at(-1)!;

  it.each<[string, (ctx: Ctx) => void, string]>([
    [
      'revenue x3 and net income inflated',
      (ctx) => {
        const r = newest(ctx);
        r.income.revenue = money(r.income.revenue * 3 + 5);
        r.income.netIncome = money(r.income.netIncome + 1_000_000);
      },
      'report.ledger_mismatch',
    ],
    [
      'assets and equity both inflated',
      (ctx) => {
        const r = newest(ctx);
        r.balance.assets = money(r.balance.assets + 5_000_000);
        r.balance.equity = money(r.balance.equity + 5_000_000);
      },
      'report.ledger_mismatch',
    ],
    [
      'closing cash, net change and operating cash shifted together',
      (ctx) => {
        const cf = newest(ctx).cashFlow;
        cf.closingCash = money(cf.closingCash + 5);
        cf.netChange = money(cf.netChange + 5);
        cf.operating = money(cf.operating + 5);
      },
      'report.ledger_mismatch',
    ],
    [
      'the month opening of a revenue account',
      (ctx) => {
        const account = revenueCode(ctx);
        const ledger = ledgerOf(ctx);
        ledger.monthOpening[account] = money((ledger.monthOpening[account] ?? 0) + 7);
      },
      'opening.journal_mismatch',
    ],
    [
      'the newest month report dropped',
      (ctx) => {
        ledgerOf(ctx).reports.pop();
      },
      'newest month report',
    ],
  ])('%s', (_name, mutate, message) => {
    expect(said(sweep(atClose(mutate), 70))).toContain(message);
  });
});

describe('goods from nothing or lost (engine-3, ops-5)', () => {
  it('a batch count doubled just before completion: more output than inputs consumed', () => {
    const doubled = broken(
      'manufacturing',
      'production',
      (ctx) => {
        for (const facility of Object.values(ctx.state.manufacturing.facilities)) {
          for (const batch of facility.wip) {
            if (batch.completesTick === ctx.tick) batch.batches = quantity(batch.batches * 2);
          }
        }
      },
      'before',
    );
    const found = said(sweep(doubled, 60));
    expect(found).toMatch(/4-goods-conservation: inputs\[grain\]: issued \d+ !== \d+/);
    expect(found).toMatch(/4-goods-conservation: bake_bread: \d+ batches started !==/);
  });

  it('a batch that disappears from WIP (its value kept)', () => {
    let done = false;
    const shrunk = broken('manufacturing', 'production', (ctx) => {
      // A batch started on an earlier day, so the tally has already seen it at full size.
      const batch = Object.values(ctx.state.manufacturing.facilities)
        .flatMap((f) => f.wip)
        .find((b) => b.startedTick < ctx.tick && b.batches > 1);
      if (done || batch === undefined) return;
      batch.batches = quantity(1);
      done = true;
    });
    expect(said(sweep(shrunk, 60))).toMatch(/4-goods-conservation: .* batches started !==/);
  });
});

describe('day tallies and per-seller demand (ops-1, ops-2, ops-4)', () => {
  const lines = (ctx: Ctx) =>
    Object.values(ctx.state.retail.stores).flatMap((s) => Object.values(s.shelves));

  it('a day tally that is never reset', () => {
    const totals = new Map<object, number>();
    const running = broken('retail', 'market', (ctx) => {
      for (const line of lines(ctx)) {
        const total = (totals.get(line.lot) ?? 0) + line.soldToday;
        totals.set(line.lot, total);
        line.soldToday = quantity(total);
      }
    });
    expect(said(sweep(running, 60))).toContain('4-goods-conservation');
  });

  it('a store that sells although its price attracts nobody', () => {
    const priced = broken('retail', 'market', (ctx) => {
      for (const line of lines(ctx)) {
        if (line.soldToday > 0) line.price = money(1_000_000);
      }
    });
    expect(said(sweep(priced, 60))).toContain('10-seller-capture: sold ');
  });
});

describe('writes outside a system (engine-5, engine-6)', () => {
  it('a domain system writing accounting state is stopped by the ownership check', () => {
    const foreign = broken('retail', 'market', (ctx) => {
      bump(ctx, ACCOUNTS.CASH, 1);
    });
    const found = sweep(foreign, 5, { checkSliceOwnership: true });
    expect(said(found)).toContain('slice.foreign_write');
  });

  it('a system writing to scenario content throws', () => {
    const edits = broken('retail', 'market', (ctx) => {
      ctx.scenario.content.products['bread']!.basePrice += 1;
    });
    expect(said(sweep(edits, 5))).toMatch(/step-threw: .*read only/);
  });
});
