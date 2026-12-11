/**
 * Evolution mode helpers for the viewer: colour lenses and population
 * statistics (gene averages over time, family tree). Display only.
 */
import { G, GENES, GENE_COUNT, denormGene, genomeColor, hsl, normGene, type FamilyRecord, type LineView } from './sim';

export type LensKey = 'genome' | 'rgb' | 'family' | 'terrain' | 'food' | (typeof GENES)[number]['key'];

export interface Lens {
  key: LensKey;
  label: string;
  /** Colour for a line, or undefined to keep its own. Null lens = the line's own colour. */
  color: ((l: LineView) => number | undefined) | null;
  /** Gene index for gradient lenses. */
  gene?: number;
}

/** Perceptual-ish gradient (dark violet -> teal -> yellow) for one gene. */
const STOPS = [0x440154, 0x3b528b, 0x21918c, 0x5ec962, 0xfde725];

export function gradient(t: number): number {
  const x = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = STOPS[i];
  const b = STOPS[i + 1];
  const ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - f) + ((b >> sh) & 255) * f);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** A distinct colour per family id (golden-angle hues). */
let familySource: ((family: number) => number) | null = null;

/** Where family colours come from (the current sim, whose families drift from their parent's colour). */
export function setFamilySource(fn: ((family: number) => number) | null): void {
  familySource = fn;
}

export function familyColor(family: number): number {
  if (familySource) return familySource(family);
  const h = (family * 0.618033988749895) % 1;
  return hsl(h, 0.75, family % 2 ? 0.55 : 0.62);
}

export const LENSES: Lens[] = [
  { key: 'genome', label: 'Genome (combined)', color: null },
  {
    key: 'rgb',
    label: 'Three genes as red, green, blue',
    color: (l) => {
      if (!l.genes) return undefined;
      const ch = (k: number) => {
        const g = rgb.genes[k];
        const r = rgb.ranges[k];
        const t = (normGene(g, l.genes![g]) - r.lo) / (r.hi - r.lo);
        return Math.round(40 + 215 * Math.max(0, Math.min(1, t)));
      };
      return (ch(0) << 16) | (ch(1) << 8) | ch(2);
    },
  },
  { key: 'family', label: 'Family (lineages drift in colour)', color: (l) => familyColor(l.family) },
  { key: 'terrain', label: 'Terrain (barren → rich)', color: (l) => {
    const r = terrainSource?.(l.fromRow, l.fromCol);
    return r == null ? undefined : terrainColor(r);
  } },
  { key: 'food', label: 'Food (empty → full, live)', color: (l) => {
    const a = foodSource?.(l.fromRow, l.fromCol);
    const b = foodSource?.(l.toRow, l.toCol);
    return a == null || b == null ? undefined : foodColor((a + b) / 2 / foodTop());
  } },
  ...GENES.map((g, i) => ({
    key: g.key,
    label: g.label,
    gene: i,
    color: (l: LineView) => (l.genes ? gradient((normGene(i, l.genes[i]) - range.lo) / (range.hi - range.lo)) : undefined),
  })),
];

let terrainSource: ((row: number, col: number) => number | null) | null = null;
let foodSource: ((row: number, col: number) => number | null) | null = null;
let foodTop = () => 20;

/** Where the food lens reads node food (the current sim's food economy) and the largest cap. */
export function setFoodSource(fn: ((row: number, col: number) => number | null) | null, top: () => number): void {
  foodSource = fn;
  foodTop = top;
}

/** Empty (deep blue) through teal to packed (near white). */
export function densityColor(t: number): number {
  const a = [0x10, 0x1c, 0x48];
  const m = [0x1f, 0x9e, 0xb0];
  const b = [0xf2, 0xf6, 0xff];
  const f0 = Math.max(0, Math.min(1, t));
  const [p, q, f] = f0 < 0.5 ? [a, m, f0 * 2] : [m, b, (f0 - 0.5) * 2];
  const ch = (k: number) => Math.round(p[k] * (1 - f) + q[k] * f);
  return (ch(0) << 16) | (ch(1) << 8) | ch(2);
}

/** Empty (dim red) to full (bright yellow). */
export function foodColor(t: number): number {
  const a = [0x5a, 0x1e, 0x24];
  const m = [0xd0, 0x6a, 0x2c];
  const b = [0xf6, 0xe0, 0x5e];
  const f0 = Math.max(0, Math.min(1, t));
  const [p, q, f] = f0 < 0.5 ? [a, m, f0 * 2] : [m, b, (f0 - 0.5) * 2];
  const ch = (k: number) => Math.round(p[k] * (1 - f) + q[k] * f);
  return (ch(0) << 16) | (ch(1) << 8) | ch(2);
}

/** Where the terrain lens reads ground richness (the current sim). */
export function setTerrainSource(fn: ((row: number, col: number) => number | null) | null): void {
  terrainSource = fn;
}

/** Barren (dusty brown) to rich (deep green). */
export function terrainColor(r: number): number {
  const a = [0x8a, 0x5a, 0x2b];
  const m = [0xc9, 0xb8, 0x6a];
  const b = [0x1f, 0x9e, 0x4a];
  const t = Math.max(0, Math.min(1, r));
  const [p, q, f] = t < 0.5 ? [a, m, t * 2] : [m, b, (t - 0.5) * 2];
  const ch = (k: number) => Math.round(p[k] * (1 - f) + q[k] * f);
  return (ch(0) << 16) | (ch(1) << 8) | ch(2);
}

/** Normalised gene range the gradient spans (fitted to the population by fitRange). */
const range = { lo: 0, hi: 1 };

/** The red/green/blue lens: which gene drives each channel and its fitted range. */
export const rgb = {
  genes: [G.aggression, G.appetite, G.lifespan] as number[],
  ranges: [{ lo: 0, hi: 1 }, { lo: 0, hi: 1 }, { lo: 0, hi: 1 }],
};

/** Fit each red/green/blue channel to the population; returns [lo, hi] in gene units per channel. */
export function fitRgb(lines: LineView[]): [number, number][] {
  return rgb.genes.map((g, k) => {
    const out = fitRange(lines, g);
    rgb.ranges[k] = { ...range };
    return out;
  });
}

/**
 * Stretch the gradient over the middle 96% of the population's values for one
 * gene (at least a 0.1 wide window), so small differences show. Returns the
 * range in gene units for the legend.
 */
export function fitRange(lines: Iterable<LineView>, gene: number): [number, number] {
  const vals: number[] = [];
  for (const l of lines) if (!l.edge && l.genes) vals.push(normGene(gene, l.genes[gene]));
  if (!vals.length) {
    range.lo = 0;
    range.hi = 1;
  } else {
    vals.sort((a, b) => a - b);
    let lo = vals[Math.floor(vals.length * 0.02)];
    let hi = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))];
    if (hi - lo < 0.1) {
      const mid = (lo + hi) / 2;
      lo = Math.max(0, mid - 0.05);
      hi = Math.min(1, lo + 0.1);
      lo = hi - 0.1;
    }
    range.lo = lo;
    range.hi = hi;
  }
  return [denormGene(gene, range.lo), denormGene(gene, range.hi)];
}

export interface GeneSample {
  step: number;
  /** Normalised (0..1) mean and standard deviation per gene. */
  mean: Float32Array;
  sd: Float32Array;
}

export interface PopulationStats {
  lines: number;
  /** Raw (not normalised) mean per gene. */
  mean: number[];
  sample: GeneSample;
  /** Live line count per family. */
  familySizes: Map<number, number>;
}

export function populationStats(lines: Iterable<LineView>, step: number): PopulationStats {
  const sum = new Float64Array(GENE_COUNT);
  const nsum = new Float64Array(GENE_COUNT);
  const nsq = new Float64Array(GENE_COUNT);
  const familySizes = new Map<number, number>();
  let n = 0;
  for (const l of lines) {
    if (l.edge || !l.genes) continue;
    n++;
    familySizes.set(l.family, (familySizes.get(l.family) ?? 0) + 1);
    for (let i = 0; i < GENE_COUNT; i++) {
      const v = l.genes[i];
      const t = normGene(i, v);
      sum[i] += v;
      nsum[i] += t;
      nsq[i] += t * t;
    }
  }
  const mean = new Float32Array(GENE_COUNT);
  const sd = new Float32Array(GENE_COUNT);
  for (let i = 0; i < GENE_COUNT; i++) {
    if (!n) continue;
    mean[i] = nsum[i] / n;
    sd[i] = Math.sqrt(Math.max(0, nsq[i] / n - mean[i] * mean[i]));
  }
  return { lines: n, mean: Array.from(sum, (v) => (n ? v / n : 0)), sample: { step, mean, sd }, familySizes };
}

export interface TreeRow {
  family: FamilyRecord;
  depth: number;
  alive: number;
}

/**
 * Families that are alive or have living descendants, as an indented tree
 * (parents before children, larger branches first).
 */
export function familyTreeRows(tree: FamilyRecord[], sizes: Map<number, number>, max = 40): TreeRow[] {
  const byId = new Map(tree.map((f) => [f.id, f]));
  const kids = new Map<number, FamilyRecord[]>();
  const roots: FamilyRecord[] = [];
  for (const f of tree) {
    if (f.parent >= 0 && byId.has(f.parent)) {
      let k = kids.get(f.parent);
      if (!k) kids.set(f.parent, (k = []));
      k.push(f);
    } else roots.push(f);
  }
  // Living lines in each family's whole branch.
  const branch = new Map<number, number>();
  const total = (f: FamilyRecord): number => {
    const known = branch.get(f.id);
    if (known !== undefined) return known;
    let t = sizes.get(f.id) ?? 0;
    for (const c of kids.get(f.id) ?? []) t += total(c);
    branch.set(f.id, t);
    return t;
  };
  const rows: TreeRow[] = [];
  const walk = (f: FamilyRecord, depth: number) => {
    if (rows.length >= max || total(f) === 0) return;
    rows.push({ family: f, depth, alive: sizes.get(f.id) ?? 0 });
    const children = (kids.get(f.id) ?? []).slice().sort((a, b) => total(b) - total(a));
    for (const c of children) walk(c, depth + 1);
  };
  for (const r of roots.sort((a, b) => total(b) - total(a))) walk(r, 0);
  return rows;
}

export { genomeColor };
