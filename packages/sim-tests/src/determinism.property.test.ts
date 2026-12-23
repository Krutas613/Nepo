import fc from 'fast-check';
import { describe, it } from 'vitest';
import { DEFAULT_SYSTEMS } from '@nepo/sim';
import { createWorld, hashState, type World } from '@nepo/sim/engine';
import { VERTICAL_SLICE_SCENARIO } from '@nepo/sim/schema';
import { advance, makeWorld } from './helpers.js';

const vertical = (seed: number): World =>
  createWorld({ seed, scenario: VERTICAL_SLICE_SCENARIO, systems: DEFAULT_SYSTEMS });

describe('determinism property', () => {
  it.each([
    ['smoke, accounting only', makeWorld],
    ['vertical slice, DEFAULT_SYSTEMS', vertical],
  ])('%s: random seed and tick count give identical hashes', (_name, make) => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 ** 31 - 1 }),
        fc.integer({ min: 1, max: 400 }),
        (seed, ticks) => {
          const a = make(seed);
          const b = make(seed);
          advance(a, ticks);
          advance(b, ticks);
          return hashState(a.state) === hashState(b.state);
        },
      ),
      { numRuns: 25 },
    );
  });
});
