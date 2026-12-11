/**
 * Evolution card: colour lens, speciation threshold, mutation size, fights,
 * and live population charts (gene averages over time, family tree).
 * Population stats are only computed while the card is open.
 */
import type { App } from '../app';
import { savePrefs, loadPrefs } from '../prefs';
import { GENES, HUE_WHEEL, genomeColor, hsl, type SeekRange } from '../sim';
import { setLineLens, displayColor } from '../render/palette';
import { LENSES, familyColor, fitRange, fitRgb, rgb, setTerrainSource, setFamilySource, setFoodSource, familyTreeRows, gradient, populationStats, type GeneSample, type LensKey } from '../evolution';
import { hexColor } from '../stats';

const REFRESH_MS = 300;
const MAX_SAMPLES = 300;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const shown = (c: number) => hexColor(displayColor(c));

export function mountEvolution(app: App, card: HTMLDetailsElement): void {
  const lensSel = $<HTMLSelectElement>('evo-lens');
  const legend = $('evo-legend');
  const threshold = $<HTMLInputElement>('evo-threshold');
  const thresholdOut = $<HTMLOutputElement>('evo-threshold-out');
  const size = $<HTMLInputElement>('evo-size');
  const sizeOut = $<HTMLOutputElement>('evo-size-out');
  const fights = $<HTMLInputElement>('evo-fights');
  const modeHint = $('evo-mode-hint');
  const pop = $('evo-pop');

  for (const l of LENSES) lensSel.add(new Option(l.label, l.key));
  setTerrainSource((r, c) => app.sim.terrainAt(r, c));
  setFamilySource((f) => app.sim.familyColor(f));
  setFoodSource((r, c) => app.sim.evoFoodAt(r, c), () => app.sim.evoFoodTop);
  const rgbBox = $('evo-rgb');
  const wheel = $('evo-wheel');
  const rgbSelects = [...rgbBox.querySelectorAll('select')];
  const savedRgb = loadPrefs().evoRgb;
  rgbSelects.forEach((sel, k) => {
    for (const g of GENES) sel.add(new Option(g.label, g.key));
    const saved = GENES.findIndex((g) => g.key === savedRgb?.[k]);
    if (saved >= 0) rgb.genes[k] = saved;
    sel.value = GENES[rgb.genes[k]].key;
    sel.addEventListener('change', () => {
      rgb.genes[k] = GENES.findIndex((g) => g.key === sel.value);
      savePrefs({ evoRgb: rgb.genes.map((i) => GENES[i].key) });
      setLens('rgb');
    });
  });
  $('evo-rgb-refit').addEventListener('click', () => setLens('rgb'));
  drawWheel(wheel.querySelector('canvas')!);

  const setLens = (key: LensKey) => {
    const lens = LENSES.find((l) => l.key === key) ?? LENSES[0];
    lensSel.value = lens.key;
    setLineLens(lens.color);
    legend.hidden = lens.gene === undefined;
    wheel.hidden = lens.key !== 'genome';
    rgbBox.hidden = lens.key !== 'rgb';
    if (lens.key === 'rgb') {
      const ranges = fitRgb([...app.sim.lines()]);
      rgbBox.querySelectorAll('output').forEach((o, k) => (o.textContent = `${fmt(ranges[k][0])}–${fmt(ranges[k][1])}`));
    }
    if (lens.gene !== undefined) {
      const [lo, hi] = fitRange(app.sim.lines(), lens.gene);
      $('evo-legend-lo').textContent = fmt(lo);
      $('evo-legend-hi').textContent = fmt(hi);
    }
    app.renderer.attach(app.sim);
    app.renderer.invalidateView();
  };
  setLens((loadPrefs().evoLens as LensKey | undefined) ?? 'genome');
  $('evo-rescale').addEventListener('click', () => setLens(lensSel.value as LensKey));
  lensSel.addEventListener('change', () => {
    setLens(lensSel.value as LensKey);
    savePrefs({ evoLens: lensSel.value });
  });

  const saveSettings = () => savePrefs({ settings: app.config.settings });
  threshold.addEventListener('input', () => {
    app.setSettings({ speciationThreshold: Number(threshold.value) / 100 });
    saveSettings();
  });
  size.addEventListener('input', () => {
    app.setSettings({ mutationSize: Number(size.value) / 4 });
    saveSettings();
  });
  fights.addEventListener('change', () => {
    app.setSettings({ fights: fights.checked });
    saveSettings();
  });
  const repro = $<HTMLInputElement>('evo-repro');
  const reproOut = $<HTMLOutputElement>('evo-repro-out');
  repro.addEventListener('input', () => {
    app.setSettings({ reproductionCost: Number(repro.value) / 20 });
    saveSettings();
  });
  const terrain = $<HTMLInputElement>('evo-terrain');
  const terrainOut = $<HTMLOutputElement>('evo-terrain-out');
  const seek = $<HTMLSelectElement>('evo-seek');
  const free = $<HTMLInputElement>('evo-free');
  const ageing = $<HTMLInputElement>('evo-ageing');
  const ageingOut = $<HTMLOutputElement>('evo-ageing-out');
  const food = $<HTMLInputElement>('evo-food');
  const abund = $<HTMLInputElement>('evo-abund');
  const abundOut = $<HTMLOutputElement>('evo-abund-out');
  const upkeep = $<HTMLInputElement>('evo-upkeep');
  const upkeepOut = $<HTMLOutputElement>('evo-upkeep-out');
  const childFood = $<HTMLInputElement>('evo-childfood');
  const childFoodOut = $<HTMLOutputElement>('evo-childfood-out');
  food.addEventListener('change', () => {
    app.setSettings({ food: food.checked });
    saveSettings();
  });
  abund.addEventListener('input', () => {
    app.setSettings({ foodAbundance: Number(abund.value) / 4 });
    saveSettings();
  });
  upkeep.addEventListener('input', () => {
    app.setSettings({ upkeep: Number(upkeep.value) / 4 });
    saveSettings();
  });
  childFood.addEventListener('input', () => {
    app.setSettings({ childFood: Number(childFood.value) });
    saveSettings();
  });
  const sen = $<HTMLInputElement>('evo-sen');
  const senOut = $<HTMLOutputElement>('evo-sen-out');
  sen.addEventListener('input', () => {
    app.setSettings({ senescence: Number(sen.value) / 4 });
    saveSettings();
  });
  const litter = $<HTMLInputElement>('evo-litter');
  const litterOut = $<HTMLOutputElement>('evo-litter-out');
  const crowd = $<HTMLInputElement>('evo-crowd');
  terrain.addEventListener('input', () => {
    app.setSettings({ terrainStrength: Number(terrain.value) });
    saveSettings();
  });
  seek.addEventListener('change', () => {
    app.setSettings({ seekRange: seek.value as SeekRange });
    saveSettings();
  });
  free.addEventListener('change', () => {
    app.setSettings({ freeGrowth: free.checked });
    saveSettings();
  });
  ageing.addEventListener('input', () => {
    app.setSettings({ ageing: Number(ageing.value) / 2 });
    saveSettings();
  });
  litter.addEventListener('input', () => {
    app.setSettings({ litterExponent: Number(litter.value) / 20 });
    saveSettings();
  });
  crowd.addEventListener('change', () => {
    app.setSettings({ crowdingCosts: crowd.checked });
    saveSettings();
  });
  const cost = $<HTMLInputElement>('evo-cost');
  const costOut = $<HTMLOutputElement>('evo-cost-out');
  const body = $<HTMLInputElement>('evo-body');
  cost.addEventListener('input', () => {
    app.setSettings({ fightCost: Number(cost.value) / 10 });
    saveSettings();
  });
  body.addEventListener('change', () => {
    app.setSettings({ bodyGenes: body.checked });
    saveSettings();
  });
  const age = $<HTMLInputElement>('evo-age');
  const pace = $<HTMLInputElement>('evo-pace');
  age.addEventListener('change', () => {
    app.setSettings({ ageWeakens: age.checked });
    saveSettings();
  });
  pace.addEventListener('change', () => {
    app.setSettings({ linkedPace: pace.checked });
    saveSettings();
  });

  pop.innerHTML = `
    <div class="evo-section">Gene averages over time <small>(band = spread; click to colour by it)</small></div>
    <div class="evo-genes" id="evo-genes"></div>
    <div class="evo-section">Families <small id="evo-fam-summary"></small></div>
    <div class="evo-tree" id="evo-tree"></div>`;
  const genesBox = $('evo-genes');
  const tree = $('evo-tree');
  const famSummary = $('evo-fam-summary');
  const geneRows = GENES.map((g, i) => {
    const row = document.createElement('div');
    row.className = 'evo-gene';
    row.title = g.description;
    row.innerHTML = `<span class="evo-gene-name">${g.label}</span><canvas width="240" height="36"></canvas><output></output>`;
    row.addEventListener('click', () => {
      setLens(g.key);
      savePrefs({ evoLens: g.key });
    });
    genesBox.append(row);
    return { canvas: row.querySelector('canvas')!, out: row.querySelector('output')!, i };
  });

  let samples: GeneSample[] = [];
  let lastSim = app.sim;
  let last = 0;
  let lastStep = -1;
  let lastFoodPaint = 0;
  let foodPaintStep = -1;

  const refresh = () => {
    const s = app.sim.settings;
    const evolving = app.sim.mode === 'evolution';
    modeHint.hidden = evolving;
    card.classList.toggle('inactive', !evolving);
    threshold.value = String(Math.round(s.speciationThreshold * 100));
    thresholdOut.textContent = s.speciationThreshold > 0 ? s.speciationThreshold.toFixed(2) : 'Off';
    size.value = String(Math.round(s.mutationSize * 4));
    sizeOut.textContent = `${s.mutationSize.toFixed(2)}×`;
    fights.checked = s.fights;
    repro.value = String(Math.round(s.reproductionCost * 20));
    reproOut.textContent = s.reproductionCost > 0 ? s.reproductionCost.toFixed(2) : 'Free';
    terrain.value = String(Math.round(s.terrainStrength));
    terrainOut.textContent = s.terrainStrength > 0 ? String(Math.round(s.terrainStrength)) : 'Off';
    seek.value = s.seekRange;
    free.checked = s.freeGrowth;
    ageing.value = String(Math.round(s.ageing * 2));
    ageingOut.textContent = s.ageing > 1 ? `${s.ageing}×` : 'Off';
    food.checked = s.food;
    abund.value = String(Math.round(s.foodAbundance * 4));
    abundOut.textContent = `${s.foodAbundance.toFixed(2)}×`;
    upkeep.value = String(Math.round(s.upkeep * 4));
    upkeepOut.textContent = s.upkeep > 0 ? s.upkeep.toFixed(2) : 'Free';
    childFood.value = String(Math.round(s.childFood));
    childFoodOut.textContent = s.childFood > 0 ? String(Math.round(s.childFood)) : 'Free';
    abund.disabled = upkeep.disabled = childFood.disabled = !s.food;
    repro.disabled = s.food;
    sen.value = String(Math.round(s.senescence * 4));
    senOut.textContent = s.senescence > 0 ? `${s.senescence.toFixed(2)}×` : 'Off';
    litter.value = String(Math.round(s.litterExponent * 20));
    litterOut.textContent = s.litterExponent >= 1 ? 'Linear' : `n^${s.litterExponent.toFixed(2)}`;
    crowd.checked = s.crowdingCosts;
    cost.value = String(Math.round(s.fightCost * 10));
    costOut.textContent = s.fightCost > 0 ? `${s.fightCost.toFixed(1)}×` : 'Free';
    cost.disabled = !s.fights;
    body.checked = s.bodyGenes;
    age.checked = s.ageWeakens;
    age.disabled = !s.fights;
    pace.checked = s.linkedPace;

    if (app.sim !== lastSim) {
      lastSim = app.sim;
      samples = [];
      lastStep = -1;
    }
    if (lensSel.value === 'food' && evolving && performance.now() - lastFoodPaint > 1000 && app.sim.stepCount !== foodPaintStep) {
      lastFoodPaint = performance.now();
      foodPaintStep = app.sim.stepCount;
      app.renderer.attach(app.sim);
      app.renderer.invalidateView();
    }
    if (!card.open || !evolving) return;
    const now = performance.now();
    const step = app.sim.stepCount;
    if (step === lastStep || (now - last < REFRESH_MS && app.isRunning())) return;
    last = now;
    lastStep = step;
    const p = populationStats(app.sim.lines(), step);
    if (p.lines) {
      if (samples.length && samples[samples.length - 1].step > step) samples = [];
      samples.push(p.sample);
      if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
    }
    for (const r of geneRows) {
      drawSpark(r.canvas, samples, r.i);
      r.out.textContent = p.lines ? fmt(p.mean[r.i]) : '–';
    }
    const fams = app.sim.familyTree();
    const alive = p.familySizes.size;
    famSummary.textContent = `${alive} alive, ${Math.max(fams.length, alive)} ever`;
    const rows = familyTreeRows(fams, p.familySizes, 30);
    tree.replaceChildren(
      ...rows.map((r) => {
        const d = document.createElement('div');
        d.className = 'evo-tree-row' + (r.alive ? '' : ' extinct');
        d.style.paddingLeft = `${Math.min(r.depth, 12) * 10}px`;
        const founder = genomeColor(r.family.founder);
        d.innerHTML = `<span class="swatch sm" style="background:${shown(founder)}" title="Founder genome colour"></span><span class="swatch sm" style="background:${shown(familyColor(r.family.id))}" title="Family colour"></span>
          <span>#${r.family.id}</span><small>${r.family.parent >= 0 ? `from #${r.family.parent} · step ${r.family.born.toLocaleString()}` : 'seed / drawn'}</small><span class="num">${r.alive ? r.alive.toLocaleString() : 'extinct'}</span>`;
        d.title = GENES.map((g, i) => `${g.label}: ${fmt(r.family.founder[i])}`).join('\n');
        return d;
      }),
    );
    if (!rows.length) tree.innerHTML = '<p class="hint subtle">No living families yet.</p>';
  };
  app.onChange(refresh);
  card.addEventListener('toggle', () => {
    lastStep = -1;
    refresh();
  });
  refresh();
}

/** Colour-wheel legend for the combined genome colour. */
function drawWheel(c: HTMLCanvasElement): void {
  const g = c.getContext('2d');
  if (!g) return;
  const w = c.height;
  const cx = c.width / 2;
  const cy = c.height / 2;
  const R = w * 0.27;
  g.clearRect(0, 0, c.width, c.height);
  for (let a = 0; a < 360; a++) {
    const t0 = (a / 360) * 2 * Math.PI;
    const t1 = ((a + 1.5) / 360) * 2 * Math.PI;
    g.beginPath();
    g.moveTo(cx, cy);
    // Canvas y points down, so negate the angle to keep counter-clockwise like the maths.
    g.arc(cx, cy, R, -t1, -t0);
    g.closePath();
    g.fillStyle = hexColor(hsl(a / 360, 0.85, 0.55));
    g.fill();
  }
  g.beginPath();
  g.arc(cx, cy, R * 0.45, 0, 2 * Math.PI);
  g.fillStyle = getComputedStyle(c).getPropertyValue('--card').trim() || '#1b1e27';
  g.fill();
  g.font = `${Math.round(w / 19)}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = getComputedStyle(c).color || '#ddd';
  for (const { gene, hue } of HUE_WHEEL) {
    const t = hue * 2 * Math.PI;
    const x = cx + Math.cos(t) * (R + w * 0.1) * 1.25;
    const y = cy - Math.sin(t) * (R + w * 0.1);
    g.fillText(`${GENES[gene].label} ↑`, x, y);
  }
}

function drawSpark(c: HTMLCanvasElement, samples: GeneSample[], gene: number): void {
  const g = c.getContext('2d');
  if (!g) return;
  const w = c.width;
  const h = c.height;
  g.clearRect(0, 0, w, h);
  if (!samples.length) return;
  const x = (k: number) => (samples.length === 1 ? w - 1 : (k / (samples.length - 1)) * (w - 1));
  // Fit the chart to the data (at least 0.1 of the gene's range tall), so drifts show.
  let lo = 1;
  let hi = 0;
  for (const s of samples) {
    lo = Math.min(lo, s.mean[gene] - s.sd[gene]);
    hi = Math.max(hi, s.mean[gene] + s.sd[gene]);
  }
  lo = Math.max(0, lo);
  hi = Math.min(1, hi);
  if (hi - lo < 0.1) {
    const mid = (lo + hi) / 2;
    lo = mid - 0.05;
    hi = mid + 0.05;
  }
  const y = (v: number) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  const latest = samples[samples.length - 1].mean[gene];
  const col = hexColor(gradient(latest));
  g.fillStyle = col + '40';
  g.beginPath();
  samples.forEach((s, k) => g.lineTo(x(k), y(s.mean[gene] + s.sd[gene])));
  for (let k = samples.length - 1; k >= 0; k--) g.lineTo(x(k), y(samples[k].mean[gene] - samples[k].sd[gene]));
  g.fill();
  g.strokeStyle = col;
  g.lineWidth = 2;
  g.beginPath();
  samples.forEach((s, k) => g.lineTo(x(k), y(s.mean[gene])));
  g.stroke();
}

function fmt(v: number): string {
  const a = Math.abs(v);
  if (a >= 100) return Math.round(v).toLocaleString();
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

