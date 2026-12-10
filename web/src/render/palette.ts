/**
 * Display colours for lines. The sim's colours stay untouched (saves, golden
 * tests); this only changes what is drawn. On the dark canvas, near-black
 * lines (borders, seeds, the Java default black) are drawn light instead,
 * since black on a dark grid would be invisible.
 */
let darkCanvas = false;

export function setDarkCanvas(on: boolean): void {
  darkCanvas = on;
}

export function isDarkCanvas(): boolean {
  return darkCanvas;
}

/** 0xRRGGBB as it should be drawn on the current canvas. */
export function displayColor(color: number): number {
  const c = color & 0xffffff;
  if (!darkCanvas) return c;
  const r = (c >> 16) & 255;
  const g = (c >> 8) & 255;
  const b = c & 255;
  // Near-black: flip to a soft white, keeping any slight tint.
  if (Math.max(r, g, b) < 72) return ((232 - r) << 16) | ((234 - g) << 8) | (240 - b);
  return c;
}
