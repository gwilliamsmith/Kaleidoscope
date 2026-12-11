# Kaleidoscope web viewer

Vite + TypeScript page that runs the TypeScript core (`../core`) in the browser and draws it with Canvas 2D.

```sh
cd web
npm install
npm run dev       # http://localhost:5173
npm run build     # type-check + static build in dist/
npm test          # features/ unit tests
```

## Controls

- **Run:** Play/pause (Space), Step (S, `.` or Right arrow), speed slider up to 10,000 steps/s plus Max, growth mode.
- **Seed & grid:** seed number, which seed patterns may be picked (1 line, 1 pair, 2 pairs, 4 pairs, any mix),
  rows × columns, New seed (R), Restart, Add seeds (adds seed lines without clearing, Java's "coloring book seed").
- **Draw a pattern:** Draw tool (D), colour, mirror 2/4/8, health, reproduction clock, mutation, Edge line,
  Set cycle length (shows a cycle counter in the HUD), Undo (Ctrl+Z), Clear grid.
- **Rules:** Trim, Mutate colour, Mutate health, Consume, Curved lines, Depth colour step.
- **View:** line thickness, show/hide edge lines you drew, node dots (G), zoom (+/−, Q/A, wheel, pinch), Fit (F).
- **Export image:** crop to pattern, resolution 1×/2×/4×/8× (drawn sharp at any size).
- **Stats:** average line colour, per-family table and colour history, log to console.
- **Save, share & automate:** Save (Ctrl+S) and Load (also old Java `.lsv` saves), share links, auto-capture,
  scheduler (all Java event types including Place Line with a grid picker; edit, clear all, named pictures).

Grid size, rules, speed, view and draw settings are remembered in the browser between visits; a share link wins.

## How drawing works

With WebGL2 (the normal case), every line is drawn on the GPU straight into screen pixels at the current
zoom and pan, so lines stay sharp at any zoom, and exports are drawn again at the chosen resolution.
Curved lines are drawn as eight short pieces (`src/render/curves.ts`). The Canvas 2D fallback below is used
when WebGL2 is missing or software-only (`?renderer=2d` forces it); it draws visible lines directly when zoomed
in, so it stays sharp too.

Fallback: `src/render/renderer.ts` keeps an offscreen "world" canvas (one grid cell = up to 8 px). After each step,
only the 8x8-cell tiles touched by the step's added/removed lines are redrawn, then the world canvas is
blitted to the screen with the current zoom/pan, and only when something changed. Full redraws go through
the same tile path, so an incremental frame is pixel-identical to a full redraw.

## Layout

| Path | What |
| --- | --- |
| `src/app.ts` | App controller: sim, run loop, run/pause/step, implements the features' `AppHandle` |
| `src/sim/index.ts` | Link to `@kaleidoscope/core` (aliased to `../core/src`) |
| `src/render/renderer.ts` | Canvas 2D renderer, zoom/pan, PNG export |
| `src/ui/controls.ts` | Side panel, keyboard and pointer input |
| `src/features/` | Save/load, share links, auto-capture, scheduler |
| `src/render/glLines.ts`, `curves.ts` | WebGL line drawing, curved line geometry |
| `src/stats.ts`, `src/ui/stats.ts` | Line and family statistics, Stats card |
| `src/legacy.ts` | Old Java `.lsv` saves to a running sim |
| `src/prefs.ts` | Settings remembered between visits |
