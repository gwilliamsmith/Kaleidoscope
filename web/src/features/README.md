# Save, share, auto-capture and scheduler (web)

Browser versions of the Java app's extras, written against a small interface
(`types.ts`) so they don't depend on the internals of the TypeScript core
(`core/`) or the viewer.

| File | Replaces (Java) | What it does |
| --- | --- | --- |
| `save.ts` | `SaveStateActionListener`, `LoadStateActionListener` (.lsv) | Versioned JSON save file: run config, core snapshot (incl. RNG state), schedule, camera options, view. Also parses old `.lsv` files. |
| `share.ts` | (new) | `?seed=…&size=COLSxROWS&step=N&cfg=…` links that replay a run. |
| `camera.ts` | `Camera`, `Graph.checkPicture` | Auto-capture when growth stalls, same cooldown logic as Java. Saves to a picked folder (Chromium) or an in-page gallery. |
| `scheduler.ts` | `EventScheduler`, `Events/*` | Events as plain data so they can be saved. |
| `features.ts` | | Glue: `afterStep()`, save/load, share link. |
| `panel.ts` | Swing menus/forms | Plain-DOM controls. |

Dropped: the MySQL statistics logger (`GatherStatisticsEvent`, `DatabaseConnectListener`).

## Hooking it up in the viewer

```ts
const f = new Features(app);              // app implements AppHandle
const fromLink = Features.fromUrl({ cols: 120, rows: 80 });
f.startRun(fromLink?.config ?? { seed: randomSeed(), cols: 120, rows: 80, settings: {} }, fromLink?.step);
// in the run loop, after every sim.step():
f.afterStep();
mountFeaturesPanel(controlsEl, f);
```

`AppHandle.captureImage()` must read the canvas pixels synchronously (before
the next step runs) even though PNG encoding is async.

## Guesses to confirm

- Settings travel in the link as base64url JSON (`cfg`) since the core owns the settings list.
- `step=` in a link fast-forwards the recipient, capped at 100,000 steps.
- Captures go to an in-page gallery (last 48) unless a folder is picked; there is no zip download yet.
- The "output statistics" event logs to the console until the core exposes per-family stats.
- "Place line" events can be loaded from saves but not yet created from the panel (needs a grid picker).
- `.lsv` files are parsed but can't be loaded until the core can build a snapshot from plain lines.
- The stall-capture cooldown (`cycleSteps`) is kept per run, like Java, and resets when a new run starts.
