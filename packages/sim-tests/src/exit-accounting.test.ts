import { DEFAULT_SYSTEMS } from '@nepo/sim';
import { EMPTY_SCENARIO, SMOKE_SCENARIO } from '@nepo/sim/schema';
import { exitCriteria } from './exit-suite.js';
import { SYSTEMS } from './helpers.js';

exitCriteria('smoke', { scenario: SMOKE_SCENARIO, systems: SYSTEMS }, { pinnedAs: 'smoke' });
exitCriteria('empty', { scenario: EMPTY_SCENARIO, systems: SYSTEMS });
exitCriteria('smoke+default', { scenario: SMOKE_SCENARIO, systems: DEFAULT_SYSTEMS });
