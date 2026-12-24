import { exitCriteria } from './exit-suite.js';
import { scenarioByName } from './scenarios.js';

exitCriteria('vertical', scenarioByName('vertical'), { pinnedAs: 'vertical' });
