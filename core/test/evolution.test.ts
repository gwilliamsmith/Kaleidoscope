import { describe, expect, it } from 'vitest';
import { G, GENES, GENE_COUNT, Simulation, defaultGenome, genomeColor, genomeDistance, normGene, denormGene } from '../src/index.js';
import type { SimSettings } from '../src/index.js';

const make = (settings: Partial<SimSettings> = {}, seed = 99) => {
  const sim = Simulation.create({ rows: 61, cols: 61, seed, settings: { mode: 'evolution', mutationRate: 4000, ...settings } });
  sim.refreshSeed();
  return sim;
};

const run = (sim: Simulation, n: number) => {
  for (let i = 0; i < n; i++) sim.step();
  return sim;
};

describe('genome helpers', () => {
  it('normalises and denormalises every gene', () => {
    for (let i = 0; i < GENE_COUNT; i++) {
      const g = GENES[i];
      expect(normGene(i, g.min)).toBeCloseTo(0);
      expect(normGene(i, g.max)).toBeCloseTo(1);
      expect(denormGene(i, normGene(i, (g.min + g.max) / 2))).toBeCloseTo((g.min + g.max) / 2, 3);
    }
  });

  it('measures distance 0 for equal genomes and gives similar genomes similar colours', () => {
    const a = defaultGenome(61, 61, 0.05);
    const b = a.slice();
    expect(genomeDistance(a, 0, b, 0)).toBe(0);
    b[G.branch] = 0.95;
    const ca = genomeColor(a);
    const cb = genomeColor(b);
    const diff = Math.abs(((ca >> 16) & 255) - ((cb >> 16) & 255)) + Math.abs(((ca >> 8) & 255) - ((cb >> 8) & 255)) + Math.abs((ca & 255) - (cb & 255));
    expect(diff).toBeLessThan(60);
  });
});

describe('Evolution mode', () => {
  it('is deterministic for a given seed', () => {
    expect(run(make(), 300).canonical()).toBe(run(make(), 300).canonical());
  });

  it('mutates genes, colours lines by genome and reports genes on lines', () => {
    const sim = run(make(), 300);
    const lines = [...sim.lines()].filter((l) => !l.edge);
    expect(lines.length).toBeGreaterThan(100);
    for (const l of lines.slice(0, 50)) {
      expect(l.genes).toHaveLength(GENE_COUNT);
      expect(l.color).toBe(genomeColor(l.genes!));
      expect(l.thickness).toBe(l.genes![G.thickness]);
    }
    const branches = new Set(lines.map((l) => l.genes![G.branch].toFixed(3)));
    expect(branches.size).toBeGreaterThan(1);
  });

  it('starts new families when genomes drift past the threshold', () => {
    const sim = run(make({ speciationThreshold: 0.05 }), 600);
    const tree = sim.familyTree();
    const splits = tree.filter((f) => f.parent >= 0);
    expect(splits.length).toBeGreaterThan(0);
    const ids = new Set(tree.map((f) => f.id));
    for (const f of splits) {
      expect(ids.has(f.parent)).toBe(true);
      expect(f.founder).toHaveLength(GENE_COUNT);
    }
    const none = run(make({ speciationThreshold: 0 }), 600);
    expect(none.familyTree().filter((f) => f.parent >= 0)).toHaveLength(0);
  });

  it('snapshot/fromSnapshot keeps genes and the family tree', () => {
    const a = run(make({ speciationThreshold: 0.05 }), 300);
    const b = Simulation.fromSnapshot(JSON.parse(JSON.stringify(a.snapshot())));
    expect(b.familyTree()).toEqual(a.familyTree());
    run(a, 200);
    run(b, 200);
    expect(b.canonical()).toBe(a.canonical());
    expect(JSON.stringify(b.snapshot())).toBe(JSON.stringify(a.snapshot()));
  });

  it('can switch into Evolution mid-run from another mode', () => {
    const sim = Simulation.create({ rows: 41, cols: 41, seed: 5, settings: { mode: 'regular', mutationRate: 2000 } });
    sim.refreshSeed();
    run(sim, 30);
    sim.setMode('evolution');
    run(sim, 200);
    expect([...sim.lines()].some((l) => !l.edge && l.genes)).toBe(true);
  });

  it('places lines with a given genome', () => {
    const sim = Simulation.create({ rows: 21, cols: 21, seed: 1, settings: { mode: 'evolution' } });
    const genes = Array.from(defaultGenome(21, 21, 0.1));
    genes[G.thickness] = 2.5;
    sim.createNewFamily(10, 5, 10, 6, { startHealth: 50, color: 0, mutationPercentage: 0, reproductionClock: 1, genes });
    const l = [...sim.lines()].find((x) => !x.edge)!;
    expect(l.thickness).toBeCloseTo(2.5);
  });

  it('makes a terrain map on demand and keeps it through snapshots', () => {
    const sim = make();
    expect(sim.terrainAt(10, 10)).toBeNull();
    run(sim, 50);
    const values = [0, 15, 30, 45, 60].flatMap((r) => [0, 15, 30, 45, 60].map((c) => sim.terrainAt(r, c)!));
    for (const v of values) expect(v).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.2);
    const b = Simulation.fromSnapshot(JSON.parse(JSON.stringify(sim.snapshot())));
    expect(b.terrainAt(30, 45)).toBe(sim.terrainAt(30, 45));
    run(sim, 100);
    run(b, 100);
    expect(b.canonical()).toBe(sim.canonical());
  });

  it('runs with every niche option off', () => {
    const sim = run(make({ terrainStrength: 0, seek: false, crowdingCosts: false, bodyGenes: false, fightCost: 0 }), 200);
    expect(sim.terrainAt(0, 0)).toBeNull();
    expect([...sim.lines()].filter((l) => !l.edge).length).toBeGreaterThan(50);
  });
});
