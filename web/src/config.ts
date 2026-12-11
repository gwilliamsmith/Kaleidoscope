import { Features, randomSeed } from './features';
import { loadPrefs } from './prefs';
import type { RunConfig } from './sim';

/**
 * Guess: the Java app asked for a grid size at start. 101x101 is odd, which
 * the core README notes is the better-behaved case for seeding.
 */
export const DEFAULT_SIZE = { rows: 101, cols: 101 };

/**
 * Mutation chance for seed lines, out of 20000 (5%). Java's seeds had none, so
 * Mutation mode looked exactly like Regular unless you drew a line with a
 * mutation chance; fresh runs here start with some.
 */
export const DEFAULT_MUTATION_RATE = 1000;

/**
 * The run to start with: from a share link if the URL has one, else a fresh
 * random seed with the grid size and rules remembered from the last visit.
 */
export function initialRun(search = location.search): { config: RunConfig; step?: number } {
  const link = Features.fromUrl(DEFAULT_SIZE, search);
  if (link) return link;
  const p = loadPrefs();
  const size = (n: unknown, d: number) => (typeof n === 'number' && Number.isInteger(n) && n >= 10 && n <= 1000 ? n : d);
  return {
    config: {
      seed: randomSeed(),
      rows: size(p.rows, DEFAULT_SIZE.rows),
      cols: size(p.cols, DEFAULT_SIZE.cols),
      settings: {
        mutationRate: DEFAULT_MUTATION_RATE,
        ...(p.settings && typeof p.settings === 'object' ? p.settings : {}),
      },
    },
  };
}
