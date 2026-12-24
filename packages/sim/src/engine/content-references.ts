/**
 * Step 6 of the restore sequence (ARCHITECTURE.md section 11): every authored id that a typed slice
 * refers to must be defined by the save's own content.
 *
 * INTERIM HOME. schema-m2.md section 0 gives this function to schema, which owns the slice types; it
 * is open in REQ-005 part (a). The signature is the one specified there, so once schema exports it,
 * delete this file and import it from `../schema/index.js` in `snapshot.ts`. Not in the engine barrel.
 */
import type { ContentPack, ProductId, WorldState } from '../schema/index.js';
import { childPath } from './finite.js';
import { sortedKeys } from './sorted.js';

/**
 * Every authored id that `state` refers to and `content` does not define, as JSON paths rooted at `$`
 * (the path of the entry for an id used as a key). Empty = sound. Queued commands are not references:
 * an unknown id in a command is a player mistake that the owning system rejects.
 */
export function checkContentReferences(state: WorldState, content: ContentPack): string[] {
  const missing: string[] = [];
  // `hasOwn`, not an index: `constructor` is a valid slug and must not resolve to a prototype member.
  const check = (defined: object, id: string, path: string): void => {
    if (!Object.hasOwn(defined, id)) missing.push(path);
  };
  const checkKeys = (
    defined: object,
    record: Readonly<Partial<Record<ProductId, unknown>>>,
    path: string,
  ): void => {
    for (const id of sortedKeys(record)) check(defined, id, childPath(path, id));
  };

  const { markets, commodities } = state.economy;
  for (const id of sortedKeys(markets)) {
    const market = markets[id];
    if (market === undefined) continue;
    const path = childPath('$.economy.markets', id);
    check(content.markets, id, path);
    check(content.cities, market.city, `${path}.city`);
    check(content.regions, market.region, `${path}.region`);
    checkKeys(content.products, market.products, `${path}.products`);
  }
  // A commodity needs its source; `ContentPackSchema` guarantees that a source names a product.
  checkKeys(content.economy.commodities, commodities, '$.economy.commodities');

  const { facilities } = state.manufacturing;
  for (const id of sortedKeys(facilities)) {
    const facility = facilities[id];
    if (facility === undefined) continue;
    const path = childPath('$.manufacturing.facilities', id);
    check(content.facilityTypes, facility.typeId, `${path}.typeId`);
    check(content.cities, facility.cityId, `${path}.cityId`);
    if (facility.recipeId !== null) check(content.recipes, facility.recipeId, `${path}.recipeId`);
    facility.wip.forEach((batch, i) => {
      check(content.recipes, batch.recipeId, `${path}.wip[${i}].recipeId`);
    });
    for (const side of ['inputs', 'outputs'] as const) {
      checkKeys(content.products, facility[side], `${path}.${side}`);
    }
  }

  const { stores } = state.retail;
  for (const id of sortedKeys(stores)) {
    const store = stores[id];
    if (store === undefined) continue;
    const path = childPath('$.retail.stores', id);
    check(content.storeFormats, store.formatId, `${path}.formatId`);
    check(content.cities, store.cityId, `${path}.cityId`);
    check(content.markets, store.marketId, `${path}.marketId`);
    checkKeys(content.products, store.shelves, `${path}.shelves`);
  }

  const { loans } = state.finance;
  for (const id of sortedKeys(loans)) {
    const loan = loans[id];
    if (loan === undefined) continue;
    check(content.finance.banks, loan.bankId, `${childPath('$.finance.loans', id)}.bankId`);
  }
  return missing;
}
