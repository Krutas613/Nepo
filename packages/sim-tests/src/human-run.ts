/**
 * Scripted human run (docs/design/player-flow.md sections 1 and 8): the executable M1 exit
 * criterion. The script is a pure function of the world (no memory of its own), so it continues
 * identically on a restored snapshot. Ids and costs come from the scenario's content pack.
 *
 * | day              | command                                                          |
 * | ---------------- | ---------------------------------------------------------------- |
 * | 1                | `facility.build` (first factory type, home city)                 |
 * | when operating   | `facility.set_recipe` + `facility.set_production` (capacity)     |
 * | 17               | `store.build` (first format)                                     |
 * | store operating  | `store.set_restock_policy` (plant, full shelf) + price `null`    |
 * | open + 30        | `store.set_price` = reference + 10% (fixed afterwards)           |
 * | 60               | `loan.request` for one plant's build cost, 12 months             |
 * | 61               | `facility.build` (second plant; configured when operating)       |
 * | 62               | `store.build` (second store)                                     |
 * | store 2 open     | restock from the second plant, price `null`                      |
 * | store 2 open+30  | `store.set_price` = reference - 10%                              |
 *
 * Store i restocks from plant i, so both plants supply a store, at two different prices.
 */
import { sortedKeys, submit, type World } from '@nepo/sim/engine';
import { money, type CommandInput } from '@nepo/sim/schema';

export const HUMAN_DAYS = {
  buildPlant: 1,
  buildStore: 17,
  markup: 30,
  loan: 60,
  secondPlant: 61,
  secondStore: 62,
  end: 360,
} as const;
export const LOAN_TERM_MONTHS = 12;

/** Commands the scripted player submits before running tick `world.state.tick`. */
export function humanCommands(world: World): CommandInput[] {
  const { state, scenario } = world;
  const { content } = scenario;
  const tick = state.tick;
  const companyId = sortedKeys(state.companies).find(
    (id) => state.companies[id]?.controller === 'player',
  );
  const cityId = scenario.companies.find((c) => c.controller === 'player')?.homeCity;
  const typeId = sortedKeys(content.facilityTypes)[0];
  const formatId = sortedKeys(content.storeFormats)[0];
  const recipeId = sortedKeys(content.recipes).find(
    (r) => content.recipes[r]?.facilityType === typeId,
  );
  if (
    companyId === undefined ||
    cityId === undefined ||
    typeId === undefined ||
    formatId === undefined ||
    recipeId === undefined
  ) {
    throw new Error('scenario lacks a player, home city, factory type, recipe or store format');
  }
  const type = content.facilityTypes[typeId];
  const format = content.storeFormats[formatId];
  const product = content.recipes[recipeId]?.outputs[0]?.product;
  if (type === undefined || format === undefined || product === undefined) {
    throw new Error('content pack is inconsistent');
  }

  const out: CommandInput[] = [];
  const issuer = companyId;
  const plants = sortedKeys(state.manufacturing.facilities);
  const buildPlant: CommandInput = {
    type: 'facility.build',
    issuer,
    payload: { companyId, facilityTypeId: typeId, cityId },
  };

  if (tick === HUMAN_DAYS.buildPlant) out.push(buildPlant);
  for (const facilityId of plants) {
    const f = state.manufacturing.facilities[facilityId];
    if (f?.status !== 'operating' || f.recipeId !== null) continue;
    out.push(
      { type: 'facility.set_recipe', issuer, payload: { facilityId, recipeId } },
      {
        type: 'facility.set_production',
        issuer,
        payload: { facilityId, targetBatches: type.capacity },
      },
    );
  }
  if (tick === HUMAN_DAYS.buildStore || tick === HUMAN_DAYS.secondStore) {
    out.push({
      type: 'store.build',
      issuer,
      payload: { companyId, storeFormatId: formatId, cityId },
    });
  }
  for (const [index, storeId] of sortedKeys(state.retail.stores).entries()) {
    const store = state.retail.stores[storeId];
    const source = plants[index];
    if (store?.status !== 'operating' || source === undefined) continue;
    const line = store.shelves[product];
    if (line === undefined || line.restock.sourceFacilityId === null) {
      out.push(
        {
          type: 'store.set_restock_policy',
          issuer,
          payload: {
            storeId,
            productId: product,
            sourceFacilityId: source,
            targetStock: format.shelfCapacity,
          },
        },
        { type: 'store.set_price', issuer, payload: { storeId, productId: product, price: null } },
      );
    }
    if (tick === store.completesTick + HUMAN_DAYS.markup) {
      const reference =
        state.economy.markets[store.marketId]?.products[product]?.referencePrice ?? money(1);
      out.push({
        type: 'store.set_price',
        issuer,
        payload: {
          storeId,
          productId: product,
          price: money(Math.round((reference * (index === 0 ? 11 : 9)) / 10)),
        },
      });
    }
  }
  if (tick === HUMAN_DAYS.loan) {
    out.push({
      type: 'loan.request',
      issuer,
      payload: { companyId, principal: type.buildCost, termMonths: LOAN_TERM_MONTHS },
    });
  }
  if (tick === HUMAN_DAYS.secondPlant) out.push(buildPlant);
  return out;
}

/** Submits the script's commands for the next tick. */
export function humanDriver(world: World): void {
  for (const command of humanCommands(world)) {
    const result = submit(world, command);
    if (!result.ok) {
      throw new Error(`human run: bad ${command.type}: ${result.error.issues.join('; ')}`);
    }
  }
}
