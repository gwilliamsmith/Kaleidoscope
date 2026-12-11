/**
 * Turn an old Java .lsv save (parsed by features/save.ts parseLsv) into a
 * running simulation.
 *
 * The .lsv file lists every node's connections in node order, one row per
 * directed half (to i, to j, from i, from j, colour, health...). Those rows
 * map one to one onto the core's snapshot halves, in the same order, so the
 * order-dependent rules (a node's first line is its "parent") behave as they
 * did in Java. What the file doesn't hold is filled from a fresh grid: node
 * food, line families (all 0) and the random generator (a new seed), so the
 * run continues like the Java one would have, but not step for step.
 */
import { GROWTH_MODES, Simulation, type RunConfig, type SimSettings, type SimSnapshot } from './sim';
import type { LegacySave } from './features/save';
import { randomSeed } from './features';

const FLAG_EDGE = 1;
const FLAG_REDUNDANT = 2;
const FLAG_PRIMARY = 4;

export function simFromLegacy(save: LegacySave): { sim: Simulation; config: RunConfig; cycleBase: number } {
  // Java SaveState writes matrix.length (rows) first; LoadState reads it back as
  // columns. Every grid the Java app made in practice was square, so either works.
  const rows = save.header[0];
  const cols = save.header[1];
  const g = save.globals;
  const settings: Partial<SimSettings> = {};
  if (g.trim !== undefined) settings.trim = g.trim;
  if (g.mutateColor !== undefined) settings.mutateColor = g.mutateColor;
  if (g.mutateHealth !== undefined) settings.mutateHealth = g.mutateHealth;
  if (g.growthMode !== undefined && GROWTH_MODES[g.growthMode]) settings.mode = GROWTH_MODES[g.growthMode];
  if (save.halves.some((h) => h.curve)) settings.curves = true;

  const config: RunConfig = { seed: randomSeed(), rows, cols, settings };
  const base = Simulation.create({ rows, cols, seed: config.seed, settings }).snapshot();

  const ids = new Map<string, number>();
  let nextId = 0;
  const halves: SimSnapshot['halves'] = [];
  for (const h of save.halves) {
    // Row = owning (from) node, pointing at the to node.
    const fromR = h.x2;
    const fromC = h.y2;
    const toR = h.x1;
    const toC = h.y1;
    if ([fromR, fromC, toR, toC].some((v) => !Number.isInteger(v) || v < 0)) continue;
    if (fromR >= rows || toR >= rows || fromC >= cols || toC >= cols) continue;
    const a = fromR * cols + fromC;
    const b = toR * cols + toC;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    let id = ids.get(key);
    let flags = h.edge ? FLAG_EDGE : 0;
    if (id === undefined) {
      id = nextId++;
      ids.set(key, id);
      flags |= FLAG_PRIMARY;
    } else if (h.curve) {
      flags |= FLAG_REDUNDANT;
    }
    const color = ((clamp255(h.red) << 16) | (clamp255(h.green) << 8) | clamp255(h.blue)) >>> 0;
    halves.push([
      a, b, h.health, h.startHealth, h.reproductionClock, h.startReproductionClock, h.mutatePercentage,
      0, 0, color, flags, h.curve ? h.curveDirection : 0, h.curve ? h.curveSeverity : 0, id,
    ]);
  }

  const snap: SimSnapshot = {
    ...base,
    stepCount: Math.max(0, Math.floor(g.stepCount ?? 0)),
    familyCount: 0,
    nextLineId: nextId,
    seeded: true,
    nodesWhite: true,
    noNewGrowth: false,
    halves,
  };
  return { sim: Simulation.fromSnapshot(snap), config, cycleBase: Math.max(0, g.cycleBase ?? 0) };
}

function clamp255(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
}
