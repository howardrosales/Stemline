/**
 * One venue per stem. Purely decorative and always painted BEHIND the chart:
 * beat lines, receptors and notes are drawn on top, so no venue changes how
 * readable a note is. Note colours never change between venues.
 *
 *   drums  The Foundry       furnace mouth, chimney line and rising embers
 *   bass   The Abyss         slow swells and rising bubbles
 *   guitar Sunset Strip      striped sun, ridge line and slow desert embers
 *   piano  Moonlit Hall      moon, colonnade and falling snow
 *   other  Aurora Field      swaying curtains, snow ridges and spruce forest (auroraScene.ts)
 */
import { StemId } from '../types';
import { HighwayGeometry } from './geometry';
import { PALETTES, SkyFeature, StemScene } from './sceneMood';
import { auroraHorizon, auroraStripBottom, auroraStripTop, paintAuroraScene } from './auroraScene';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Rgb = readonly [number, number, number];

export interface StemTheme {
  venue: string;
  /** UI accent used by the HUD and results screen. */
  accent: string;
  sky: readonly [string, string, string];
  glow: Rgb;
  spark: Rgb;
  fog: Rgb;
  line: Rgb;
  rail: Rgb;
  deck: readonly [string, string, string];
}

export const STEM_THEMES: Record<StemId, StemTheme> = {
  drums: {
    venue: 'The Foundry',
    accent: '#FF6B45',
    sky: ['#0E0505', '#2A0C08', '#0A0606'],
    glow: [255, 82, 36],
    spark: [255, 160, 70],
    fog: [190, 52, 30],
    line: [255, 196, 170],
    rail: [255, 107, 69],
    deck: ['#1D100E', '#1A1212', '#110C0D'],
  },
  bass: {
    venue: 'The Abyss',
    accent: '#8B7CFF',
    sky: ['#04031A', '#140E45', '#05040F'],
    glow: [105, 84, 255],
    spark: [150, 190, 255],
    fog: [72, 56, 190],
    line: [190, 186, 255],
    rail: [139, 124, 255],
    deck: ['#100F27', '#121128', '#0B0A19'],
  },
  guitar: {
    venue: 'Sunset Strip',
    accent: '#FFB03A',
    sky: ['#170824', '#6A1F3E', '#140A0E'],
    glow: [255, 138, 48],
    spark: [255, 214, 120],
    fog: [214, 112, 62],
    line: [255, 224, 180],
    rail: [255, 176, 58],
    deck: ['#21131A', '#1B1417', '#120E11'],
  },
  piano: {
    venue: 'Moonlit Hall',
    accent: '#A9CBE8',
    sky: ['#0A111C', '#24384F', '#090D13'],
    glow: [170, 208, 240],
    spark: [232, 242, 255],
    fog: [150, 176, 204],
    line: [220, 234, 250],
    rail: [169, 203, 232],
    deck: ['#141B25', '#151B24', '#0E1218'],
  },
  other: {
    venue: 'Aurora Field',
    accent: '#4FE3B0',
    sky: ['#020B10', '#06292B', '#04090B'],
    glow: [58, 226, 170],
    spark: [200, 255, 236],
    fog: [34, 150, 128],
    line: [184, 250, 226],
    rail: [79, 227, 176],
    deck: ['#0C1C1C', '#0F1B1D', '#0A1113'],
  },
};

export function rgba(c: Rgb, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

/** Deterministic noise so scenery is identical every time it is rebuilt. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * The furnace and the works around it, painted on their own layer so their base
 * can dissolve into the horizon haze instead of ending on a hard line.
 */
function paintFoundry(
  ctx: Ctx,
  g: HighwayGeometry,
  horizon: number,
  unit: number,
  rand: () => number,
  createSurface: (w: number, h: number) => Surface
): void {
  const th = STEM_THEMES.drums;
  const { w, centerX } = g;
  const base = horizon + 24 * unit;
  /** The dissolve runs from just above the windows to well down the road. */
  const fadeFrom = base - 34 * unit;
  const fadeTo = base + 46 * unit;

  const layer = createSurface(Math.ceil(w * g.dpr), Math.ceil((fadeTo + 2) * g.dpr));
  const c = layer.getContext('2d') as Ctx | null;
  if (!c) return;
  c.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

  // A furnace mouth glows where the highway comes from, between two rows of chimneys.
  const r = Math.min(104 * unit, w * 0.24);
  const fire = c.createRadialGradient(centerX, base, 0, centerX, base, r);
  fire.addColorStop(0, '#FFD08A');
  fire.addColorStop(0.45, '#E2561F');
  fire.addColorStop(1, '#3A0D06');
  c.fillStyle = fire;
  c.beginPath();
  c.moveTo(centerX - r * 0.92, fadeTo);
  c.arc(centerX, base, r * 0.92, Math.PI, 0);
  c.lineTo(centerX + r * 0.92, fadeTo);
  c.fill();
  // Brick arch around the fire.
  c.strokeStyle = '#130706';
  c.lineWidth = 17 * unit;
  c.beginPath();
  c.moveTo(centerX - r, fadeTo);
  c.arc(centerX, base, r, Math.PI, 0);
  c.lineTo(centerX + r, fadeTo);
  c.stroke();
  c.strokeStyle = rgba(th.glow, 0.5);
  c.lineWidth = 2 * unit;
  for (let i = 1; i < 9; i++) {
    const a = Math.PI + (i / 9) * Math.PI;
    c.beginPath();
    c.moveTo(centerX + Math.cos(a) * (r - 7 * unit), base + Math.sin(a) * (r - 7 * unit));
    c.lineTo(centerX + Math.cos(a) * (r + 7 * unit), base + Math.sin(a) * (r + 7 * unit));
    c.stroke();
  }
  // The works on both sides: sawtooth roofs, lit windows and smoking stacks.
  const clear = r + 16 * unit;
  const bay = 44 * unit;
  const wall = 26 * unit;
  const rise = 17 * unit;
  for (const side of [-1, 1]) {
    let x = centerX + side * clear;
    for (let i = 0; Math.abs(x - centerX) < w / 2 + bay; i++, x += side * bay) {
      const left = Math.min(x, x + side * bay);
      // Stacks stand behind every third bay and never run off the top of the screen.
      if (i % 3 === 1) {
        const tall = Math.min((86 + rand() * 40) * unit, horizon * 0.72);
        const cx = left + bay * 0.5;
        const top = base - tall;
        for (let puff = 0; puff < 4; puff++) {
          c.fillStyle = `rgba(150,92,80,${(0.2 - puff * 0.04).toFixed(2)})`;
          c.beginPath();
          c.arc(cx + side * puff * puff * 4 * unit, top - (8 + puff * 13) * unit, (8 + puff * 4) * unit, 0, Math.PI * 2);
          c.fill();
        }
        c.fillStyle = '#140807';
        c.beginPath();
        c.moveTo(cx - 11 * unit, fadeTo);
        c.lineTo(cx - 7.5 * unit, top);
        c.lineTo(cx + 7.5 * unit, top);
        c.lineTo(cx + 11 * unit, fadeTo);
        c.closePath();
        c.fill();
        c.fillStyle = rgba(th.glow, 0.55);
        c.fillRect(cx - 8 * unit, top + 5 * unit, 16 * unit, 3 * unit);
        c.fillRect(cx - 8.5 * unit, top + 13 * unit, 17 * unit, 3 * unit);
      }
      c.fillStyle = '#0E0505';
      c.beginPath();
      c.moveTo(left, fadeTo);
      c.lineTo(left, base - wall - rise);
      c.lineTo(left + bay, base - wall);
      c.lineTo(left + bay, fadeTo);
      c.closePath();
      c.fill();
      c.fillStyle = rgba(th.spark, 0.3 + rand() * 0.45);
      for (let k = 0; k < 3; k++) {
        c.fillRect(left + (8 + k * 11) * unit, base - wall * 0.72, 5 * unit, 8 * unit);
      }
    }
  }

  // Erase the foot of the whole layer on an eased ramp.
  const erase = c.createLinearGradient(0, fadeFrom, 0, fadeTo);
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    erase.addColorStop(t, `rgba(0,0,0,${(t * t * (3 - 2 * t)).toFixed(3)})`);
  }
  c.globalCompositeOperation = 'destination-out';
  c.fillStyle = erase;
  c.fillRect(0, fadeFrom, w, fadeTo - fadeFrom + 2);

  ctx.drawImage(layer, 0, 0, layer.width / g.dpr, layer.height / g.dpr);

  // Heat spilling out of the mouth onto the road, so the light carries past the fade.
  const spill = ctx.createRadialGradient(centerX, base, 0, centerX, base, r * 1.3);
  spill.addColorStop(0, rgba(th.glow, 0.3));
  spill.addColorStop(1, rgba(th.glow, 0));
  ctx.fillStyle = spill;
  ctx.fillRect(centerX - r * 1.3, base - r * 1.3, r * 2.6, r * 2.6);
}

/** Static scenery, painted once into the cached backdrop layer. */
export function paintVenue(
  ctx: Ctx,
  g: HighwayGeometry,
  stem: StemId,
  createSurface: (w: number, h: number) => Surface,
  /** This run's palette and layout. Without it the venue's own look is painted. */
  scene?: StemScene
): void {
  const base = STEM_THEMES[stem];
  const palette = scene ? PALETTES[stem][scene.palette] : undefined;
  const th: StemTheme = { ...base, sky: palette?.sky ?? base.sky, glow: palette?.glow ?? base.glow };
  const { w, h, centerX } = g;
  const horizon = g.topY + g.depthSpan * 0.06;
  const seed = scene?.seed ?? 0;
  const rand = seeded(stem.length * 7919 + stem.charCodeAt(0) + seed);
  // Separate stream, so layout choices do not disturb the scenery's own noise.
  const layout = seeded(seed ^ 0x9e3779b9);
  layout();
  const vary = (amount: number) => (scene ? (layout() - 0.5) * 2 * amount : 0);

  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, th.sky[0]);
  sky.addColorStop(Math.min(0.9, Math.max(0.05, horizon / h)), th.sky[1]);
  sky.addColorStop(Math.min(1, horizon / h + 0.45), th.sky[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  const R = Math.max(w, h) * 0.5;
  const glow = ctx.createRadialGradient(centerX, horizon, 4, centerX, horizon, R);
  glow.addColorStop(0, rgba(th.glow, 0.34));
  glow.addColorStop(0.35, rgba(th.glow, 0.1));
  glow.addColorStop(1, rgba(th.glow, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  /** Half-width of the highway at a screen row, to keep scenery beside it. */
  const edge = (y: number) =>
    g.topHalfW + Math.max(0, (y - g.topY) / g.depthSpan) * g.halfWDiff;
  const unit = Math.max(0.5, Math.min(1.4, Math.min(w, h) / 720));

  if (scene) paintSkyFeature(ctx, g, scene.feature, palette?.lights ?? [base.glow, base.spark], layout);

  if (stem === 'drums') {
    paintFoundry(ctx, g, horizon, unit, rand, createSurface);
  } else if (stem === 'bass') {
    // Sub-woofer arcs radiating from the horizon.
    const drift = vary(w * 0.18);
    const spacing = 11 + vary(4);
    for (let i = 1; i <= 7; i++) {
      ctx.beginPath();
      ctx.arc(centerX + drift, horizon, i * i * spacing * unit + 30 * unit, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(th.glow, 0.2 - i * 0.022);
      ctx.lineWidth = (3 + i * 2.5) * unit;
      ctx.stroke();
    }
  } else if (stem === 'guitar') {
    // Striped setting sun behind two mountain ridges.
    const r = Math.min(110 * unit, w * 0.24) * (1 + vary(0.22));
    const cy = horizon - r * (0.35 + vary(0.25));
    const sunX = centerX + vary(w * 0.13);
    // On its own layer: the stripes are true gaps and the foot melts into the haze.
    const bottom = horizon + 24 * unit;
    const layer = createSurface(Math.ceil(w * g.dpr), Math.ceil(bottom * g.dpr));
    const c = layer.getContext('2d') as Ctx | null;
    if (c) {
      c.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
      const sun = c.createLinearGradient(0, cy - r, 0, cy + r);
      sun.addColorStop(0, '#FFD66B');
      sun.addColorStop(0.55, '#FF7A3C');
      sun.addColorStop(1, '#C92F5C');
      c.fillStyle = sun;
      c.beginPath();
      c.arc(sunX, cy, r, 0, Math.PI * 2);
      c.fill();
      c.globalCompositeOperation = 'destination-out';
      c.fillStyle = '#000';
      for (let i = 0; i < 6; i++) c.fillRect(sunX - r, cy + i * r * 0.17, r * 2, 1.5 + i * 1.3);
      const melt = c.createLinearGradient(0, horizon - 30 * unit, 0, bottom);
      melt.addColorStop(0, 'rgba(0,0,0,0)');
      melt.addColorStop(1, 'rgba(0,0,0,1)');
      c.fillStyle = melt;
      c.fillRect(0, horizon - 30 * unit, w, bottom - horizon + 30 * unit);
      ctx.drawImage(layer, 0, 0, layer.width / g.dpr, layer.height / g.dpr);
    }
    for (const [lift, color] of [
      [70, 'rgba(56,16,42,0.92)'],
      [30, '#160A10'],
    ] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 60; x += 48 * unit) {
        const away = Math.min(1, Math.abs(x - centerX) / (w * 0.5));
        ctx.lineTo(x, horizon + 22 * unit - (rand() * 0.6 + 0.4) * lift * unit * away);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
    }
    const haze = ctx.createRadialGradient(centerX, horizon + 20 * unit, 0, centerX, horizon + 20 * unit, r * 1.5);
    haze.addColorStop(0, rgba(th.glow, 0.34));
    haze.addColorStop(1, rgba(th.glow, 0));
    ctx.fillStyle = haze;
    ctx.fillRect(centerX - r * 1.5, horizon + 20 * unit - r * 1.5, r * 3, r * 3);
  } else if (stem === 'piano') {
    // Moon, stars and a colonnade of arches.
    const r = Math.min(46 * unit, w * 0.1) * (1 + vary(0.35));
    const mx = scene && layout() < 0.5 ? w * (0.22 + vary(0.08)) : w * (0.78 + vary(0.08));
    const my = Math.max(r + 68, horizon - (120 + vary(50)) * unit);
    const moon = '#E4EEF8';
    const halo = ctx.createRadialGradient(mx, my, r * 0.8, mx, my, r * 4);
    halo.addColorStop(0, 'rgba(200,224,250,0.32)');
    halo.addColorStop(1, 'rgba(200,224,250,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(mx - r * 4, my - r * 4, r * 8, r * 8);
    ctx.fillStyle = moon;
    ctx.beginPath();
    ctx.arc(mx, my, r, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 70; i++) {
      ctx.fillStyle = `rgba(230,240,255,${(0.15 + rand() * 0.4).toFixed(2)})`;
      ctx.fillRect(rand() * w, rand() * horizon, 1.4, 1.4);
    }
    const colW = 14 * unit;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        const top = horizon - (30 + i * 26) * unit;
        const x = centerX + side * (edge(horizon + i * 90 * unit) + (24 + i * 30) * unit);
        ctx.fillStyle = `rgba(5,9,15,${0.55 + i * 0.1})`;
        ctx.fillRect(x - colW / 2, top, colW, h - top);
        ctx.fillRect(x - colW, top - 6 * unit, colW * 2, 8 * unit);
        ctx.beginPath();
        ctx.arc(x + side * 24 * unit, top, 24 * unit, Math.PI, 0);
        ctx.strokeStyle = 'rgba(5,9,15,0.7)';
        ctx.lineWidth = 6 * unit;
        ctx.stroke();
      }
    }
  } else {
    // Stars, a few of them bright, then the ridges, snowfield and forest.
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = `rgba(210,255,240,${(0.12 + rand() * 0.45).toFixed(2)})`;
      const s = rand() < 0.08 ? 2 : 1;
      ctx.fillRect(rand() * w, rand() * h * 0.65, s, s);
    }
    ctx.strokeStyle = 'rgba(225,255,245,0.45)';
    ctx.lineWidth = 0.8;
    for (let i = 0; i < 9; i++) {
      const x = rand() * w;
      const y = rand() * horizon * 0.6;
      const r = (2 + rand() * 2.5) * unit;
      ctx.beginPath();
      ctx.moveTo(x - r, y);
      ctx.lineTo(x + r, y);
      ctx.moveTo(x, y - r);
      ctx.lineTo(x, y + r);
      ctx.stroke();
    }
    paintAuroraScene(ctx, g);
  }

  paintGround(ctx, g, th.glow);
}

/** The verge light's strength at its brightest, and level with the judgment line. */
const VERGE_PEAK = 0.104;
const VERGE_NEAR = 0.085;
/** Where the verge light starts to thin and where it is gone, in road half-widths. */
const VERGE_FULL = 1.12;
const VERGE_END = 2.05;

/**
 * Something for the roadside to stand on: the land settles into shade below the
 * horizon, and a faint verge catches the venue's light beside the road. Both
 * start from nothing, so neither draws a line across the view.
 *
 * Every verge pixel is painted exactly ONCE. Do not build this soft light from
 * stacked, nearly transparent shapes: a canvas keeps only 256 levels, so a 1%
 * layer rounds in visible jumps, and stacked layers that share a gradient all
 * jump on the same row. That showed as hard bands and colour shifts across the
 * whole backdrop on screens that do not dither.
 */
function paintGround(ctx: Ctx, g: HighwayGeometry, light: Rgb): void {
  const { w, h, centerX } = g;
  const horizon = g.topY + g.depthSpan * 0.06;

  const shade = ctx.createLinearGradient(0, horizon, 0, h);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(0.45, 'rgba(0,0,0,0.16)');
  shade.addColorStop(1, 'rgba(0,0,0,0.26)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, horizon, w, h - horizon);

  const halfAt = (y: number) => g.topHalfW + ((y - g.topY) / g.depthSpan) * g.halfWDiff;
  const ease = (t: number) => t * t * (3 - 2 * t);
  const brightest = horizon + (g.judgeY - horizon) * 0.3;
  const strength = (y: number) =>
    y < brightest
      ? VERGE_PEAK * ease(Math.max(0, (y - horizon) / (brightest - horizon)))
      : VERGE_PEAK - (VERGE_PEAK - VERGE_NEAR) * Math.min(1, (y - brightest) / (g.judgeY - brightest));

  // Thin rows on whole device pixels, so neighbouring rows meet without a seam.
  const rowPx = Math.max(2, Math.round(2 * g.dpr));
  const firstRow = Math.floor((horizon * g.dpr) / rowPx);
  const lastRow = Math.ceil((h * g.dpr) / rowPx);

  for (const side of [-1, 1]) {
    for (let row = firstRow; row < lastRow; row++) {
      const top = (row * rowPx) / g.dpr;
      const bottom = ((row + 1) * rowPx) / g.dpr;
      const mid = (top + bottom) / 2;
      const alpha = strength(mid);
      if (alpha <= 0) continue;
      // The inner end of the row is cut to the road's own slant.
      const innerTop = centerX + side * halfAt(top);
      const innerBottom = centerX + side * halfAt(bottom);
      // Off the screen altogether (the near rows of an upright phone).
      if (side < 0 ? innerTop <= 0 : innerTop >= w) continue;
      const half = halfAt(mid);
      const from = centerX + side * half * VERGE_FULL;
      const to = centerX + side * half * VERGE_END;
      const across = ctx.createLinearGradient(from, 0, to, 0);
      for (let i = 0; i <= 6; i++) across.addColorStop(i / 6, rgba(light, alpha * (1 - ease(i / 6))));
      ctx.fillStyle = across;
      ctx.beginPath();
      ctx.moveTo(innerTop, top);
      ctx.lineTo(to, top);
      ctx.lineTo(to, bottom);
      ctx.lineTo(innerBottom, bottom);
      ctx.closePath();
      ctx.fill();
    }
  }
}

/** Something in the sky that is not there every time. */
function paintSkyFeature(
  ctx: Ctx,
  g: HighwayGeometry,
  feature: SkyFeature,
  lights: readonly [Rgb, Rgb],
  rand: () => number
): void {
  if (feature === 'none') return;
  const { w } = g;
  const horizon = g.topY + g.depthSpan * 0.06;
  const unit = Math.max(0.6, Math.min(1.3, Math.min(g.w, g.h) / 500));
  const side = rand() < 0.5 ? 0.2 : 0.8;
  const x = w * (side + (rand() - 0.5) * 0.12);
  const y = horizon * (0.34 + rand() * 0.26);
  const soft = (cx: number, cy: number, r: number, color: Rgb, alpha: number) => {
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, rgba(color, alpha));
    grad.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  };
  if (feature === 'nebula') {
    for (let i = 0; i < 7; i++) {
      soft(x + (rand() - 0.5) * w * 0.4, y + (rand() - 0.5) * horizon * 0.3, (46 + rand() * 70) * unit, lights[i % 2], 0.16);
    }
  } else if (feature === 'planet') {
    const r = (22 + rand() * 24) * unit;
    soft(x, y, r * 2.6, lights[0], 0.3);
    ctx.fillStyle = rgba(lights[0], 0.55);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    // A curved, soft-edged night side: a straight split reads as a broken draw.
    const night = ctx.createRadialGradient(x - r * 0.55, y - r * 0.35, r * 0.55, x - r * 0.55, y - r * 0.35, r * 1.75);
    night.addColorStop(0, 'rgba(5,6,12,0)');
    night.addColorStop(0.45, 'rgba(5,6,12,0.18)');
    night.addColorStop(1, 'rgba(5,6,12,0.7)');
    ctx.fillStyle = night;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgba(lights[1], 0.55);
    ctx.lineWidth = 2 * unit;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.8, r * 0.42, -0.35, 0, Math.PI * 2);
    ctx.stroke();
  } else if (feature === 'twin') {
    for (const [dx, dy, r] of [[0, 0, 15], [44, 26, 8]] as const) {
      const cx = x + dx * unit;
      const cy = y + dy * unit;
      soft(cx, cy, r * 3.4 * unit, lights[1], 0.34);
      ctx.fillStyle = rgba(lights[1], 0.85);
      ctx.beginPath();
      ctx.arc(cx, cy, r * unit, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < 7; i++) {
      points.push([x + (i - 3) * 20 * unit + (rand() - 0.5) * 16, y + (rand() - 0.5) * 70 * unit]);
    }
    ctx.strokeStyle = rgba(lights[1], 0.28);
    ctx.lineWidth = 1;
    ctx.beginPath();
    points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    for (const [px, py] of points) {
      soft(px, py, 7 * unit, lights[1], 0.9);
    }
  }
}

interface Mote {
  x: number;
  y: number;
  speed: number;
  size: number;
  phase: number;
}

const MOTES = 60;

/** Fog banks: each venue's weather has its own weight and speed. */
const WEATHER: Record<StemId, { banks: number; height: number; speed: number; drop: number; alpha: number }> = {
  drums: { banks: 3, height: 0.13, speed: 0.05, drop: 0.02, alpha: 0.3 },
  bass: { banks: 5, height: 0.24, speed: 0.022, drop: 0.09, alpha: 0.34 },
  guitar: { banks: 4, height: 0.07, speed: 0.075, drop: 0.04, alpha: 0.32 },
  piano: { banks: 4, height: 0.1, speed: 0.016, drop: 0.12, alpha: 0.24 },
  other: { banks: 3, height: 0.17, speed: 0.03, drop: 0.06, alpha: 0.26 },
};

export interface VenueFrame {
  /** 0..1: how alive the room is (streak + locked stems). */
  energy: number;
  /** 1 on the beat, decaying toward 0. */
  pulse: number;
}

export class Atmosphere {
  private motes: Mote[] = [];
  private clock = 0;
  private flareLife = 0;
  private fogSprites = new Map<StemId, Surface>();
  private dotSprites = new Map<StemId, Surface>();
  private curtain: Surface | null = null;
  /** The skyline part of Aurora Field, redrawn over the curtains so they stay behind it. */
  private skyline: { key: string; surface: Surface } | null = null;
  /** Set when the device cannot hold frame rate: thins the weather. */
  lowDetail = false;

  constructor(private createSurface: (w: number, h: number) => Surface) {
    const rand = seeded(4242);
    for (let i = 0; i < MOTES; i++) {
      this.motes.push({
        x: rand(),
        y: rand(),
        speed: 0.4 + rand() * 0.9,
        size: 0.5 + rand(),
        phase: rand() * Math.PI * 2,
      });
    }
  }

  /** Drops the cached sprites (the GPU can discard them). */
  invalidate(): void {
    this.fogSprites.clear();
    this.dotSprites.clear();
    this.curtain = null;
    this.skyline = null;
  }

  /** A burst of light across the venue (stem locked / full band). */
  flare(): void {
    this.flareLife = 1;
  }

  get busy(): boolean {
    return this.flareLife > 0;
  }

  update(dt: number, moving: boolean): void {
    if (moving) this.clock += dt;
    this.flareLife = Math.max(0, this.flareLife - dt * 1.6);
  }

  private skylineSprite(g: HighwayGeometry): Surface {
    const key = `${g.w}x${g.h}@${g.dpr}`;
    if (this.skyline?.key === key) return this.skyline.surface;
    const top = auroraStripTop(g);
    const height = Math.min(g.h, auroraStripBottom(g));
    const surface = this.createSurface(Math.ceil(g.w * g.dpr), Math.ceil((height - top) * g.dpr));
    const c = surface.getContext('2d') as Ctx | null;
    if (c) {
      c.setTransform(g.dpr, 0, 0, g.dpr, 0, -top * g.dpr);
      paintAuroraScene(c, g);
      // Only scenery belongs on this layer: clear the sky-side snowfield seam and the road.
      const horizon = auroraHorizon(g);
      c.globalCompositeOperation = 'destination-out';
      const foot = c.createLinearGradient(0, horizon + 8, 0, height);
      foot.addColorStop(0, 'rgba(0,0,0,0)');
      foot.addColorStop(1, 'rgba(0,0,0,1)');
      c.fillStyle = foot;
      c.fillRect(0, horizon + 8, g.w, height - horizon);
      const halfAt = g.topHalfW + ((height - g.topY) / g.depthSpan) * g.halfWDiff;
      c.fillStyle = '#000';
      c.beginPath();
      c.moveTo(g.centerX - g.topHalfW, g.topY);
      c.lineTo(g.centerX + g.topHalfW, g.topY);
      c.lineTo(g.centerX + halfAt, height);
      c.lineTo(g.centerX - halfAt, height);
      c.closePath();
      c.fill();
    }
    this.skyline = { key, surface };
    return surface;
  }

  private softSprite(cache: Map<StemId, Surface>, stem: StemId, color: Rgb, size: number): Surface {
    let s = cache.get(stem);
    if (s) return s;
    s = this.createSurface(size, size);
    const c = s.getContext('2d') as Ctx | null;
    if (c) {
      const half = size / 2;
      const grad = c.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0, rgba(color, 1));
      grad.addColorStop(0.45, rgba(color, 0.42));
      grad.addColorStop(1, rgba(color, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, size, size);
    }
    cache.set(stem, s);
    return s;
  }

  private curtainSprite(): Surface {
    if (this.curtain) return this.curtain;
    const s = this.createSurface(64, 256);
    const c = s.getContext('2d') as Ctx | null;
    if (c) {
      for (let x = 0; x < 64; x++) {
        // Uneven vertical rays make it read as a curtain rather than a soft column.
        const ray = 0.78 + 0.22 * Math.sin(x * 0.9) * Math.sin(x * 0.37 + 1);
        const edge = Math.sin((x / 63) * Math.PI) ** 2 * ray;
        const grad = c.createLinearGradient(0, 0, 0, 256);
        grad.addColorStop(0, 'rgba(120,90,255,0)');
        grad.addColorStop(0.3, rgba([120, 120, 255], 0.3 * edge));
        grad.addColorStop(0.72, rgba([58, 226, 170], 0.85 * edge));
        grad.addColorStop(1, 'rgba(58,226,170,0)');
        c.fillStyle = grad;
        c.fillRect(x, 0, 1, 256);
      }
    }
    this.curtain = s;
    return s;
  }

  draw(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: VenueFrame): void {
    const th = STEM_THEMES[stem];
    const t = this.clock;
    const { w, h, centerX } = g;
    const horizon = g.topY + g.depthSpan * 0.06;
    const unit = Math.max(0.55, Math.min(1.4, Math.min(w, h) / 720));
    const { energy, pulse } = frame;
    const count = Math.round(MOTES * (0.45 + 0.55 * energy) * (this.lowDetail ? 0.5 : 1));
    const dot = this.softSprite(this.dotSprites, stem, th.spark, 32);
    const prevAlpha = ctx.globalAlpha;

    // Horizon bloom breathes with the beat and grows with the run.
    const fog = this.softSprite(this.fogSprites, stem, th.fog, 128);
    const bloomW = Math.min(w * 1.2, g.judgeHalfW * (2.1 + energy + pulse * 0.25));
    ctx.globalAlpha = 0.16 + 0.2 * energy + 0.14 * pulse;
    ctx.drawImage(fog, centerX - bloomW / 2, horizon - bloomW * 0.2, bloomW, bloomW * 0.4);

    if (stem === 'drums') {
      // The furnace breathes on the beat.
      if (pulse > 0.03) {
        const heat = Math.min(150, w * 0.34) * (1 + 0.12 * pulse);
        ctx.globalAlpha = pulse * (0.2 + 0.2 * energy);
        ctx.drawImage(fog, centerX - heat, horizon - heat * 0.55, heat * 2, heat * 1.1);
      }
      for (let i = 0; i < count; i++) {
        const m = this.motes[i];
        const rise = (m.y + t * 0.09 * m.speed) % 1;
        const x = m.x * w + Math.sin(t * 1.7 + m.phase) * 14;
        const size = (3 + m.size * 5) * unit;
        ctx.globalAlpha = (1 - rise) * (0.55 + 0.4 * pulse);
        ctx.drawImage(dot, x, h - rise * h, size, size);
      }
    } else if (stem === 'bass') {
      // Three slow swells rolling across the deep.
      ctx.strokeStyle = th.accent;
      for (let band = 0; band < 3; band++) {
        const base = horizon - (34 - band * 30) * unit;
        const amp = (7 + 7 * pulse + 6 * energy) * unit * (1 + band * 0.4);
        ctx.globalAlpha = 0.34 - band * 0.07;
        ctx.lineWidth = (2 + band) * unit;
        ctx.beginPath();
        for (let x = 0; x <= w + 24; x += 24) {
          const y = base + Math.sin(x * 0.011 * (1 + band * 0.3) + t * (1.1 - band * 0.25) + band * 2) * amp;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.lineWidth = 1.2;
      for (let i = 0; i < count * 0.6; i++) {
        const m = this.motes[i];
        const rise = (m.y + t * 0.035 * m.speed) % 1;
        const x = m.x * w + Math.sin(t * 0.8 + m.phase) * 22;
        ctx.globalAlpha = 0.32 * (1 - rise);
        ctx.beginPath();
        ctx.arc(x, h - rise * h, (2 + m.size * 4) * unit, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (stem === 'guitar') {
      // Amber embers carried slowly on the desert wind. They fade out before they wrap.
      for (let i = 0; i < count; i++) {
        const m = this.motes[i];
        const run = (m.x + t * 0.028 * m.speed) % 1;
        const x = run * (w + 80) - 40;
        const y = m.y * h - run * h * 0.08 + Math.sin(t * 0.5 + m.phase) * 9;
        const size = (3 + m.size * 4) * unit;
        ctx.globalAlpha = Math.sin(run * Math.PI) * (0.3 + 0.25 * m.size + 0.08 * pulse);
        ctx.drawImage(dot, x, y, size * 1.7, size);
      }
    } else if (stem === 'piano') {
      // Snow drifting down through moonlight.
      for (let i = 0; i < count; i++) {
        const m = this.motes[i];
        const fall = (m.y + t * 0.032 * m.speed) % 1;
        const x = m.x * w + Math.sin(t * 0.6 * m.speed + m.phase) * 26;
        const size = (3 + m.size * 5) * unit;
        ctx.globalAlpha = 0.28 + 0.42 * (m.size - 0.5) + 0.12 * pulse;
        ctx.drawImage(dot, x, fall * h, size, size);
      }
    } else {
      // Aurora curtains swaying above the treeline.
      const sprite = this.curtainSprite();
      for (let i = 0; i < 7; i++) {
        const m = this.motes[i];
        const x = ((i + 0.5) / 7) * w + Math.sin(t * 0.22 * m.speed + m.phase) * w * 0.09;
        const cw = w * (0.13 + 0.1 * m.size);
        const ch = Math.max(90, horizon * 0.7 + h * 0.18) * (0.75 + 0.4 * Math.sin(t * 0.4 + m.phase) ** 2);
        ctx.globalAlpha = 0.2 + 0.24 * energy + 0.12 * pulse;
        ctx.drawImage(sprite, x - cw / 2, horizon + 30 * unit - ch, cw, ch);
      }
      const skyline = this.skylineSprite(g);
      ctx.globalAlpha = 1;
      ctx.drawImage(skyline, 0, auroraStripTop(g), skyline.width / g.dpr, skyline.height / g.dpr);
      for (let i = 7; i < count; i++) {
        const m = this.motes[i];
        const size = (3 + m.size * 4) * unit;
        ctx.globalAlpha = Math.max(0, Math.sin(t * 1.6 * m.speed + m.phase)) * 0.75;
        ctx.drawImage(dot, m.x * w, m.y * h * 0.7, size, size);
      }
    }

    const weather = WEATHER[stem];
    const banks = this.lowDetail ? Math.ceil(weather.banks / 2) : weather.banks;
    for (let i = 0; i < banks; i++) {
      const m = this.motes[MOTES - 1 - i];
      const run = (m.x + t * weather.speed * m.speed) % 1;
      const fw = w * (0.55 + 0.35 * m.size);
      const fh = h * weather.height * (0.7 + 0.5 * m.size);
      const y = horizon + (m.y - 0.3) * h * weather.drop - fh * 0.45;
      ctx.globalAlpha = weather.alpha * Math.sin(run * Math.PI);
      ctx.drawImage(fog, run * (w + fw) - fw, y, fw, fh);
    }

    if (this.flareLife > 0) {
      const p = 1 - this.flareLife;
      ctx.globalAlpha = this.flareLife * 0.4;
      const size = w * (0.3 + p * 1.6);
      ctx.drawImage(fog, centerX - size / 2, horizon - size * 0.3, size, size * 0.6);
    }

    ctx.globalAlpha = prevAlpha;
  }
}
