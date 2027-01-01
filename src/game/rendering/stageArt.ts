/**
 * The stage itself, painted ahead of time. Two passes of the same drawing:
 *
 *   dark  the whole room with the gear as quiet silhouettes
 *   lit   the gear and its light only, on a transparent layer
 *
 * The show (stageShow.ts) lights a zone by copying that zone's rectangle of the
 * lit layer over the dark one, so every gradient here is drawn just once.
 * Nothing is random: the room is the same every time it is rebuilt.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { Rgb, STEM_THEMES, rgba } from './atmosphere';
import type { HighwayGeometry } from './geometry';
import { Mood, StageLayout, roadHalfAt, vanishingY } from './stageModel';
import { paintVenue, softEllipse } from './venueArt';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const TAU = Math.PI * 2;
const GOLD: Rgb = [255, 214, 110];

export type GoldZones = Readonly<Record<StemId, boolean>>;

interface Brush {
  ctx: Ctx;
  g: HighwayGeometry;
  s: StageLayout;
  lit: boolean;
  /** The zone's own colour. */
  tint: Rgb;
  /** Trim colour: gold once this part has been mastered on this song. */
  trim: Rgb;
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry = rx): void {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, TAU);
}

function line(ctx: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** A speaker cone, used by the amp cabinets and the subs. */
function speaker(b: Brush, x: number, y: number, r: number): void {
  const { ctx, lit, tint } = b;
  ctx.fillStyle = lit ? '#1E100A' : '#07070A';
  disc(ctx, x, y, r);
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.11);
  ctx.strokeStyle = rgba(tint, lit ? 0.9 : 0.13);
  ctx.stroke();
  ctx.lineWidth = Math.max(0.6, r * 0.05);
  ctx.strokeStyle = rgba(tint, lit ? 0.45 : 0.07);
  disc(ctx, x, y, r * 0.64);
  ctx.stroke();
  ctx.fillStyle = rgba(tint, lit ? 0.75 : 0.1);
  disc(ctx, x, y, r * 0.24);
  ctx.fill();
}

/** How far back a cabinet goes, as a share of the way to the vanishing point. */
const CAB_DEPTH = 0.07;

/**
 * The side and top of a box whose front is at (x, y, w, h), seen from the
 * player's eye, so the gear stands on the stage instead of lying flat on it.
 * Draw it before the front.
 */
function solid(b: Brush, x: number, y: number, w: number, h: number, side: string, top: string): void {
  const { ctx, g, lit, trim } = b;
  const vx = g.centerX;
  const vy = vanishingY(g);
  const bx = (px: number) => px + (vx - px) * CAB_DEPTH;
  const by = (py: number) => py + (vy - py) * CAB_DEPTH;
  const face = (points: readonly number[], fill: string) => {
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(trim, lit ? 0.4 : 0.09);
    ctx.stroke();
  };
  // Only the side turned toward the middle of the room can be seen.
  const edge = x + w < vx ? x + w : x > vx ? x : null;
  if (edge !== null) face([edge, y, bx(edge), by(y), bx(edge), by(y + h), edge, y + h], side);
  if (y > vy) face([x, y, x + w, y, bx(x + w), by(y), bx(x), by(y)], top);
}

/** The light a cabinet's top edge catches. */
function catchLight(b: Brush, x: number, y: number, w: number): void {
  b.ctx.fillStyle = rgba(b.lit ? STEM_THEMES.guitar.line : b.tint, b.lit ? 0.5 : 0.1);
  b.ctx.fillRect(x + w * 0.08, y + 1, w * 0.84, 1);
}

// ---- Amp Wall (guitar) -----------------------------------------------------

function paintAmpWall(b: Brush): void {
  const { ctx, g, s, lit, tint, trim } = b;
  const u = s.unit;
  const floor = s.stageY - 2;
  const room = floor - s.rigBottom;
  const cab = Math.max(22, Math.min(78 * u, room / 2.55));
  const gap = Math.max(2, 4 * u);
  const inner = g.centerX - s.column - gap;
  const heights = [2, 2, 1, 2, 2, 1, 2];

  for (const side of [-1, 1]) {
    const mid = g.centerX + side * (s.column + inner * 0.4);
    if (lit) softEllipse(ctx, mid, s.stageY - room * 0.34, inner * 0.64, room * 0.7, tint, 0.5);

    // Outermost first: a neighbour's front hides the side it would hide in life.
    const columns = Math.ceil(inner / (cab + gap));
    for (let col = columns - 1; col >= 0; col--) {
      const x = side < 0 ? inner - (col + 1) * (cab + gap) + gap : g.w - inner + col * (cab + gap);
      const stack = heights[col % heights.length];
      for (let i = 0; i < stack; i++) {
        const y = floor - (i + 1) * cab - i * gap;
        solid(b, x, y, cab, cab, lit ? '#2A1508' : '#08070A', lit ? '#6B3A17' : '#15131A');
        ctx.fillStyle = lit ? '#48260F' : '#0D0C10';
        box(ctx, x, y, cab, cab, 4 * u);
        ctx.fill();
        ctx.lineWidth = Math.max(1, 1.6 * u);
        ctx.strokeStyle = rgba(trim, lit ? 0.7 : 0.12);
        ctx.stroke();
        catchLight(b, x, y, cab);
        speaker(b, x + cab / 2, y + cab / 2, cab * 0.34);
      }
      // The head on top, with its lamps.
      const headH = cab * 0.3;
      const top = floor - stack * cab - (stack - 1) * gap - headH - gap;
      solid(b, x + cab * 0.04, top, cab * 0.92, headH, lit ? '#341C0A' : '#09080B', lit ? '#7E461B' : '#18161D');
      ctx.fillStyle = lit ? '#5C3314' : '#0F0E12';
      box(ctx, x + cab * 0.04, top, cab * 0.92, headH, 3 * u);
      ctx.fill();
      ctx.fillStyle = rgba(lit ? STEM_THEMES.guitar.spark : tint, lit ? 0.95 : 0.14);
      for (let k = 0; k < 4; k++) {
        disc(ctx, x + cab * (0.2 + k * 0.13), top + headH / 2, Math.max(1, cab * 0.028));
        ctx.fill();
      }
    }
  }
}

// ---- Back Riser (drums) ----------------------------------------------------

function paintRiser(b: Brush): void {
  const { ctx, g, s, lit, tint, trim } = b;
  const cx = g.centerX;
  const base = s.kitBase;
  const H = s.kitHeight;
  const W = s.column * 0.74;
  const deck = Math.max(6, H * 0.14);
  const rim = rgba(lit ? STEM_THEMES.drums.spark : tint, lit ? 0.95 : 0.16);
  const shell = lit ? '#7A2313' : '#100C10';
  // Kept below note brightness: the score sits over the kit on wide screens.
  const head = lit ? '#C9987C' : '#17121A';

  if (lit) softEllipse(ctx, cx, base - H * 0.3, s.column * 0.98, H * 0.95, tint, 0.5);

  // The riser's front steps down to the floor. The road covers its middle, and
  // what shows either side keeps the drum zone visible under any HUD.
  const foot = s.stageY;
  const front = base + deck;
  if (foot - front > 16 * s.unit) {
    const topHalf = W * 1.08;
    const footHalf = s.column * 0.98;
    const halfAt = (t: number) => topHalf + (footHalf - topHalf) * t;
    if (lit) softEllipse(ctx, cx, front + (foot - front) * 0.4, s.column, (foot - front) * 0.75, tint, 0.34);
    const steps = 3;
    for (let i = 0; i < steps; i++) {
      const y0 = front + ((foot - front) * i) / steps;
      const y1 = front + ((foot - front) * (i + 1)) / steps;
      const half = halfAt((i + 1) / steps);
      ctx.fillStyle = lit ? ['#34110B', '#2A0E0A', '#220B08'][i] : '#0E0B0F';
      ctx.fillRect(cx - half, y0, half * 2, y1 - y0);
      ctx.fillStyle = rgba(trim, lit ? 0.9 : 0.14);
      ctx.fillRect(cx - half, y0, half * 2, Math.max(1.5, 2.5 * s.unit));
      // A lamp at each end of the step.
      const r = Math.max(2, 5 * s.unit);
      for (const side of [-1, 1]) {
        const lx = cx + side * (half - r * 2.5);
        const ly = (y0 + y1) / 2;
        if (lit) softEllipse(ctx, lx, ly, r * 3, r * 3, STEM_THEMES.drums.spark, 0.7);
        ctx.fillStyle = lit ? '#FFE3C2' : rgba(tint, 0.16);
        disc(ctx, lx, ly, r);
        ctx.fill();
      }
    }
  }

  // The riser and its light strip.
  ctx.fillStyle = lit ? '#2A0F0B' : '#0E0B0F';
  ctx.beginPath();
  ctx.moveTo(cx - W, base);
  ctx.lineTo(cx + W, base);
  ctx.lineTo(cx + W * 1.08, base + deck);
  ctx.lineTo(cx - W * 1.08, base + deck);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = rgba(trim, lit ? 0.95 : 0.18);
  ctx.fillRect(cx - W, base - 1, W * 2, Math.max(1.5, deck * 0.16));

  const stroke = Math.max(1, H * 0.022);
  /** A tom or floor tom seen from a little above. */
  const drum = (x: number, y: number, r: number, tall: number) => {
    ctx.fillStyle = shell;
    ctx.fillRect(x - r, y, r * 2, tall);
    disc(ctx, x, y + tall, r, r * 0.3);
    ctx.fill();
    ctx.fillStyle = head;
    disc(ctx, x, y, r, r * 0.3);
    ctx.fill();
    ctx.strokeStyle = rim;
    ctx.lineWidth = stroke;
    ctx.stroke();
  };
  const cymbal = (x: number, y: number, r: number) => {
    ctx.strokeStyle = rgba(trim, lit ? 0.55 : 0.12);
    ctx.lineWidth = stroke;
    line(ctx, x, y, x, base);
    ctx.fillStyle = rgba(lit ? GOLD : tint, lit ? 0.9 : 0.14);
    disc(ctx, x, y, r, r * 0.16);
    ctx.fill();
  };
  cymbal(cx - W * 0.82, base - H * 0.72, W * 0.22);
  cymbal(cx + W * 0.82, base - H * 0.66, W * 0.22);
  drum(cx - W * 0.6, base - H * 0.3, W * 0.15, H * 0.14);
  drum(cx + W * 0.62, base - H * 0.34, W * 0.18, H * 0.27);
  drum(cx - W * 0.28, base - H * 0.7, W * 0.17, H * 0.14);
  drum(cx + W * 0.28, base - H * 0.7, W * 0.17, H * 0.14);

  // Kick drum, facing the room.
  const r = H * 0.27;
  ctx.fillStyle = shell;
  disc(ctx, cx, base - r, r);
  ctx.fill();
  ctx.fillStyle = head;
  disc(ctx, cx, base - r, r * 0.8);
  ctx.fill();
  ctx.strokeStyle = rim;
  ctx.lineWidth = stroke * 1.6;
  disc(ctx, cx, base - r, r);
  ctx.stroke();

  // Blinders: the drummer's lamp towers, visible even when a HUD covers the kit.
  const lamp = Math.max(2.5, H * 0.055);
  for (const side of [-1, 1]) {
    const x = cx + side * s.column * 0.9;
    ctx.strokeStyle = rgba(trim, lit ? 0.5 : 0.1);
    ctx.lineWidth = stroke;
    line(ctx, x, base - H * 0.5, x, base + deck);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 2; col++) {
        const lx = x + (col - 0.5) * lamp * 2.3;
        const ly = base - H * 0.92 + row * lamp * 2.3;
        if (lit) softEllipse(ctx, lx, ly, lamp * 2.2, lamp * 2.2, STEM_THEMES.drums.spark, 0.6);
        ctx.fillStyle = lit ? '#FFE3C2' : rgba(tint, 0.13);
        disc(ctx, lx, ly, lamp);
        ctx.fill();
      }
    }
  }
}

// ---- Key Rig (piano) -------------------------------------------------------

function paintRig(b: Brush): void {
  const { ctx, g, s, lit, tint, trim } = b;
  const u = s.unit;
  const { w, centerX } = g;
  const y = s.trussY;
  const depth = Math.max(8, 14 * u);

  if (lit) {
    for (const x of [w * 0.18, w * 0.82]) {
      softEllipse(ctx, x, y + depth, w * 0.18, Math.min(y + depth, s.rigBottom - y) * 0.98, tint, 0.38);
    }
  }

  // The truss.
  ctx.strokeStyle = rgba(trim, lit ? 0.85 : 0.17);
  ctx.lineWidth = Math.max(1, 2 * u);
  line(ctx, 0, y, w, y);
  line(ctx, 0, y + depth, w, y + depth);
  ctx.lineWidth = Math.max(0.6, u);
  ctx.beginPath();
  for (let x = 0, i = 0; x <= w + depth; x += depth, i++) {
    const ly = i % 2 ? y + depth : y;
    if (i) ctx.lineTo(x, ly);
    else ctx.moveTo(x, ly);
  }
  ctx.stroke();

  // Glass panels with a run of keys along the bottom edge, hung from the truss.
  const pw = Math.max(38, Math.min(112 * u, w * 0.11));
  const step = pw * 1.32;
  const hang = Math.max(20, s.rigBottom - y - depth - 8 * u);
  const covered = s.kitBase - s.kitHeight - 14 * u;
  for (let i = 0; i * step < w / 2 + pw; i++) {
    for (const side of i === 0 ? [1] : [-1, 1]) {
      const px = centerX + side * i * step - pw / 2;
      // Where the drums reach up high, the panels above them make room.
      if (covered < s.rigBottom && Math.abs(i * step) < s.column + pw / 2) continue;
      const ph = hang * (i % 2 ? 0.76 : 1);
      const top = y + depth + 4 * u;
      ctx.strokeStyle = rgba(trim, lit ? 0.5 : 0.1);
      ctx.lineWidth = 1;
      line(ctx, px + pw * 0.2, y + depth, px + pw * 0.2, top);
      line(ctx, px + pw * 0.8, y + depth, px + pw * 0.8, top);

      ctx.fillStyle = rgba(tint, lit ? 0.24 : 0.035);
      box(ctx, px, top, pw, ph, 5 * u);
      ctx.fill();
      ctx.strokeStyle = rgba(trim, lit ? 0.85 : 0.14);
      ctx.lineWidth = Math.max(1, 1.4 * u);
      ctx.stroke();
      ctx.fillStyle = rgba(STEM_THEMES.piano.spark, lit ? 0.22 : 0.03);
      ctx.beginPath();
      ctx.moveTo(px + pw * 0.14, top);
      ctx.lineTo(px + pw * 0.4, top);
      ctx.lineTo(px + pw * 0.14, top + ph * 0.62);
      ctx.closePath();
      ctx.fill();

      const keys = 7;
      const kw = (pw - 8 * u) / keys;
      const kh = Math.min(ph * 0.3, 24 * u);
      const ky = top + ph - kh - 4 * u;
      for (let k = 0; k < keys; k++) {
        ctx.fillStyle = rgba(STEM_THEMES.piano.spark, lit ? 0.92 : 0.09);
        ctx.fillRect(px + 4 * u + k * kw, ky, kw - 1, kh);
      }
      ctx.fillStyle = lit ? '#101824' : '#07080C';
      for (const k of [1, 2, 4, 5, 6]) ctx.fillRect(px + 4 * u + k * kw - kw * 0.3, ky, kw * 0.6, kh * 0.62);
    }
  }

  // Lamps along the truss, where the spotlights come from.
  for (const f of [0.05, 0.12, 0.22, 0.78, 0.88, 0.95]) {
    ctx.fillStyle = lit ? '#EAF5FF' : rgba(tint, 0.2);
    disc(ctx, w * f, y + depth + 3 * u, Math.max(2, 4 * u));
    ctx.fill();
  }
}

// ---- Low-End Floor (bass) --------------------------------------------------

function paintFloor(b: Brush): void {
  const { ctx, g, s, lit, tint, trim } = b;
  const u = s.unit;
  const { w, h, centerX } = g;
  const top = s.stageY;

  // Boards running toward the riser, on the same lines as the floor beneath.
  ctx.strokeStyle = rgba(tint, lit ? 0.24 : 0.06);
  ctx.lineWidth = Math.max(1, 1.5 * u);
  const vanishY = vanishingY(g);
  for (let i = -9; i <= 9; i++) {
    const x = centerX + (i / 9) * w * 1.25;
    const t = (top - vanishY) / Math.max(1, h - vanishY);
    line(ctx, centerX + (x - centerX) * t, top, x, h);
  }

  // The lip of the stage.
  ctx.fillStyle = rgba(trim, lit ? 0.85 : 0.13);
  ctx.fillRect(0, top, w, Math.max(1.5, 3 * u));

  const size = s.subSize;
  const base = s.subBaseY;
  const inner = roadHalfAt(g, base) + 6 * u;
  for (const side of [-1, 1]) {
    const sx = s.aim.bass[side < 0 ? 0 : 2];
    if (lit) {
      // Sound rolling out across the floor.
      const rx = Math.max(size * 2, centerX * 0.8);
      const ry = Math.min(size * 2, h - base);
      softEllipse(ctx, sx, base, rx, Math.min(ry, base - top), tint, 0.55);
      ctx.lineWidth = Math.max(1, 2.2 * u);
      for (let i = 1; i <= 3; i++) {
        ctx.strokeStyle = rgba(tint, 0.42 - i * 0.1);
        ctx.beginPath();
        ctx.ellipse(sx, base, size * (0.7 + i * 0.55), size * (0.16 + i * 0.13), 0, 0, TAU);
        ctx.stroke();
      }
    }
    // Outermost first, as with the amps.
    let count = 0;
    while (count < 3) {
      const x = centerX + side * (inner + count * (size + 5 * u));
      if (side < 0 ? x <= size * 0.35 : x >= w - size * 0.35) break;
      count++;
    }
    for (let i = count - 1; i >= 0; i--) {
      const x = centerX + side * (inner + i * (size + 5 * u));
      const left = side < 0 ? x - size : x;
      // The cabinet's shadow, and its colour lying in the varnish below it.
      if (!lit) softEllipse(ctx, left + size / 2, base, size * 0.7, size * 0.16, [0, 0, 0], 0.75);
      else softEllipse(ctx, left + size / 2, base + size * 0.3, size * 0.4, size * 0.6, tint, 0.4);
      solid(b, left, base - size, size, size, lit ? '#17123B' : '#08070C', lit ? '#3D329A' : '#15131F');
      ctx.fillStyle = lit ? '#29206A' : '#0C0B12';
      box(ctx, left, base - size, size, size, 5 * u);
      ctx.fill();
      ctx.strokeStyle = rgba(trim, lit ? 0.75 : 0.12);
      ctx.lineWidth = Math.max(1, 1.6 * u);
      ctx.stroke();
      catchLight(b, left, base - size, size);
      speaker(b, left + size / 2, base - size / 2, size * 0.37);
    }
  }
}

const PAINTERS: Record<StemId, (b: Brush) => void> = {
  piano: paintRig,
  guitar: paintAmpWall,
  drums: paintRiser,
  bass: paintFloor,
};

/**
 * Paints one pass. The dark pass fills the room; the lit pass must be given a
 * transparent surface, and keeps each zone inside its own rectangles.
 */
export function paintStage(
  ctx: Ctx,
  g: HighwayGeometry,
  s: StageLayout,
  mood: Mood,
  gold: GoldZones,
  lit: boolean
): void {
  const { w, h } = g;
  if (!lit) {
    const at = Math.max(0.05, Math.min(0.9, s.stageY / h));
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, mood.sky[0]);
    sky.addColorStop(at, mood.sky[1]);
    sky.addColorStop(1, mood.sky[2]);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    paintVenue(ctx, g, s, mood);
  }

  for (const stem of SPATIAL_STEM_ORDER) {
    const theme = STEM_THEMES[stem];
    ctx.save();
    ctx.beginPath();
    for (const r of s.zones[stem]) ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    PAINTERS[stem]({ ctx, g, s, lit, tint: theme.glow, trim: gold[stem] ? GOLD : theme.glow });
    ctx.restore();
  }
}
