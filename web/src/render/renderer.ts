/**
 * Canvas 2D renderer.
 *
 * The pattern is drawn once into an offscreen "world" canvas (one cell = `pitch`
 * world pixels). After each step only the cells touched by the StepDiff are
 * redrawn there: each dirty cell's box is cleared and every line that can reach
 * it (lines incident to the cell or its 8 neighbours) is redrawn in id order,
 * so the result matches a full redraw pixel for pixel (see drawDirty).
 *
 * The on-screen canvas just blits the world canvas with the current zoom/pan,
 * and only when something changed.
 *
 * When WebGL2 is available the world canvas is drawn by GlLines instead (every
 * line redrawn on the GPU each flush, see glLines.ts); the tile path above is the
 * fallback. Add `?renderer=2d` to the URL to force the fallback, or
 * `?renderer=webgl` to use WebGL even on a software (CPU) GPU.
 */
import { displayColor, setDarkCanvas } from './palette';
import type { LineView, Simulation, StepDiff } from '../sim';
import { GlLines } from './glLines';

export interface View {
  /** Screen CSS pixels per world pixel. */
  scale: number;
  /** Screen CSS pixel position of the world origin. */
  x: number;
  y: number;
}

const MAX_WORLD_PX = 4096;
const MIN_SCALE = 0.05;
const MAX_SCALE = 40;
/** Dirty cells are redrawn in square tiles of this many cells. */
const TILE = 8;
/** Scratch margin in cells around a tile; see drawDirty(). */
const MARGIN = 2;

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private world: HTMLCanvasElement;
  /** Set when the world canvas is drawn by the 2D tile path. */
  private wctx: CanvasRenderingContext2D | null = null;
  /** Set when the world canvas is drawn by WebGL. */
  private gl: GlLines | null = null;
  /** Scratch canvas for dirty-cell redraws, see drawDirty(). */
  private readonly scratch: HTMLCanvasElement;
  private readonly sctx: CanvasRenderingContext2D;

  private rows = 0;
  private cols = 0;
  /** World pixels per cell. */
  private pitch = 8;
  private lineWidth = 1.5;
  background = '#ffffff';
  /** Colour around the grid on screen (the "table" the pattern sits on). */
  stageColor = '#e9e9ee';
  /**
   * Drawn on top of the blitted pattern each present, in CSS pixels
   * (grid nodes, hover and draw-mode highlights; see overlay.ts).
   */
  overlay?: (ctx: CanvasRenderingContext2D) => void;

  /** Renderer-side index of live lines, rebuilt from diffs. */
  private readonly lines = new Map<number, LineView>();
  private cellLines: LineView[][] = [];

  private readonly dirty = new Set<number>();
  /** WebGL path: lines changed since the last flush. */
  private glDirty = false;
  private needsFullRedraw = true;
  private needsPresent = true;

  view: View = { scale: 1, x: 0, y: 0 };
  /** Stats for the HUD. */
  lastDirtyCells = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D not supported');
    this.ctx = ctx;
    this.world = document.createElement('canvas');
    const pick = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('renderer') : null;
    this.gl = pick === '2d' ? null : GlLines.create(pick === 'webgl');
    if (!this.gl) this.use2d();
    this.scratch = document.createElement('canvas');
    const sctx = this.scratch.getContext('2d', { alpha: false });
    if (!sctx) throw new Error('Canvas 2D not supported');
    this.sctx = sctx;
  }

  get worldWidth(): number {
    return this.cols * this.pitch;
  }

  get worldHeight(): number {
    return this.rows * this.pitch;
  }

  /** World pixels per cell. */
  get cellPitch(): number {
    return this.pitch;
  }

  get gridRows(): number {
    return this.rows;
  }

  get gridCols(): number {
    return this.cols;
  }

  /** Screen (CSS px) centre of a grid node. */
  nodeToScreen(row: number, col: number): { x: number; y: number } {
    const { scale, x, y } = this.view;
    const half = this.pitch / 2;
    return { x: x + (col * this.pitch + half) * scale, y: y + (row * this.pitch + half) * scale };
  }

  /** The pattern picture at world resolution. */
  private get worldImage(): CanvasImageSource {
    return this.gl ? this.gl.image : this.world;
  }

  /** 'webgl' or '2d', for the HUD and debugging. */
  get backend(): 'webgl' | '2d' {
    return this.gl ? 'webgl' : '2d';
  }

  get lineCount(): number {
    return this.lines.size;
  }

  /** Load a fresh simulation: rebuild the index and redraw everything. */
  attach(sim: Simulation): void {
    const { rows, cols } = sim;
    const sizeChanged = rows !== this.rows || cols !== this.cols;
    this.rows = rows;
    this.cols = cols;
    // Guess: 8 px per cell like the Java default spacing (10) minus the point size, capped so huge grids fit in a canvas.
    this.pitch = Math.max(2, Math.min(8, Math.floor(MAX_WORLD_PX / Math.max(rows, cols))));
    this.lineWidth = Math.max(1, this.pitch * 0.2);
    if (this.gl) {
      this.gl.resize(this.worldWidth, this.worldHeight);
    } else {
      this.world.width = this.worldWidth;
      this.world.height = this.worldHeight;
    }

    this.lines.clear();
    this.cellLines = this.gl ? [] : Array.from({ length: rows * cols }, () => []);
    const all = [...sim.lines()].sort((a, b) => a.id - b.id);
    for (const l of all) this.indexAdd(l);
    this.gl?.reset(this.lines.values());

    this.dirty.clear();
    this.needsFullRedraw = true;
    if (sizeChanged) this.fit();
    this.needsPresent = true;
  }

  /**
   * Switch the pattern between the light (Java-style white) and dark canvas.
   * Redraws everything; near-black lines are drawn light on the dark canvas.
   */
  setCanvasTheme(dark: boolean, background: string): void {
    setDarkCanvas(dark);
    this.background = background;
    this.gl?.reset(this.lines.values());
    this.glDirty = true;
    this.needsFullRedraw = true;
    this.needsPresent = true;
  }

  /** Record a step's changes. Drawing happens in flush(). */
  applyDiff(diff: StepDiff): void {
    if (this.gl) {
      for (const l of diff.removed) {
        if (this.lines.delete(l.id)) this.gl.remove(l);
      }
      for (const l of diff.added) {
        const copy = { ...l };
        this.lines.set(l.id, copy);
        this.gl.add(copy);
      }
      if (diff.removed.length || diff.added.length) this.glDirty = true;
      return;
    }
    for (const l of diff.removed) {
      this.indexRemove(l);
      this.markLine(l);
    }
    for (const l of diff.added) {
      this.indexAdd(l);
      this.markLine(l);
    }
  }

  /** Redraw dirty cells into the world canvas. */
  flush(): void {
    if (this.gl?.isLost) this.fallBackTo2d();
    if (this.gl) {
      if (!this.needsFullRedraw && !this.glDirty) return;
      this.lastDirtyCells = this.needsFullRedraw ? this.rows * this.cols : 0;
      this.gl.draw(this.worldWidth, this.worldHeight, this.pitch, this.lineWidth, this.background);
      this.needsFullRedraw = false;
      this.glDirty = false;
      this.needsPresent = true;
      return;
    }
    const total = this.rows * this.cols;
    this.lastDirtyCells = this.needsFullRedraw ? total : this.dirty.size;
    if (this.needsFullRedraw) {
      this.drawAll();
    } else if (this.dirty.size > 0) {
      this.drawDirty();
    } else {
      return;
    }
    this.needsFullRedraw = false;
    this.dirty.clear();
    this.needsPresent = true;
  }

  /** Blit the world canvas to the screen if anything changed. */
  present(force = false): void {
    if (!force && !this.needsPresent) return;
    this.needsPresent = false;
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.stageColor;
    ctx.fillRect(0, 0, w, h);
    const { scale, x, y } = this.view;
    // Crisp pixels when zoomed in, smooth when zoomed out.
    ctx.imageSmoothingEnabled = scale * dpr < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.worldImage, x * dpr, y * dpr, this.worldWidth * scale * dpr, this.worldHeight * scale * dpr);
    if (this.overlay) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.overlay(ctx);
    }
  }

  invalidateView(): void {
    this.needsPresent = true;
  }

  // ------------------------------------------------------------- zoom & pan

  /** Extra space (CSS px) fit() keeps clear, e.g. for toolbars floating over the canvas. */
  fitInsets = { top: 0, right: 0, bottom: 0, left: 0 };

  fit(): void {
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 600;
    const margin = 16;
    const ins = this.fitInsets;
    const aw = cw - ins.left - ins.right - margin * 2;
    const ah = ch - ins.top - ins.bottom - margin * 2;
    const scale = clamp(Math.min(aw / this.worldWidth, ah / this.worldHeight), MIN_SCALE, MAX_SCALE);
    this.view = {
      scale,
      x: ins.left + margin + (aw - this.worldWidth * scale) / 2,
      y: ins.top + margin + (ah - this.worldHeight * scale) / 2,
    };
    this.needsPresent = true;
  }

  /** Zoom by `factor` keeping the screen point (sx, sy) fixed. */
  zoomAt(factor: number, sx: number, sy: number): void {
    const { scale, x, y } = this.view;
    const next = clamp(scale * factor, MIN_SCALE, MAX_SCALE);
    const k = next / scale;
    this.view = { scale: next, x: sx - (sx - x) * k, y: sy - (sy - y) * k };
    this.needsPresent = true;
  }

  zoomCenter(factor: number): void {
    this.zoomAt(factor, this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
  }

  panBy(dx: number, dy: number): void {
    this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy };
    this.needsPresent = true;
  }

  /** Grid cell under a screen point, or null. */
  cellAt(sx: number, sy: number): { row: number; col: number } | null {
    const wx = (sx - this.view.x) / this.view.scale;
    const wy = (sy - this.view.y) / this.view.scale;
    const col = Math.floor(wx / this.pitch);
    const row = Math.floor(wy / this.pitch);
    if (row < 0 || col < 0 || row >= this.rows || col >= this.cols) return null;
    return { row, col };
  }

  // ----------------------------------------------------------------- export

  /**
   * PNG at world resolution (`scale` multiplies it).
   *
   * Default: the grid from the first node to the last, like the Java
   * Canvas.produceTrimmedImage (no window margins or HUD text).
   * With `cropToPattern`: only the area the growth covers (border lines
   * ignored), plus a one-cell margin.
   *
   * The pixels are copied synchronously; only PNG encoding is async, so the
   * image is of the current step even if the sim keeps running.
   */
  toBlob(opts: { cropToPattern?: boolean; scale?: number } = {}): Promise<Blob> {
    this.flush();
    const scale = opts.scale ?? 1;
    const p = this.pitch;
    const half = Math.floor(p / 2);
    let sx = half;
    let sy = half;
    let sw = this.worldWidth - p;
    let sh = this.worldHeight - p;
    if (opts.cropToPattern) {
      const b = this.bounds();
      if (b) {
        sx = Math.max(0, (b.minCol - 1) * p);
        sy = Math.max(0, (b.minRow - 1) * p);
        sw = Math.min(this.worldWidth, (b.maxCol + 2) * p) - sx;
        sh = Math.min(this.worldHeight, (b.maxRow + 2) * p) - sy;
      }
    }
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(sw * scale));
    out.height = Math.max(1, Math.round(sh * scale));
    const octx = out.getContext('2d');
    if (!octx) throw new Error('Canvas 2D not supported');
    octx.imageSmoothingEnabled = false;
    octx.drawImage(this.worldImage, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return new Promise((resolve, reject) =>
      out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encode failed'))), 'image/png'),
    );
  }

  /** Bounding box (in cells) of all non-border lines, or null if there are none. */
  bounds(): { minRow: number; minCol: number; maxRow: number; maxCol: number } | null {
    let minRow = Infinity;
    let minCol = Infinity;
    let maxRow = -Infinity;
    let maxCol = -Infinity;
    const grow = (r: number, c: number) => {
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
    };
    for (const l of this.lines.values()) {
      if (l.edge) continue;
      grow(l.fromRow, l.fromCol);
      grow(l.toRow, l.toCol);
    }
    return minRow === Infinity ? null : { minRow, minCol, maxRow, maxCol };
  }

  // -------------------------------------------------------------- internals

  private use2d(): void {
    const wctx = this.world.getContext('2d', { alpha: false });
    if (!wctx) throw new Error('Canvas 2D not supported');
    this.wctx = wctx;
  }

  /** The GPU context was lost: switch to the Canvas 2D tile path for good. */
  private fallBackTo2d(): void {
    this.gl = null;
    const fresh = document.createElement('canvas');
    fresh.width = this.worldWidth;
    fresh.height = this.worldHeight;
    this.world = fresh;
    this.use2d();
    const lines = [...this.lines.values()];
    this.lines.clear();
    this.cellLines = Array.from({ length: this.rows * this.cols }, () => []);
    for (const l of lines) this.indexAdd(l);
    this.dirty.clear();
    this.needsFullRedraw = true;
  }

  private indexAdd(l: LineView): void {
    const copy = { ...l };
    this.lines.set(l.id, copy);
    if (this.gl) return;
    this.cellLines[l.fromRow * this.cols + l.fromCol].push(copy);
    this.cellLines[l.toRow * this.cols + l.toCol].push(copy);
  }

  private indexRemove(l: LineView): void {
    const existing = this.lines.get(l.id);
    if (!existing) return;
    this.lines.delete(l.id);
    unlist(this.cellLines[l.fromRow * this.cols + l.fromCol], existing);
    unlist(this.cellLines[l.toRow * this.cols + l.toCol], existing);
  }

  /** A line touches the boxes of both endpoints, and a diagonal also grazes the two corner-sharing cells. */
  private markLine(l: LineView): void {
    const c = this.cols;
    this.dirty.add(l.fromRow * c + l.fromCol);
    this.dirty.add(l.toRow * c + l.toCol);
    if (l.fromRow !== l.toRow && l.fromCol !== l.toCol) {
      this.dirty.add(l.fromRow * c + l.toCol);
      this.dirty.add(l.toRow * c + l.fromCol);
    }
  }

  /** Full redraw uses the same tile path as incremental redraws, so the two always agree. */
  private drawAll(): void {
    const tilesAcross = Math.ceil(this.cols / TILE);
    const tilesDown = Math.ceil(this.rows / TILE);
    const all = new Set<number>();
    for (let t = 0; t < tilesAcross * tilesDown; t++) all.add(t);
    this.drawTiles(all);
  }

  private drawDirty(): void {
    const c = this.cols;
    const tilesAcross = Math.ceil(c / TILE);
    const tiles = new Set<number>();
    for (const cell of this.dirty) {
      tiles.add(Math.floor(Math.floor(cell / c) / TILE) * tilesAcross + Math.floor((cell % c) / TILE));
    }
    this.drawTiles(tiles);
  }

  /**
   * Redraw whole TILE x TILE cell tiles. Dirty tiles in the same tile row are
   * merged into runs (gaps of one tile are filled in), and each run is drawn
   * into a scratch canvas with every line that can reach it (lines incident to
   * the run or the one-cell ring around it), then copied into the world canvas
   * with one drawImage. drawImage calls were the main cost, so fewer, wider
   * copies matter more than drawing a few extra cells.
   *
   * Why not just clip in the world canvas: Chromium anti-aliases clipped
   * strokes (and strokes on different canvases) slightly differently, so a
   * clipped redraw left faint seams. Drawing every tile, in full redraws too,
   * through this one path makes each pixel depend only on the lines that reach
   * it (drawn in the same order, at an offset that is a whole number of
   * pixels), so incremental frames match a full redraw exactly. The two-cell
   * margin keeps lines off the scratch canvas edge.
   */
  private drawTiles(tiles: Iterable<number>): void {
    const p = this.pitch;
    const c = this.cols;
    const tilesAcross = Math.ceil(c / TILE);
    const width = (tilesAcross * TILE + 2 * MARGIN) * p;
    const height = (TILE + 2 * MARGIN) * p;
    if (this.scratch.width !== width || this.scratch.height !== height) {
      this.scratch.width = width;
      this.scratch.height = height;
    }
    // Tile row -> sorted tile columns.
    const byRow = new Map<number, number[]>();
    for (const tile of tiles) {
      const tr = Math.floor(tile / tilesAcross);
      let cols = byRow.get(tr);
      if (!cols) byRow.set(tr, (cols = []));
      cols.push(tile - tr * tilesAcross);
    }
    const s = this.sctx;
    const wctx = this.wctx!;
    wctx.imageSmoothingEnabled = false;
    const seen = new Set<number>();
    const nearby: LineView[] = [];
    for (const [tr, tcs] of byRow) {
      tcs.sort((a, b) => a - b);
      let i = 0;
      while (i < tcs.length) {
        let j = i;
        while (j + 1 < tcs.length && tcs[j + 1] - tcs[j] <= 2) j++;
        const row0 = tr * TILE;
        const col0 = tcs[i] * TILE;
        const row1 = Math.min(this.rows, row0 + TILE);
        const col1 = Math.min(c, (tcs[j] + 1) * TILE);
        i = j + 1;
        seen.clear();
        nearby.length = 0;
        for (let r = Math.max(0, row0 - 1); r < Math.min(this.rows, row1 + 1); r++) {
          for (let cc = Math.max(0, col0 - 1); cc < Math.min(c, col1 + 1); cc++) {
            for (const l of this.cellLines[r * c + cc]) {
              if (!seen.has(l.id)) {
                seen.add(l.id);
                nearby.push(l);
              }
            }
          }
        }
        nearby.sort(drawOrder);
        const w = (col1 - col0) * p;
        const h = (row1 - row0) * p;
        s.setTransform(1, 0, 0, 1, 0, 0);
        s.fillStyle = this.background;
        s.fillRect(0, 0, w + 2 * MARGIN * p, height);
        s.setTransform(1, 0, 0, 1, (MARGIN - col0) * p, (MARGIN - row0) * p);
        this.strokeLines(s, nearby);
        wctx.drawImage(this.scratch, MARGIN * p, MARGIN * p, w, h, col0 * p, row0 * p, w, h);
      }
    }
  }

  private strokeLines(g: CanvasRenderingContext2D, lines: readonly LineView[]): void {
    const half = this.pitch / 2;
    const p = this.pitch;
    g.lineWidth = this.lineWidth;
    g.lineCap = 'round';
    // One stroke per line (not batched) so a dirty-cell redraw composites
    // exactly like a full redraw.
    for (const l of lines) {
      g.strokeStyle = hex(l.color);
      g.beginPath();
      g.moveTo(l.fromCol * p + half, l.fromRow * p + half);
      g.lineTo(l.toCol * p + half, l.toRow * p + half);
      g.stroke();
    }
  }
}

/** Java draws the grid border ("edge") lines after everything else; otherwise oldest first. */
function drawOrder(a: LineView, b: LineView): number {
  return Number(a.edge) - Number(b.edge) || a.id - b.id;
}

function unlist(list: LineView[], l: LineView): void {
  const i = list.indexOf(l);
  if (i < 0) return;
  // Order within a cell doesn't matter: drawTiles sorts before drawing.
  list[i] = list[list.length - 1];
  list.pop();
}

function hex(color: number): string {
  return '#' + displayColor(color).toString(16).padStart(6, '0');
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
