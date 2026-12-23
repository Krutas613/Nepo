/**
 * `GameStore`: the UI's only handle on the sim. Owns the `World`, the `GameClock`, the event ring
 * buffer and chart series. It is a vanilla external store (`subscribe` + `getView`) consumed by
 * `useSyncExternalStore` in `hooks.ts`.
 *
 * Rendering contract: listeners fire only at commit boundaries (once per frame batch, manual
 * step, dispatch, load or clock change), never once per tick. `GameView` is replaced on every
 * commit, but it points at the live, mutable `World`: read-only by convention, and selectors must
 * return narrow values (compared with an equality function) so unrelated views do not re-render.
 */
import {
  createWorld,
  hashState,
  isWorldPoisoned,
  restore,
  step,
  submit,
  type World,
} from '@nepo/sim/engine';
import {
  NepoError,
  SnapshotError,
  type CommandInput,
  type CommandValidationError,
  type Event,
} from '@nepo/sim/schema';
import type { AnySystem } from '@nepo/sim/engine';
import type { Scenario } from '@nepo/sim/schema';
import { loadScenario, type ScenarioId } from './content.js';
import { EventLog } from './eventLog.js';
import { browserScheduler, GameClock, type ClockState, type FrameScheduler } from './clock.js';
import { replaySnapshot, type RecoveryPlan } from './recovery.js';
import {
  createBrowserStorage,
  readSave,
  saveErrorText,
  serializeWorld,
  StoreUnavailableError,
  writeSave,
  type SaveMeta,
  type SaveStorage,
} from './saves.js';
import { cashHistory } from './queries.js';
import { cashOf, playerCompanyId } from './selectors.js';
import { SeriesBuffer, type SeriesPoint } from './series.js';
import { DEFAULT_SCENARIO_ID, DEFAULT_SEED, SYSTEMS } from './systems.js';

export { EVENT_BUFFER_CAP } from './eventLog.js';

export const REJECTION_CAP = 100;
export const SERIES_CAP = 5_000;

export interface Rejection {
  tick: number;
  commandSeq: number;
  commandType: string;
  issuer: string;
  code: string;
  reason: string;
}

export interface PoisonInfo {
  seed: number;
  tick: number;
  code: string;
  message: string;
}

export interface GameView {
  readonly world: World;
  /** Increments on every commit. */
  readonly version: number;
  /** Increments whenever a different world replaces the current one (new game, load). */
  readonly gameId: number;
  readonly tick: number;
  readonly seed: number;
  /** Newest last; two capped rings (see `eventLog.ts`). Includes the init events. */
  readonly events: readonly Event[];
  /** Newest last; capped at `REJECTION_CAP`. */
  readonly rejections: readonly Rejection[];
  readonly cashSeries: readonly SeriesPoint[];
  readonly clock: ClockState;
  readonly poisoned: PoisonInfo | null;
  /** Day of the new game, load or save that crash recovery replays from. */
  readonly recoveryBaseTick: number;
}

export type DispatchResult =
  { ok: true; seq: number; executesOnTick: number } | { ok: false; error: CommandValidationError };

export type LoadResult = { ok: true } | { ok: false; code: string; message: string };

export interface GameStoreOptions {
  scheduler?: FrameScheduler;
  /** Defaults to the browser's IndexedDB (or `null` outside a browser). */
  storage?: SaveStorage | null;
  systems?: readonly AnySystem[];
  seed?: number;
  /** Overrides the default scenario (tests). */
  scenario?: Scenario;
  /** Start from an existing world instead of `createWorld` (tests, load-on-start). */
  world?: World;
}

type Listener = () => void;

export function marketPriceKey(marketId: string, productId: string): string {
  return `market:${marketId}:${productId}`;
}
export function commodityPriceKey(productId: string): string {
  return `commodity:${productId}`;
}

function describeError(error: unknown): { code: string; message: string } {
  if (error instanceof NepoError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: 'unexpected', message: error.message };
  return { code: 'unexpected', message: String(error) };
}

export class GameStore {
  readonly storage: SaveStorage | null;
  private readonly systems: readonly AnySystem[];
  private readonly clock: GameClock;
  private readonly listeners = new Set<Listener>();
  private readonly cash = new SeriesBuffer(SERIES_CAP);
  private world: World;
  private scenario: Scenario;
  private readonly log = new EventLog();
  /** Daily price history by `priceKey`; buffered by the UI, never part of sim state. */
  private readonly prices = new Map<string, SeriesBuffer>();
  private rejections: Rejection[] = [];
  private poisoned: PoisonInfo | null = null;
  private base = { text: '', tick: 0 };
  private commandLog: RecoveryPlan['commands'][number][] = [];
  /** The last day reached by a step that did not fail. */
  private goodTick = 0;
  /** Counts slot loads, so that only the latest one is applied. */
  private loadRequest = 0;
  private version = 0;
  private gameId = 0;
  private view: GameView;
  private eventsDirty = true;
  private eventsCopy: readonly Event[] = [];
  private cashDirty = true;
  private cashCopy: readonly SeriesPoint[] = [];

  constructor(options: GameStoreOptions = {}) {
    this.systems = options.systems ?? SYSTEMS;
    this.storage = options.storage === undefined ? createBrowserStorage() : options.storage;
    // Move any older saves now rather than when the player first opens the dialog. A failure is
    // reported by `problem()` there.
    this.storage?.problem?.().catch(() => undefined);
    this.scenario =
      options.world?.scenario ?? options.scenario ?? loadScenario(DEFAULT_SCENARIO_ID);
    this.world =
      options.world ??
      createWorld({
        seed: options.seed ?? DEFAULT_SEED,
        scenario: this.scenario,
        systems: this.systems,
      });
    this.clock = new GameClock({
      scheduler: options.scheduler ?? browserScheduler,
      step: () => {
        this.stepWorld();
      },
      commit: () => {
        this.commit();
      },
      onError: (error) => {
        this.markPoisoned(error);
      },
      onChange: () => {
        this.commit();
      },
    });
    this.resetBuffers();
    this.view = this.buildView();
  }

  // ---- external store protocol ------------------------------------------------------------

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getView = (): GameView => this.view;

  // ---- time controls ----------------------------------------------------------------------

  play(): void {
    if (this.poisoned === null) this.clock.play();
  }
  pause(): void {
    this.clock.pause();
  }
  toggle(): void {
    if (this.poisoned === null) this.clock.toggle();
  }
  setSpeed(ticksPerSecond: 1 | 5 | 30): void {
    this.clock.setSpeed(ticksPerSecond);
  }
  /** Advance exactly one tick (pauses a running clock). */
  stepOnce(): void {
    if (this.poisoned === null) this.clock.stepOnce();
  }
  /** Advance `count` ticks synchronously with a single commit (used by "skip a year", tests). */
  stepMany(count: number): void {
    if (this.poisoned !== null) return;
    this.clock.pause();
    try {
      for (let i = 0; i < count; i++) this.stepWorld();
    } catch (error) {
      this.markPoisoned(error);
    }
    this.commit();
  }

  // ---- commands ---------------------------------------------------------------------------

  /**
   * Queues a command for the next tick. Shape errors come back here; semantic rejections arrive as
   * `command.rejected` events after the next step and are collected in `GameView.rejections`.
   */
  dispatch(input: CommandInput): DispatchResult {
    const tick = this.world.state.tick;
    const result = submit(this.world, input);
    if (!result.ok) return { ok: false, error: result.error };
    this.commandLog.push({ tick, input: structuredClone(input) });
    this.commit();
    return { ok: true, seq: result.value, executesOnTick: this.world.state.tick };
  }

  // ---- game lifecycle ---------------------------------------------------------------------

  /** Starts a fresh world. Without `scenarioId` the current scenario is reused. */
  newGame(options: { seed: number; scenarioId?: ScenarioId }): void {
    this.clock.pause();
    const { seed, scenarioId } = options;
    if (scenarioId !== undefined) this.scenario = loadScenario(scenarioId);
    this.world = createWorld({ seed, scenario: this.scenario, systems: this.systems });
    this.gameId += 1;
    this.poisoned = null;
    this.resetBuffers();
    this.commit();
  }

  /**
   * Saves the live world. It is serialised before the promise is returned, so the clock or a new
   * game cannot change what is written. Rejects if the storage does.
   */
  async saveSlot(slot: string, nowMs: number): Promise<SaveMeta> {
    if (this.storage === null) throw new StoreUnavailableError();
    const text = serializeWorld(this.world);
    // The save doubles as the new recovery base, which keeps a replay short.
    this.setBase(text);
    this.commit();
    return writeSave(this.storage, slot, this.world, nowMs, text);
  }

  /** Restores from snapshot JSON text. On failure the current game is untouched. */
  loadFromText(text: string): LoadResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, code: 'invalid_json', message: 'That is not valid JSON.' };
    }
    let next: World;
    try {
      next = restore(parsed, this.systems);
    } catch (error) {
      const { code, message } = describeError(error);
      const friendly: Record<string, string> = {
        invalid: 'The file is not a Nepo snapshot, or is damaged.',
        too_new: 'This save was written by a newer version of the game.',
        no_migration: 'This save is too old and cannot be migrated.',
        hash_mismatch: 'The save is corrupted (state hash does not match).',
        scenario_mismatch: 'The save is inconsistent (scenario and state disagree).',
      };
      const detail = error instanceof SnapshotError ? friendly[code] : undefined;
      return { ok: false, code, message: detail ?? message };
    }
    this.clock.pause();
    this.world = next;
    this.scenario = next.scenario;
    this.gameId += 1;
    this.poisoned = null;
    this.resetBuffers(text);
    this.commit();
    return { ok: true };
  }

  /** Loads a slot, unless another load or a new game happens while it is being read. */
  async loadSlot(slot: string): Promise<LoadResult> {
    const request = ++this.loadRequest;
    const gameId = this.gameId;
    let text: string | null;
    try {
      text = this.storage === null ? null : await readSave(this.storage, slot);
    } catch (error) {
      return { ok: false, code: 'storage', message: saveErrorText(error) };
    }
    if (request !== this.loadRequest || gameId !== this.gameId) {
      return { ok: false, code: 'superseded', message: 'Another game was started first.' };
    }
    if (text === null) return { ok: false, code: 'missing', message: `No save named "${slot}".` };
    return this.loadFromText(text);
  }

  /** Snapshot JSON of the live world, or `null` if poisoned (use `recoverSnapshot`). */
  serialize(): string | null {
    return isWorldPoisoned(this.world) ? null : serializeWorld(this.world);
  }

  /**
   * Snapshot JSON of the last day that stepped without failing, rebuilt by replay. Yields to the
   * browser while it works.
   */
  recoverSnapshot(onProgress?: (tick: number) => void): Promise<string> {
    return replaySnapshot(
      {
        base: this.base.text,
        commands: this.commandLog.slice(),
        targetTick: this.goodTick,
      },
      this.systems,
      onProgress,
    );
  }

  /** The new-game, load or save snapshot that recovery replays from; needs no replay. */
  recoveryBase(): { text: string; tick: number } {
    return this.base;
  }

  /** `hashState` of the live state (16 hex chars): the replay/compare key shown after loading. */
  stateHash(): string {
    return hashState(this.world.state);
  }

  /** Price history recorded since this world started (or was loaded). */
  priceHistory(key: string): readonly SeriesPoint[] {
    return this.prices.get(key)?.snapshot() ?? [];
  }

  getWorld(): World {
    return this.world;
  }

  dispose(): void {
    this.clock.dispose();
    this.listeners.clear();
  }

  // ---- internals --------------------------------------------------------------------------

  private stepWorld(): void {
    const result = step(this.world);
    this.goodTick = this.world.state.tick;
    for (const event of result.events) {
      this.log.push(event);
      if (event.type === 'command.rejected') {
        this.rejections.push({ tick: event.tick, ...event.payload });
      }
    }
    if (result.events.length > 0) this.eventsDirty = true;
    this.recordSeries();
  }

  private recordSeries(): void {
    const state = this.world.state;
    const id = playerCompanyId(state);
    const cash = id === null ? null : cashOf(state, id);
    if (cash !== null) {
      this.cash.push(state.tick, cash);
      this.cashDirty = true;
    }
    for (const market of Object.values(state.economy.markets)) {
      for (const [productId, pm] of Object.entries(market.products)) {
        this.pushPrice(marketPriceKey(market.id, productId), state.tick, pm.referencePrice);
      }
    }
    for (const [productId, commodity] of Object.entries(state.economy.commodities)) {
      this.pushPrice(commodityPriceKey(productId), state.tick, commodity.unitPrice);
    }
  }

  private pushPrice(key: string, tick: number, value: number): void {
    let series = this.prices.get(key);
    if (series === undefined) {
      series = new SeriesBuffer(SERIES_CAP);
      this.prices.set(key, series);
    }
    series.push(tick, value);
  }

  private setBase(text: string): void {
    this.base = { text, tick: this.world.state.tick };
    this.commandLog = [];
    this.goodTick = this.world.state.tick;
  }

  /** For a world that just replaced the old one. `text` is its snapshot, if already at hand. */
  private resetBuffers(text: string = serializeWorld(this.world)): void {
    this.log.clear();
    for (const event of this.world.lastEvents) this.log.push(event);
    this.prices.clear();
    this.rejections = [];
    this.cash.clear();
    const state = this.world.state;
    const player = playerCompanyId(state);
    if (player !== null) {
      // Rebuilt from the journal; the current day is added by `recordSeries` below.
      for (const point of cashHistory(state, player, SERIES_CAP)) {
        if (point.tick < state.tick) this.cash.push(point.tick, point.value);
      }
    }
    this.eventsDirty = true;
    this.cashDirty = true;
    this.recordSeries();
    this.setBase(text);
  }

  private markPoisoned(error: unknown): void {
    const { code, message } = describeError(error);
    this.poisoned = {
      seed: this.world.state.seed,
      tick: this.world.state.tick,
      code,
      message,
    };
  }

  private trimBuffers(): void {
    if (this.rejections.length > REJECTION_CAP) {
      this.rejections = this.rejections.slice(this.rejections.length - REJECTION_CAP);
    }
  }

  private buildView(): GameView {
    if (this.eventsDirty) {
      this.eventsCopy = this.log.snapshot();
      this.eventsDirty = false;
    }
    if (this.cashDirty) {
      this.cashCopy = this.cash.snapshot();
      this.cashDirty = false;
    }
    const state = this.world.state;
    return {
      world: this.world,
      version: this.version,
      gameId: this.gameId,
      tick: state.tick,
      seed: state.seed,
      events: this.eventsCopy,
      rejections: this.rejections.slice(),
      cashSeries: this.cashCopy,
      clock: this.clock.getState(),
      poisoned: this.poisoned,
      recoveryBaseTick: this.base.tick,
    };
  }

  private commit(): void {
    this.trimBuffers();
    this.version += 1;
    this.view = this.buildView();
    for (const listener of [...this.listeners]) listener();
  }
}
