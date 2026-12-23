/**
 * Content and scenarios (ADR-010, player-flow.md section 2): the checked-in `data/` files are bundled
 * as JSON imports, validated by `assembleContentPack` and attached to a scenario before
 * `ScenarioSchema` runs (its `homeCity` check needs the cities).
 */
import { ScenarioSchema, assembleContentPack, type ContentFiles, type Scenario } from '@nepo/sim';
import cities from '../../../../data/cities.json';
import commodities from '../../../../data/economy/commodities.json';
import macro from '../../../../data/economy/macro.json';
import pricing from '../../../../data/economy/pricing.json';
import facilityTypes from '../../../../data/facility_types.json';
import banks from '../../../../data/finance/banks.json';
import markets from '../../../../data/markets.json';
import products from '../../../../data/products.json';
import recipes from '../../../../data/recipes.json';
import regions from '../../../../data/regions.json';
import sandbox from '../../../../data/scenarios/sandbox.json';
import verticalSlice from '../../../../data/scenarios/vertical_slice.json';
import storeFormats from '../../../../data/store_formats.json';

export const CONTENT_FILES: ContentFiles = {
  products,
  recipes,
  facilityTypes,
  storeFormats,
  regions,
  cities,
  markets,
  pricing,
  macro,
  commodities,
  banks,
};

export type ScenarioId = 'vertical_slice' | 'sandbox';

export interface ScenarioChoice {
  id: ScenarioId;
  name: string;
  /** Player's opening cash, minor units. */
  startingCash: number;
  blurb: string;
}

const SCENARIO_FILES = { vertical_slice: verticalSlice, sandbox } as const;

function choice(id: ScenarioId, blurb: string): ScenarioChoice {
  const file = SCENARIO_FILES[id];
  return { id, name: file.name, startingCash: file.companies[0]?.startingCash ?? 0, blurb };
}

export const SCENARIOS: readonly ScenarioChoice[] = [
  choice('vertical_slice', 'The standard game: one bakery chain, one city, tight starting cash.'),
  choice('sandbox', 'Ten times the cash, for experimenting with supply and prices.'),
];

/** Thrown when `data/` or a scenario file fails validation; `issues` are `path: message` lines. */
export class ContentError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Game content failed validation: ${issues.slice(0, 3).join('; ')}`);
    this.name = 'ContentError';
  }
}

export function buildScenario(raw: unknown, files: ContentFiles = CONTENT_FILES): Scenario {
  const content = assembleContentPack(files);
  if (!content.ok) throw new ContentError(content.error.issues);
  const parsed = ScenarioSchema.safeParse({ ...(raw as object), content: content.value });
  if (!parsed.success) {
    throw new ContentError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return parsed.data;
}

export function loadScenario(id: ScenarioId): Scenario {
  return buildScenario(SCENARIO_FILES[id]);
}
