/**
 * Line statistics: the Java Graph.getAverageColor (Average Color Display),
 * FamilyStatisticsTuple (Output Statistics event) and the per-family average
 * colour history behind FamilyAverageColorGradient (Ctrl+F in Java).
 *
 * Border and other edge lines are left out of colours, like in Java. Java's
 * per-family numbers count each line twice (once per end); these count each
 * line once, which gives the same averages and proportions.
 */
import type { LineView } from './sim';

export interface FamilyStats {
  family: number;
  lines: number;
  /** Share of all non-edge lines. */
  proportion: number;
  /** 0xRRGGBB. */
  averageColor: number;
  /** Average start health ("lifespan" in Java). */
  averageLifespan: number;
  lifespanVariance: number;
  lifespanDeviation: number;
  meanDeviation: number;
  /** Average health left now. */
  averageHealth: number;
}

export interface LineStats {
  lines: number;
  /** 0xRRGGBB, or null when there are no non-edge lines. */
  averageColor: number | null;
  /** Largest families first. */
  families: FamilyStats[];
}

export function computeStats(lines: Iterable<LineView>): LineStats {
  interface Acc { n: number; r: number; g: number; b: number; life: number[]; health: number }
  const fams = new Map<number, Acc>();
  let n = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (const l of lines) {
    if (l.edge) continue;
    n++;
    const cr = (l.color >> 16) & 255;
    const cg = (l.color >> 8) & 255;
    const cb = l.color & 255;
    r += cr;
    g += cg;
    b += cb;
    let f = fams.get(l.family);
    if (!f) fams.set(l.family, (f = { n: 0, r: 0, g: 0, b: 0, life: [], health: 0 }));
    f.n++;
    f.r += cr;
    f.g += cg;
    f.b += cb;
    f.life.push(l.startHealth);
    f.health += l.health;
  }
  const families: FamilyStats[] = [];
  for (const [family, f] of fams) {
    const mean = f.life.reduce((a, v) => a + v, 0) / f.n;
    const variance = f.life.reduce((a, v) => a + (v - mean) ** 2, 0) / f.n;
    const meanDev = f.life.reduce((a, v) => a + Math.abs(v - mean), 0) / f.n;
    families.push({
      family,
      lines: f.n,
      proportion: n ? f.n / n : 0,
      averageColor: rgb(f.r / f.n, f.g / f.n, f.b / f.n),
      averageLifespan: mean,
      lifespanVariance: variance,
      lifespanDeviation: Math.sqrt(variance),
      meanDeviation: meanDev,
      averageHealth: f.health / f.n,
    });
  }
  families.sort((a, c) => c.lines - a.lines || a.family - c.family);
  return { lines: n, averageColor: n ? rgb(r / n, g / n, b / n) : null, families };
}

function rgb(r: number, g: number, b: number): number {
  return (Math.trunc(r) << 16) | (Math.trunc(g) << 8) | Math.trunc(b);
}

/** Per-family average colour over time, one sample per call to record(). */
export class ColorHistory {
  readonly samples = new Map<number, { step: number; color: number }[]>();
  constructor(readonly max = 400) {}

  record(step: number, stats: LineStats): void {
    for (const f of stats.families) {
      let list = this.samples.get(f.family);
      if (!list) this.samples.set(f.family, (list = []));
      const last = list[list.length - 1];
      if (last && last.step === step) continue;
      list.push({ step, color: f.averageColor });
      if (list.length > this.max) list.splice(0, list.length - this.max);
    }
  }

  clear(): void {
    this.samples.clear();
  }
}

export function hexColor(c: number): string {
  return '#' + (c & 0xffffff).toString(16).padStart(6, '0');
}
