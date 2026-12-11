/**
 * Genes for Evolution mode.
 *
 * Every line carries a genome (GENE_COUNT floats). Children copy their parent's
 * genome and, with probability `mutability`, mutate it. Genes are mutated and
 * compared in a normalised 0..1 space (log scale for lifespan and mutability),
 * so one mutation size and one distance measure work for all of them.
 *
 * None of this touches the Java-matched modes: their lines also carry a
 * genome (copied from the parent, never mutated, no random draws) so a run can
 * switch into Evolution mode at any point.
 */
import type { JavaRandom } from './javaRandom.js';

export interface GeneSpec {
  key: GeneKey;
  label: string;
  min: number;
  max: number;
  /** Normalise on a log scale (min must be > 0). */
  log: boolean;
  description: string;
}

export type GeneKey =
  | 'lifespan'
  | 'maturity'
  | 'branch'
  | 'turn'
  | 'seek'
  | 'mutability'
  | 'appetite'
  | 'aggression'
  | 'curve'
  | 'thickness'
  | 'symmetry';

export const GENES: readonly GeneSpec[] = Object.freeze([
  { key: 'lifespan', label: 'Lifespan', min: 2, max: 5000, log: true, description: 'Health a line starts with (before trade-offs). Past maturity it drains faster (ageing).' },
  { key: 'maturity', label: 'Maturity', min: 1, max: 200, log: true, description: 'Age (steps) at which a tip is most likely to branch. Ageing speeds up after it.' },
  { key: 'branch', label: 'Branching', min: 0, max: 4, log: false, description: 'Children per branching (fractions round at random). Each extra child costs the parent less than the last.' },
  { key: 'turn', label: 'Turn angle', min: 0, max: 135, log: false, description: 'Preferred turn in degrees: 0 straight on, 45 the classic pattern, 90 and 135 curl back.' },
  { key: 'seek', label: 'Seek', min: -1, max: 1, log: false, description: 'Below 0: grows away from other families (explorer). Above 0: toward them (raider).' },
  { key: 'mutability', label: 'Mutability', min: 0.0005, max: 1, log: true, description: 'Chance a child mutates. It mutates too. Children of very mutable lines start weaker.' },
  { key: 'appetite', label: 'Appetite', min: 0, max: 1, log: false, description: 'Suits rich ground (terrain). With Consume, also eats node food for health. Costs lifespan.' },
  { key: 'aggression', label: 'Aggression', min: 0, max: 1, log: false, description: 'Chance to win a fight when growing into another family. Costs lifespan.' },
  { key: 'curve', label: 'Curvature', min: 0, max: 1, log: false, description: 'Evasion: attacks on it miss more, but its own attacks are weaker. Drawn bent when Curves is on.' },
  { key: 'thickness', label: 'Thickness', min: 0.5, max: 3, log: false, description: 'Armour: defends better in fights, but lives shorter. Drawn as line width.' },
  { key: 'symmetry', label: 'Symmetry', min: 0, max: 1, log: false, description: 'Chance children come as a mirrored pair (the kaleidoscope look) instead of each following seek on its own.' },
] satisfies GeneSpec[]);

export const GENE_COUNT = GENES.length;
export const G = Object.freeze(Object.fromEntries(GENES.map((g, i) => [g.key, i])) as Record<GeneKey, number>);

/** Spread of one gene mutation in normalised units, at mutation size 1. */
export const MUTATION_SIGMA = 0.06;
/** Chance each gene changes when a child mutates. */
export const GENE_CHANGE_CHANCE = 0.5;

export function normGene(i: number, v: number): number {
  const g = GENES[i];
  const n = g.log ? Math.log(v / g.min) / Math.log(g.max / g.min) : (v - g.min) / (g.max - g.min);
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function denormGene(i: number, n: number): number {
  const g = GENES[i];
  const c = n < 0 ? 0 : n > 1 ? 1 : n;
  return g.log ? g.min * Math.pow(g.max / g.min, c) : g.min + c * (g.max - g.min);
}

export function clampGene(i: number, v: number): number {
  const g = GENES[i];
  return Number.isFinite(v) ? Math.max(g.min, Math.min(g.max, v)) : g.min;
}

/** Genome of seed lines and lines drawn without one: the Java-like behaviour. */
export function defaultGenome(rows: number, cols: number, mutability: number): Float32Array {
  const out = new Float32Array(GENE_COUNT);
  out[G.lifespan] = clampGene(G.lifespan, rows + cols);
  out[G.maturity] = 2;
  out[G.branch] = 2;
  out[G.turn] = 45;
  out[G.seek] = 0;
  out[G.symmetry] = 1;
  out[G.mutability] = clampGene(G.mutability, mutability);
  out[G.appetite] = 0;
  out[G.aggression] = 0;
  out[G.curve] = 0;
  out[G.thickness] = 1;
  return out;
}

/** Box-Muller from nextDouble (two draws), so runs stay reproducible. */
function gaussian(rng: JavaRandom): number {
  const u = 1 - rng.nextDouble();
  const v = rng.nextDouble();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Correlation between lifespan and maturity changes when they are linked. */
export const PACE_LINK = 0.8;

/**
 * Mutate `genes[off..off+GENE_COUNT)` in place. With `linkedPace`, lifespan and maturity
 * change together: one coin flip for the pair, and maturity's step follows the
 * lifespan's with correlation PACE_LINK (live longer, mature later).
 */
export function mutateGenome(genes: Float32Array, off: number, rng: JavaRandom, size: number, linkedPace = false): void {
  const step = MUTATION_SIGMA * size;
  for (let i = 0; i < GENE_COUNT; i++) {
    if (linkedPace && i === G.maturity) continue;
    if (rng.nextDouble() >= GENE_CHANGE_CHANCE) continue;
    const z = gaussian(rng);
    genes[off + i] = denormGene(i, normGene(i, genes[off + i]) + z * step);
    if (linkedPace && i === G.lifespan) {
      const zd = PACE_LINK * z + Math.sqrt(1 - PACE_LINK * PACE_LINK) * gaussian(rng);
      genes[off + G.maturity] = denormGene(G.maturity, normGene(G.maturity, genes[off + G.maturity]) + zd * step);
    }
  }
}

/** Root-mean-square difference of two genomes in normalised units (0 = same, 1 = opposite corners). */
export function genomeDistance(a: ArrayLike<number>, aOff: number, b: ArrayLike<number>, bOff: number): number {
  let sum = 0;
  for (let i = 0; i < GENE_COUNT; i++) {
    const d = normGene(i, a[aOff + i]) - normGene(i, b[bOff + i]);
    sum += d * d;
  }
  return Math.sqrt(sum / GENE_COUNT);
}

/**
 * Behaviour genes, each with its own direction on the colour wheel (k / 8 of a
 * turn, 0 = red). A gene above the middle of its range pulls the hue toward its
 * direction, below the middle toward the opposite side; the hue is the direction
 * of the sum. Similar genomes get similar hues and a lineage's colour drifts as
 * its genes do. Genes opposite each other on the wheel (e.g. maturity and appetite)
 * pull against each other.
 */
const HUE_GENES = [G.maturity, G.branch, G.turn, G.seek, G.appetite, G.aggression, G.curve, G.thickness];

/** Where each behaviour gene points on the colour wheel (hue 0..1), for legends. */
export const HUE_WHEEL: readonly { gene: number; hue: number }[] = HUE_GENES.map((gene, k) => ({ gene, hue: k / HUE_GENES.length }));

/** 0xRRGGBB for a genome: hue from behaviour, saturation from mutability, lightness from lifespan. */
const HUE_COS = HUE_GENES.map((_, k) => Math.cos((2 * Math.PI * k) / HUE_GENES.length));
const HUE_SIN = HUE_GENES.map((_, k) => Math.sin((2 * Math.PI * k) / HUE_GENES.length));

export function genomeColor(genes: ArrayLike<number>, off = 0): number {
  let x = 0;
  let y = 0;
  for (let k = 0; k < HUE_GENES.length; k++) {
    const v = normGene(HUE_GENES[k], genes[off + HUE_GENES[k]]) - 0.5;
    x += v * HUE_COS[k];
    y += v * HUE_SIN[k];
  }
  let hue = (Math.atan2(y, x) / (2 * Math.PI)) % 1;
  if (hue < 0) hue += 1;
  const sat = 0.45 + 0.55 * Math.sqrt(normGene(G.mutability, genes[off + G.mutability]));
  const light = 0.3 + 0.4 * normGene(G.lifespan, genes[off + G.lifespan]);
  return hsl(hue, sat, light);
}

export function hsl(h: number, s: number, l: number): number {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return Math.round(v * 255);
  };
  return (ch(h + 1 / 3) << 16) | (ch(h) << 8) | ch(h - 1 / 3);
}

/** A family's origin, for the family tree. */
export interface FamilyRecord {
  id: number;
  /** Family it split from, or -1 for seeds and drawn lines. */
  parent: number;
  /** Step it was founded on. */
  born: number;
  /** Founder genome; drift is measured from here. */
  founder: number[];
  /** Family colour hue 0..1 and lightness; a split family starts near its parent's (see familyShade). */
  hue?: number;
  light?: number;
}

/** Most a new family's hue moves from its parent's (as a share of the wheel). */
export const FAMILY_HUE_DRIFT = 0.06;
/** Most a new family's lightness moves from its parent's. */
export const FAMILY_LIGHT_DRIFT = 0.05;

/** Repeatable pseudo-random 0..1 from an integer (does not touch the simulation's RNG). */
function hash01(n: number, salt: number): number {
  let x = Math.imul(n ^ Math.imul(salt, 0x9e3779b1), 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * Colour shade of a family. Root families (seeds, drawn lines) are spread around the wheel;
 * a family that split off starts a small random step from its parent, so lineages drift
 * through nearby colours over time and related families look alike.
 */
export function familyShade(id: number, parent?: { hue?: number; light?: number } | null): { hue: number; light: number } {
  if (!parent || parent.hue === undefined || parent.light === undefined) {
    return { hue: (id * 0.618033988749895) % 1, light: id % 2 ? 0.55 : 0.62 };
  }
  const hue = (((parent.hue + (hash01(id, 1) * 2 - 1) * FAMILY_HUE_DRIFT) % 1) + 1) % 1;
  const light = Math.max(0.4, Math.min(0.72, parent.light + (hash01(id, 2) * 2 - 1) * FAMILY_LIGHT_DRIFT));
  return { hue, light };
}

/** RGB colour for a family shade. */
export function shadeColor(shade: { hue: number; light: number }): number {
  return hsl(shade.hue, 0.75, shade.light);
}

/**
 * Terrain (Evolution mode): a smooth richness map in 0..1 (0 barren, 1 rich).
 * Value noise on a lattice about a quarter of the grid apart, from its own seed
 * so it never touches the simulation's random draws.
 */
export function makeTerrain(rows: number, cols: number, seed: number): Float32Array {
  const cell = Math.max(4, Math.round(Math.max(rows, cols) / 4));
  const gw = Math.ceil(cols / cell) + 2;
  const gh = Math.ceil(rows / cell) + 2;
  const lattice = new Float32Array(gw * gh);
  let a = seed | 0;
  for (let k = 0; k < lattice.length; k++) {
    // mulberry32
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    lattice[k] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const smooth = (x: number) => x * x * (3 - 2 * x);
  const out = new Float32Array(rows * cols);
  let lo = Infinity;
  let hi = -Infinity;
  for (let r = 0; r < rows; r++) {
    const fy = r / cell;
    const y0 = Math.floor(fy);
    const ty = smooth(fy - y0);
    for (let c = 0; c < cols; c++) {
      const fx = c / cell;
      const x0 = Math.floor(fx);
      const tx = smooth(fx - x0);
      const v00 = lattice[y0 * gw + x0];
      const v10 = lattice[y0 * gw + x0 + 1];
      const v01 = lattice[(y0 + 1) * gw + x0];
      const v11 = lattice[(y0 + 1) * gw + x0 + 1];
      const v = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
      out[r * cols + c] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  const span = hi - lo || 1;
  for (let k = 0; k < out.length; k++) out[k] = (out[k] - lo) / span;
  return out;
}

/**
 * The genome that fits ground of richness r best, as normalised gene values.
 * Rich ground: hungry, early-maturing, bushy, armoured, shorter-lived. Barren
 * ground: frugal, late-maturing, sparse, thin, long-lived.
 */
export function terrainPreference(r: number): [gene: number, preferred: number][] {
  return [
    [G.appetite, r],
    [G.maturity, 0.1 + 0.35 * (1 - r)],
    [G.branch, 0.2 + 0.4 * r],
    [G.thickness, 0.05 + 0.35 * r],
    [G.lifespan, 0.75 - 0.25 * r],
  ];
}

/** Health multiplier for a genome on ground of richness r: exp(-strength x mean squared misfit). */
export function terrainFit(genes: ArrayLike<number>, off: number, r: number, strength: number, eats = false): number {
  // With the food economy, appetite meets the ground by eating, so it leaves the fit score.
  const prefs = eats ? terrainPreference(r).filter(([g]) => g !== G.appetite) : terrainPreference(r);
  let sum = 0;
  for (const [g, p] of prefs) {
    const d = normGene(g, genes[off + g]) - p;
    sum += d * d;
  }
  return Math.exp((-strength * sum) / prefs.length);
}
