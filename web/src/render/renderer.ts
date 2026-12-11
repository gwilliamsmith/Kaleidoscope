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
 * When WebGL2 is available, GlLines draws every line on the GPU straight into
 * screen pixels at the current zoom and pan, so lines stay sharp however far
 * you zoom in (see glLines.ts); the world canvas and tile path above are the
 * fallback. The fallback also switches to drawing the visible lines directly
 * once a cell is bigger on screen than in the world canvas, so it stays sharp
 * too unless very many lines are in view. Add `?renderer=2d` to the URL to force the fallback, or
 * `?renderer=webgl` to use WebGL even on a software (CPU) GPU.
 */
import { displayColor, lineColor, setDarkCanvas } from './palette';
import type { LineView, Simulation, StepDiff } from '../sim';
import { GlLines } from './glLines';
import { curveControl, isCurved } from './curves';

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
/** 2D fallback: most visible lines to draw sharp when zoomed in; past this it blits the world canvas. */
const MAX_VECTOR_LINES = 20_000;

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
  /** Line thickness multiplier (Java grew point size and stroke with zoom; this is the user's knob). */
  private _lineScale = 1;
  /** When false, edge lines the user placed are hidden (Java "Hide user-placed edges"); the grid border always shows. */
  private _showUserEdges = true;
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

  /** 'webgl' or '2d', for the HUD and debugging. */
  get backend(): 'webgl' | '2d' {
    return this.gl ? 'webgl' : '2d';
  }

  get lineCount(): number {
    return this.lines.size;
  }

  get lineScale(): number {
    return this._lineScale;
  }

  set lineScale(v: number) {
    this._lineScale = clamp(v, 0.25, 4);
    this.lineWidth = Math.max(1, this.pitch * 0.2) * this._lineScale;
    this.needsFullRedraw = true;
    this.needsPresent = true;
  }

  get showUserEdges(): boolean {
    return this._showUserEdges;
  }

  set showUserEdges(v: boolean) {
    if (v === this._showUserEdges) return;
    this._showUserEdges = v;
    this.gl?.reset([...this.lines.values()].filter((l) => !this.hidden(l)));
    this.needsFullRedraw = true;
    this.needsPresent = true;
  }

  /** A user-placed edge line while those are hidden. */
  private hidden(l: LineView): boolean {
    if (!l.edge || this._showUserEdges) return false;
    return !(this.onBorder(l.fromRow, l.fromCol) && this.onBorder(l.toRow, l.toCol));
  }

  private onBorder(r: number, c: number): boolean {
    return r === 0 || c === 0 || r === this.rows - 1 || c === this.cols - 1;
  }

  /** Load a fresh simulation: rebuild the index and redraw everything. */
  attach(sim: Simulation): void {
    const { rows, cols } = sim;
    const sizeChanged = rows !== this.rows || cols !== this.cols;
    this.rows = rows;
    this.cols = cols;
    // Guess: 8 px per cell like the Java default spacing (10) minus the point size, capped so huge grids fit in a canvas.
    this.pitch = Math.max(2, Math.min(8, Math.floor(MAX_WORLD_PX / Math.max(rows, cols))));
    this.lineWidth = Math.max(1, this.pitch * 0.2) * this._lineScale;
    if (!this.gl) {
      this.world.width = this.worldWidth;
      this.world.height = this.worldHeight;
    }

    this.lines.clear();
    this.cellLines = this.gl ? [] : Array.from({ length: rows * cols }, () => []);
    const all = [...sim.lines()].sort((a, b) => a.id - b.id);
    for (const l of all) this.indexAdd(l);
    this.gl?.reset([...this.lines.values()].filter((l) => !this.hidden(l)));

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
    this.gl?.reset([...this.lines.values()].filter((l) => !this.hidden(l)));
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
        if (!this.hidden(copy)) this.gl.add(copy);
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
      // Drawing happens in present(), at screen resolution.
      if (!this.needsFullRedraw && !this.glDirty) return;
      this.lastDirtyCells = this.needsFullRedraw ? this.rows * this.cols : 0;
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
    const { scale, x, y } = this.view;
    if (this.gl) {
      this.gl.draw({
        width: w,
        height: h,
        origin: [x * dpr, y * dpr],
        cellPx: this.pitch * scale * dpr,
        rows: this.rows,
        cols: this.cols,
        lineWidth: Math.max(0.75, this.lineWidth * scale * dpr),
        background: this.background,
        stage: this.stageColor,
      });
      ctx.drawImage(this.gl.image, 0, 0);
    } else {
      ctx.fillStyle = this.stageColor;
      ctx.fillRect(0, 0, w, h);
      if (!(scale * dpr > 1.25 && this.presentVector(ctx, w, h, dpr))) {
        // Smooth when zoomed out, crisp pixels when zoomed in.
        ctx.imageSmoothingEnabled = scale * dpr < 1;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(this.world, x * dpr, y * dpr, this.worldWidth * scale * dpr, this.worldHeight * scale * dpr);
      }
    }
    if (this.overlay) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.overlay(ctx);
    }
  }

  invalidateView(): void {
    this.needsPresent = true;
  }

  /**
   * 2D fallback when zoomed in: draw the visible lines straight onto the
   * screen so they stay sharp. Returns false (draw nothing) when too many
   * lines are in view; the caller then blits the world canvas instead.
   */
  private presentVector(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number): boolean {
    const { scale, x, y } = this.view;
    const cell = this.pitch * scale * dpr;
    const ox = x * dpr;
    const oy = y * dpr;
    const c0 = Math.floor(-ox / cell) - 1;
    const c1 = Math.ceil((w - ox) / cell) + 1;
    const r0 = Math.floor(-oy / cell) - 1;
    const r1 = Math.ceil((h - oy) / cell) + 1;
    const visible: LineView[] = [];
    for (const l of this.lines.values()) {
      if (Math.max(l.fromCol, l.toCol) < c0 || Math.min(l.fromCol, l.toCol) > c1) continue;
      if (Math.max(l.fromRow, l.toRow) < r0 || Math.min(l.fromRow, l.toRow) > r1) continue;
      if (this.hidden(l)) continue;
      visible.push(l);
      if (visible.length > MAX_VECTOR_LINES) return false;
    }
    visible.sort(drawOrder);
    const gx = Math.max(0, ox);
    const gy = Math.max(0, oy);
    ctx.fillStyle = this.background;
    ctx.fillRect(gx, gy, Math.min(w, ox + this.cols * cell) - gx, Math.min(h, oy + this.rows * cell) - gy);
    ctx.save();
    ctx.setTransform(cell, 0, 0, cell, ox, oy);
    this.strokeLines(ctx, visible, 1, Math.max(0.75, this.lineWidth * scale * dpr) / cell);
    ctx.restore();
    return true;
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
    if (this.gl) {
      // Draw the lines again at the export resolution: sharp at any scale.
      this.gl.draw({
        width: out.width,
        height: out.height,
        origin: [-sx * scale, -sy * scale],
        cellPx: p * scale,
        rows: this.rows,
        cols: this.cols,
        lineWidth: this.lineWidth * scale,
        background: this.background,
        stage: this.background,
      });
      octx.drawImage(this.gl.image, 0, 0);
      // The screen picture was replaced by the export one; draw it again next frame.
      this.needsPresent = true;
    } else if (scale === 1) {
      octx.imageSmoothingEnabled = false;
      octx.drawImage(this.world, sx, sy, sw, sh, 0, 0, out.width, out.height);
    } else {
      octx.fillStyle = this.background;
      octx.fillRect(0, 0, out.width, out.height);
      octx.setTransform(scale, 0, 0, scale, -sx * scale, -sy * scale);
      const all = [...this.lines.values()].filter((l) => !this.hidden(l)).sort(drawOrder);
      this.strokeLines(octx, all);
    }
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
    if (isCurved(l)) {
      // A curve bows into the cells around its ends.
      for (const [r0, c0] of [[l.fromRow, l.fromCol], [l.toRow, l.toCol]]) {
        for (let r = Math.max(0, r0 - 1); r <= Math.min(this.rows - 1, r0 + 1); r++) {
          for (let cc = Math.max(0, c0 - 1); cc <= Math.min(c - 1, c0 + 1); cc++) this.dirty.add(r * c + cc);
        }
      }
      return;
    }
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

  /**
   * Stroke lines in a space where one cell is `p` units wide (world pixels by
   * default, or 1 when the caller's transform is in cells).
   */
  private strokeLines(g: CanvasRenderingContext2D, lines: readonly LineView[], p = this.pitch, width = this.lineWidth): void {
    const half = p / 2;
    g.lineWidth = width;
    g.lineCap = 'round';
    // One stroke per line (not batched) so a dirty-cell redraw composites
    // exactly like a full redraw.
    for (const l of lines) {
      if (this.hidden(l)) continue;
      g.strokeStyle = hex(lineColor(l));
      g.lineWidth = width * (l.thickness ?? 1);
      g.beginPath();
      g.moveTo(l.fromCol * p + half, l.fromRow * p + half);
      const c = curveControl(l);
      if (c) g.quadraticCurveTo(c[0] * p + half, c[1] * p + half, l.toCol * p + half, l.toRow * p + half);
      else g.lineTo(l.toCol * p + half, l.toRow * p + half);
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
