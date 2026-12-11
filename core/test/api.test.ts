import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/index.js';
import type { LineView } from '../src/index.js';

const make = () => {
  const sim = Simulation.create({ rows: 41, cols: 41, seed: 1234, settings: { mode: 'mutation' } });
  sim.refreshSeed();
  sim.createNewFamily(20, 10, 20, 11, { startHealth: 80, color: 0x336699, mutationPercentage: 12000, reproductionClock: 1 });
  return sim;
};

describe('Simulation API', () => {
  it('is deterministic for a given seed', () => {
    const a = make();
    const b = make();
    for (let i = 0; i < 80; i++) {
      a.step();
      b.step();
    }
    expect(a.canonical()).toBe(b.canonical());
  });

  it('snapshot/fromSnapshot continues the same run, through JSON', () => {
    const a = make();
    for (let i = 0; i < 40; i++) a.step();
    const b = Simulation.fromSnapshot(JSON.parse(JSON.stringify(a.snapshot())));
    expect(b.canonical()).toBe(a.canonical());
    for (let i = 0; i < 60; i++) {
      a.step();
      b.step();
    }
    expect(b.canonical()).toBe(a.canonical());
  });

  it('step diffs replay to the same line set as lines()', () => {
    const sim = make();
    const live = new Map<number, LineView>();
    for (const l of sim.lines()) live.set(l.id, l);
    for (let i = 0; i < 150; i++) {
      const diff = sim.step();
      for (const l of diff.removed) expect(live.delete(l.id)).toBe(true);
      for (const l of diff.added) live.set(l.id, l);
      expect(diff.noNewGrowth).toBe(sim.noNewGrowth);
      const actual = [...sim.lines()].map((l) => l.id).sort((x, y) => x - y);
      expect([...live.keys()].sort((x, y) => x - y)).toEqual(actual);
    }
  });

  it('reset leaves only the border, refreshSeed whites out nodes', () => {
    const sim = make();
    for (let i = 0; i < 30; i++) sim.step();
    sim.reset();
    expect(sim.lineCount()).toBe(4 * 40);
    expect(sim.stepCount).toBe(0);
    expect(sim.nodesWhite).toBe(false);
    sim.refreshSeed();
    expect(sim.nodesWhite).toBe(true);
  });

  it('outlines non-square grids', () => {
    const sim = Simulation.create({ rows: 11, cols: 30, seed: 1 });
    expect(sim.lineCount()).toBe(2 * 29 + 2 * 10);
    sim.refreshSeed();
    for (let i = 0; i < 50; i++) sim.step();
  });

  it('nodeKind follows the Java default node colors', () => {
    const sim = Simulation.create({ rows: 9, cols: 9, seed: 1 });
    expect(sim.nodeKind(0, 0)).toBe('edge');
    expect(sim.nodeKind(0, 4)).toBe('middle');
    expect(sim.nodeKind(2, 3)).toBe('default');
  });

  it('rejects bad input', () => {
    expect(() => Simulation.create({ rows: 2, cols: 9, seed: 1 })).toThrow(RangeError);
    expect(() => Simulation.create({ rows: 9, cols: 9, seed: 1, settings: { depthColorInterval: 4 } })).toThrow(RangeError);
    const sim = Simulation.create({ rows: 9, cols: 9, seed: 1 });
    expect(() => sim.connect(0, 0, 9, 9, { startHealth: 1, color: 0, mutationPercentage: 0, reproductionClock: 1 })).toThrow(RangeError);
  });
});

describe('mutation rate', () => {
  const colours = (sim: Simulation) => new Set([...sim.lines()].filter((l) => !l.edge).map((l) => l.color));
  it('seed lines get the rate, so mutation mode changes colours', () => {
    const still = Simulation.create({ rows: 41, cols: 41, seed: 3, settings: { mode: 'mutation' } });
    still.refreshSeed();
    const mutating = Simulation.create({ rows: 41, cols: 41, seed: 3, settings: { mode: 'mutation', mutationRate: 4000 } });
    mutating.refreshSeed();
    for (let i = 0; i < 40; i++) {
      still.step();
      mutating.step();
    }
    expect(colours(still).size).toBe(1);
    expect(colours(mutating).size).toBeGreaterThan(5);
  });

  it('setMutationRate applies to lines already on the grid but not edges', () => {
    const sim = Simulation.create({ rows: 21, cols: 21, seed: 9, settings: { mode: 'mutation' } });
    sim.refreshSeed();
    sim.setMutationRate(20000);
    const snap = sim.snapshot();
    for (const h of snap.halves) expect(h[6]).toBe(h[10] & 1 ? 0 : 20000);
    expect(sim.settings.mutationRate).toBe(20000);
    sim.setMutationRate(99999);
    expect(sim.settings.mutationRate).toBe(20000);
  });
});
