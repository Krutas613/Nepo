/** Sweep scenarios: which world, which systems, which command script. */
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SYSTEMS } from '@nepo/sim';
import { accountingSystem } from '@nepo/sim/accounting';
import type { AnySystem, World } from '@nepo/sim/engine';
import {
  EMPTY_SCENARIO,
  SMOKE_SCENARIO,
  ScenarioSchema,
  VERTICAL_SLICE_SCENARIO,
  assembleContentPack,
  type ContentFiles,
  type Scenario,
} from '@nepo/sim/schema';
import { FUZZ_SCENARIO, fuzzDriver } from './fuzz.js';
import { humanDriver } from './human-run.js';

export const SCENARIO_NAMES = ['smoke', 'empty', 'vertical', 'human', 'fuzz'] as const;
export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export interface ScenarioSpec {
  name: ScenarioName;
  scenario: Scenario;
  systems: readonly AnySystem[];
  /** Called before every `step`; submits commands as a pure function of the world. */
  driver?: (world: World) => void;
}

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const DEFAULT_SCENARIO_FILE = 'data/scenarios/vertical_slice.json';

const CONTENT_FILES: Record<keyof ContentFiles, string> = {
  products: 'products.json',
  recipes: 'recipes.json',
  facilityTypes: 'facility_types.json',
  storeFormats: 'store_formats.json',
  regions: 'regions.json',
  cities: 'cities.json',
  markets: 'markets.json',
  pricing: 'economy/pricing.json',
  macro: 'economy/macro.json',
  commodities: 'economy/commodities.json',
  banks: 'finance/banks.json',
};

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

/** Assembles `data/` and attaches it to the scenario file (which omits `content`). */
export function loadDataScenario(scenarioFile = DEFAULT_SCENARIO_FILE): Scenario {
  const files = Object.fromEntries(
    Object.entries(CONTENT_FILES).map(([key, path]) => [
      key,
      readJson(resolve(REPO_ROOT, 'data', path)),
    ]),
  ) as unknown as ContentFiles;
  const content = assembleContentPack(files);
  if (!content.ok) {
    throw new Error(`content ${content.error.code}: ${content.error.issues.join('; ')}`);
  }
  const path = isAbsolute(scenarioFile) ? scenarioFile : resolve(REPO_ROOT, scenarioFile);
  return ScenarioSchema.parse({ ...(readJson(path) as object), content: content.value });
}

export function scenarioByName(
  name: string,
  data?: { scenarioFile?: string | undefined },
): ScenarioSpec {
  if (name === 'smoke' || name === 'empty') {
    if (data !== undefined) throw new Error('--data applies to --scenario vertical|human only');
    return {
      name,
      scenario: name === 'smoke' ? SMOKE_SCENARIO : EMPTY_SCENARIO,
      systems: [accountingSystem],
    };
  }
  if (name === 'fuzz') {
    if (data !== undefined) throw new Error('--data applies to --scenario vertical|human only');
    return { name, scenario: FUZZ_SCENARIO, systems: DEFAULT_SYSTEMS, driver: fuzzDriver };
  }
  if (name === 'vertical' || name === 'human') {
    const scenario =
      data === undefined ? VERTICAL_SLICE_SCENARIO : loadDataScenario(data.scenarioFile);
    const spec: ScenarioSpec = { name, scenario, systems: DEFAULT_SYSTEMS };
    if (name === 'human') spec.driver = humanDriver;
    return spec;
  }
  throw new Error(`unknown scenario "${name}" (${SCENARIO_NAMES.join('|')})`);
}
