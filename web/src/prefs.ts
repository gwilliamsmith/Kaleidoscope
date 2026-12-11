/**
 * Settings remembered between visits, like the Java app's
 * kaleidoscopesettings.ksf (which it rewrote on every change and read back at
 * launch). Kept in localStorage; a share link still wins over these.
 */
import type { SimSettings } from './sim';

export interface Prefs {
  settings?: Partial<SimSettings>;
  rows?: number;
  cols?: number;
  speed?: number;
  lineScale?: number;
  showUserEdges?: boolean;
  showNodes?: boolean;
  /** What the nodes are coloured by (Evolution terrain or food). */
  ground?: 'off' | 'terrain' | 'food' | 'density';
  exportScale?: number;
  brush?: Record<string, string | boolean>;
  /** Evolution card colour lens. */
  evoLens?: string;
  /** Genes (keys) driving red, green and blue in the RGB lens. */
  evoRgb?: string[];
}

const KEY = 'kaleidoscope.prefs';

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    const p = raw ? (JSON.parse(raw) as unknown) : null;
    return p && typeof p === 'object' ? (p as Prefs) : {};
  } catch {
    return {};
  }
}

let pending = 0;
let current: Prefs | null = null;

/** Merge `patch` into the stored prefs (written shortly after, batched). */
export function savePrefs(patch: Prefs): void {
  current = { ...(current ?? loadPrefs()), ...patch };
  clearTimeout(pending);
  pending = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      // Private mode or storage full: settings just won't be remembered.
    }
  }, 200);
}
