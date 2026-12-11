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
  | 'delay'
  | 'branch'
  | 'straight'
  | 'turn'
  | 'mutability'
  | 'appetite'
  | 'aggression'
  | 'curve'
  | 'thickness';

export const GENES: readonly GeneSpec[] = Object.freeze([
  { key: 'lifespan', label: 'Lifespan', min: 2, max: 5000, log: true, description: 'Steps a line lives before decaying (before trade-offs).' },
  { key: 'delay', label: 'Growth delay', min: 0, max: 20, log: false, description: 'Steps a tip waits before branching. Slow growers live longer.' },
  { key: 'branch', label: 'Branching', min: 0, max: 1, log: false, description: 'Chance of each side child. Fewer children are tougher.' },
  { key: 'straight', label: 'Straight ahead', min: 0, max: 1, log: false, description: 'Chance of a third child that carries straight on.' },
  { key: 'turn', label: 'Turn bias', min: -1, max: 1, log: false, description: 'Prefers one side child over the other, so lineages sweep or spiral.' },
  { key: 'mutability', label: 'Mutability', min: 0.0005, max: 1, log: true, description: 'Chance a child mutates. It mutates too.' },
  { key: 'appetite', label: 'Appetite', min: 0, max: 1, log: false, description: 'Food eaten when branching, turned into health. Needs Consume; costs lifespan.' },
  { key: 'aggression', label: 'Aggression', min: 0, max: 1, log: false, description: 'Chance to win a fight when growing into another family. Costs lifespan.' },
  { key: 'curve', label: 'Curvature', min: 0, max: 1, log: false, description: 'Evasion: attacks on it miss more, but its own attacks are weaker. Drawn bent when Curves is on.' },
  { key: 'thickness', label: 'Thickness', min: 0.5, max: 3, log: false, description: 'Armour: defends better in fights, but lives shorter. Drawn as line width.' },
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
  out[G.delay] = 0;
  out[G.branch] = 1;
  out[G.straight] = 0;
  out[G.turn] = 0;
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

/** Correlation between lifespan and growth delay changes when they are linked. */
export const PACE_LINK = 0.8;

/**
 * Mutate `genes[off..off+GENE_COUNT)` in place. With `linkedPace`, lifespan and growth
 * delay change together: one coin flip for the pair, and the delay's step follows the
 * lifespan's with correlation PACE_LINK (live longer, grow slower).
 */
export function mutateGenome(genes: Float32Array, off: number, rng: JavaRandom, size: number, linkedPace = false): void {
  const step = MUTATION_SIGMA * size;
  for (let i = 0; i < GENE_COUNT; i++) {
    if (linkedPace && i === G.delay) continue;
    if (rng.nextDouble() >= GENE_CHANGE_CHANCE) continue;
    const z = gaussian(rng);
    genes[off + i] = denormGene(i, normGene(i, genes[off + i]) + z * step);
    if (linkedPace && i === G.lifespan) {
      const zd = PACE_LINK * z + Math.sqrt(1 - PACE_LINK * PACE_LINK) * gaussian(rng);
      genes[off + G.delay] = denormGene(G.delay, normGene(G.delay, genes[off + G.delay]) + zd * step);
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
 * Behaviour genes, each with its own direction on the colour wheel. A genome's
 * hue is the direction of the sum, so similar genomes get similar hues and a
 * lineage's colour drifts as its genes do.
 */
const HUE_GENES = [G.delay, G.branch, G.straight, G.turn, G.appetite, G.aggression, G.curve, G.thickness];
/** Hue turns this many times faster than the gene vector, so small drifts show. */
const HUE_GAIN = 2;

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
  let hue = ((Math.atan2(y, x) / (2 * Math.PI)) * HUE_GAIN) % 1;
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
}
