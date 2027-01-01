/**
 * The building around the stage: back wall, lighting arches, floor and haze.
 *
 * Painted once into the dark layer, under the four zones, so none of it costs
 * anything per frame. It stays dim on purpose: the zones, the road and above
 * all the notes have to read in front of it. Nothing is random.
 */
import { Rgb, rgba } from './atmosphere';
import type { HighwayGeometry } from './geometry';
import { Mood, StageLayout, moodGain, vanishingY, venueArches } from './stageModel';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const TAU = Math.PI * 2;

/** A soft ellipse of light that reaches nothing at its own edge. */
export function softEllipse(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: Rgb, alpha: number): void {
  if (rx <= 0 || ry <= 0) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, rgba(color, alpha));
  grad.addColorStop(0.5, rgba(color, alpha * 0.45));
  grad.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

/** Pleated cloth: each fold catches the light down one side. */
function paintDrapes(ctx: Ctx, g: HighwayGeometry, s: StageLayout, mood: Mood): void {
  const fold = Math.max(26, 50 * s.unit);
  for (let x = (g.centerX % fold) - fold; x < g.w; x += fold) {
    const grad = ctx.createLinearGradient(x, 0, x + fold, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.34)');
    grad.addColorStop(0.55, rgba(mood.house, 0.065));
    grad.addColorStop(1, 'rgba(0,0,0,0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 0, fold + 0.5, s.stageY);
  }
  // The cloth falls into shadow toward the rafters.
  const shade = ctx.createLinearGradient(0, 0, 0, s.stageY);
  shade.addColorStop(0, 'rgba(0,0,0,0.6)');
  shade.addColorStop(0.5, 'rgba(0,0,0,0.12)');
  shade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, g.w, s.stageY);
}

/** Light fanning up from behind the drum riser. */
function paintSunburst(ctx: Ctx, g: HighwayGeometry, s: StageLayout, mood: Mood): void {
  const x = g.centerX;
  const y = s.kitBase;
  const reach = Math.max(g.w * 0.6, s.stageY * 1.1);
  const grad = ctx.createRadialGradient(x, y, 0, x, y, reach);
  grad.addColorStop(0, rgba(mood.house, 0.2 * moodGain(mood)));
  grad.addColorStop(0.45, rgba(mood.house, 0.07 * moodGain(mood)));
  grad.addColorStop(1, rgba(mood.house, 0));
  ctx.fillStyle = grad;
  const rays = 11;
  const step = Math.PI / rays;
  ctx.beginPath();
  for (let i = 0; i < rays; i++) {
    const a = Math.PI + i * step + step * 0.28;
    const b = a + step * 0.44;
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
    ctx.lineTo(x + Math.cos(b) * reach, y + Math.sin(b) * reach);
    ctx.closePath();
  }
  ctx.fill();
}

/** Lighting arches, nearest last, so the road runs into a tunnel of them. */
function paintArches(ctx: Ctx, g: HighwayGeometry, s: StageLayout, mood: Mood): void {
  const u = s.unit;
  const cx = g.centerX;
  const arches = venueArches(g, s);
  const half = (rx: number, ry: number) => {
    ctx.beginPath();
    ctx.ellipse(cx, s.stageY, rx, ry, 0, Math.PI, TAU);
    ctx.stroke();
  };
  arches.forEach(({ rx, ry }, i) => {
    // The farther an arch, the brighter its haze and the thinner its steel.
    const near = i / Math.max(1, arches.length - 1);
    const thick = (9 + 7 * near) * u;
    ctx.lineWidth = thick;
    ctx.strokeStyle = 'rgba(3,3,6,0.55)';
    half(rx, ry);
    ctx.lineWidth = Math.max(1, 1.5 * u);
    ctx.strokeStyle = rgba(mood.house, 0.34 - 0.1 * near);
    half(rx - thick / 2, ry - thick / 2);
    ctx.strokeStyle = rgba(mood.house, 0.15);
    half(rx + thick / 2, ry + thick / 2);
    // House bulbs: small and round, never to be mistaken for a note.
    const bulbs = 12 + i * 4;
    const r = Math.max(1, (1.5 + near) * u);
    for (let k = 1; k < bulbs; k++) {
      const a = Math.PI + (k / bulbs) * Math.PI;
      const x = cx + Math.cos(a) * rx;
      const y = s.stageY + Math.sin(a) * ry;
      if (x < -r || x > g.w + r) continue;
      softEllipse(ctx, x, y, r * 4, r * 4, mood.house, 0.3);
      ctx.fillStyle = 'rgba(255,240,222,0.46)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
  });
}

/** A polished floor: boards that meet where the road does, and what they reflect. */
function paintDeckFloor(ctx: Ctx, g: HighwayGeometry, s: StageLayout, mood: Mood): void {
  const { w, h, centerX } = g;
  const u = s.unit;
  const top = s.stageY;
  const tall = h - top;
  if (tall <= 0) return;

  const base = ctx.createLinearGradient(0, top, 0, h);
  base.addColorStop(0, rgba(mood.house, 0.13 * moodGain(mood)));
  base.addColorStop(0.3, 'rgba(0,0,0,0.16)');
  base.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = base;
  ctx.fillRect(0, top, w, tall);

  // Reflections of the lamps above, drawn out long by the varnish.
  for (const f of [0.04, 0.13, 0.24, 0.76, 0.87, 0.96]) {
    softEllipse(ctx, w * f, top, Math.max(8, w * 0.025), tall * 0.75, mood.house, 0.16);
  }

  const vy = vanishingY(g);
  const t = (top - vy) / Math.max(1, h - vy);
  ctx.lineWidth = Math.max(1, 1.2 * u);
  ctx.strokeStyle = rgba(mood.house, 0.1);
  ctx.beginPath();
  const spread = Math.max(w, h * 0.9);
  for (let i = -12; i <= 12; i++) {
    const x = centerX + (i / 12) * spread * 1.5;
    ctx.moveTo(centerX + (x - centerX) * t, top);
    ctx.lineTo(x, h);
  }
  ctx.stroke();
  // Board ends, closer together the farther they are.
  const seams = 7;
  for (let i = 1; i < seams; i++) {
    const y = top + tall * (i / seams) ** 1.8;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(0, y, w, Math.max(1, 1.5 * u));
    ctx.fillStyle = rgba(mood.house, 0.05);
    ctx.fillRect(0, y + Math.max(1, 1.5 * u), w, 1);
  }
}

/** Darkened corners, which pull the eye to the road. */
function paintVignette(ctx: Ctx, g: HighwayGeometry): void {
  const { w, h } = g;
  const side = w * 0.22;
  for (const [from, to, x] of [
    [0, side, 0],
    [w, w - side, w - side],
  ] as const) {
    const grad = ctx.createLinearGradient(from, 0, to, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.42)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 0, side, h);
  }
}

/** The whole backdrop. The sky gradient must already be on the surface. */
export function paintVenue(ctx: Ctx, g: HighwayGeometry, s: StageLayout, mood: Mood): void {
  const { w, h, centerX } = g;
  paintDrapes(ctx, g, s, mood);
  // The house light, behind the riser.
  const gain = moodGain(mood);
  softEllipse(ctx, centerX, s.horizon, w * 0.55, h * 0.36, mood.house, 0.24 * gain);
  paintSunburst(ctx, g, s, mood);
  paintArches(ctx, g, s, mood);
  // Haze lying where the wall meets the floor.
  softEllipse(ctx, centerX, s.stageY, w * 0.75, h * 0.12, mood.house, 0.2 * gain);
  paintDeckFloor(ctx, g, s, mood);
  paintVignette(ctx, g);
}
