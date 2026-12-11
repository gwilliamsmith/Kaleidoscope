export type GrowthMode = 'regular' | 'mutation' | 'depth' | 'growth';

/** Java GrowthMode ordinal order, used by Graph.setMode(int). */
export const GROWTH_MODES: readonly GrowthMode[] = ['regular', 'mutation', 'depth', 'growth'];

export type SeedCount = 1 | 2 | 4 | 8;

export interface SimSettings {
  /** Graph.MODE. Default 'regular'. */
  mode: GrowthMode;
  /** Graph.TRIM: non-edge lines lose 1 health per step. Default true. */
  trim: boolean;
  /** Graph.CONSUME: lines eat node food each step. Default false. Also decides, at create() time, whether nodes get random food. */
  consume: boolean;
  /** Graph.MUTATE_COLOR. Default true. */
  mutateColor: boolean;
  /** Graph.MUTATE_HEALTH. Default true. */
  mutateHealth: boolean;
  /** Canvas.curveEnabled: new lines store a curve direction/severity. Default false. */
  curves: boolean;
  /** GraphTuple.DEPTH_COLOR_INTERVAL, must be a factor of 255. Default 1. */
  depthColorInterval: number;
  /** Graph.seed1/2/4/8: which seed counts generateSeeds may pick. Default all. */
  seedCounts: SeedCount[];
  /**
   * Mutation chance given to seed lines, out of MUTATION_DIVISOR (20000), passed on to
   * their children. Java's seeds always had 0, so Mutation mode only did anything after a
   * line with a mutation chance was placed by hand. Default 0 (Java behaviour).
   */
  mutationRate: number;
}

export const DEFAULT_SETTINGS: Readonly<SimSettings> = Object.freeze({
  mode: 'regular',
  trim: true,
  consume: false,
  mutateColor: true,
  mutateHealth: true,
  curves: false,
  depthColorInterval: 1,
  seedCounts: [1, 2, 4, 8] as SeedCount[],
  mutationRate: 0,
});

export interface SimConfig {
  rows: number;
  cols: number;
  /** Seed for the java.util.Random-compatible generator. */
  seed: number | bigint | string;
  settings?: Partial<SimSettings>;
}

/** Port of GraphTupleInfo: describes a line to be created. */
export interface LineInfo {
  startHealth: number;
  /** 0xRRGGBB */
  color: number;
  mutationPercentage: number;
  reproductionClock: number;
  edge?: boolean;
  family?: number;
  depthColorIndex?: number;
}

/** One undirected line. The reverse ("redundant") half is not listed. */
export interface LineView {
  id: number;
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
  /** 0xRRGGBB */
  color: number;
  family: number;
  health: number;
  startHealth: number;
  edge: boolean;
  curveDirection: number;
  curveSeverity: number;
}

export interface StepDiff {
  added: LineView[];
  removed: LineView[];
  /** True when buildQueue found no node with exactly one line this step. */
  noNewGrowth: boolean;
}

export type NodeKind = 'edge' | 'middle' | 'default';

/**
 * One directed half of a line, in a node's connection order:
 * [from, to, health, startHealth, reproductionClock, startReproductionClock,
 *  mutatePercentage, family, depthColorIndex, color, flags, curveDirection, curveSeverity, lineId]
 * flags: bit0 edge, bit1 redundant (Java's flag), bit2 primary (the half lines() reports).
 */
export type HalfTuple = [
  number, number, number, number, number, number, number,
  number, number, number, number, number, number, number,
];

/** Plain JSON-safe snapshot of a whole simulation, RNG state included. */
export interface SimSnapshot {
  version: 1;
  rows: number;
  cols: number;
  settings: SimSettings;
  rngState: string;
  stepCount: number;
  familyCount: number;
  nextLineId: number;
  seeded: boolean;
  nodesWhite: boolean;
  noNewGrowth: boolean;
  food: number[];
  regenRate: number[];
  halves: HalfTuple[];
}
