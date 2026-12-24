import { describe, expect, it } from 'vitest';
import { M1_CONTENT_PACK, type ContentPack, type WorldState } from '../schema/index.js';
import { checkContentReferences } from './content-references.js';

/** Only the slices the check reads; ids are those of `M1_CONTENT_PACK`. */
function state(): WorldState {
  return {
    economy: {
      markets: {
        springfield_market: {
          id: 'springfield_market',
          city: 'springfield',
          region: 'heartland',
          products: { bread: {} },
        },
      },
      commodities: { grain: {} },
    },
    manufacturing: {
      facilities: {
        fa_000001: {
          typeId: 'bakery',
          cityId: 'springfield',
          recipeId: 'bake_bread',
          wip: [{ recipeId: 'bake_bread' }],
          inputs: { grain: {} },
          outputs: { bread: {} },
        },
        fa_000002: {
          typeId: 'bakery',
          cityId: 'springfield',
          recipeId: null,
          wip: [],
          inputs: {},
          outputs: {},
        },
      },
    },
    retail: {
      stores: {
        st_000001: {
          formatId: 'grocery',
          cityId: 'springfield',
          marketId: 'springfield_market',
          shelves: { bread: {} },
        },
      },
    },
    finance: {
      loans: { ln_000001: { bankId: 'first_national' } },
    },
  } as unknown as WorldState;
}

const CITY_PATHS = [
  '$.economy.markets.springfield_market.city',
  '$.manufacturing.facilities.fa_000001.cityId',
  '$.manufacturing.facilities.fa_000002.cityId',
  '$.retail.stores.st_000001.cityId',
];

describe('checkContentReferences', () => {
  it('is empty when every id resolves; a null recipe is not a reference', () => {
    expect(checkContentReferences(state(), M1_CONTENT_PACK)).toEqual([]);
  });

  it.each<[string, Partial<ContentPack>, string[]]>([
    [
      'products',
      { products: {} },
      [
        '$.economy.markets.springfield_market.products.bread',
        '$.manufacturing.facilities.fa_000001.inputs.grain',
        '$.manufacturing.facilities.fa_000001.outputs.bread',
        '$.retail.stores.st_000001.shelves.bread',
      ],
    ],
    [
      'recipes',
      { recipes: {} },
      [
        '$.manufacturing.facilities.fa_000001.recipeId',
        '$.manufacturing.facilities.fa_000001.wip[0].recipeId',
      ],
    ],
    [
      'facility types',
      { facilityTypes: {} },
      [
        '$.manufacturing.facilities.fa_000001.typeId',
        '$.manufacturing.facilities.fa_000002.typeId',
      ],
    ],
    ['store formats', { storeFormats: {} }, ['$.retail.stores.st_000001.formatId']],
    ['regions', { regions: {} }, ['$.economy.markets.springfield_market.region']],
    ['cities', { cities: {} }, CITY_PATHS],
    [
      'markets',
      { markets: {} },
      ['$.economy.markets.springfield_market', '$.retail.stores.st_000001.marketId'],
    ],
    [
      'commodity sources',
      { economy: { ...M1_CONTENT_PACK.economy, commodities: {} } },
      ['$.economy.commodities.grain'],
    ],
    ['banks', { finance: { banks: {} } }, ['$.finance.loans.ln_000001.bankId']],
  ])('reports every use of missing %s', (_name, change, expected) => {
    expect(checkContentReferences(state(), { ...M1_CONTENT_PACK, ...change })).toEqual(expected);
  });

  it('an id that names an Object.prototype member does not resolve', () => {
    const bad = state();
    Object.assign(bad.manufacturing.facilities, {
      fa_000002: { ...Object.values(bad.manufacturing.facilities)[1], recipeId: 'constructor' },
    });
    expect(checkContentReferences(bad, M1_CONTENT_PACK)).toEqual([
      '$.manufacturing.facilities.fa_000002.recipeId',
    ]);
  });
});
