/**
 * Aurora Field scenery (the "Other" stem): snow-lit ridges, a hazy treeline, a
 * snowfield and spruce groves that grow with the road's perspective.
 *
 * Everything here is static and deterministic. It is painted into cached layers,
 * never per frame, so the detail costs nothing while playing.
 */
import { HighwayGeometry } from './geometry';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Rgb = readonly [number, number, number];

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const mix = (a: Rgb, b: Rgb, t: number): string =>
  `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;

export function auroraHorizon(g: HighwayGeometry): number {
  return g.topY + g.depthSpan * 0.06;
}

/** Scenery scale. Floored higher than other venues so trees keep their shape on phones. */
function sceneScale(g: HighwayGeometry): number {
  return Math.max(0.75, Math.min(1.4, Math.min(g.w, g.h) / 720));
}

/** Nothing in the scene rises above this row, so the cached strip can start here. */
export function auroraStripTop(g: HighwayGeometry): number {
  return Math.max(0, Math.floor(auroraHorizon(g) - 135 * sceneScale(g)));
}

/** The lowest screen row where the swaying curtains can still tint the scenery. */
export function auroraStripBottom(g: HighwayGeometry): number {
  return Math.ceil(auroraHorizon(g) + 32 * sceneScale(g));
}

export interface SpruceStyle {
  body: string;
  /** Snow resting on the boughs; omit for distant trees. */
  snow?: string;
  /** Aurora light catching the side that faces the road: -1 left, 1 right. */
  lit?: -1 | 1;
}

/** A spruce with drooping, uneven boughs, standing on (x, base). */
export function spruce(
  c: Ctx,
  x: number,
  base: number,
  height: number,
  halfW: number,
  rand: () => number,
  style: SpruceStyle
): void {
  const tiers = Math.max(4, Math.min(12, Math.round(height / 13)));
  const top = base - height;
  const step = (height * 0.9) / tiers;

  c.fillStyle = style.body;
  c.fillRect(x - halfW * 0.07, base - height * 0.14, halfW * 0.14, height * 0.14);

  // One silhouette: down the right flank, across the skirt, back up the left.
  const flank = (side: -1 | 1) =>
    Array.from({ length: tiers }, (_, i) => {
      const t = (i + 1) / tiers;
      const reach = halfW * (0.14 + 0.86 * t) * (0.76 + rand() * 0.34);
      const y = top + step * (i + 1);
      return { tx: x + side * reach, ty: y + step * (0.12 + rand() * 0.3), nx: x + side * reach * 0.36, ny: y - step * 0.12, y, reach };
    });
  const right = flank(1);
  const left = flank(-1);

  c.beginPath();
  c.moveTo(x, top);
  let px = x;
  let py = top;
  for (const b of right) {
    c.quadraticCurveTo(px + (b.tx - px) * 0.25, py + (b.ty - py) * 0.8, b.tx, b.ty);
    c.lineTo(b.nx, b.ny);
    px = b.nx;
    py = b.ny;
  }
  for (let i = left.length - 1; i >= 0; i--) {
    const b = left[i];
    const above = i > 0 ? left[i - 1] : null;
    const ax = above ? above.nx : x;
    const ay = above ? above.ny : top;
    c.lineTo(b.tx, b.ty);
    c.quadraticCurveTo(ax + (b.tx - ax) * 0.25, ay + (b.ty - ay) * 0.8, ax, ay);
  }
  c.closePath();
  c.fill();

  if (!style.snow || height < 34) return;
  // Snow lies on top of each bough as a soft filled drift, heavier on the lit side.
  c.fillStyle = style.snow;
  c.beginPath();
  for (const [side, boughs] of [
    [1, right],
    [-1, left],
  ] as const) {
    const facing = style.lit === side;
    for (let i = facing ? 0 : 1; i < boughs.length; i += facing ? 1 : 2) {
      const b = boughs[i];
      const from = x + side * b.reach * (facing ? 0.04 : 0.3);
      const to = x + side * b.reach * 0.93;
      const tip = b.ty - step * 0.08;
      c.moveTo(from, b.y - step * 0.34);
      c.quadraticCurveTo(x + side * b.reach * 0.6, b.y - step * 0.42, to, tip);
      c.quadraticCurveTo(x + side * b.reach * 0.6, b.y + step * (facing ? 0.2 : 0.02), from, b.y - step * 0.34);
    }
  }
  c.fill();
}

/** A jagged range that dips into a valley where the road runs out. */
function ridge(
  c: Ctx,
  g: HighwayGeometry,
  s: number,
  rand: () => number,
  opts: { base: number; low: number; high: number; spacing: number; fill: [string, string]; snow: string }
): void {
  const { w, centerX } = g;
  const { base, low, high, spacing } = opts;
  const points: Array<[number, number]> = [];
  let peak = false;
  for (let x = -spacing * s; x <= w + spacing * s; x += spacing * s * (0.35 + rand() * 0.4)) {
    const away = Math.min(1, Math.abs(x - centerX) / Math.max(1, w * 0.46));
    const rise = (low + (high - low) * away * away * (3 - 2 * away)) * s;
    points.push([x, base - rise * (peak ? 0.78 + rand() * 0.22 : 0.34 + rand() * 0.24)]);
    peak = !peak;
  }

  const fill = c.createLinearGradient(0, base - high * s, 0, base);
  fill.addColorStop(0, opts.fill[0]);
  fill.addColorStop(1, opts.fill[1]);
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(points[0][0], base + 6);
  for (const [x, y] of points) c.lineTo(x, y);
  c.lineTo(points[points.length - 1][0], base + 6);
  c.closePath();
  c.fill();

  // Snow on the face of each summit that looks toward the aurora over the road.
  c.fillStyle = opts.snow;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    if (y >= points[i - 1][1] || y >= points[i + 1][1]) continue;
    const [nx, ny] = points[x < centerX ? i + 1 : i - 1];
    const ex = x + (nx - x) * 0.72;
    const ey = y + (ny - y) * 0.72;
    const drop = (ey - y) * 0.9;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(ex, ey);
    c.lineTo(x + (ex - x) * 0.6, y + drop * 0.66);
    c.lineTo(x + (ex - x) * 0.45, y + drop * 1.02);
    c.lineTo(x + (ex - x) * 0.2, y + drop * 0.66);
    c.lineTo(x, y + drop * 0.85);
    c.closePath();
    c.fill();
  }
}

export function paintAuroraScene(c: Ctx, g: HighwayGeometry): void {
  const { w, h, centerX } = g;
  const horizon = auroraHorizon(g);
  const s = sceneScale(g);
  const rand = seeded(90210);
  const edge = (y: number) => g.topHalfW + Math.max(0, (y - g.topY) / g.depthSpan) * g.halfWDiff;

  ridge(c, g, s, rand, {
    base: horizon,
    low: 20,
    high: 86,
    spacing: 96,
    fill: ['#17454f', '#1b5a58'],
    snow: 'rgba(182,244,228,0.3)',
  });
  ridge(c, g, s, rand, {
    base: horizon + 2,
    low: 6,
    high: 50,
    spacing: 74,
    fill: ['#0e323a', '#123f41'],
    snow: 'rgba(160,232,214,0.17)',
  });

  // Snowfield: gives the forest somewhere to stand and fills the flanks of the road.
  const ground = c.createLinearGradient(0, horizon, 0, h);
  ground.addColorStop(0, '#16494a');
  ground.addColorStop(0.16, '#0c2c30');
  ground.addColorStop(0.55, '#07191d');
  ground.addColorStop(1, '#040c0f');
  c.fillStyle = ground;
  c.fillRect(0, horizon, w, h - horizon);

  /** Treeline rows: clumped heights so it reads as a forest and not as a fence. */
  const treeline = (base: number, min: number, max: number, spacing: number, body: string, clear: number) => {
    const phase = rand() * 6;
    for (let x = -10; x < w + 10; x += spacing * s * (0.55 + rand() * 0.7)) {
      if (Math.abs(x - centerX) < clear) continue;
      const clump = 0.55 + 0.45 * Math.sin(x / (61 * s) + phase) * Math.sin(x / (23 * s) + phase * 2);
      const away = 0.55 + 0.45 * Math.min(1, Math.abs(x - centerX) / Math.max(1, w * 0.4));
      const tall = (min + (max - min) * clump * rand()) * s * away + min * s * 0.3;
      spruce(c, x, base + Math.sin(x / (90 * s) + phase) * 3 * s, tall, tall * (0.22 + rand() * 0.07), rand, { body });
    }
  };
  treeline(horizon + 3 * s, 12, 40, 8, '#10393e', 0);
  treeline(horizon + 11 * s, 18, 70, 15, '#0a2a2f', edge(horizon) + 12 * s);

  // Low mist lifting off the snow, separating the treeline from the near groves.
  const mist = c.createLinearGradient(0, horizon - 14 * s, 0, horizon + 34 * s);
  mist.addColorStop(0, 'rgba(96,214,190,0)');
  mist.addColorStop(0.55, 'rgba(96,214,190,0.16)');
  mist.addColorStop(1, 'rgba(96,214,190,0)');
  c.fillStyle = mist;
  c.fillRect(0, horizon - 14 * s, w, 48 * s);

  // Soft drifts catching the sky light.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const y = horizon + (h - horizon) * (0.07 + i * i * 0.04);
      const from = centerX + side * edge(y) * 1.05;
      const to = from + side * w * (0.22 + rand() * 0.2);
      c.strokeStyle = `rgba(150,236,214,${(0.1 - i * 0.015).toFixed(3)})`;
      c.lineWidth = (1.2 + i * 0.9) * s;
      c.beginPath();
      c.moveTo(from, y + (6 + rand() * 8) * s);
      c.quadraticCurveTo((from + to) / 2, y - (8 + i * 5) * s, to, y + rand() * 14 * s);
      c.stroke();
    }
  }

  // Groves beside the road, far to near. They keep well clear of the roadside landmarks.
  const depths = [0.09, 0.14, 0.2, 0.28, 0.38, 0.51, 0.68, 0.9];
  depths.forEach((depth, row) => {
    const near = row / (depths.length - 1);
    for (const side of [-1, 1] as const) {
      const count = row < 4 ? 4 : 3;
      for (let i = 0; i < count; i++) {
        const d = depth * (0.9 + rand() * 0.22);
        const y = g.topY + d * g.depthSpan;
        const half = edge(y);
        const out = 1.72 + i * (row < 4 ? 0.62 : 0.5) + rand() * 0.45;
        const x = centerX + side * half * out;
        const tall = Math.min(250 * s, Math.max(20 * s, half * (0.5 + rand() * 0.55)));
        const width = tall * (0.2 + rand() * 0.07);
        if (x < -width || x > w + width) continue;
        const base = y + rand() * 6 * s;

        c.fillStyle = 'rgba(2,10,12,0.35)';
        c.beginPath();
        c.ellipse(x, base, width * 0.95, Math.max(1.5, width * 0.13), 0, 0, Math.PI * 2);
        c.fill();
        spruce(c, x, base, tall, width, rand, {
          body: mix([12, 48, 51], [3, 15, 17], Math.min(1, near * 1.35)),
          snow: `rgba(150,232,212,${(0.26 - near * 0.12).toFixed(2)})`,
          lit: side < 0 ? 1 : -1,
        });
      }
    }
  });
}
