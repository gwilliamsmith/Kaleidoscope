/**
 * Headless port of graphvisualizer.Graph / GraphNode / GraphTuple.
 *
 * Every Java GraphNode keeps an ordered ArrayList of directed GraphTuples ("halves").
 * Each undirected line is two halves with their own health, clock and depth index,
 * and the order matters (a node's parent line is its first half). Nodes are adjacent
 * to at most 8 others, so halves live in fixed 8-slot blocks per node in typed arrays
 * (struct-of-arrays). Removing a half shifts the later ones down, like ArrayList.remove.
 *
 * Comments marked "Java:" point at the original behaviour being reproduced, including
 * its quirks. Comments marked "Divergence:" are the places this port deliberately differs.
 */
import { JavaRandom } from './javaRandom.js';
import {
  DEFAULT_SETTINGS,
  type GrowthMode,
  type HalfTuple,
  type LineInfo,
  type LineView,
  type NodeKind,
  type SeedCount,
  type SimConfig,
  type SimSettings,
  type SimSnapshot,
  type StepDiff,
} from './types.js';
import {
  G,
  GENE_COUNT,
  clampGene,
  defaultGenome,
  familyShade,
  shadeColor,
  genomeColor,
  genomeDistance,
  makeTerrain,
  mutateGenome,
  terrainFit,
  type FamilyRecord,
} from './genome.js';

const GC = GENE_COUNT;
/**
 * Evolution fertility: a bell curve over age, centred on maturity, width maturity/2.
 * PEAK_FERTILITY is the peak chance per step for a line maturing at age 2 (capped at 1,
 * so such a tip almost always branches). Later maturers get a wider, flatter curve whose
 * total grows as width^FERTILITY_SCALING: waiting longer buys a surer, but slower, litter.
 * (1 made slow lines win outright, 0 made the fastest lines win; measured Dec 11.)
 */
const PEAK_FERTILITY = 1.5;
const FERTILITY_SCALING = 0.7;
/** Evolution food: share of its start health a line banks per food eaten beyond its upkeep. */
const FOOD_HEALTH = 0.01;
/** Evolution food: share of its start health a line loses per food of upkeep it can't find. */
const STARVE_DAMAGE = 0.03;
/** Evolution food: extra food per step a line with appetite 1 can eat and bank. */
const APPETITE_INTAKE = 2;
/** Evolution food: hungry lines weigh a candidate node by exp(FORAGE_GAIN x appetite x food share). */
const FORAGE_GAIN = 2;
/** Evolution food: a dying line returns this share of its start health (capped at 300) to its nodes, as food at 3 health per food. */
const RECYCLE_SHARE = 0.1;
/** Evolution food: node food cap and regrowth per step on barren (r=0) and rich (r=1) ground, before abundance. */
const FOOD_CAP = [1, 20] as const;
const FOOD_REGROW = [0.02, 2] as const;
/** Evolution: with senescence 1, a line's ageing drain grows by its base rate every this many steps of age. */
const SENESCENCE_SPAN = 50;
/** Evolution: fertility of lines well past maturity, as a share of their peak. */
const LATE_FERTILITY = 0.1;
/** Evolution: seek multiplies a candidate's weight by exp(SEEK_GAIN x seek x enemy share). */
const SEEK_GAIN = 3;
/** Evolution: fixed weight bonus for empty candidate nodes, and penalty for own-family ones. */
const EMPTY_PREFERENCE = 1.5;
const OWN_FAMILY_PENALTY = 0.2;

const MAX_DEGREE = 8;
export const MUTATION_DIVISOR = 20000;
const VALID_DEPTH_INTERVALS = [1, 3, 5, 15, 17, 51, 85, 255];

const FLAG_EDGE = 1;
const FLAG_REDUNDANT = 2;
const FLAG_PRIMARY = 4;

const BLACK = 0x000000;
const RED = 0xff0000;

interface Gti {
  startHealth: number;
  color: number;
  mutationPercentage: number;
  reproductionClock: number;
  edge: boolean;
  family: number;
  depthColorIndex: number;
  /** Genome to copy (GENE_COUNT values at goff), or null for the default genome. */
  gsrc: Float32Array | null;
  goff: number;
  /** Evolution: steps until this line matures and starts ageing. Missing: never ages. */
  matureAge?: number;
  /** Evolution: health lost per step just after maturity, and how fast that grows (see ageLoss). */
  ageK?: number;
  ageC?: number;
}

function toGti(info: LineInfo): Gti {
  return {
    startHealth: info.startHealth | 0,
    color: info.color & 0xffffff,
    mutationPercentage: info.mutationPercentage | 0,
    reproductionClock: info.reproductionClock | 0,
    edge: info.edge ?? false,
    family: info.family ?? 0,
    depthColorIndex: info.depthColorIndex ?? 0,
    gsrc: info.genes ? Float32Array.from({ length: GC }, (_, i) => clampGene(i, Number(info.genes![i]))) : null,
    goff: 0,
  };
}

function normalizeSettings(s: Partial<SimSettings> | undefined, base: SimSettings): SimSettings {
  const out: SimSettings = { ...base, ...s, seedCounts: [...(s?.seedCounts ?? base.seedCounts)] };
  if (!VALID_DEPTH_INTERVALS.includes(out.depthColorInterval)) {
    throw new RangeError(`depthColorInterval must be a factor of 255, got ${out.depthColorInterval}`);
  }
  const rate = Number(out.mutationRate);
  out.mutationRate = Number.isFinite(rate) ? Math.max(0, Math.min(MUTATION_DIVISOR, Math.round(rate))) : 0;
  const num = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
  };
  out.speciationThreshold = num(out.speciationThreshold, 0, 1, DEFAULT_SETTINGS.speciationThreshold);
  out.mutationSize = num(out.mutationSize, 0, 5, DEFAULT_SETTINGS.mutationSize);
  out.fights = out.fights === undefined ? DEFAULT_SETTINGS.fights : Boolean(out.fights);
  out.ageWeakens = out.ageWeakens === undefined ? DEFAULT_SETTINGS.ageWeakens : Boolean(out.ageWeakens);
  out.linkedPace = out.linkedPace === undefined ? DEFAULT_SETTINGS.linkedPace : Boolean(out.linkedPace);
  out.fightCost = num(out.fightCost, 0, 3, DEFAULT_SETTINGS.fightCost);
  out.reproductionCost = num(out.reproductionCost, 0, 2, DEFAULT_SETTINGS.reproductionCost);
  out.bodyGenes = out.bodyGenes === undefined ? DEFAULT_SETTINGS.bodyGenes : Boolean(out.bodyGenes);
  out.terrainStrength = num(out.terrainStrength, 0, 10, DEFAULT_SETTINGS.terrainStrength);
  for (const k of ['crowdingCosts', 'freeGrowth', 'food'] as const) out[k] = out[k] === undefined ? DEFAULT_SETTINGS[k] : Boolean(out[k]);
  if (!['off', 'node', 'near', 'wide'].includes(out.seekRange)) out.seekRange = DEFAULT_SETTINGS.seekRange;
  out.ageing = num(out.ageing, 1, 4, DEFAULT_SETTINGS.ageing);
  out.senescence = num(out.senescence, 0, 4, DEFAULT_SETTINGS.senescence);
  out.foodAbundance = num(out.foodAbundance, 0.1, 5, DEFAULT_SETTINGS.foodAbundance);
  out.upkeep = num(out.upkeep, 0, 5, DEFAULT_SETTINGS.upkeep);
  out.childFood = num(out.childFood, 0, 30, DEFAULT_SETTINGS.childFood);
  out.litterExponent = num(out.litterExponent, 0.2, 1, DEFAULT_SETTINGS.litterExponent);
  delete (out as { seek?: unknown }).seek;
  return out;
}

export class Simulation {
  readonly rows: number;
  readonly cols: number;
  /** The simulation's only randomness source. Exposed so callers (e.g. scheduler events) stay deterministic. */
  readonly rng: JavaRandom;

  private _settings: SimSettings;
  private _stepCount = 0;
  private _noNewGrowth = false;
  private _nodesWhite = false;
  private familyCount = 0;
  private seeded = false;
  private nextLineId = 1;

  // Per node
  private readonly deg: Uint8Array;
  private readonly food: Int32Array;
  private readonly regenRate: Int32Array;
  /** 1 for nodes on the grid border (precomputed for the hot loops). */
  private readonly border: Uint8Array;
  /** Reused buffer for buildQueue. */
  private queue: Int32Array;
  /** Bit per node: set when the node has exactly one line (what buildQueue looks for). */
  private readonly ones: Uint32Array;

  // Per half (node * 8 + k)
  private readonly to: Int32Array;
  /**
   * Health, stored so that decay doesn't have to touch every line each step.
   * Edge halves never decay and store their health as is. Every other half stores
   * the decay tick at which its health reaches 0 (health + decayTick); see healthOf().
   * Float64 because health can be as large as 2^31 - 1.
   */
  private readonly health: Float64Array;
  private readonly startHealth: Int32Array;
  private readonly reproClock: Int32Array;
  private readonly startReproClock: Int32Array;
  private readonly mutatePct: Int32Array;
  private readonly family: Int32Array;
  private readonly depthIdx: Int32Array;
  private readonly color: Uint32Array;
  private readonly flags: Uint8Array;
  private readonly curveDir: Int8Array;
  private readonly curveSev: Float64Array;
  private readonly lineId: Int32Array;
  /** Genome per half: GENE_COUNT floats at s * GENE_COUNT. */
  private readonly genes: Float32Array;
  /** Step count when each half was made (Evolution ages lines by it). */
  private readonly born: Float64Array;
  /** Decay tick at which each half matures and starts ageing (Infinity: never, as in Java). */
  private readonly matureTick: Float64Array;
  /** Ageing per half: loss over t steps past maturity is ageK t + ageC t^2. */
  private readonly ageK: Float64Array;
  private readonly ageC: Float64Array;

  /** Evolution family tree, by family id. */
  private families = new Map<number, FamilyRecord>();
  /** Evolution terrain (richness 0..1 per node), made on the first Evolution reproduction. */
  private terrainMap: Float32Array | null = null;
  /** Evolution food per node (null until the food economy first runs). */
  private pantry: Float32Array | null = null;
  private terrainSeed: number | null = null;
  /** Scratch genome for a child being made. */
  private readonly childGenes = new Float32Array(GC);
  private defaultGenes: Float32Array | null = null;
  private defaultGenesKey = '';

  private diff: StepDiff | null = null;

  /** Number of decay passes so far (Java decrements every non-edge line's health once per pass). */
  private decayTick = 0;
  /**
   * Lines due to die, keyed by the decay tick they die on: flat [nodeA, nodeB, lineId, ...].
   * Entries go stale when a line is removed some other way (reset) and are checked on use.
   */
  private deaths = new Map<number, number[]>();

  private constructor(rows: number, cols: number, rng: JavaRandom, settings: SimSettings) {
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 3 || cols < 3) {
      throw new RangeError(`grid must be at least 3x3, got ${rows}x${cols}`);
    }
    this.rows = rows;
    this.cols = cols;
    this.rng = rng;
    this._settings = settings;
    const n = rows * cols;
    const h = n * MAX_DEGREE;
    this.deg = new Uint8Array(n);
    this.food = new Int32Array(n);
    this.regenRate = new Int32Array(n);
    this.border = new Uint8Array(n);
    for (let c = 0; c < cols; c++) {
      this.border[c] = 1;
      this.border[(rows - 1) * cols + c] = 1;
    }
    for (let r = 0; r < rows; r++) {
      this.border[r * cols] = 1;
      this.border[r * cols + cols - 1] = 1;
    }
    this.queue = new Int32Array(n);
    this.ones = new Uint32Array((n + 31) >>> 5);
    this.to = new Int32Array(h);
    this.health = new Float64Array(h);
    this.startHealth = new Int32Array(h);
    this.reproClock = new Int32Array(h);
    this.startReproClock = new Int32Array(h);
    this.mutatePct = new Int32Array(h);
    this.family = new Int32Array(h);
    this.depthIdx = new Int32Array(h);
    this.color = new Uint32Array(h);
    this.flags = new Uint8Array(h);
    this.curveDir = new Int8Array(h);
    this.curveSev = new Float64Array(h);
    this.lineId = new Int32Array(h);
    this.genes = new Float32Array(h * GC);
    this.born = new Float64Array(h);
    this.matureTick = new Float64Array(h).fill(Infinity);
    this.ageK = new Float64Array(h).fill(1);
    this.ageC = new Float64Array(h);
  }

  /**
   * Java: new Graph(...) + initializeGrid(). Builds the grid and its border lines.
   * Does not seed; call {@link refreshSeed} for that.
   */
  static create(config: SimConfig): Simulation {
    const settings = normalizeSettings(config.settings, DEFAULT_SETTINGS);
    const sim = new Simulation(config.rows, config.cols, new JavaRandom(config.seed), settings);
    sim.initializeGrid();
    return sim;
  }

  // ---------------------------------------------------------------- accessors

  get stepCount(): number {
    return this._stepCount;
  }
  /** True when the last step's buildQueue found nothing to grow (drives auto-capture). */
  get noNewGrowth(): boolean {
    return this._noNewGrowth;
  }
  /** Java whites out all node colors on refreshSeed; reset() restores the defaults. */
  get nodesWhite(): boolean {
    return this._nodesWhite;
  }
  get settings(): Readonly<SimSettings> {
    return this._settings;
  }
  get mode(): GrowthMode {
    return this._settings.mode;
  }

  setMode(mode: GrowthMode): void {
    const was = this._settings.mode;
    this._settings = { ...this._settings, mode };
    this.enteredMode(was);
  }

  /** Changes settings mid-run. Note `consume` only affects node food at create() time, as in Java. */
  setSettings(partial: Partial<SimSettings>): void {
    const was = this._settings.mode;
    this._settings = normalizeSettings(partial, this._settings);
    this.enteredMode(was);
  }

  /** Switching into Evolution mid-run: existing lines count as newborn, so their tips can still reproduce. */
  private enteredMode(was: GrowthMode): void {
    if (was === 'evolution' || this._settings.mode !== 'evolution') return;
    this.born.fill(this._stepCount);
  }

  /**
   * Set the mutation rate (out of MUTATION_DIVISOR) for future seed lines and for
   * every line already on the grid except edges, so it takes effect mid-run.
   */
  setMutationRate(rate: number): void {
    this.setSettings({ mutationRate: rate });
    const r = this._settings.mutationRate;
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      for (let k = 0; k < this.deg[node]; k++) {
        const s = node * MAX_DEGREE + k;
        if (!(this.flags[s] & FLAG_EDGE)) {
          this.mutatePct[s] = r;
          this.genes[s * GC + G.mutability] = clampGene(G.mutability, r / MUTATION_DIVISOR);
        }
      }
    }
  }

  index(row: number, col: number): number {
    return row * this.cols + col;
  }

  /** Number of lines touching a node. */
  degree(row: number, col: number): number {
    return this.deg[this.index(row, col)];
  }

  foodAt(row: number, col: number): number {
    return this.food[this.index(row, col)];
  }

  /** Java Graph.nodeIsEdge / nodeIsMiddle, which decide a node's default color. */
  nodeKind(row: number, col: number): NodeKind {
    if (row === Math.trunc(this.rows / 2) || col === Math.trunc(this.cols / 2)) return 'middle';
    if (this.isBorder(this.index(row, col))) return 'edge';
    return 'default';
  }

  /** Every undirected line, border lines included. */
  *lines(): IterableIterator<LineView> {
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      const d = this.deg[node];
      for (let k = 0; k < d; k++) {
        const s = node * MAX_DEGREE + k;
        if (this.flags[s] & FLAG_PRIMARY) yield this.view(node, s);
      }
    }
  }

  lineCount(): number {
    let c = 0;
    for (const _ of this.lines()) c++;
    return c;
  }

  // ---------------------------------------------------------------- stepping

  /** Java Graph.takeStep() (without the scheduler, which lives outside the core). */
  step(): StepDiff {
    const diff: StepDiff = { added: [], removed: [], noNewGrowth: false };
    this.diff = diff;
    const firstNewId = this.nextLineId;
    try {
      this.stepForward();
      this._stepCount++;
    } finally {
      this.diff = null;
    }
    diff.noNewGrowth = this._noNewGrowth;
    // A line born and killed in the same step (startHealth 0) is dropped from both lists.
    // Ids only grow, so such lines are the removed ones with an id from this step.
    if (diff.added.length && diff.removed.some((l) => l.id >= firstNewId)) {
      const removedIds = new Set(diff.removed.map((l) => l.id));
      diff.added = diff.added.filter((l) => !removedIds.has(l.id));
      diff.removed = diff.removed.filter((l) => l.id < firstNewId);
    }
    return diff;
  }

  private stepForward(): void {
    const len = this.buildQueue();
    const queue = this.queue;
    const mode = this._settings.mode;
    for (let qi = 0; qi < len; qi++) {
      const node = queue[qi];
      switch (mode) {
        case 'regular':
          this.regularStep(node);
          break;
        case 'mutation':
          this.mutation(node);
          break;
        case 'depth':
          this.depthStep(node);
          break;
        case 'growth':
          this.growthStep(node);
          break;
        case 'evolution':
          this.evolutionStep(node);
          break;
      }
    }
    if (mode === 'evolution' && this._settings.food) this.feed();
    if (this._settings.trim) this.decayConnections();
    if (this._settings.consume || mode === 'growth') this.eat();
  }

  /** Java buildQueue: every node with exactly one line, in row-major order. Returns the count in this.queue. */
  private buildQueue(): number {
    const ones = this.ones;
    const q = this.queue;
    let len = 0;
    for (let w = 0; w < ones.length; w++) {
      let bits = ones[w];
      while (bits !== 0) {
        const low = bits & -bits;
        q[len++] = (w << 5) + 31 - Math.clz32(low);
        bits ^= low;
      }
    }
    this._noNewGrowth = len === 0;
    return len;
  }

  private mutation(node: number): void {
    const p = node * MAX_DEGREE;
    if (this.rng.nextInt(MUTATION_DIVISOR) + 1 <= this.mutatePct[p]) this.mutateStep(node);
    else this.regularStep(node);
  }

  private regularStep(node: number): void {
    const p = node * MAX_DEGREE; // parent line = first half
    this.reproClock[p]--;
    if (this.reproClock[p] <= 0 && !this.isEdgeHalf(node, p)) {
      const gti = this.generateGti(p);
      this.normalRules(node, gti);
      this.reproClock[p] = this.startReproClock[p];
    }
  }

  private mutateStep(node: number): void {
    const p = node * MAX_DEGREE;
    this.reproClock[p]--;
    // Java: no edge check here, unlike the other modes.
    if (this.reproClock[p] <= 0) {
      const gti = this._settings.mode === 'mutation' ? this.generateMutatedGti(p) : this.generateGti(p);
      this.normalRules(node, gti);
      this.reproClock[p] = this.startReproClock[p];
    }
  }

  private depthStep(node: number): void {
    const p = node * MAX_DEGREE;
    this.reproClock[p]--;
    if (this.reproClock[p] <= 0 && !this.isEdgeHalf(node, p)) {
      const newColor = this.depthColor(p); // read before generateGti bumps the index
      const gti = this.generateGti(p);
      gti.color = newColor;
      this.normalRules(node, gti);
      this.reproClock[p] = this.startReproClock[p];
    }
  }

  private growthStep(node: number): void {
    const p = node * MAX_DEGREE;
    this.reproClock[p]--;
    if (this.reproClock[p] <= 0 && !this.isEdgeHalf(node, p)) {
      const targets = this.findAdjacentNodes(node);
      let next = -1;
      if (targets.length) {
        next = targets[0];
        for (const t of targets) if (this.food[t] > this.food[next]) next = t;
      }
      if (next >= 0) this.connectSingle(node, next, this.generateGti(p));
      // Java: growthStep never resets the reproduction clock, so once a line is
      // ready it tries to reproduce on every later step.
    }
  }

  // ---------------------------------------------------------------- evolution (not in Java)

  /**
   * Evolution mode: every child gets its own copy of the parent's genome (mutated with
   * chance `mutability`). The genome decides when a tip branches (maturity), how many
   * children it has (branching), where they go (turn angle, seek, symmetry), how long they
   * live and whether they fight. A child that has drifted far enough from its family's
   * founder starts a new family.
   */
  private evolutionStep(node: number): void {
    const p = node * MAX_DEGREE;
    if (this.isEdgeHalf(node, p)) return;
    // Fertility: a bell curve over the line's age, peaking at maturity, with a low floor
    // for old lines (so a tip left open when its neighbour dies can still regrow).
    const m = this.genes[p * GC + G.maturity];
    const age = this._stepCount - this.born[p];
    const width = Math.max(1, m / 2);
    const z = (age - m) / width;
    const shape = z > 0 ? Math.max(LATE_FERTILITY, Math.exp(-z * z)) : Math.exp(-z * z);
    if (this.rng.nextDouble() < PEAK_FERTILITY * Math.pow(width, FERTILITY_SCALING - 1) * shape) this.evolveRules(node, p);
  }

  private evolveRules(node: number, p: number): void {
    const cols = this.cols;
    const i = Math.trunc(node / cols);
    const j = node - i * cols;
    const parentTo = this.to[p];
    const ti = Math.trunc(parentTo / cols);
    const x = j - (parentTo - ti * cols); // heading, column part
    const y = i - ti; // heading, row part
    if (x === 0 && y === 0) return;
    const genes = this.genes;
    const pg = p * GC;
    const family = this.family[p];
    const turnPref = genes[pg + G.turn];
    const seek = this._settings.seekRange === 'off' ? 0 : genes[pg + G.seek];
    const pantry = this._settings.food ? this.foodStore() : null;
    const forage = pantry ? FORAGE_GAIN * genes[pg + G.appetite] : 0;
    const foodTop = FOOD_CAP[1] * this._settings.foodAbundance;
    const free = this._settings.freeGrowth;
    const hLen = Math.hypot(x, y);

    // Candidates: free neighbours other than the way we came, each with a weight.
    const cand: { t: number; dr: number; dc: number; w: number; turn: number }[] = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const r = i + dr;
        const c = j + dc;
        if (r < 0 || r >= this.rows || c < 0 || c >= cols) continue;
        const t = r * cols + c;
        if (t === parentTo || this.findHalf(node, t) >= 0) continue;
        const cos = (dr * y + dc * x) / (hLen * Math.hypot(dr, dc));
        const turn = Math.round(Math.acos(Math.max(-1, Math.min(1, cos))) * (180 / Math.PI) / 45) * 45;
        if (!free && turn > 45) continue; // classic geometry: 45-degree sides and straight ahead
        const dt = (turn - turnPref) / 45;
        let w = Math.exp(-dt * dt);
        if (seek !== 0) w *= Math.exp(SEEK_GAIN * seek * this.enemyShare(t, family));
        if (forage > 0) w *= Math.exp(forage * (pantry![t] / foodTop));
        if (this.deg[t] === 0) w *= EMPTY_PREFERENCE;
        else if (this.holdsFamily(t, family)) w *= OWN_FAMILY_PENALTY;
        cand.push({ t, dr, dc, w, turn });
      }
    }
    if (!cand.length) return;

    // How many children: the branching gene, a fraction rounded at random.
    const b = genes[pg + G.branch];
    const n = Math.floor(b) + (this.rng.nextDouble() < b - Math.floor(b) ? 1 : 0);
    if (n <= 0) return;

    // Pick n distinct candidates by weight; with chance `symmetry` a pick brings its mirror.
    const symmetry = genes[pg + G.symmetry];
    const chosen: number[] = [];
    const take = (k: number) => {
      chosen.push(cand[k].t);
      cand.splice(k, 1);
    };
    while (chosen.length < n && cand.length) {
      let total = 0;
      for (const c of cand) total += c.w;
      if (total <= 0) break;
      let roll = this.rng.nextDouble() * total;
      let k = 0;
      while (k < cand.length - 1 && roll >= cand[k].w) roll -= cand[k++].w;
      const pick = cand[k];
      take(k);
      if (chosen.length < n && pick.turn !== 0 && this.rng.nextDouble() < symmetry) {
        // Mirror of the pick's direction across the heading.
        const dot = (pick.dr * y + pick.dc * x) / (x * x + y * y);
        const mr = Math.round(2 * dot * y - pick.dr);
        const mc = Math.round(2 * dot * x - pick.dc);
        const mk = cand.findIndex((c) => c.dr === mr && c.dc === mc);
        if (mk >= 0) take(mk);
      }
    }

    const a = this._settings.litterExponent;
    const food = this._settings.food ? this.foodStore() : null;
    // Without the food economy: appetite eats from this node when branching (only when Consume is on).
    let bite = 0;
    const appetite = !food && this._settings.consume ? genes[pg + G.appetite] : 0;
    if (appetite > 0) {
      bite = Math.min(this.food[node], Math.round(appetite * 10));
      this.food[node] -= bite;
    }
    for (let k = 0; k < chosen.length; k++) {
      // The k-th child's share of the litter price n^a: each extra child costs less.
      const marginal = Math.pow(k + 1, a) - Math.pow(k, a);
      if (food) {
        // Food economy: the tip's node pays for each child; a child it can't afford is unborn.
        const price = this._settings.childFood * marginal;
        if (food[node] < price) break;
        food[node] -= price;
      }
      this.makeChild(node, p, chosen[k], family, bite, appetite, marginal);
    }
  }

  private makeChild(node: number, p: number, t: number, parentFamily: number, bite: number, appetite: number, priceShare: number): void {
    const child = this.childGenes;
    const pg = p * GC;
    for (let i = 0; i < GC; i++) child[i] = this.genes[pg + i];
    let family = parentFamily;
    if (this.rng.nextDouble() < child[G.mutability]) {
      mutateGenome(child, 0, this.rng, this._settings.mutationSize, this._settings.linkedPace);
      const founder = this.founderOf(parentFamily, this.genes, pg);
      const threshold = this._settings.speciationThreshold;
      if (threshold > 0 && genomeDistance(child, 0, founder, 0) > threshold) {
        family = ++this.familyCount;
        const shade = familyShade(family, this.families.get(parentFamily));
        this.families.set(family, { id: family, parent: parentFamily, born: this._stepCount + 1, founder: Array.from(child), ...shade });
      }
    }

    const health = this.tradeOffs(child, appetite, bite, t);

    // Reproduction cost: the parent line pays part of the child's health up front, and
    // can't have a child it can't afford. Paid even if the child then loses a fight.
    const rc = this._settings.food ? 0 : this._settings.reproductionCost;
    if (rc > 0) {
      const price = Math.max(1, Math.round(rc * health * priceShare));
      if (this.healthOf(node, p) - price < 1) return;
      this.injure(node, p, price);
    }

    // Fights: an aggressive child growing into a node held by another family.
    const aggression = child[G.aggression];
    let stolen = 0;
    if (this._settings.fights && aggression > 0 && this.deg[t] > 0) {
      const base = t * MAX_DEGREE;
      let defender = -1;
      for (let k = 0; k < this.deg[t]; k++) {
        const s = base + k;
        if (!this.isEdgeHalf(t, s) && this.family[s] !== family) {
          defender = s;
          break;
        }
      }
      if (defender >= 0) {
        const dg = defender * GC;
        let attack = aggression;
        let defence = this.genes[dg + G.aggression] + 0.5;
        let hit = 1;
        const left = Math.max(0, this.healthOf(t, defender));
        if (this._settings.ageWeakens) {
          // Old lines (little health left) defend worse.
          defence *= Math.max(0.05, Math.min(1, left / Math.max(1, this.startHealth[defender])));
        }
        if (this._settings.bodyGenes) {
          attack *= 1 - 0.5 * child[G.curve]; // bent lines strike weakly
          defence *= this.genes[dg + G.thickness]; // thick lines are armoured
          hit = 1 - 0.5 * this.genes[dg + G.curve]; // and bent ones are hard to hit
        }
        if (this.rng.nextDouble() >= hit * (attack / (attack + defence))) {
          // Lost: no child, and the parent line is hurt.
          this.injure(node, p, Math.round(0.6 * this._settings.fightCost * this.startHealth[p]));
          return;
        }
        // Won: the defending line is removed. The child only keeps growing if that left the node empty.
        this.disconnect(t, this.to[defender]);
        if (this._settings.ageWeakens) stolen = Math.round(left / 2);
        // Winning costs the child some of its parent's health worth.
        stolen -= Math.round(0.3 * this._settings.fightCost * this.startHealth[p]);
      }
    }

    const maturity = child[G.maturity];
    const gti: Gti = {
      startHealth: Math.max(1, health + stolen),
      color: genomeColor(child),
      mutationPercentage: Math.round(child[G.mutability] * MUTATION_DIVISOR),
      reproductionClock: Math.round(maturity),
      edge: false,
      family,
      depthColorIndex: 0,
      gsrc: child,
      goff: 0,
      ...this.ageingFor(maturity),
    };
    const curve = child[G.curve];
    this.biconnect(node, t, gti, curve > 0.05 ? 1 : 0, curve * 1.1);
  }

  /** Share (0..1) of the nodes around `t` (per seekRange) held by a family other than `family`. */
  private enemyShare(t: number, family: number): number {
    const range = this._settings.seekRange;
    if (range === 'node') return this.holdsOtherFamily(t, family) ? 1 : 0;
    const rad = range === 'near' ? 1 : 2;
    const i = Math.trunc(t / this.cols);
    const j = t - i * this.cols;
    let enemy = 0;
    let n = 0;
    for (let r = Math.max(0, i - rad); r <= Math.min(this.rows - 1, i + rad); r++) {
      for (let c = Math.max(0, j - rad); c <= Math.min(this.cols - 1, j + rad); c++) {
        n++;
        if (this.holdsOtherFamily(r * this.cols + c, family)) enemy++;
      }
    }
    return n ? enemy / n : 0;
  }

  /** True if a non-edge line of `family` touches `node`. */
  private holdsFamily(node: number, family: number): boolean {
    const base = node * MAX_DEGREE;
    for (let k = 0; k < this.deg[node]; k++) {
      const s = base + k;
      if (this.family[s] === family && !this.isEdgeHalf(node, s)) return true;
    }
    return false;
  }

  /** True if a non-edge line of a family other than `family` touches `node`. */
  private holdsOtherFamily(node: number, family: number): boolean {
    const base = node * MAX_DEGREE;
    for (let k = 0; k < this.deg[node]; k++) {
      const s = base + k;
      if (this.family[s] !== family && !this.isEdgeHalf(node, s)) return true;
    }
    return false;
  }

  /** Share (0..1) of a node's neighbours that have lines. */
  private crowding(node: number): number {
    const i = Math.trunc(node / this.cols);
    const j = node - i * this.cols;
    let taken = 0;
    let n = 0;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        const r = i + di;
        const c = j + dj;
        if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) continue;
        n++;
        if (this.deg[r * this.cols + c] > 0) taken++;
      }
    }
    return n ? taken / n : 0;
  }

  /** The terrain map, made (from one draw of the sim's random numbers) the first time it's needed. */
  private terrain(): Float32Array {
    if (!this.terrainMap) {
      if (this.terrainSeed === null) this.terrainSeed = this.rng.nextInt();
      this.terrainMap = makeTerrain(this.rows, this.cols, this.terrainSeed);
    }
    return this.terrainMap;
  }

  /** Evolution food per node, filled to each node's cap the first time it's needed. */
  private foodStore(): Float32Array {
    if (!this.pantry) {
      const terr = this.terrain();
      this.pantry = new Float32Array(terr.length);
      for (let i = 0; i < terr.length; i++) this.pantry[i] = this.foodCap(terr[i]);
    }
    return this.pantry;
  }

  private foodCap(r: number): number {
    return this._settings.foodAbundance * (FOOD_CAP[0] + (FOOD_CAP[1] - FOOD_CAP[0]) * r);
  }

  /**
   * Evolution food economy, once per step: nodes regrow toward their cap, then every line
   * eats its upkeep (half from each end, the rest from whichever end has food) plus, with
   * appetite, extra food it banks as health up to its start health. Upkeep it can't find
   * costs STARVE_DAMAGE health per food. Lines are visited in alternating order each step
   * so no corner of the grid always eats first.
   */
  private feed(): void {
    const food = this.foodStore();
    const terr = this.terrain();
    const ab = this._settings.foodAbundance;
    const n = food.length;
    for (let i = 0; i < n; i++) {
      const cap = this.foodCap(terr[i]);
      if (food[i] < cap) food[i] = Math.min(cap, food[i] + ab * (FOOD_REGROW[0] + (FOOD_REGROW[1] - FOOD_REGROW[0]) * terr[i]));
    }
    const upkeep = this._settings.upkeep;
    const body = this._settings.bodyGenes;
    const { deg, flags, to, genes } = this;
    const forward = (this._stepCount & 1) === 0;
    for (let ii = 0; ii < n; ii++) {
      const node = forward ? ii : n - 1 - ii;
      for (let k = deg[node] - 1; k >= 0; k--) {
        const s = node * MAX_DEGREE + k;
        if (!(flags[s] & FLAG_PRIMARY) || flags[s] & FLAG_EDGE) continue;
        const other = to[s];
        const g = s * GC;
        const appetite = genes[g + G.appetite];
        const need = upkeep * (body ? genes[g + G.thickness] : 1) * (0.5 + appetite);
        const want = need + APPETITE_INTAKE * appetite;
        if (want <= 0) continue;
        // Half from each end, then top up from whichever end still has food.
        let a = Math.min(food[node], want / 2);
        let b = Math.min(food[other], want / 2);
        const short = want - a - b;
        if (short > 0) {
          const ea = Math.min(food[node] - a, short);
          a += ea;
          b += Math.min(food[other] - b, short - ea);
        }
        food[node] -= a;
        food[other] -= b;
        const eaten = a + b;
        if (eaten < need) {
          this.injure(node, s, Math.max(1, (need - eaten) * STARVE_DAMAGE * this.startHealth[s]));
        } else if (eaten > need) {
          const h = this.healthOf(node, s);
          const gain = Math.min((eaten - need) * FOOD_HEALTH * this.startHealth[s], this.startHealth[s] - h);
          if (gain >= 1) this.injure(node, s, -gain);
        }
      }
    }
  }

  /** A line dies of age, hunger or wounds: with the food economy it leaves some food on its nodes. */
  private disconnectDying(a: number, b: number, s: number): void {
    if (this.pantry && this._settings.food && this._settings.mode === 'evolution') {
      const back = (RECYCLE_SHARE * Math.min(this.startHealth[s], 300)) / 3 / 2;
      this.pantry[a] += back;
      this.pantry[b] += back;
    }
    this.disconnect(a, b);
  }

  /** Lines (not edges) meeting at a node. */
  linesAt(row: number, col: number): number {
    const node = this.index(row, col);
    let n = 0;
    for (let k = 0; k < this.deg[node]; k++) if (!(this.flags[node * MAX_DEGREE + k] & FLAG_EDGE)) n++;
    return n;
  }

  /** Evolution food at a node, or null while the food economy hasn't run. */
  evoFoodAt(row: number, col: number): number | null {
    return this.pantry ? this.pantry[this.index(row, col)] : null;
  }

  /** Largest food cap any node can have at the current abundance (for scaling a food lens). */
  get evoFoodTop(): number {
    return FOOD_CAP[1] * this._settings.foodAbundance;
  }

  /** Terrain richness (0 barren .. 1 rich) at a node, or null before Evolution made the map. */
  terrainAt(row: number, col: number): number | null {
    if (this.terrainSeed === null) return null;
    return this.terrain()[this.index(row, col)];
  }

  /** Take `damage` health from the line whose half `s` is at `node` (both halves). */
  private injure(node: number, s: number, damage: number): void {
    if (damage === 0 || this.isEdgeHalf(node, s)) return;
    const other = this.to[s];
    const k = this.findHalf(other, node);
    const h = this.healthOf(node, s) - damage;
    this.setHealth(node, s, h);
    if (k >= 0) this.setHealth(other, other * MAX_DEGREE + k, h);
  }

  /**
   * How genes turn into a child's start health. Every advantage has a cost, so no gene
   * simply runs to its maximum:
   * - the parent pays for each child (reproduction cost, cheaper per child in big litters);
   * - past maturity a line ages, faster and faster (see ageingFor);
   * - aggression and appetite cost health; food eaten adds health;
   * - with body genes, thick (armoured) lines live shorter (health / sqrt(thickness));
   * - with terrain, a genome that misfits its ground (see terrainPreference) starts weaker;
   * - with crowding costs, bushy lines lose health where neighbours are taken, and very
   *   mutable lines have weaker children.
   */
  private tradeOffs(child: Float32Array, appetite: number, bite: number, at: number): number {
    const armour = this._settings.bodyGenes ? 1 / Math.sqrt(child[G.thickness]) : 1;
    let niche = 1;
    const ts = this._settings.terrainStrength;
    if (ts > 0) niche *= terrainFit(child, 0, this.terrain()[at], ts, this._settings.food);
    if (this._settings.crowdingCosts) {
      niche *= 1 - 0.6 * (child[G.branch] / 4) * this.crowding(at);
      niche *= 1 - 0.4 * child[G.mutability];
    }
    const health = child[G.lifespan] * armour * niche * (1 - 0.6 * child[G.aggression]) * (1 - 0.5 * appetite) + bite * 3;
    return Math.max(1, Math.round(health));
  }

  /**
   * Ageing for a new Evolution line maturing at `maturity`. Past maturity it loses
   * ageing x (1 + senescence x age / SENESCENCE_SPAN) health per step, where age counts from
   * birth, so the drain speeds up the longer a line lives and late maturers start ageing
   * already fast. Integrated, the loss over t steps past maturity is ageK t + ageC t^2.
   * (Scaling the speed-up by maturity instead just made lines delay maturity; measured Dec 11.)
   */
  private ageingFor(maturity: number): Pick<Gti, 'matureAge' | 'ageK' | 'ageC'> {
    const a = this._settings.ageing;
    const sn = this._settings.senescence / SENESCENCE_SPAN;
    if (a <= 1 && sn <= 0) return {};
    return { matureAge: maturity, ageK: a * (1 + sn * maturity), ageC: (a * sn) / 2 };
  }

  /** The founder genome of a family, recording one (from `genes` at `off`) the first time a family is seen. */
  private founderOf(family: number, genes: Float32Array, off: number): ArrayLike<number> {
    let f = this.families.get(family);
    if (!f) {
      f = { id: family, parent: -1, born: this._stepCount, founder: Array.from(genes.subarray(off, off + GC)), ...familyShade(family) };
      this.families.set(family, f);
    }
    return f.founder;
  }

  /** Colour of a family: drifts from its parent family's, so lineages share nearby colours. */
  familyColor(family: number): number {
    const f = this.families.get(family);
    return shadeColor(f && f.hue !== undefined && f.light !== undefined ? { hue: f.hue, light: f.light } : familyShade(family));
  }

  /** Evolution family tree: every family seen in Evolution mode, oldest first. */
  familyTree(): FamilyRecord[] {
    return [...this.families.values()].sort((a, b) => a.id - b.id).map((f) => ({ ...f, founder: [...f.founder] }));
  }

  /** Genome given to seeds and to lines placed without one. */
  defaultGenome(): Float32Array {
    const key = `${this.rows},${this.cols},${this._settings.mutationRate}`;
    if (!this.defaultGenes || key !== this.defaultGenesKey) {
      this.defaultGenes = defaultGenome(this.rows, this.cols, this._settings.mutationRate / MUTATION_DIVISOR);
      this.defaultGenesKey = key;
    }
    return this.defaultGenes;
  }

  /** Java Graph.normalRules: grow two children away from the parent line. */
  private normalRules(start: number, gti: Gti): void {
    const i = Math.trunc(start / this.cols);
    const j = start - i * this.cols;
    const parentTo = this.to[start * MAX_DEGREE];
    const ti = Math.trunc(parentTo / this.cols);
    const tj = parentTo - ti * this.cols;
    const x = j - tj;
    const y = i - ti;
    let targets: [number, number][];
    if (x !== 0 && y !== 0) targets = [[i, j + x], [i + y, j]];
    else if (x === 0 && y !== 0) targets = [[i + y, j + 1], [i + y, j - 1]];
    else if (x !== 0) targets = [[i + 1, j + x], [i - 1, j + x]];
    else return;
    // Divergence: Java would throw on an out-of-range target. Growing nodes are never
    // on the border (border nodes always have 2+ lines), so this never triggers.
    const nodes = targets.map(([r, c]) =>
      r >= 0 && r < this.rows && c >= 0 && c < this.cols ? this.index(r, c) : -1,
    );
    this.connectMulti(start, nodes, gti);
  }

  /**
   * Java Graph.decayConnections: every non-edge line loses 1 health and lines at 0 or
   * below are removed. Both halves of a line always share their health (set together,
   * decremented together), so instead of walking every line this advances the tick and
   * removes the lines scheduled to die on it. The order lines are removed in doesn't
   * change the result: removing a half keeps the other halves of its node in order.
   * The order of diff.removed differs from Java's (it was row-major), which nothing relies on.
   */
  private decayConnections(): void {
    const tick = ++this.decayTick;
    const due = this.deaths.get(tick);
    if (!due) return;
    this.deaths.delete(tick);
    const { lineId } = this;
    for (let i = 0; i < due.length; i += 3) {
      const a: number = due[i];
      const b: number = due[i + 1];
      const k: number = this.findHalf(a, b);
      if (k < 0) continue;
      const s = a * MAX_DEGREE + k;
      // Skip entries made stale by a line that was healed (it now dies later).
      if (lineId[s] === due[i + 2] && Math.ceil(this.health[s]) <= tick) this.disconnectDying(a, b, s);
    }
  }

  /** Current health of half `s` (at `node`). */
  private healthOf(node: number, s: number): number {
    if (this.isEdgeHalf(node, s)) return this.health[s];
    const d = this.health[s];
    const tick = this.decayTick;
    const tm = this.matureTick[s];
    if (tm === Infinity || d <= tm) return d - tick;
    // Evolution ageing: past maturity health drains faster and faster (see ageLoss).
    const k = this.ageK[s];
    const c = this.ageC[s];
    const full = k * (d - tm) + c * (d - tm) * (d - tm);
    if (tick <= tm) return tm - tick + full;
    const t = tick - tm;
    return full - (k * t + c * t * t);
  }

  /** Store half `s`'s health and, for the primary half of a decaying line, schedule its death. */
  private setHealth(node: number, s: number, health: number): void {
    if (this.isEdgeHalf(node, s)) {
      this.health[s] = health;
      return;
    }
    const tick = this.decayTick;
    // Stored as the tick the line dies on. Lines that age (Evolution) drain faster past maturity.
    const tm = this.matureTick[s];
    let d = health + tick;
    if (tm !== Infinity && d > tm) {
      // Health still to lose past maturity, then the age at which it is gone.
      const k = this.ageK[s];
      const c = this.ageC[s];
      const t0 = Math.max(0, tick - tm);
      const left = health - Math.max(0, tm - tick) + k * t0 + c * t0 * t0;
      const t = c > 0 ? (-k + Math.sqrt(k * k + 4 * c * left)) / (2 * c) : left / k;
      d = tm + t;
    }
    this.storeDeath(node, s, d);
  }

  /** Store the decay tick half `s` dies on and, for a primary half, schedule its death. */
  private storeDeath(node: number, s: number, d: number): void {
    const tick = this.decayTick;
    this.health[s] = d;
    if (this.flags[s] & FLAG_PRIMARY) {
      // Health 0 or less dies on the next pass, like Java's decrement-then-check.
      const at = Math.max(Math.ceil(d), tick + 1);
      let list = this.deaths.get(at);
      if (!list) this.deaths.set(at, (list = []));
      list.push(node, this.to[s], this.lineId[s]);
    }
  }

  /** Java Graph.eat / GraphNode.consume. */
  private eat(): void {
    const { deg, flags, to, food, regenRate, border } = this;
    const n = deg.length;
    for (let node = 0; node < n; node++) {
      const d = deg[node];
      if (d === 0) continue;
      const base = node * MAX_DEGREE;
      const nb = border[node];
      let f = food[node];
      const regen = regenRate[node];
      for (let k = 0; k < d; k++) {
        const s = base + k;
        if ((flags[s] & FLAG_EDGE) === 0 && !(nb && border[to[s]])) f--;
        if (f < 0) f = 0;
        if (f >= 1) f = (f + regen) | 0;
      }
      food[node] = f;
    }
  }

  // ---------------------------------------------------------------- lines

  private generateGti(p: number): Gti {
    const out: Gti = {
      startHealth: this.startHealth[p],
      color: this.color[p],
      mutationPercentage: this.mutatePct[p],
      reproductionClock: this.startReproClock[p],
      edge: false,
      family: this.family[p],
      depthColorIndex: 0,
      gsrc: this.genes,
      goff: p * GC,
    };
    out.depthColorIndex = this.bumpDepthIndex(p);
    return out;
  }

  private generateMutatedGti(p: number): Gti {
    const startHealth = this.mutatedHealth(p);
    const color = this.mutatedColor(p);
    return {
      startHealth,
      color,
      mutationPercentage: this.mutatePct[p],
      reproductionClock: this.startReproClock[p],
      edge: false,
      family: this.family[p],
      depthColorIndex: this.bumpDepthIndex(p),
      gsrc: this.genes,
      goff: p * GC,
    };
  }

  /** Java: (++depthColorIndex / (255 / INTERVAL) < 6) ? depthColorIndex : 0. The parent's own index keeps counting. */
  private bumpDepthIndex(p: number): number {
    const d = ++this.depthIdx[p];
    return Math.trunc(d / Math.trunc(255 / this._settings.depthColorInterval)) < 6 ? d : 0;
  }

  private mutatedHealth(p: number): number {
    const sh = this.startHealth[p];
    if (!this._settings.mutateHealth || sh <= 1) return sh;
    let variance = Math.trunc(sh * 0.1);
    if (variance <= 1) variance = 1;
    const influence = this.flip(this.rng.nextInt(variance + 1));
    let h = this.rng.nextBoolean() ? (sh + influence) | 0 : sh;
    if (h < 0) h = 0;
    return h;
  }

  private mutatedColor(p: number): number {
    const c = this.color[p];
    if (!this._settings.mutateColor) return c;
    const ri = this.flip(this.rng.nextInt(51));
    const gi = this.flip(this.rng.nextInt(51));
    const bi = this.flip(this.rng.nextInt(51));
    const r = clamp255(this.rng.nextBoolean() ? ((c >> 16) & 255) + ri : (c >> 16) & 255);
    const g = clamp255(this.rng.nextBoolean() ? ((c >> 8) & 255) + gi : (c >> 8) & 255);
    const b = clamp255(this.rng.nextBoolean() ? (c & 255) + bi : c & 255);
    return (r << 16) | (g << 8) | b;
  }

  private flip(v: number): number {
    return this.rng.nextBoolean() ? -v : v;
  }

  /** Java GraphTuple.getDepthColor: walks the hue wheel by depthColorIndex; black past the last segment. */
  private depthColor(p: number): number {
    const interval = this._settings.depthColorInterval;
    const maxSegments = Math.trunc(255 / interval);
    const d = this.depthIdx[p];
    const seg = Math.trunc(d / maxSegments);
    const v = (d % maxSegments) * interval;
    let r = 0;
    let g = 0;
    let b = 0;
    switch (seg) {
      case 0: r = 255; g = v; break;
      case 1: r = 255 - v; g = 255; break;
      case 2: g = 255; b = v; break;
      case 3: g = 255 - v; b = 255; break;
      case 4: r = v; b = 255; break;
      case 5: r = 255; b = 255 - v; break;
    }
    return (r << 16) | (g << 8) | b;
  }

  private curve(): [number, number] {
    // Java GraphTuple.generateCurveDirection / generateCurveSeverity (Math.random() + .1)
    const dir = this.rng.nextBoolean() ? 1 : 0;
    const sev = this.rng.nextDouble() + 0.1;
    return [dir, sev];
  }

  /** Java Graph.connector(GraphNode, GraphNode[], gti): one curve draw shared by all targets. */
  private connectMulti(start: number, targets: number[], gti: Gti): void {
    const [dir, sev] = this.curve();
    for (const t of targets) {
      if (t >= 0 && t !== start && this.isAdjacent(start, t)) this.biconnect(start, t, gti, dir, sev);
    }
  }

  /** Java Graph.connector(GraphNode, GraphNode, gti): curve drawn only when the nodes are adjacent. */
  private connectSingle(start: number, target: number, gti: Gti): boolean {
    if (target !== start && this.isAdjacent(start, target)) {
      const [dir, sev] = this.curve();
      return this.biconnect(start, target, gti, dir, sev);
    }
    return false;
  }

  private biconnect(a: number, b: number, gti: Gti, dir: number, sev: number): boolean {
    const id = this.nextLineId;
    if (!this.connectHalf(a, b, gti, dir, sev, false, id)) return false;
    const ok = this.connectHalf(b, a, gti, dir, sev, true, id);
    this.nextLineId++;
    if (ok && this.diff) {
      this.diff.added.push(this.view(a, a * MAX_DEGREE + this.deg[a] - 1));
    }
    return ok;
  }

  private connectHalf(from: number, to: number, gti: Gti, dir: number, sev: number, redundant: boolean, id: number): boolean {
    if (this.findHalf(from, to) >= 0) return false;
    const d = this.deg[from];
    if (d >= MAX_DEGREE) throw new Error('node degree exceeded 8');
    const s = from * MAX_DEGREE + d;
    this.to[s] = to;
    this.startHealth[s] = gti.startHealth;
    this.reproClock[s] = gti.reproductionClock;
    this.startReproClock[s] = gti.reproductionClock;
    this.mutatePct[s] = gti.mutationPercentage;
    this.family[s] = gti.family;
    this.depthIdx[s] = gti.depthColorIndex;
    this.color[s] = gti.color;
    let f = gti.edge ? FLAG_EDGE : 0;
    if (!redundant) f |= FLAG_PRIMARY;
    if (this._settings.curves) {
      // Java: curve data and the redundant flag are only stored when curves are enabled.
      this.curveDir[s] = dir;
      this.curveSev[s] = sev;
      if (redundant) f |= FLAG_REDUNDANT;
    } else {
      this.curveDir[s] = 0;
      this.curveSev[s] = 0;
    }
    this.flags[s] = f;
    this.lineId[s] = id;
    const src = gti.gsrc ?? this.defaultGenome();
    const off = gti.gsrc ? gti.goff : 0;
    const genes = this.genes;
    const dst = s * GC;
    for (let i = 0; i < GC; i++) genes[dst + i] = src[off + i];
    this.born[s] = this._stepCount;
    this.matureTick[s] = gti.matureAge === undefined ? Infinity : this.decayTick + gti.matureAge;
    this.ageK[s] = gti.ageK ?? 1;
    this.ageC[s] = gti.ageC ?? 0;
    this.setHealth(from, s, gti.startHealth);
    this.setDeg(from, d + 1);
    return true;
  }

  private disconnect(a: number, b: number): void {
    const ka = this.findHalf(a, b);
    const kb = this.findHalf(b, a);
    if (ka < 0 || kb < 0) return;
    if (this.diff) {
      const sa = a * MAX_DEGREE + ka;
      const primary = this.flags[sa] & FLAG_PRIMARY ? this.view(a, sa) : this.view(b, b * MAX_DEGREE + kb);
      this.diff.removed.push(primary);
    }
    this.removeHalf(a, ka);
    this.removeHalf(b, kb);
  }

  private removeHalf(node: number, k: number): void {
    const base = node * MAX_DEGREE;
    const d = this.deg[node];
    const from = base + k + 1;
    const end = base + d;
    if (from < end) {
      // At most 7 entries move, so plain loops beat 13 copyWithin calls.
      const { to, health, startHealth, reproClock, startReproClock, mutatePct, family, depthIdx, color, flags, curveDir, curveSev, lineId, born, matureTick } = this;
      for (let i = from; i < end; i++) {
        const j = i - 1;
        to[j] = to[i];
        health[j] = health[i];
        startHealth[j] = startHealth[i];
        reproClock[j] = reproClock[i];
        startReproClock[j] = startReproClock[i];
        mutatePct[j] = mutatePct[i];
        family[j] = family[i];
        depthIdx[j] = depthIdx[i];
        color[j] = color[i];
        flags[j] = flags[i];
        curveDir[j] = curveDir[i];
        curveSev[j] = curveSev[i];
        lineId[j] = lineId[i];
        born[j] = born[i];
        matureTick[j] = matureTick[i];
        this.ageK[j] = this.ageK[i];
        this.ageC[j] = this.ageC[i];
      }
      this.genes.copyWithin((from - 1) * GC, from * GC, end * GC);
    }
    this.setDeg(node, d - 1);
  }

  private setDeg(node: number, d: number): void {
    this.deg[node] = d;
    if (d === 1) this.ones[node >>> 5] |= 1 << (node & 31);
    else this.ones[node >>> 5] &= ~(1 << (node & 31));
  }

  private findHalf(from: number, to: number): number {
    const base = from * MAX_DEGREE;
    const d = this.deg[from];
    for (let k = 0; k < d; k++) if (this.to[base + k] === to) return k;
    return -1;
  }

  private isAdjacent(a: number, b: number): boolean {
    const ai = Math.trunc(a / this.cols);
    const bi = Math.trunc(b / this.cols);
    const di = Math.abs(ai - bi);
    const dj = Math.abs(a - ai * this.cols - (b - bi * this.cols));
    return (di === 1 && dj <= 1) || (di === 0 && dj === 1);
  }

  private isBorder(node: number): boolean {
    return this.border[node] === 1;
  }

  /** Java GraphTuple.isEdge: flagged as edge, or both ends on the border. */
  private isEdgeHalf(from: number, s: number): boolean {
    return (this.flags[s] & FLAG_EDGE) !== 0 || (this.isBorder(from) && this.isBorder(this.to[s]));
  }

  /** Java Graph.findAdjacentNodes, in its exact order (used by growth mode ties). */
  private findAdjacentNodes(node: number): number[] {
    const out: number[] = [];
    const i = Math.trunc(node / this.cols);
    const j = node - i * this.cols;
    const idx = (r: number, c: number) => r * this.cols + c;
    if (i > 0) {
      out.push(idx(i - 1, j));
      if (j > 0) out.push(idx(i - 1, j - 1));
      if (j < this.cols - 1) out.push(idx(i - 1, j + 1));
    }
    if (i < this.rows - 1) {
      out.push(idx(i + 1, j));
      if (j > 0) out.push(idx(i + 1, j - 1));
      if (j < this.cols - 1) out.push(idx(i + 1, j + 1));
    }
    if (j > 0) out.push(idx(i, j - 1));
    if (j < this.cols - 1) out.push(idx(i, j + 1));
    return out;
  }

  private view(node: number, s: number): LineView {
    const to = this.to[s];
    const fr = Math.trunc(node / this.cols);
    const tr = Math.trunc(to / this.cols);
    const out: LineView = {
      id: this.lineId[s],
      fromRow: fr,
      fromCol: node - fr * this.cols,
      toRow: tr,
      toCol: to - tr * this.cols,
      color: this.color[s],
      family: this.family[s],
      health: this.healthOf(node, s),
      startHealth: this.startHealth[s],
      edge: this.isEdgeHalf(node, s),
      curveDirection: this.curveDir[s],
      curveSeverity: this.curveSev[s],
    };
    if (this._settings.mode === 'evolution' && !this.isEdgeHalf(node, s)) {
      const genes = new Array<number>(GC);
      for (let i = 0; i < GC; i++) genes[i] = this.genes[s * GC + i];
      out.genes = genes;
      out.thickness = genes[G.thickness];
    }
    return out;
  }

  // ---------------------------------------------------------------- grid setup

  private initializeGrid(): void {
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      if (this._settings.consume) {
        this.food[node] = this.rng.nextInt(10);
        this.regenRate[node] = this.rng.nextInt(3);
      } else {
        this.food[node] = 50;
        this.regenRate[node] = 0;
      }
    }
    this.outlineGrid();
  }

  /**
   * Java Graph.outlineGrid. Divergence: Java mixes up rows and columns here, so it only
   * works on square grids. This version outlines any rectangle and is identical to Java
   * (same order, same random draws) when rows === cols.
   */
  private outlineGrid(): void {
    const gti: Gti = { startHealth: 50, color: BLACK, mutationPercentage: 0, reproductionClock: 1, edge: false, family: 0, depthColorIndex: 0, gsrc: null, goff: 0 };
    const last = this.rows - 1;
    const right = this.cols - 1;
    for (let c = 0; c < this.cols - 1; c++) {
      this.connectSingle(this.index(0, c), this.index(0, c + 1), gti);
      this.connectSingle(this.index(last, c), this.index(last, c + 1), gti);
    }
    for (let r = 0; r < this.rows - 1; r++) {
      this.connectSingle(this.index(r, 0), this.index(r + 1, 0), gti);
      this.connectSingle(this.index(r, right), this.index(r + 1, right), gti);
    }
  }

  /** Java Graph.reset: removes every line, re-outlines, zeroes counters. Node food is kept, as in Java. */
  reset(): void {
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      while (this.deg[node] > 0) this.disconnect(node, this.to[node * MAX_DEGREE]);
    }
    this.deaths.clear();
    this._nodesWhite = false;
    this.outlineGrid();
    this._stepCount = 0;
    this.familyCount = 0;
    this.families.clear();
    this.seeded = false;
  }

  /** Java Graph.refreshSeed: reset, white out nodes, place seed lines. */
  refreshSeed(): void {
    this.reset();
    this._nodesWhite = true;
    this.generateSeeds();
  }

  /** Java Graph.generateSeeds: picks 1, 2, 4 or 8 symmetric seed lines. */
  generateSeeds(): void {
    const allowed = new Set<SeedCount>(this._settings.seedCounts);
    const s1 = allowed.has(1);
    const s2 = allowed.has(2);
    const s4 = allowed.has(4);
    const s8 = allowed.has(8);
    if (s1 && !s2 && !s4 && !s8 && this.seeded) return;
    const even = this.rows % 2 === 0 && this.cols % 2 === 0;
    const ok = (n: number) =>
      (n === 1 && !this.seeded && s1) || (n === 2 && s2) || (n === 4 && s4) || (n === 8 && s8 && !even);
    // Divergence: Java loops forever when no count is allowed (e.g. only 8 on an even grid).
    if (![1, 2, 4, 8].some(ok)) return;
    let seeds = this.rng.nextInt(9);
    while (!ok(seeds)) seeds = this.rng.nextInt(9);
    switch (seeds) {
      case 1:
        if (even) this.evenOneSeed();
        else this.oddOneSeed();
        break;
      case 2:
        if (even) this.evenTwoSeeds();
        else this.oddTwoSeeds();
        break;
      case 4:
        if (even) this.evenFourSeeds();
        else this.oddFourSeeds();
        break;
      case 8:
        this.oddEightSeeds();
        break;
    }
  }

  private stepsRows(): number {
    return this.rng.nextInt(Math.trunc(this.rows / 2)) + 1;
  }
  private stepsCols(): number {
    return this.rng.nextInt(Math.trunc(this.cols / 2)) + 1;
  }
  private stepsMin(): number {
    return this.rng.nextInt(Math.trunc(Math.min(this.rows, this.cols) / 2)) + 1;
  }

  private oddOneSeed(): void {
    const steps = this.stepsRows();
    const mods: [number, number][] = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 1], [-1, -1], [-1, 1]];
    // Java: nextInt(9) has a 9th outcome with no case, which places no seed at all.
    const pick = this.rng.nextInt(9);
    if (pick < 8) this.findSeedNodes([mods[pick]], steps);
  }

  private oddTwoSeeds(): void {
    const steps = this.stepsRows();
    const pairs: [number, number][][] = [
      [[1, 0], [-1, 0]],
      [[0, -1], [0, 1]],
      [[1, -1], [-1, 1]],
      [[1, 1], [-1, -1]],
    ];
    this.findSeedNodes(pairs[this.rng.nextInt(4)], steps);
  }

  private oddFourSeeds(): void {
    let steps = this.stepsRows();
    if (this.rng.nextInt(2) === 0) {
      this.findSeedNodes([[1, 0], [-1, 0]], steps);
      steps = this.stepsCols();
      this.findSeedNodes([[0, -1], [0, 1]], steps);
    } else {
      this.findSeedNodes([[1, -1], [-1, 1]], steps);
      steps = this.stepsMin();
      this.findSeedNodes([[1, 1], [-1, -1]], steps);
    }
  }

  private oddEightSeeds(): void {
    let steps = this.stepsRows();
    this.findSeedNodes([[1, 0], [-1, 0], [0, -1], [0, 1]], steps);
    steps = this.stepsMin();
    this.findSeedNodes([[1, -1], [-1, 1], [1, 1], [-1, -1]], steps);
  }

  private evenOneSeed(): void {
    const steps = this.stepsRows();
    // Java: nextInt(3), so the 4th diagonal (bottom-right) is never chosen.
    const mods: [number, number][] = [[1, -1], [1, 1], [-1, -1]];
    this.findSeedNodes([mods[this.rng.nextInt(3)]], steps);
  }

  private evenTwoSeeds(): void {
    const steps = this.stepsRows();
    // Java: nextInt(1) is always 0, so only the top-left/bottom-right diagonal is used.
    this.rng.nextInt(1);
    this.findSeedNodes([[1, -1], [-1, 1]], steps);
  }

  private evenFourSeeds(): void {
    let steps = this.stepsRows();
    this.findSeedNodes([[1, -1], [-1, 1]], steps);
    steps = this.stepsMin();
    this.findSeedNodes([[1, 1], [-1, -1]], steps);
  }

  private findSeedNodes(mods: [number, number][], steps: number): void {
    const { rows, cols } = this;
    for (const [a, b] of mods) {
      let n1y = Math.trunc(rows / 2);
      let n1x = Math.trunc(cols / 2);
      let n2y = n1y;
      let n2x = n1x;
      if (a === 1) {
        n1y = steps;
        n2y = n1y - 1;
      } else if (a === -1) {
        n2y = rows - steps;
        n1y = rows - steps - 1;
      }
      if (b === 1) {
        n2x = cols - steps;
        n1x = cols - steps - 1;
      } else if (b === -1) {
        n1x = steps;
        n2x = n1x - 1;
      }
      const gti: Gti = { startHealth: rows + cols, color: BLACK, mutationPercentage: this._settings.mutationRate, reproductionClock: 0, edge: false, family: 0, depthColorIndex: 0, gsrc: null, goff: 0 };
      // Not in Java: Evolution seeds are coloured by their genome instead of black.
      if (this._settings.mode === 'evolution') gti.color = genomeColor(this.defaultGenome());
      const [dir, sev] = this.curve();
      this.biconnect(this.index(n1y, n1x), this.index(n2y, n2x), gti, dir, sev);
    }
  }

  // ---------------------------------------------------------------- user/scheduler lines

  /** Java Graph.connector(n1, n2, gti), used by PlaceLineEvent and manual line placement. */
  connect(r1: number, c1: number, r2: number, c2: number, info: LineInfo): boolean {
    this.checkCell(r1, c1);
    this.checkCell(r2, c2);
    return this.connectSingle(this.index(r1, c1), this.index(r2, c2), toGti(info));
  }

  /** Java Graph.createNewFamily: new family id; forced red in depth mode. */
  createNewFamily(r1: number, c1: number, r2: number, c2: number, info: LineInfo): boolean {
    this.checkCell(r1, c1);
    this.checkCell(r2, c2);
    const gti = toGti(info);
    gti.family = ++this.familyCount;
    if (this._settings.mode === 'depth' && !gti.edge) gti.color = RED;
    return this.connectSingle(this.index(r1, c1), this.index(r2, c2), gti);
  }

  /** Java GraphTupleInfo.generateRandomGTI (assigns a new family id). */
  randomLineInfo(): LineInfo {
    let startHealth = this.rng.nextInt();
    if (startHealth < 0) startHealth = -startHealth;
    // Divergence: Java keeps Integer.MIN_VALUE negative here and then throws; we clamp.
    if (startHealth > 0x7fffffff) startHealth = 0x7fffffff;
    const r = floatToByte(this.rng.nextFloat());
    const g = floatToByte(this.rng.nextFloat());
    const b = floatToByte(this.rng.nextFloat());
    const mutationPercentage = this.rng.nextInt(MUTATION_DIVISOR);
    const reproductionClock = this.rng.nextInt(startHealth) + 1;
    return {
      startHealth,
      color: (r << 16) | (g << 8) | b,
      mutationPercentage,
      reproductionClock,
      family: ++this.familyCount,
      edge: false,
    };
  }

  /** Java GenerateRandomLineEvent.takeAction: a random line near a random node. */
  placeRandomLine(): boolean {
    const info = this.randomLineInfo();
    const x1 = this.rng.nextInt(this.cols);
    const y1 = this.rng.nextInt(this.rows);
    const x2 = Math.max(0, this.rng.nextInt(2) + (x1 - 1));
    const y2 = Math.max(0, this.rng.nextInt(2) + (y1 - 1));
    return this.connectSingle(this.index(y1, x1), this.index(y2, x2), toGti(info));
  }

  private checkCell(r: number, c: number): void {
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= this.rows || c >= this.cols) {
      throw new RangeError(`cell (${r}, ${c}) is outside the ${this.rows}x${this.cols} grid`);
    }
  }

  // ---------------------------------------------------------------- snapshots

  snapshot(): SimSnapshot {
    const halves: HalfTuple[] = [];
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      for (let k = 0; k < this.deg[node]; k++) {
        const s = node * MAX_DEGREE + k;
        halves.push([
          node, this.to[s], this.healthOf(node, s), this.startHealth[s], this.reproClock[s], this.startReproClock[s],
          this.mutatePct[s], this.family[s], this.depthIdx[s], this.color[s], this.flags[s], this.curveDir[s],
          this.curveSev[s], this.lineId[s],
        ]);
      }
    }
    return {
      version: 1,
      rows: this.rows,
      cols: this.cols,
      settings: { ...this._settings, seedCounts: [...this._settings.seedCounts] },
      rngState: this.rng.getState(),
      stepCount: this._stepCount,
      familyCount: this.familyCount,
      nextLineId: this.nextLineId,
      seeded: this.seeded,
      nodesWhite: this._nodesWhite,
      noNewGrowth: this._noNewGrowth,
      food: Array.from(this.food),
      regenRate: Array.from(this.regenRate),
      halves,
      genes: this.snapshotGenes(),
      families: [...this.families.values()].map((f) => ({ ...f, founder: [...f.founder] })),
      ...(this.terrainSeed !== null ? { terrainSeed: this.terrainSeed } : {}),
      ...(this.pantry ? { pantry: Array.from(this.pantry) } : {}),
      ...(this._settings.mode === 'evolution' ? this.snapshotAges() : {}),
    };
  }

  private snapshotAges(): Pick<SimSnapshot, 'ages' | 'decayTick' | 'matureAt' | 'dieAt' | 'ageRates'> {
    const ages: number[] = [];
    const matureAt: (number | null)[] = [];
    const dieAt: (number | null)[] = [];
    const ageRates: number[] = [];
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      for (let k = 0; k < this.deg[node]; k++) {
        const s = node * MAX_DEGREE + k;
        ages.push(this._stepCount - this.born[s]);
        const tm = this.matureTick[s];
        matureAt.push(tm === Infinity ? null : tm);
        dieAt.push(this.isEdgeHalf(node, s) ? null : this.health[s]);
        ageRates.push(this.ageK[s], this.ageC[s]);
      }
    }
    return { ages, decayTick: this.decayTick, matureAt, dieAt, ageRates };
  }

  private snapshotGenes(): number[] {
    const out: number[] = [];
    const n = this.rows * this.cols;
    for (let node = 0; node < n; node++) {
      for (let k = 0; k < this.deg[node]; k++) {
        const s = (node * MAX_DEGREE + k) * GC;
        for (let i = 0; i < GC; i++) out.push(this.genes[s + i]);
      }
    }
    return out;
  }

  static fromSnapshot(snap: SimSnapshot): Simulation {
    if (snap.version !== 1) throw new Error(`unsupported snapshot version ${snap.version}`);
    const rng = new JavaRandom();
    rng.setState(snap.rngState);
    const sim = new Simulation(snap.rows, snap.cols, rng, normalizeSettings(snap.settings, DEFAULT_SETTINGS));
    sim._stepCount = snap.stepCount;
    sim.familyCount = snap.familyCount;
    sim.nextLineId = snap.nextLineId;
    sim.seeded = snap.seeded;
    sim._nodesWhite = snap.nodesWhite;
    sim._noNewGrowth = snap.noNewGrowth;
    sim.food.set(snap.food);
    sim.regenRate.set(snap.regenRate);
    const def = sim.defaultGenome();
    const genes = Array.isArray(snap.genes) && snap.genes.length === snap.halves.length * GC ? snap.genes : null;
    for (const f of snap.families ?? []) sim.families.set(f.id, { ...f, founder: [...f.founder] });
    if (typeof snap.terrainSeed === 'number') sim.terrainSeed = snap.terrainSeed;
    if (Array.isArray(snap.pantry) && snap.pantry.length === snap.rows * snap.cols) sim.pantry = Float32Array.from(snap.pantry);
    const ages = Array.isArray(snap.ages) && snap.ages.length === snap.halves.length ? snap.ages : null;
    const rates = Array.isArray(snap.ageRates) && snap.ageRates.length === snap.halves.length * 2 ? snap.ageRates : null;
    const ok = <T,>(a: T[] | undefined, len: number) => (Array.isArray(a) && a.length === len ? a : null);
    const matureAt = ok(snap.matureAt, snap.halves.length);
    const dieAt = ok(snap.dieAt, snap.halves.length);
    if (typeof snap.decayTick === 'number' && matureAt && dieAt) sim.decayTick = snap.decayTick;
    for (let hi = 0; hi < snap.halves.length; hi++) {
      const h = snap.halves[hi];
      const node = h[0];
      const d = sim.deg[node];
      if (d >= MAX_DEGREE) throw new Error('snapshot has a node with more than 8 lines');
      const s = node * MAX_DEGREE + d;
      sim.to[s] = h[1];
      sim.startHealth[s] = h[3];
      sim.reproClock[s] = h[4];
      sim.startReproClock[s] = h[5];
      sim.mutatePct[s] = h[6];
      sim.family[s] = h[7];
      sim.depthIdx[s] = h[8];
      sim.color[s] = h[9];
      sim.flags[s] = h[10];
      sim.curveDir[s] = h[11];
      sim.curveSev[s] = h[12];
      sim.lineId[s] = h[13];
      for (let i = 0; i < GC; i++) sim.genes[s * GC + i] = genes ? genes[hi * GC + i] : def[i];
      sim.born[s] = ages ? sim._stepCount - ages[hi] : sim._stepCount;
      const m = matureAt ? matureAt[hi] : null;
      sim.matureTick[s] = typeof m === 'number' ? m : Infinity;
      sim.ageK[s] = rates ? rates[hi * 2] : sim._settings.ageing;
      sim.ageC[s] = rates ? rates[hi * 2 + 1] : 0;
      const die = dieAt ? dieAt[hi] : null;
      if (typeof die === 'number' && !sim.isEdgeHalf(node, s)) sim.storeDeath(node, s, die);
      else sim.setHealth(node, s, h[2]);
      sim.setDeg(node, d + 1);
    }
    return sim;
  }

  /**
   * Canonical text dump of the full state, in the same format as the Java golden harness
   * (core/golden/java/GoldenRunner.java). Used by the golden tests.
   */
  canonical(): string {
    const out: string[] = [`step=${this._stepCount} nng=${this._noNewGrowth ? 1 : 0} rng=${this.rng.getState()}`];
    const n = this.rows * this.cols;
    out.push('food=' + Array.from(this.food).join(','));
    out.push('regen=' + Array.from(this.regenRate).join(','));
    for (let node = 0; node < n; node++) {
      const d = this.deg[node];
      if (d === 0) continue;
      const i = Math.trunc(node / this.cols);
      const parts = [`${i},${node - i * this.cols}`];
      for (let k = 0; k < d; k++) {
        const s = node * MAX_DEGREE + k;
        const t = this.to[s];
        const ti = Math.trunc(t / this.cols);
        parts.push(
          [
            ti, t - ti * this.cols, this.healthOf(node, s), this.startHealth[s], this.reproClock[s], this.startReproClock[s],
            this.mutatePct[s], this.family[s], this.depthIdx[s], this.color[s].toString(16).padStart(6, '0'),
            this.flags[s] & FLAG_EDGE ? 1 : 0, this.flags[s] & FLAG_REDUNDANT ? 1 : 0, this.curveDir[s],
            Math.round(this.curveSev[s] * 1e9),
          ].join(','),
        );
      }
      out.push(parts.join(' '));
    }
    return out.join('\n');
  }
}

function clamp255(v: number): number {
  return v > 255 ? 255 : v < 0 ? 0 : v;
}

/** java.awt.Color(float, float, float): (int) (f * 255 + 0.5), with the multiply done in float. */
function floatToByte(f: number): number {
  return Math.trunc(Math.fround(f * 255) + 0.5);
}
