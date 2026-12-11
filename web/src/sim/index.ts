/**
 * The viewer's link to the simulation core in repo-root `core/`.
 */
import { DEFAULT_SETTINGS, Simulation, type SimSettings } from '@kaleidoscope/core';
export { GENES, GENE_COUNT, G, genomeColor, hsl, normGene, denormGene, defaultGenome, HUE_WHEEL } from '@kaleidoscope/core';
export type { FamilyRecord, GeneKey, SeekRange } from '@kaleidoscope/core';

export { Simulation, DEFAULT_SETTINGS };
export type { GrowthMode, LineInfo, LineView, SeedCount, SimSettings, SimSnapshot, StepDiff } from '@kaleidoscope/core';

export const GROWTH_MODES = ['regular', 'mutation', 'depth', 'growth', 'evolution'] as const;

/** Everything needed to reproduce a run. Matches features/ RunConfig. */
export interface RunConfig {
  /** 32-bit seed for the core's java.util.Random port. */
  seed: number;
  rows: number;
  cols: number;
  /** Partial core settings; anything missing uses the Java defaults. */
  settings: Partial<SimSettings>;
}

/** Build the grid and place the symmetric seed lines, like starting a run in the Java app. */
export function createRun(config: RunConfig): Simulation {
  const sim = Simulation.create({ rows: config.rows, cols: config.cols, seed: config.seed, settings: config.settings });
  sim.refreshSeed();
  return sim;
}

/** Core methods that change lines without going through step(). */
const MUTATORS = ['reset', 'refreshSeed', 'generateSeeds', 'connect', 'createNewFamily', 'placeRandomLine'] as const;

/**
 * Call `onChange` after any out-of-step change (scheduler events, user lines),
 * so the renderer knows to rebuild. Patches the instance only.
 */
export function watchMutations(sim: Simulation, onChange: () => void): void {
  const target = sim as unknown as Record<string, unknown>;
  for (const name of MUTATORS) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = (...args: unknown[]) => {
      const result = (original as (...a: unknown[]) => unknown).apply(sim, args);
      onChange();
      return result;
    };
  }
}
