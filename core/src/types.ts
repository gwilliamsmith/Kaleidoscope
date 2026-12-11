import type { FamilyRecord } from './genome.js';

export type SeekRange = 'off' | 'node' | 'near' | 'wide';

export type GrowthMode = 'regular' | 'mutation' | 'depth' | 'growth' | 'evolution';

/** Java GrowthMode ordinal order, used by Graph.setMode(int). 'evolution' is new (not in Java). */
export const GROWTH_MODES: readonly GrowthMode[] = ['regular', 'mutation', 'depth', 'growth', 'evolution'];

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
  /**
   * Evolution mode: genome distance (0..1, see genomeDistance) from a family's founder
   * at which a mutated child starts a new family. 0 turns speciation off. Default 0.15.
   */
  speciationThreshold: number;
  /** Evolution mode: how far one mutation moves a gene, as a multiple of MUTATION_SIGMA. Default 1. */
  mutationSize: number;
  /** Evolution mode: aggressive children can fight their way into another family's node. Default true. */
  fights: boolean;
  /**
   * Evolution mode: a defender's strength falls as it uses up its health, and a child that
   * wins a fight takes half the defender's remaining health. Default true.
   */
  ageWeakens: boolean;
  /** Evolution mode: lifespan and growth delay mutate together (soft link, correlation PACE_LINK). Default true. */
  linkedPace: boolean;
  /**
   * Evolution mode: how much fights cost the attacker. At 1, losing takes 60% of the parent
   * line's start health and winning takes 30% from the child. 0 = fights are free. Default 0.5.
   */
  fightCost: number;
  /**
   * Evolution mode: share of a child's start health its parent line pays to have it (0..2).
   * A parent that can't pay keeps the child unborn. 0 = free. Default 0.4.
   * Measured on 101x101: about 0.7 and up, populations die out.
   */
  reproductionCost: number;
  /**
   * Evolution mode: thickness is armour (defends better, shorter life) and curvature is
   * evasion (attacks on it miss more, but its own attacks are weaker). Default true.
   */
  bodyGenes: boolean;
  /**
   * Evolution mode: strength (0..10) of the rich/barren terrain map. Children that misfit
   * their ground start with health x exp(-strength x mean squared misfit). 0 = no terrain. Default 6.
   */
  terrainStrength: number;
  /**
   * Evolution mode: how far the seek gene looks for other families around each candidate
   * node: 'off' (seek ignored), 'node' (the candidate itself), 'near' (3x3 around it),
   * 'wide' (5x5). Default 'wide'.
   */
  seekRange: SeekRange;
  /**
   * Evolution mode: tips may grow toward any free neighbour, weighted by the turn angle
   * gene. Off: only the classic two 45-degree sides and straight ahead. Default true.
   */
  freeGrowth: boolean;
  /** Evolution mode: health lost per step past maturity (1 = no ageing). Default 2. */
  ageing: number;
  /**
   * Evolution mode: how fast ageing speeds up. Past maturity a line loses
   * ageing x (1 + senescence x age / 50) health per step (age from birth), so extra lifespan
   * buys less and less time. 0: ageing stays flat. Default 1.
   */
  senescence: number;
  /**
   * Evolution mode: a litter of n children costs n^litterExponent times one child's price,
   * so each extra child is cheaper than the last (1 = linear). Default 0.6.
   */
  litterExponent: number;
  /** Evolution mode: bushy lines lose health in crowded spots and very mutable lines have weaker children. Default true. */
  crowdingCosts: boolean;
  /**
   * Evolution mode food economy. Every node regrows food toward a cap set by the terrain;
   * every line eats an upkeep each step and loses health for food it can't find; children
   * cost food from the parent's tip (instead of the parent's health); appetite sets how much
   * a line eats and banks as health; hungry lines steer toward food; dying lines leave a
   * little food behind. Separate from Consume, which keeps the Java rules. Default true.
   */
  food: boolean;
  /** Evolution food: multiplies every node's food cap and regrowth. Default 1. */
  foodAbundance: number;
  /** Evolution food: base food a line eats per step (scaled by thickness and appetite). Default 1. */
  upkeep: number;
  /** Evolution food: food a tip pays for one child (litters follow the litter cost curve). Default 3. */
  childFood: number;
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
  speciationThreshold: 0.15,
  mutationSize: 1,
  fights: true,
  ageWeakens: true,
  linkedPace: true,
  fightCost: 0.5,
  reproductionCost: 0.4,
  bodyGenes: true,
  terrainStrength: 6,
  seekRange: 'wide',
  freeGrowth: true,
  ageing: 2,
  senescence: 1,
  litterExponent: 0.6,
  crowdingCosts: true,
  food: true,
  foodAbundance: 1,
  upkeep: 1,
  childFood: 3,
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
  /** Evolution genome (GENES order). Missing: the default genome. */
  genes?: ArrayLike<number>;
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
  /** Evolution mode only: the line's genome, in GENES order. */
  genes?: number[];
  /** Evolution mode only: drawn width multiplier (the thickness gene). */
  thickness?: number;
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
  /** Genomes, GENE_COUNT numbers per entry of `halves`, same order. Missing in older saves. */
  genes?: number[];
  /** Evolution family tree. Missing in older saves. */
  families?: FamilyRecord[];
  /** Evolution: each half's age in steps, same order as `halves`. Missing in older saves. */
  ages?: number[];
  /** Evolution: internal decay clock, so ageing lines reload exactly. */
  decayTick?: number;
  /** Evolution: decay tick each half matures at (null = never ages), same order as `halves`. */
  matureAt?: (number | null)[];
  /** Evolution: decay tick each half dies at (null for edges), same order as `halves`. */
  dieAt?: (number | null)[];
  /** Evolution food per node (the food economy's own store; `food` keeps the Java values). */
  pantry?: number[];
  /** Evolution: each half's ageing rate and speed-up, as pairs [k, c] in `halves` order. */
  ageRates?: number[];
  /** Seed of the Evolution terrain map, once one was made. */
  terrainSeed?: number;
}
