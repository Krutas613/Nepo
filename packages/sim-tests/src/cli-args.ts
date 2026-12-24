/** Argument parsing of the sweep CLI, kept apart from `cli.ts` (which runs on import). */
import { DAYS_PER_YEAR } from '@nepo/sim/engine';

export function parseSeeds(spec: string): number[] {
  if (spec.includes(',')) {
    return spec.split(',').map((s) => {
      const n = s.trim() === '' ? Number.NaN : Number(s.trim());
      if (!Number.isSafeInteger(n) || n < 0) throw new Error(`bad seed: "${s}"`);
      return n;
    });
  }
  const n = Number(spec);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--seeds must be a count >= 1 or a list`);
  return Array.from({ length: n }, (_, i) => i + 1);
}

export function parseYears(spec: string): number {
  const years = Number(spec);
  const ticks = Math.round(years * DAYS_PER_YEAR);
  if (!Number.isSafeInteger(ticks) || ticks < 1) {
    throw new Error(`--years must be a number of at least one tick, got "${spec}"`);
  }
  return years;
}

export function parseHashEvery(spec: string): number {
  const n = spec.trim() === '' ? Number.NaN : Number(spec);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`--hash-every must be an integer >= 0, got "${spec}"`);
  }
  return n;
}
