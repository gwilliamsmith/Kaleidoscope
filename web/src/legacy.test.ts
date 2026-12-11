import { describe, expect, it } from 'vitest';
import { parseLsv } from './features/save';
import { simFromLegacy } from './legacy';
import { createRun } from './sim';
import { computeStats } from './stats';

/** Write a sim the way Java SaveStateActionListener did (rows first, then globals, then one row per half). */
function toLsv(sim: ReturnType<typeof createRun>, stepCount: number): string {
  const snap = sim.snapshot();
  const out = [`${snap.rows} ${snap.cols}`, 'Spacing:10', 'Point size:2', `Step count:${stepCount}`, 'Step time:50', 'Zoom level:0',
    'Cycle base:40', 'Cycle count:0', 'Trim:true', 'Mutate Color:true', 'Mutate Health:true', 'Growth Type:2'];
  for (const h of snap.halves) {
    const [from, to, health, startHealth, clock, startClock, mut, , , color, flags] = h;
    const fi = Math.trunc(from / snap.cols);
    const ti = Math.trunc(to / snap.cols);
    out.push([ti, to - ti * snap.cols, fi, from - fi * snap.cols, (color >> 16) & 255, (color >> 8) & 255, color & 255,
      health, startHealth, mut, clock, startClock, (flags & 1) === 1, false, 0, 0].join(' '));
  }
  return out.join('\n') + '\n';
}

describe('old .lsv saves', () => {
  it('rebuild the same lines, settings and step count', () => {
    const sim = createRun({ seed: 7, rows: 21, cols: 21, settings: { mode: 'depth' } });
    for (let i = 0; i < 15; i++) sim.step();
    const legacy = parseLsv(toLsv(sim, sim.stepCount));
    const { sim: loaded, config, cycleBase } = simFromLegacy(legacy);
    expect(config.settings.mode).toBe('depth');
    expect(cycleBase).toBe(40);
    expect(loaded.stepCount).toBe(15);
    const key = (l: { fromRow: number; fromCol: number; toRow: number; toCol: number; color: number; health: number; edge: boolean }) =>
      `${Math.min(l.fromRow * 21 + l.fromCol, l.toRow * 21 + l.toCol)}-${Math.max(l.fromRow * 21 + l.fromCol, l.toRow * 21 + l.toCol)} ${l.color} ${l.health} ${l.edge}`;
    expect([...loaded.lines()].map(key).sort()).toEqual([...sim.lines()].map(key).sort());
    // And it keeps running.
    loaded.step();
    expect(loaded.stepCount).toBe(16);
  });
});

describe('stats', () => {
  it('averages colours without edge lines and groups by family', () => {
    const lines = [
      { id: 1, fromRow: 0, fromCol: 0, toRow: 0, toCol: 1, color: 0x000000, family: 0, health: 1, startHealth: 50, edge: true, curveDirection: 0, curveSeverity: 0 },
      { id: 2, fromRow: 1, fromCol: 1, toRow: 1, toCol: 2, color: 0xff0000, family: 1, health: 10, startHealth: 40, edge: false, curveDirection: 0, curveSeverity: 0 },
      { id: 3, fromRow: 1, fromCol: 2, toRow: 1, toCol: 3, color: 0x0000ff, family: 1, health: 20, startHealth: 60, edge: false, curveDirection: 0, curveSeverity: 0 },
      { id: 4, fromRow: 2, fromCol: 2, toRow: 2, toCol: 3, color: 0x00ff00, family: 2, health: 5, startHealth: 50, edge: false, curveDirection: 0, curveSeverity: 0 },
    ];
    const s = computeStats(lines);
    expect(s.lines).toBe(3);
    expect(s.averageColor).toBe((85 << 16) | (85 << 8) | 85);
    expect(s.families[0]).toMatchObject({ family: 1, lines: 2, averageColor: (127 << 16) | 127, averageLifespan: 50, lifespanDeviation: 10, averageHealth: 15 });
    expect(s.families[1].proportion).toBeCloseTo(1 / 3);
  });
});
