import { exitCriteria } from './exit-suite.js';
import { scenarioByName } from './scenarios.js';

// Every seed is a different game, at about 100 s a seed for 5 years. The tests run one year; the CI
// sweep runs all 5 years and compares the pinned hashes.
exitCriteria('fuzz', scenarioByName('fuzz'), { years: 1 });
