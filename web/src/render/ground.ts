/**
 * Ground layer: colours each grid node by Evolution terrain or food, as a soft
 * tile centred on the node, drawn over the pattern but blended so lines stay on
 * top: on a dark canvas it keeps the lighter of tile and pixel ("lighten"), on
 * a light canvas the darker ("darken"), so it mostly tints the empty background.
 */
import type { Renderer } from './renderer';

export type GroundMode = 'off' | 'terrain' | 'food' | 'density';

export interface GroundSource {
  mode: GroundMode;
  /** Value 0..1 at a node, or null where there is nothing to show (e.g. no terrain yet). */
  sample: (row: number, col: number) => number | null;
  /** 0xRRGGBB for a value. */
  color: (t: number) => number;
}

let canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
let image: ImageData | null = null;

function surface(cols: number, rows: number): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  if (!canvas || canvas.width !== cols || canvas.height !== rows) {
    canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cols, rows) : Object.assign(document.createElement('canvas'), { width: cols, height: rows });
    image = null;
  }
  return canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
}

/** Draws the ground layer for the whole grid (cheap: one pixel per node, scaled up). Returns false if nothing to show. */
export function drawGround(ctx: CanvasRenderingContext2D, r: Renderer, src: GroundSource, dark: boolean): boolean {
  const rows = r.gridRows;
  const cols = r.gridCols;
  if (src.mode === 'off' || !rows || !cols) return false;
  const g = surface(cols, rows);
  if (!g || !canvas) return false;
  if (!image) image = g.createImageData(cols, rows);
  const px = image.data;
  let any = false;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = (row * cols + col) * 4;
      const v = src.sample(row, col);
      if (v == null) {
        px[i + 3] = 0;
        continue;
      }
      any = true;
      let c = src.color(Math.max(0, Math.min(1, v)));
      let red = (c >> 16) & 255;
      let grn = (c >> 8) & 255;
      let blu = c & 255;
      // Keep tiles dimmer than lines on dark, paler than lines on light.
      if (dark) {
        red = Math.round(red * 0.5);
        grn = Math.round(grn * 0.5);
        blu = Math.round(blu * 0.5);
      } else {
        red = Math.round(255 - (255 - red) * 0.45);
        grn = Math.round(255 - (255 - grn) * 0.45);
        blu = Math.round(255 - (255 - blu) * 0.45);
      }
      c = 0;
      px[i] = red;
      px[i + 1] = grn;
      px[i + 2] = blu;
      px[i + 3] = 255;
    }
  }
  if (!any) return false;
  g.putImageData(image, 0, 0);
  const sp = r.cellPitch * r.view.scale;
  const o = r.nodeToScreen(0, 0);
  ctx.save();
  ctx.globalCompositeOperation = dark ? 'lighten' : 'darken';
  ctx.imageSmoothingEnabled = sp < 6; // blend when zoomed out, crisp tiles per node when zoomed in
  ctx.drawImage(canvas as CanvasImageSource, o.x - sp / 2, o.y - sp / 2, cols * sp, rows * sp);
  ctx.restore();
  return true;
}
