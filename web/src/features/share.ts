/**
 * Share a run by URL. A link carries the seed, grid size and settings, so
 * anyone opening it replays the same run from step 0 (the core is
 * deterministic for a given seed + settings). Optionally `step=N` fast-
 * forwards to the step the sharer was looking at.
 *
 * Example: https://host/?seed=3f2a91c0&size=120x80&step=450&cfg=eyJtb2RlIjoibXV0YXRpb24ifQ
 *
 * GUESS: settings go in `cfg` as base64url JSON rather than one param each,
 * because the settings list is owned by the core and still changing. Short
 * readable params are used for the fields every link has.
 */
import type { RunConfig, SimSettings } from './types';

export const MAX_GRID = 2000;
/** Fast-forward cap so a hostile link can't freeze the tab. GUESS at a sane value. */
export const MAX_SHARE_STEP = 100_000;

export interface ShareParams {
  config: RunConfig;
  /** Step to fast-forward to after starting, if the link asked for one. */
  step?: number;
}

export function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0];
}

export function formatSeed(seed: number): string {
  return (seed >>> 0).toString(16).padStart(8, '0');
}

/** Accepts the 8-digit hex form from links, or a plain decimal number typed by a user. */
export function parseSeed(s: string): number | null {
  const t = s.trim().toLowerCase();
  let n: number;
  if (/^[0-9a-f]{1,8}$/.test(t) && /[a-f]/.test(t)) n = parseInt(t, 16);
  else if (/^[0-9a-f]{8}$/.test(t)) n = parseInt(t, 16);
  else if (/^\d+$/.test(t)) n = Number(t);
  else return null;
  return Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff ? n : null;
}

function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeShareParams({ config, step }: ShareParams): URLSearchParams {
  const p = new URLSearchParams();
  p.set('seed', formatSeed(config.seed));
  p.set('size', `${config.cols}x${config.rows}`);
  if (step && step > 0) p.set('step', String(Math.floor(step)));
  if (Object.keys(config.settings).length) p.set('cfg', toBase64Url(JSON.stringify(config.settings)));
  return p;
}

/** Build the full link from the current page URL, replacing any existing query. */
export function buildShareUrl(params: ShareParams, base: string | URL = location.href): string {
  const url = new URL(base);
  url.search = encodeShareParams(params).toString();
  url.hash = '';
  return url.toString();
}

/**
 * Read share params from a URL. Returns null when the URL has no seed (normal
 * visit). Invalid parts are dropped rather than failing the whole link:
 * a bad size falls back to `defaults`, bad cfg to empty settings.
 */
export function readShareParams(
  search: string | URLSearchParams,
  defaults: { cols: number; rows: number },
): ShareParams | null {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search;
  const seedStr = p.get('seed');
  if (seedStr == null) return null;
  const seed = parseSeed(seedStr);
  if (seed == null) return null;

  let { cols, rows } = defaults;
  const size = /^(\d{1,5})x(\d{1,5})$/.exec(p.get('size') ?? '');
  if (size) {
    const c = Number(size[1]);
    const r = Number(size[2]);
    if (c > 0 && r > 0 && c <= MAX_GRID && r <= MAX_GRID) {
      cols = c;
      rows = r;
    }
  }

  let settings: SimSettings = {};
  const cfg = p.get('cfg');
  if (cfg) {
    try {
      const parsed = JSON.parse(fromBase64Url(cfg));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settings = parsed;
    } catch {
      /* ignore malformed cfg */
    }
  }

  const stepRaw = Number(p.get('step'));
  const step = Number.isInteger(stepRaw) && stepRaw > 0 ? Math.min(stepRaw, MAX_SHARE_STEP) : undefined;

  return { config: { seed, cols, rows, settings }, step };
}

/** Keep the address bar in sync with the current run without adding history entries. */
export function replaceUrlWithRun(config: RunConfig): void {
  history.replaceState(history.state, '', buildShareUrl({ config }));
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
