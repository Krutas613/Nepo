/**
 * Crash recovery without periodic snapshots. The sim is deterministic, so the state on the day
 * before a failure can be rebuilt from a base snapshot (taken at a new game, load or save) plus the
 * commands dispatched since. Nothing is serialised while the clock runs; the cost is paid once, on
 * request, after a crash.
 */
import { restore, step, submit, type AnySystem } from '@nepo/sim/engine';
import type { CommandInput } from '@nepo/sim/schema';
import { serializeWorld } from './saves.js';

export interface RecoveryPlan {
  /** Snapshot text of the base. */
  readonly base: string;
  /** `tick` is the world's tick when the command was dispatched. */
  readonly commands: readonly { readonly tick: number; readonly input: CommandInput }[];
  /** The last day that stepped without failing. */
  readonly targetTick: number;
}

/** Longest stretch of replay before yielding to the browser. */
const SLICE_MS = 12;

/**
 * Replays the plan and returns the snapshot text at `targetTick`. Commands still queued on that day
 * are left out: one of them may be what stopped the simulation.
 */
export async function replaySnapshot(
  plan: RecoveryPlan,
  systems: readonly AnySystem[],
  onProgress?: (tick: number) => void,
): Promise<string> {
  const world = restore(JSON.parse(plan.base), systems);
  let next = 0;
  let sliceStart = performance.now();
  while (world.state.tick < plan.targetTick) {
    const tick = world.state.tick;
    for (; next < plan.commands.length; next++) {
      const command = plan.commands[next];
      if (command === undefined || command.tick > tick) break;
      submit(world, command.input);
    }
    step(world);
    if (performance.now() - sliceStart >= SLICE_MS) {
      onProgress?.(world.state.tick);
      await new Promise((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
  }
  return serializeWorld(world);
}
