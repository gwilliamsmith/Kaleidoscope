/**
 * Stats card: average line colour (Java "Show average connection color"),
 * a per-family table (Java Output Statistics) and each family's average
 * colour over time (Java family colour gradients, Ctrl+F).
 *
 * Only computed while the card is open, at most a few times a second, so it
 * costs nothing at full speed when closed.
 */
import type { App } from '../app';
import { ColorHistory, computeStats, hexColor, type LineStats } from '../stats';
import { displayColor } from '../render/palette';

/** Swatches follow the canvas: near-black lines show light on the dark canvas. */
const shown = (c: number) => hexColor(displayColor(c));

const REFRESH_MS = 250;
const MAX_ROWS = 8;

export function mountStats(app: App, card: HTMLDetailsElement, body: HTMLElement): void {
  const history = new ColorHistory();
  let last = 0;
  let lastSim = app.sim;
  let lastStep = -1;

  body.innerHTML = `
    <div class="stats-avg"><span class="swatch" id="avg-swatch"></span><span id="avg-text">No lines yet</span></div>
    <table class="fam-table">
      <thead><tr><th>Family</th><th class="num">Lines</th><th class="num">Share</th><th class="num">Life</th><th>Colour over time</th></tr></thead>
      <tbody id="fam-rows"></tbody>
    </table>
    <p class="stats-note">Family 0 is the seed lines. Each line you draw starts a new family. Colour history is sampled while this card is open.</p>
    <div class="row"><button id="stats-log" title="Print every family's statistics to the browser console, like the Java Output Statistics event">Log all to console</button></div>`;
  const swatch = body.querySelector('#avg-swatch') as HTMLElement;
  const avgText = body.querySelector('#avg-text') as HTMLElement;
  const rows = body.querySelector('#fam-rows') as HTMLElement;
  (body.querySelector('#stats-log') as HTMLButtonElement).addEventListener('click', () => logStats(app));

  const render = (s: LineStats) => {
    if (s.averageColor === null) {
      swatch.style.background = 'transparent';
      avgText.textContent = 'No lines yet';
    } else {
      swatch.style.background = shown(s.averageColor);
      avgText.textContent = `Average of ${s.lines.toLocaleString()} lines: ${hexColor(s.averageColor)}`;
    }
    rows.replaceChildren(
      ...s.families.slice(0, MAX_ROWS).map((f) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td><span class="swatch sm" style="background:${shown(f.averageColor)}"></span> ${f.family}</td>
          <td class="num">${f.lines.toLocaleString()}</td>
          <td class="num">${(f.proportion * 100).toFixed(1)}%</td>
          <td class="num" title="Average lifespan ± deviation">${f.averageLifespan.toFixed(0)}±${f.lifespanDeviation.toFixed(0)}</td>
          <td></td>`;
        tr.lastElementChild!.append(strip(history.samples.get(f.family) ?? []));
        return tr;
      }),
    );
    if (s.families.length > MAX_ROWS) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="5" class="stats-note">…and ${s.families.length - MAX_ROWS} more families</td>`;
      rows.append(tr);
    }
  };

  const tick = () => {
    if (app.sim !== lastSim) {
      lastSim = app.sim;
      history.clear();
      lastStep = -1;
    }
    if (!card.open) return;
    const now = performance.now();
    const step = app.sim.stepCount;
    if (now - last < REFRESH_MS && step === lastStep) return;
    if (now - last < REFRESH_MS && app.isRunning()) return;
    last = now;
    lastStep = step;
    const s = computeStats(app.sim.lines());
    history.record(step, s);
    render(s);
  };
  app.onChange(tick);
  card.addEventListener('toggle', () => {
    last = 0;
    tick();
  });
}

function strip(samples: { color: number }[]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.className = 'fam-strip';
  c.width = Math.max(1, samples.length);
  c.height = 1;
  const g = c.getContext('2d');
  if (g) {
    samples.forEach((s, i) => {
      g.fillStyle = shown(s.color);
      g.fillRect(i, 0, 1, 1);
    });
  }
  c.title = samples.length ? `${samples.length} samples` : 'No samples yet';
  return c;
}

/** Java OutputStatisticsEvent: one line per family on the console. Returns the stats. */
export function logStats(app: App): LineStats {
  const s = computeStats(app.sim.lines());
  console.info(`[stats] step ${app.sim.stepCount}: ${s.lines} lines, average colour ${s.averageColor === null ? '-' : hexColor(s.averageColor)}`);
  console.table(
    s.families.map((f) => ({
      family: f.family,
      members: f.lines,
      proportion: +f.proportion.toFixed(4),
      averageLifespan: +f.averageLifespan.toFixed(2),
      lifespanVariation: +f.lifespanVariance.toFixed(2),
      lifespanDeviation: +f.lifespanDeviation.toFixed(2),
      meanDeviation: +f.meanDeviation.toFixed(2),
      averageColor: hexColor(f.averageColor),
    })),
  );
  app.notify?.(`Step ${app.sim.stepCount.toLocaleString()}: stats for ${s.families.length} families written to the browser console.`);
  return s;
}
