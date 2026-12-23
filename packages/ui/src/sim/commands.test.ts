import { CommandInputSchema } from '@nepo/sim';
import { describe, expect, it } from 'vitest';
import {
  buildFacility,
  buildStore,
  moneyText,
  parseIntText,
  parseMoneyText,
  repayLoan,
  requestLoan,
  setPrice,
  setProduction,
  setRecipe,
  setRestockPolicy,
} from './commands.js';

const player = 'co_000001' as never;
const facility = 'fa_000001' as never;
const store = 'st_000001' as never;
const bread = 'bread' as never;

describe('parsers', () => {
  it('turns typed dollars into exact minor units', () => {
    expect(parseMoneyText('3.10')).toBe(310);
    expect(parseMoneyText('$160,000')).toBe(16_000_000);
    expect(parseMoneyText('0.29')).toBe(29);
    expect(parseMoneyText('.5')).toBe(50);
    expect(parseMoneyText('7.')).toBe(700);
    for (const bad of ['', '.', 'abc', '1.234', '-4', '1e3']) {
      expect(parseMoneyText(bad)).toBeNull();
    }
    expect(moneyText(310)).toBe('3.10');
    expect(parseMoneyText(moneyText(16_000_005))).toBe(16_000_005);
  });

  it('accepts only whole non-negative quantities', () => {
    expect(parseIntText('1,000')).toBe(1000);
    expect(parseIntText('0')).toBe(0);
    expect(parseIntText('-1')).toBeNull();
    expect(parseIntText('1.5')).toBeNull();
  });
});

describe('command builders', () => {
  it('build exactly the schema payloads', () => {
    const cases = [
      buildFacility(player, 'bread_plant' as never, 'harbour_bay' as never),
      setRecipe(player, facility, 'bread_batch' as never),
      setRecipe(player, facility, null),
      setProduction(player, facility, 200),
      buildStore(player, 'corner_store' as never, 'harbour_bay' as never),
      setPrice(player, store, bread, 310),
      setPrice(player, store, bread, null),
      setRestockPolicy(player, store, bread, facility, 1000),
      setRestockPolicy(player, store, bread, null, 0),
      requestLoan(player, 10_000_000, 12),
      repayLoan(player, 'ln_000001' as never, 5_000),
    ];
    for (const input of cases) {
      const parsed = CommandInputSchema.safeParse(input);
      expect(parsed.success, `${input.type}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
      expect(parsed.data).toEqual(input);
    }
    expect(buildFacility(player, 'bread_plant' as never, 'harbour_bay' as never)).toEqual({
      type: 'facility.build',
      issuer: player,
      payload: { companyId: player, facilityTypeId: 'bread_plant', cityId: 'harbour_bay' },
    });
    expect(setPrice(player, store, bread, null).payload).toEqual({
      storeId: store,
      productId: 'bread',
      price: null,
    });
    expect(requestLoan(player, 10_000_000, 12).payload).toEqual({
      companyId: player,
      principal: 10_000_000,
      termMonths: 12,
    });
  });
});
