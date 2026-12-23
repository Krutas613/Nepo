import { describe, expect, it } from 'vitest';
import { ACCOUNTS } from '@nepo/sim/accounting';
import { hashState, step, type World } from '@nepo/sim/engine';
import {
  companyId,
  money,
  quantity,
  type Facility,
  type Loan,
  type Money,
  type Store,
} from '@nepo/sim/schema';
import {
  compareHashSequences,
  economicSanityInvariant,
  INVARIANTS,
  isFirstTickAfterYearEnd,
  runInvariants,
  yearEndCloseInvariant,
  snapshotEquivalence,
} from './invariants.js';
import { advance, makeWorld, played, SYSTEMS } from './helpers.js';

const ctx = { seed: 1 };
const ids = (w: World): string[] => [
  ...new Set(runInvariants(w, ctx).violations.map((v) => v.invariant)),
];

function cash(world: World): { balance: Money } {
  const acct = world.state.accounting.entities[companyId('co_000001')]?.accounts[ACCOUNTS.CASH];
  if (acct === undefined) throw new Error('no cash account');
  return acct;
}

describe('invariants detect corruption', () => {
  it('clean world has no violations', () => {
    const w = makeWorld(1);
    advance(w, 70);
    expect(runInvariants(w, ctx).violations).toEqual([]);
  });

  it('1-ledger and 2-balance-sheet: mutated ledger balance', () => {
    const w = makeWorld(1);
    advance(w, 5);
    const c = cash(w);
    c.balance = money(c.balance + 1);
    expect(ids(w)).toEqual(expect.arrayContaining(['1-ledger', '2-balance-sheet']));
    const v = runInvariants(w, ctx).violations.find((x) => x.invariant === '1-ledger');
    expect(v?.entity).toBe(companyId('co_000001'));
    expect(v?.seed).toBe(1);
    expect(v?.tick).toBe(5);
  });

  it('2-balance-sheet: the raw-balance formulation classifies `aNNNN` codes', () => {
    const w = makeWorld(1);
    advance(w, 5);
    cash(w).balance = money(cash(w).balance + 1);
    const v = runInvariants(w, ctx).violations.filter((x) => x.invariant === '2-balance-sheet');
    expect(v.some((x) => x.detail.startsWith('raw balances'))).toBe(true);
  });

  it('1-ledger: unbalanced journal entry', () => {
    const w = makeWorld(1);
    const line = w.state.accounting.journal[0]?.lines[0];
    if (line === undefined) throw new Error('no journal line');
    line.debit = money(line.debit + 5);
    expect(ids(w)).toContain('1-ledger');
  });

  it('2-balance-sheet: report with wrong netChange', () => {
    const w = makeWorld(1);
    advance(w, 35);
    const report = w.state.accounting.entities[companyId('co_000001')]?.reports[0];
    if (report === undefined) throw new Error('no report after a month');
    report.cashFlow.netChange = money(report.cashFlow.netChange + 7);
    const v = runInvariants(w, ctx).violations.filter((x) => x.invariant === '2-balance-sheet');
    expect(v.some((x) => x.detail.includes('netChange'))).toBe(true);
  });

  it('5-finite: NaN and Infinity in state', () => {
    const w = makeWorld(1);
    w.state.commandSeq = Number.NaN;
    expect(ids(w)).toContain('5-finite');
    w.state.commandSeq = Number.POSITIVE_INFINITY;
    expect(ids(w)).toContain('5-finite');
  });

  it('6-hash-stability: diverging hash sequences are reported with the first index', () => {
    const v = compareHashSequences(['a', 'b', 'c'], ['a', 'x', 'c'], 3, 'test');
    expect(v).toHaveLength(1);
    expect(v[0]?.tick).toBe(1);
    expect(v[0]?.invariant).toBe('6-hash-stability');
    expect(compareHashSequences(['a'], ['a', 'b'], 3, 'len')).toHaveLength(1);
    expect(compareHashSequences(['a'], ['a'], 3, 'same')).toEqual([]);
  });

  it('6-hash-stability: snapshot equivalence detects a divergent continuation', () => {
    const w = makeWorld(2);
    advance(w, 10);
    let calls = 0;
    const v = snapshotEquivalence(
      w,
      SYSTEMS,
      5,
      (x) => {
        step(x);
        calls += 1;
        // Perturb only the restored world (second call of each pair).
        if (calls % 2 === 0) x.state.commandSeq += 1;
      },
      2,
    );
    expect(v).toHaveLength(1);
    expect(hashState(w.state)).toBeTypeOf('string');
  });

  it('6-hash-stability: snapshot equivalence passes on a healthy world', () => {
    const w = makeWorld(2);
    advance(w, 10);
    expect(snapshotEquivalence(w, SYSTEMS, 30, (x) => void step(x), 2)).toEqual([]);
  });

  it('only stub 7 reports skipped, never green', () => {
    const w = makeWorld(1);
    const run = runInvariants(w, ctx);
    expect(run.skipped.map((s) => s.invariant)).toEqual(['7-economic-sanity']);
    expect(run.skipped[0]?.reason).toMatch(/^not-applicable-until: M2/);
    expect(economicSanityInvariant.applicable(w)).toBe(false);
  });

  describe('M1 invariants on the scripted run', () => {
    /** Day 100: both plants operating, store selling, loan outstanding. */
    const fresh = (): ReturnType<typeof played> => played('human', 100);
    const found = (p: ReturnType<typeof played>): string[] => [
      ...new Set(
        runInvariants(p.world, { seed: 1, goods: p.goods }).violations.map((v) => v.invariant),
      ),
    ];
    const first = <T>(record: Record<string, T>): T => {
      const value = Object.values(record)[0];
      if (value === undefined) throw new Error('empty record');
      return value;
    };
    const plant = (w: World): Facility => first<Facility>(w.state.manufacturing.facilities);
    const store = (w: World): Store => first<Store>(w.state.retail.stores);
    const loan = (w: World): Loan => first<Loan>(w.state.finance.loans);
    const outputLot = (w: World) => first(plant(w).outputs);
    const shelf = (w: World) => first(store(w).shelves);

    it('clean world has no violations', () => {
      expect(found(fresh())).toEqual([]);
    });

    it('corrupted lot quantity: 4-goods-conservation and the manufacturing checker', () => {
      const p = fresh();
      const lot = outputLot(p.world);
      lot.quantity = quantity(lot.quantity + 1);
      expect(found(p)).toEqual(expect.arrayContaining(['4-goods-conservation', 'd-manufacturing']));
    });

    it('lot counters that agree with each other but not with events: 4-goods-conservation', () => {
      const p = fresh();
      const lot = shelf(p.world).lot;
      lot.quantity = quantity(lot.quantity + 1);
      lot.received = quantity(lot.received + 1);
      const v = runInvariants(p.world, { seed: 1, goods: p.goods }).violations;
      expect(v.some((x) => x.detail.includes('received: counter'))).toBe(true);
      expect(v.some((x) => x.detail.includes('withdrawn from factories'))).toBe(true);
    });

    it('negative quantity: 3-non-negative', () => {
      const p = fresh();
      shelf(p.world).lot.quantity = -1 as never;
      expect(found(p)).toContain('3-non-negative');
    });

    it('negative cash without an overdraft record: 3-non-negative, cleared by the record', () => {
      const p = fresh();
      cash(p.world).balance = money(-5);
      expect(found(p)).toContain('3-non-negative');
      const credit = first(p.world.state.finance.credit);
      credit.overdrawnSince = p.world.state.tick;
      expect(found(p)).not.toContain('3-non-negative');
    });

    it('corrupted shelf value: retail checker', () => {
      const p = fresh();
      const lot = shelf(p.world).lot;
      lot.value = money(lot.value + 100);
      const v = runInvariants(p.world, ctx).violations;
      expect(v.map((x) => x.invariant)).toContain('d-retail');
      expect(v.some((x) => x.detail.startsWith('shelf.value_mismatch'))).toBe(true);
    });

    it('corrupted loan principal: finance checker', () => {
      const p = fresh();
      const l = loan(p.world);
      l.outstanding = money(l.outstanding - 1);
      const v = runInvariants(p.world, ctx).violations;
      expect(v.some((x) => x.detail.startsWith('loans.principal_mismatch'))).toBe(true);
    });

    it.each([
      ['facility cost', (w: World) => (plant(w).cost = money(plant(w).cost + 1))],
      [
        'store accumulated depreciation',
        (w: World) =>
          (store(w).accumulatedDepreciation = money(store(w).accumulatedDepreciation + 1)),
      ],
    ])('corrupted PP&E figure (%s): 9-ppe', (_name, corrupt) => {
      const p = fresh();
      corrupt(p.world);
      expect(found(p)).toContain('9-ppe');
    });

    it('corrupted price level: economy checker', () => {
      const p = fresh();
      first(first(p.world.state.economy.markets).products).level = 9;
      expect(found(p)).toContain('d-economy');
    });
  });

  it('5-finite: uses the paths of the hashing walk when given', () => {
    const w = makeWorld(1);
    w.state.commandSeq = Number.NaN;
    const report = hashState(w.state, { collectNonFinite: true });
    expect(report.hash).toBeNull();
    const v = runInvariants(w, { seed: 1, nonFinite: report.nonFinite }).violations;
    expect(v.map((x) => x.invariant)).toContain('5-finite');
  });

  describe('8-year-end-close', () => {
    function revenue(world: World): { balance: Money } {
      const ledger = world.state.accounting.entities[companyId('co_000001')];
      const acct = Object.entries(ledger?.accounts ?? {}).find(([code]) => code.startsWith('a4'));
      if (acct === undefined) throw new Error('no 4xxx account');
      return acct[1];
    }

    it('is registered as an active invariant', () => {
      expect(INVARIANTS).toContain(yearEndCloseInvariant);
      expect(yearEndCloseInvariant.applicable(makeWorld(1))).toBe(true);
    });

    it('passes on a clean world on the first tick after year end and detects corruption', () => {
      const w = makeWorld(1);
      advance(w, 360);
      expect(isFirstTickAfterYearEnd(w)).toBe(true);
      expect(runInvariants(w, ctx).violations).toEqual([]);
      const acct = revenue(w);
      expect(acct.balance).toBe(0);
      acct.balance = money(acct.balance + 3);
      const v = runInvariants(w, ctx).violations.filter((x) => x.invariant === '8-year-end-close');
      expect(v).toHaveLength(1);
      expect(v[0]?.entity).toBe(companyId('co_000001'));
      expect(v[0]?.tick).toBe(360);
    });

    it('is silent on other ticks (mid-year balances are legitimately non-zero)', () => {
      const w = makeWorld(1);
      advance(w, 359);
      expect(isFirstTickAfterYearEnd(w)).toBe(false);
      revenue(w).balance = money(5);
      expect(ids(w)).not.toContain('8-year-end-close');
    });

    it('fires exactly at ticks 360, 720, ... derived from the calendar', () => {
      const w = makeWorld(1);
      const fired: number[] = [];
      for (let i = 0; i < 1100; i++) {
        step(w);
        if (isFirstTickAfterYearEnd(w)) fired.push(w.state.tick);
      }
      expect(fired).toEqual([360, 720, 1080]);
    });
  });
});
