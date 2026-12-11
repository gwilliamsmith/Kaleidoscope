/**
 * Curved lines (Java Canvas.curveEnabled / QuadCurve2D).
 *
 * Java stores a direction (1 = curved, 0 = straight) and a severity
 * (0.1 to 1.1) on each line when curves are on. Its drawing code bent each
 * line by up to a quarter of the node spacing, but measured the bend from the
 * start node and had a row/column mix-up, so curves came out lopsided. Here a
 * curved line bows sideways from its midpoint by severity x CURVE_BEND cells,
 * always to the left of the from -> to direction, which keeps the same
 * randomness and keeps mirrored patterns mirrored.
 */
import type { LineView } from '../sim';

/** Bow at severity 1, in cells. */
export const CURVE_BEND = 0.3;
/** Straight pieces a curve is drawn with on the GPU. */
export const CURVE_SEGMENTS = 8;

export function isCurved(l: Pick<LineView, 'curveDirection' | 'curveSeverity'>): boolean {
  return l.curveDirection !== 0 && l.curveSeverity > 0;
}

/** Control point of the quadratic curve, in cell units (column, row), or null for a straight line. */
export function curveControl(l: LineView): [number, number] | null {
  if (!isCurved(l)) return null;
  const dx = l.toCol - l.fromCol;
  const dy = l.toRow - l.fromRow;
  const len = Math.hypot(dx, dy) || 1;
  // A quadratic's midpoint sits halfway to its control point, so double the bow.
  const k = (2 * CURVE_BEND * l.curveSeverity) / len;
  return [(l.fromCol + l.toCol) / 2 - dy * k, (l.fromRow + l.toRow) / 2 + dx * k];
}

/**
 * Points along a curved line as [x0, y0, x1, y1, ...] in cell units
 * (CURVE_SEGMENTS + 1 points), or null for a straight line.
 */
export function curvePoints(l: LineView): number[] | null {
  const c = curveControl(l);
  if (!c) return null;
  const out: number[] = [];
  for (let i = 0; i <= CURVE_SEGMENTS; i++) {
    const t = i / CURVE_SEGMENTS;
    const u = 1 - t;
    out.push(u * u * l.fromCol + 2 * u * t * c[0] + t * t * l.toCol, u * u * l.fromRow + 2 * u * t * c[1] + t * t * l.toRow);
  }
  return out;
}
