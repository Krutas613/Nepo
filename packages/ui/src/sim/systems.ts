/** The ONE place the UI decides which systems and default scenario a game is built from. */
import { DEFAULT_SYSTEMS, type AnySystem } from '@nepo/sim';
import type { ScenarioId } from './content.js';

export const SYSTEMS: readonly AnySystem[] = DEFAULT_SYSTEMS;

export const DEFAULT_SCENARIO_ID: ScenarioId = 'vertical_slice';

export const DEFAULT_SEED = 1;
