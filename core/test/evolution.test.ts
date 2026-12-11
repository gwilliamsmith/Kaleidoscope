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

  it('starts new families when genomes drift past the threshold', { timeout: 30000 }, () => {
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

  it('snapshot/fromSnapshot keeps genes and the family tree', { timeout: 30000 }, () => {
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

  const lone = (gene: Partial<Record<keyof typeof G, number>>, settings: Partial<SimSettings> = {}) => {
    const sim = Simulation.create({ rows: 21, cols: 21, seed: 3, settings: { mode: 'evolution', terrainStrength: 0, fights: false, mutationRate: 0, ...settings } });
    const genes = Array.from(defaultGenome(21, 21, 0));
    for (const [k, v] of Object.entries(gene)) genes[G[k as keyof typeof G]] = v!;
    sim.createNewFamily(10, 10, 10, 11, { startHealth: 200, color: 0, mutationPercentage: 0, reproductionClock: 1, genes });
    return sim;
  };
  /** Children grown from the east tip (10,11) of the lone line, once it has branched (at most 30 steps). */
  const eastKids = (sim: Simulation) => {
    const at = () =>
      [...sim.lines()].filter(
        (l) => !l.edge && ((l.fromRow === 10 && l.fromCol === 11) || (l.toRow === 10 && l.toCol === 11)) && !(l.fromRow === 10 && l.toRow === 10 && l.fromCol + l.toCol === 21),
      );
    for (let i = 0; i < 30 && !at().length; i++) sim.step();
    return at();
  };

  it('has as many children as the branching gene says', () => {
    for (const b of [0, 1, 3]) expect(eastKids(lone({ branch: b, symmetry: 0 })).length).toBe(b);
  });

  it('keeps the classic 45-degree geometry when free growth is off', () => {
    const k = eastKids(lone({ branch: 3, turn: 135, symmetry: 0 }, { freeGrowth: false }));
    // Heading east, the only classic moves are NE, E and SE.
    expect(k.length).toBe(3);
    for (const l of k) expect(Math.max(l.fromCol, l.toCol)).toBe(12);
  });

  it('ages faster and faster with senescence', () => {
    const lifeOfFirstChild = (senescence: number) => {
      const sim = lone({ branch: 1, symmetry: 0, lifespan: 1000 }, { senescence, crowdingCosts: false, reproductionCost: 0 });
      const kid = eastKids(sim)[0];
      const bornAt = sim.stepCount;
      for (let i = 0; i < 3000; i++) {
        sim.step();
        if (![...sim.lines()].some((l) => l.id === kid.id)) return sim.stepCount - bornAt;
      }
      return Infinity;
    };
    const flat = lifeOfFirstChild(0);
    const fast = lifeOfFirstChild(1);
    expect(flat).toBeGreaterThan(400); // ~1000 health at 2 per step past maturity
    expect(fast).toBeLessThan(flat / 2);
  });

  it('gives split families a colour near their parent family', () => {
    const sim = run(make({ speciationThreshold: 0.05 }), 300);
    const tree = sim.familyTree();
    const byId = new Map(tree.map((f) => [f.id, f]));
    const kids = tree.filter((f) => byId.get(f.parent)?.hue !== undefined).slice(0, 50);
    expect(kids.length).toBeGreaterThan(10);
    for (const f of kids) {
      const p = byId.get(f.parent)!;
      const dh = Math.abs(f.hue! - p.hue!);
      expect(Math.min(dh, 1 - dh)).toBeLessThanOrEqual(0.0601);
      expect(sim.familyColor(f.id)).not.toBe(sim.familyColor(p.id));
    }
  });

  it('runs a food economy: nodes regrow toward terrain caps, lines eat, food survives snapshots', () => {
    const sim = run(make(), 200);
    const f = sim.evoFoodAt(30, 30);
    expect(f).not.toBeNull();
    let total = 0;
    for (let r = 0; r < 61; r++) for (let c = 0; c < 61; c++) total += sim.evoFoodAt(r, c)!;
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(61 * 61 * sim.evoFoodTop);
    const b = Simulation.fromSnapshot(JSON.parse(JSON.stringify(sim.snapshot())));
    run(sim, 100);
    run(b, 100);
    expect(b.canonical()).toBe(sim.canonical());
    expect(b.evoFoodAt(30, 30)).toBe(sim.evoFoodAt(30, 30));
  });

  it('starves lines on bare ground and lets fed lines live longer', () => {
    const life = (foodAbundance: number) => {
      const sim = lone({ branch: 0, lifespan: 400 }, { foodAbundance, upkeep: 5, ageing: 1, senescence: 0 });
      for (let i = 0; i < 2000; i++) {
        sim.step();
        if (![...sim.lines()].some((l) => !l.edge)) return i;
      }
      return Infinity;
    };
    expect(life(0.1)).toBeLessThan(life(5));
  });

  it('needs food at the tip to have children', () => {
    const sim = lone({ branch: 3, symmetry: 0 }, { childFood: 30, foodAbundance: 0.1 });
    for (let i = 0; i < 30; i++) sim.step();
    expect([...sim.lines()].filter((l) => !l.edge).length).toBe(1);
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
    const sim = run(make({ terrainStrength: 0, food: false, seekRange: 'off', crowdingCosts: false, bodyGenes: false, fightCost: 0 }), 200);
    expect(sim.terrainAt(0, 0)).toBeNull();
    expect([...sim.lines()].filter((l) => !l.edge).length).toBeGreaterThan(50);
  });
});
