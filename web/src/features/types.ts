/**
 * The small surface that the save/share/capture/scheduler features need from
 * the simulation core (`core/`) and the web viewer.
 *
 * These mirror the core's announced API (Simulation, SimConfig, LineInfo,
 * SimSnapshot) structurally, so features/ compiles on its own while the core
 * and viewer are built in parallel. Once all three land, these aliases can be
 * replaced by imports from core/src/index.ts.
 */

/** Mirrors core SimSettings: all optional, Java defaults. Opaque to features/. */
export type SimSettings = Record<string, unknown>;

/** Mirrors core SimConfig. Same seed + settings => same run. */
export interface RunConfig {
  /** 32-bit unsigned seed (fed to the core's java.util.Random port). */
  seed: number;
  cols: number;
  rows: number;
  settings: SimSettings;
}

/** Mirrors core LineInfo (GraphTupleInfo). */
export interface LineInfo {
  startHealth: number;
  /** 0xRRGGBB */
  color: number;
  mutationPercentage: number;
  reproductionClock: number;
  edge?: boolean;
  family?: number;
}

/** Subset of core Simulation used here. Coordinates are (row, col) like the core. */
export interface SimHandle {
  readonly cols: number;
  readonly rows: number;
  readonly stepCount: number;
  /** True when the last step's growth queue came back empty (Java Graph.noNewGrowth). */
  readonly noNewGrowth: boolean;
  /** Plain JSON, includes RNG state. */
  snapshot(): unknown;
  reset(): void;
  refreshSeed(): void;
  connect(r1: number, c1: number, r2: number, c2: number, info: LineInfo): boolean;
  /** GenerateRandomLineEvent, drawn from the sim's RNG. Requested from the core; see scheduler-runner. */
  placeRandomLine?(): boolean;
  randomLineInfo(): LineInfo;
}

export interface AppHandle {
  readonly sim: SimHandle;
  readonly config: RunConfig;
  isRunning(): boolean;
  pause(): void;
  run(): void;
  /** Viewer-side view settings worth keeping in a save (zoom, pan, step delay...). */
  viewState?(): Record<string, unknown>;
  /**
   * PNG of the current pattern, trimmed to the drawn area like
   * Canvas.produceTrimmedImage. Must grab the pixels synchronously (before
   * the next step) even though encoding is async.
   */
  captureImage(): Promise<Blob>;
  /** Start a fresh, seeded run from a config (used by share links). */
  startRun(config: RunConfig, stepTo?: number): void;
  /** Replace the running sim with one restored from a snapshot (used by Load). */
  restore(config: RunConfig, snapshot: unknown, view?: Record<string, unknown>): void;
  /** Optional status line for user-facing messages. */
  notify?(msg: string): void;
  /** Build and run a sim from an old Java .lsv save (see src/legacy.ts). */
  importLegacy?(save: import('./save').LegacySave): void;
  /** Java Output Statistics event: log per-family stats (src/ui/stats.ts). */
  outputStats?(): void;
}
