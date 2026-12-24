/**
 * The `fuzz` sweep scenario: a seeded command driver over several companies, several stores, tight
 * cash and a richer content pack than M1's. Milestone 1 systems draw no random numbers, so without
 * it every seed is the same game.
 *
 * The driver's randomness is its own: a stream derived from (world seed, tick), never stored in or
 * drawn from the world. So the commands are a pure function of the world, a restored snapshot
 * continues identically, and the sim's RNG streams are untouched. Commands always have a valid
 * shape; many are deliberately wrong (unknown ids, other companies' assets, absurd amounts).
 */
import {
  rngFromState,
  seedStream,
  sortedKeys,
  submit,
  type Rng,
  type World,
} from '@nepo/sim/engine';
import { maxShelfPrice } from '@nepo/sim/retail';
import { ACCOUNTS } from '@nepo/sim/accounting';
import {
  ScenarioSchema,
  VERTICAL_SLICE_SCENARIO,
  money,
  quantity,
  type CityId,
  type CommandInput,
  type CompanyId,
  type FacilityId,
  type FacilityTypeId,
  type LoanId,
  type MarketId,
  type ProductId,
  type RecipeId,
  type Scenario,
  type StoreFormatId,
  type StoreId,
} from '@nepo/sim/schema';

/**
 * Built from the M1 fixture: a by-product recipe, a second consumer product, one with no demand line
 * (`cake`), a second facility type, a second store format with shrinkage, a second city and one
 * without a market, inflation, a bank with a low overdraft limit, and three companies, two of them
 * short of cash.
 */
function fuzzScenario(): Scenario {
  const scenario = structuredClone<Scenario>(VERTICAL_SLICE_SCENARIO);
  const c = scenario.content;
  const bread = entry(c.products, productId('bread'));
  const addProduct = (id: string, name: string, price: number, elasticity: number): void => {
    c.products[productId(id)] = {
      ...bread,
      id: productId(id),
      name,
      basePrice: money(price),
      elasticity,
    };
  };
  addProduct('rolls', 'Rolls', 120, 2);
  addProduct('cake', 'Cake', 900, 1);

  const bake = entry(c.recipes, recipeId('bake_bread'));
  const line = (product: string, n: number) => ({
    product: productId(product),
    quantity: quantity(n),
  });
  c.recipes[recipeId('bake_mixed')] = {
    ...bake,
    id: recipeId('bake_mixed'),
    name: 'Bread and rolls',
    inputs: [line('grain', 60)],
    outputs: [line('bread', 70), line('rolls', 90)],
    durationTicks: 1,
    laborCostPerBatch: money(4_000),
  };
  c.recipes[recipeId('bake_cake')] = {
    ...bake,
    id: recipeId('bake_cake'),
    name: 'Cake',
    outputs: [line('cake', 40)],
    durationTicks: 3,
  };

  c.facilityTypes[typeId('mill')] = {
    ...entry(c.facilityTypes, typeId('bakery')),
    id: typeId('mill'),
    name: 'Mill',
    buildCost: money(1_500_000),
    constructionTicks: 0,
    capacity: quantity(2),
    storageCapacity: quantity(300),
  };
  c.storeFormats[formatId('stall')] = {
    ...entry(c.storeFormats, formatId('grocery')),
    id: formatId('stall'),
    name: 'Stall',
    buildCost: money(400_000),
    constructionTicks: 0,
    dailyOperatingCost: money(3_000),
    shelfCapacity: quantity(300),
    shrinkagePerMille: 25,
  };

  const home = entry(c.cities, cityId('springfield'));
  c.cities[cityId('shelbyville')] = { ...home, id: cityId('shelbyville'), name: 'Shelbyville' };
  c.cities[cityId('ogdenville')] = { ...home, id: cityId('ogdenville'), name: 'Ogdenville' };
  const demand = (product: string, units: number, priceFactor: number) => ({
    product: productId(product),
    baseDailyDemand: quantity(units),
    priceFactor,
  });
  entry(c.markets, marketId('springfield_market')).demand.push(demand('rolls', 300, 1));
  c.markets[marketId('shelbyville_market')] = {
    id: marketId('shelbyville_market'),
    name: 'Shelbyville',
    city: cityId('shelbyville'),
    demand: [demand('bread', 200, 1.2), demand('rolls', 300, 1)],
  };

  c.economy.macro.inflationAnnual = 0.05;
  for (const bank of Object.values(c.finance.banks)) bank.overdraftLimit = money(1_500_000);

  const company = (
    name: string,
    controller: 'player' | 'ai',
    cash: number,
    city: string,
  ): Scenario['companies'][number] => ({
    name,
    controller,
    startingCash: money(cash),
    homeCity: cityId(city),
  });
  return ScenarioSchema.parse({
    ...scenario,
    id: 'fuzz',
    name: 'Fuzz',
    companies: [
      company('Solid Co', 'player', 60_000_000, 'springfield'),
      company('Thin Co', 'ai', 9_000_000, 'springfield'),
      company('Shoestring Co', 'ai', 7_200_000, 'shelbyville'),
    ],
  });
}

function entry<K extends string, V>(record: Record<K, V>, id: K): V {
  const value = record[id];
  if (value === undefined) throw new Error(`fixture content lacks ${id}`);
  return value;
}

const cityId = (s: string): CityId => s as CityId;
const marketId = (s: string): MarketId => s as MarketId;
const productId = (s: string): ProductId => s as ProductId;
const recipeId = (s: string): RecipeId => s as RecipeId;
const typeId = (s: string): FacilityTypeId => s as FacilityTypeId;
const formatId = (s: string): StoreFormatId => s as StoreFormatId;

export const FUZZ_SCENARIO: Scenario = fuzzScenario();

/** Caps on what one company builds, so the journal stays a size a 5-year sweep can walk. */
const MAX_PLANTS = 3;
const MAX_STORES = 3;

const CITIES = ['springfield', 'springfield', 'springfield', 'shelbyville', 'ogdenville'];
const SHELF_PRODUCTS = ['bread', 'bread', 'bread', 'rolls', 'rolls'];
const BAD_SLUGS = ['constructor', 'nowhere', 'tostring', 'grain'];
/** Amounts that must be refused or survived, never overflow. */
const BAD_AMOUNTS = [0, -1, 1, 99_999, 10 ** 12, Number.MAX_SAFE_INTEGER];

function owned<K extends string, T extends { ownerId: CompanyId }>(
  record: Record<K, T>,
  owner: CompanyId,
): K[] {
  return sortedKeys(record).filter((id) => entry(record, id).ownerId === owner);
}

/** One command chosen to be wrong or extreme. */
function hostile(world: World, rng: Rng, me: CompanyId): CommandInput {
  const { manufacturing, retail, finance, companies } = world.state;
  const company = rng.pick(sortedKeys(companies));
  const facility = rng.pick([...sortedKeys(manufacturing.facilities), 'fa_999999' as FacilityId]);
  // Half the time one's own store, so that checks behind `not_owner` are reached too.
  const mine = owned(retail.stores, me);
  const store =
    mine.length > 0 && rng.chance(0.5)
      ? rng.pick(mine)
      : rng.pick([...sortedKeys(retail.stores), 'st_999999' as StoreId]);
  const loan = rng.pick([...sortedKeys(finance.loans), 'ln_999999' as LoanId]);
  const product = productId(rng.chance(0.5) ? 'bread' : rng.pick([...BAD_SLUGS, 'cake']));
  const huge = money(rng.pick(BAD_AMOUNTS));
  const issuer = me;
  const options: (() => CommandInput)[] = [
    () => ({ type: 'company.rename', issuer, payload: { name: ' ', companyId: company } }),
    () => ({
      type: 'facility.build',
      issuer,
      payload: {
        companyId: company,
        facilityTypeId: typeId(rng.pick([...BAD_SLUGS, 'bakery'])),
        cityId: cityId(rng.pick(BAD_SLUGS)),
      },
    }),
    () => ({
      type: 'facility.set_recipe',
      issuer,
      payload: {
        facilityId: facility,
        recipeId: recipeId(rng.pick([...BAD_SLUGS, 'bake_bread', 'bake_cake'])),
      },
    }),
    () => ({
      type: 'facility.set_production',
      issuer,
      payload: { facilityId: facility, targetBatches: quantity(rng.pick([0, 1, 10 ** 9])) },
    }),
    () => ({
      type: 'store.build',
      issuer,
      payload: {
        companyId: company,
        storeFormatId: formatId(rng.pick([...BAD_SLUGS, 'stall'])),
        cityId: cityId(rng.pick([...BAD_SLUGS, 'ogdenville'])),
      },
    }),
    () => {
      const format = retail.stores[store]?.formatId;
      const content = world.scenario.content;
      const limit = format === undefined ? undefined : content.storeFormats[format];
      const overLimit = limit === undefined ? huge : money(maxShelfPrice(limit) + rng.int(0, 1));
      return {
        type: 'store.set_price',
        issuer,
        payload: { storeId: store, productId: product, price: rng.chance(0.5) ? huge : overLimit },
      };
    },
    () => ({
      type: 'store.set_restock_policy',
      issuer,
      payload: {
        storeId: store,
        productId: product,
        sourceFacilityId: facility,
        targetStock: quantity(rng.pick([0, 1, 10 ** 9])),
      },
    }),
    () => ({
      type: 'loan.request',
      issuer,
      payload: { companyId: company, principal: huge, termMonths: rng.pick([1, 12, 400]) },
    }),
    () => ({ type: 'loan.repay', issuer, payload: { loanId: loan, amount: huge } }),
  ];
  return rng.pick(options)();
}

/** What a careless but plausible player of one company does today. */
function play(world: World, rng: Rng, me: CompanyId): CommandInput[] {
  const { state, scenario } = world;
  const { content } = scenario;
  const issuer = me;
  const out: CommandInput[] = [];
  const cash: number = state.accounting.entities[me]?.accounts[ACCOUNTS.CASH]?.balance ?? 0;
  const plants = owned(state.manufacturing.facilities, me);
  const stores = owned(state.retail.stores, me);
  const home =
    scenario.companies[sortedKeys(state.companies).indexOf(me)]?.homeCity ?? cityId('springfield');

  if (plants.length === 0 ? rng.chance(0.2) : plants.length < MAX_PLANTS && rng.chance(0.004)) {
    const type = typeId(plants.length > 0 && rng.chance(0.2) ? 'mill' : 'bakery');
    const city = plants.length === 0 ? home : cityId(rng.pick(CITIES));
    out.push({
      type: 'facility.build',
      issuer,
      payload: { companyId: me, facilityTypeId: type, cityId: city },
    });
  }
  if (stores.length === 0 ? rng.chance(0.15) : stores.length < MAX_STORES && rng.chance(0.008)) {
    const city = stores.length === 0 ? home : cityId(rng.pick(CITIES));
    out.push({
      type: 'store.build',
      issuer,
      payload: {
        companyId: me,
        storeFormatId: formatId(rng.chance(0.5) ? 'grocery' : 'stall'),
        cityId: city,
      },
    });
  }

  for (const facilityId of plants) {
    const f = state.manufacturing.facilities[facilityId];
    if (f === undefined) continue;
    const recipes = sortedKeys(content.recipes).filter(
      (r) => content.recipes[r]?.facilityType === f.typeId,
    );
    const idle = f.recipeId === null;
    if (recipes.length > 0 && rng.chance(idle ? 0.3 : 0.01)) {
      // Mostly something sellable; sometimes switch with work in progress, or stop.
      const next = rng.chance(0.05)
        ? null
        : rng.pick([...recipes, recipeId('bake_bread'), recipeId('bake_mixed')]);
      out.push({ type: 'facility.set_recipe', issuer, payload: { facilityId, recipeId: next } });
    }
    if (rng.chance(f.targetBatches === 0 ? 0.3 : 0.015)) {
      const capacity: number = content.facilityTypes[f.typeId]?.capacity ?? 0;
      const target = rng.chance(0.1) ? rng.int(0, capacity + 3) : capacity;
      out.push({
        type: 'facility.set_production',
        issuer,
        payload: { facilityId, targetBatches: quantity(target) },
      });
    }
  }

  for (const storeId of stores) {
    const store = state.retail.stores[storeId];
    if (store === undefined) continue;
    const product = productId(rng.pick(SHELF_PRODUCTS));
    const line = store.shelves[product];
    const local = plants.filter(
      (id) => state.manufacturing.facilities[id]?.cityId === store.cityId,
    );
    const unsupplied = line === undefined || line.restock.sourceFacilityId === null;
    if (local.length > 0 && rng.chance(unsupplied ? 0.25 : 0.02)) {
      const capacity: number = content.storeFormats[store.formatId]?.shelfCapacity ?? 0;
      out.push({
        type: 'store.set_restock_policy',
        issuer,
        payload: {
          storeId,
          productId: product,
          sourceFacilityId: rng.chance(0.05) ? null : rng.pick(local),
          // Sometimes more than the shelf holds, which must be refused.
          targetStock: quantity(rng.chance(0.05) ? capacity + 1 : rng.int(1, capacity >> 1)),
        },
      });
    }
    if (rng.chance(0.03)) {
      const reference: number =
        state.economy.markets[store.marketId]?.products[product]?.referencePrice ?? 100;
      // From well under cost to well past the zero-demand price, or back to following the market.
      const price = rng.chance(0.25)
        ? null
        : money(Math.max(1, ((reference * rng.int(3, 24)) / 10) | 0));
      out.push({
        type: 'store.set_price',
        issuer,
        payload: { storeId, productId: product, price },
      });
    }
  }

  if (rng.chance(cash < 1_000_000 ? 0.03 : 0.004)) {
    out.push({
      type: 'loan.request',
      issuer,
      payload: {
        companyId: me,
        principal: money(rng.int(1, rng.chance(0.2) ? 200 : 60) * 100_000),
        termMonths: rng.pick([6, 12, 24, 60]),
      },
    });
  }
  const loans = sortedKeys(state.finance.loans).filter((id) => {
    const loan = entry(state.finance.loans, id);
    return loan.borrowerId === me && loan.status !== 'closed';
  });
  if (loans.length > 0 && cash > 0 && rng.chance(0.015)) {
    const loanId = rng.pick(loans);
    const owed: number = state.finance.loans[loanId]?.outstanding ?? 0;
    const amount = rng.chance(0.3) ? owed * 2 : rng.int(1, Math.max(1, Math.min(owed, 2 ** 31)));
    out.push({
      type: 'loan.repay',
      issuer,
      payload: { loanId, amount: money(Math.max(1, Math.min(amount, cash))) },
    });
  }
  return out;
}

/** The commands for the next tick: a pure function of the world (including its seed). */
export function fuzzCommands(world: World): CommandInput[] {
  const rng = rngFromState(seedStream(world.state.seed, `qa.fuzz.${world.state.tick}`));
  const out: CommandInput[] = [];
  for (const me of sortedKeys(world.state.companies)) {
    out.push(...play(world, rng, me));
    if (rng.chance(0.04)) out.push(hostile(world, rng, me));
  }
  return out;
}

export function fuzzDriver(world: World): void {
  for (const command of fuzzCommands(world)) {
    const result = submit(world, command);
    if (!result.ok) {
      throw new Error(`fuzz: bad shape ${command.type}: ${result.error.issues.join('; ')}`);
    }
  }
}
