/**
 * Screen-space overlay drawn on top of the pattern: grid nodes, the node under
 * the cursor, and draw-mode highlights (the node a line starts from, its
 * mirrored copies, and the neighbours a line can go to).
 *
 * Only the visible part of the grid is drawn, and nodes are skipped once a
 * cell is too small on screen for dots to be useful.
 */
import type { Renderer } from './renderer';
import { drawGround, type GroundSource } from './ground';

export interface Cell {
  row: number;
  col: number;
}

export interface OverlayState {
  showNodes: boolean;
  drawMode: boolean;
  hover: Cell | null;
  /** Where the next drawn line starts. */
  anchor: Cell | null;
  /** Mirrored copies of the anchor (symmetry drawing), anchor excluded. */
  mirrors: Cell[];
  /** Terrain or food shown on the nodes (Evolution). */
  ground?: GroundSource;
}

/** Cells smaller than this (CSS px) hide the node dots. */
const MIN_NODE_PITCH = 4;
/** Node dots fade in between MIN_NODE_PITCH and this. */
const FULL_NODE_PITCH = 12;

export const NEIGHBOURS: readonly [number, number][] = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

export function drawOverlay(ctx: CanvasRenderingContext2D, r: Renderer, s: OverlayState, colors: OverlayColors): void {
  const sp = r.cellPitch * r.view.scale;
  const rows = r.gridRows;
  const cols = r.gridCols;
  if (!rows || !cols) return;

  if (s.ground) drawGround(ctx, r, s.ground, colors.dark);

  if (s.showNodes && sp >= MIN_NODE_PITCH) {
    const w = r.canvas.clientWidth;
    const h = r.canvas.clientHeight;
    const first = r.nodeToScreen(0, 0);
    const c0 = Math.max(0, Math.floor((0 - first.x) / sp) - 1);
    const c1 = Math.min(cols - 1, Math.ceil((w - first.x) / sp) + 1);
    const r0 = Math.max(0, Math.floor((0 - first.y) / sp) - 1);
    const r1 = Math.min(rows - 1, Math.ceil((h - first.y) / sp) + 1);
    const fade = Math.min(1, (sp - MIN_NODE_PITCH) / (FULL_NODE_PITCH - MIN_NODE_PITCH));
    const size = Math.max(1.5, Math.min(5, sp * 0.16));
    const half = size / 2;
    const midRow = Math.trunc(rows / 2);
    const midCol = Math.trunc(cols / 2);
    // Two batched passes: ordinary nodes, then the middle row/column (the
    // symmetry axes, which the Java app also coloured differently).
    ctx.globalAlpha = 0.25 + 0.55 * fade;
    ctx.fillStyle = colors.node;
    ctx.beginPath();
    for (let row = r0; row <= r1; row++) {
      if (row === midRow) continue;
      const y = first.y + row * sp - half;
      for (let col = c0; col <= c1; col++) {
        if (col === midCol) continue;
        ctx.rect(first.x + col * sp - half, y, size, size);
      }
    }
    ctx.fill();
    ctx.fillStyle = colors.axis;
    ctx.beginPath();
    if (midRow >= r0 && midRow <= r1) {
      for (let col = c0; col <= c1; col++) ctx.rect(first.x + col * sp - half, first.y + midRow * sp - half, size, size);
    }
    if (midCol >= c0 && midCol <= c1) {
      for (let row = r0; row <= r1; row++) {
        if (row !== midRow) ctx.rect(first.x + midCol * sp - half, first.y + row * sp - half, size, size);
      }
    }
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  const ring = (cell: Cell, color: string, radius: number, width = 2) => {
    const p = r.nodeToScreen(cell.row, cell.col);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
  };
  const dot = (cell: Cell, color: string, radius: number) => {
    const p = r.nodeToScreen(cell.row, cell.col);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
  };
  const ringR = Math.max(4, Math.min(12, sp * 0.4));

  if (s.drawMode && s.anchor) {
    for (const [dr, dc] of NEIGHBOURS) {
      const n = { row: s.anchor.row + dr, col: s.anchor.col + dc };
      if (n.row < 0 || n.col < 0 || n.row >= rows || n.col >= cols) continue;
      dot(n, colors.candidate, Math.max(2, ringR * 0.45));
    }
    for (const m of s.mirrors) ring(m, colors.mirror, ringR, 1.5);
    dot(s.anchor, colors.anchor, Math.max(3, ringR * 0.55));
    ring(s.anchor, colors.anchor, ringR);
  }
  if (s.hover) ring(s.hover, s.drawMode ? colors.anchor : colors.hover, ringR, s.drawMode ? 2 : 1.5);
}

export interface OverlayColors {
  /** Dark canvas (decides how the ground layer blends). */
  dark: boolean;
  node: string;
  axis: string;
  hover: string;
  anchor: string;
  candidate: string;
  mirror: string;
}

export const DARK_OVERLAY_COLORS: OverlayColors = {
  dark: true,
  node: '#7c869e',
  axis: '#b4bccd',
  hover: 'rgba(140, 160, 255, 0.95)',
  anchor: '#22c55e',
  candidate: 'rgba(34, 211, 238, 0.9)',
  mirror: 'rgba(34, 197, 94, 0.6)',
};

export const DEFAULT_OVERLAY_COLORS: OverlayColors = {
  dark: false,
  node: '#5b6478',
  axis: '#2b3140',
  hover: 'rgba(80, 110, 230, 0.9)',
  anchor: '#16a34a',
  candidate: 'rgba(6, 182, 212, 0.85)',
  mirror: 'rgba(22, 163, 74, 0.55)',
};
