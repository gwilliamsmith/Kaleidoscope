import { Features, randomSeed } from './features';
import type { RunConfig } from './sim';

/**
 * Guess: the Java app asked for a grid size at start. 101x101 is odd, which
 * the core README notes is the better-behaved case for seeding.
 */
export const DEFAULT_SIZE = { rows: 101, cols: 101 };

/** The run to start with: from a share link if the URL has one, else a fresh random seed. */
export function initialRun(search = location.search): { config: RunConfig; step?: number } {
  const link = Features.fromUrl(DEFAULT_SIZE, search);
  if (link) return link;
  return { config: { seed: randomSeed(), ...DEFAULT_SIZE, settings: {} } };
}
