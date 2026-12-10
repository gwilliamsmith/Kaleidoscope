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

Play/pause (Space), Step (S), speed slider (0.5 to 240 steps/s, log scale), growth mode, seed number and
symmetry (1/2/4/8 or any), grid size, Reseed (R), Restart with the same seed, zoom (+/-, wheel, pinch),
drag to pan, Fit (F or double-click), Save PNG (whole grid, or cropped to the pattern). Save/load, share
links, auto-capture and the scheduler come from `src/features/`.

## How drawing works

`src/render/renderer.ts` keeps an offscreen "world" canvas (one grid cell = up to 8 px). After each step,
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
