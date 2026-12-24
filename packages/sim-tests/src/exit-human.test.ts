import { exitCriteriaOneGame } from './exit-suite.js';
import { scenarioByName } from './scenarios.js';

exitCriteriaOneGame('human', scenarioByName('human'), 'human');
