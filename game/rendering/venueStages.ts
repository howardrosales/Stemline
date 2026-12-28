/**
 * Streak stages: every venue has four looks that follow the streak tiers
 * (0, 10, 25, 50 — the same steps that raise the multiplier).
 *
 * Mobile budget:
 *   - scenery is painted ONCE into the cached backdrop when the stage changes
 *   - per-frame effects only blit small pre-rendered sprites
 *   - no shadowBlur, filters or per-frame gradients, and nothing strobes
 *
 *   stage         0              1               2              3
 *   drums   The Foundry    Stoked          Molten Pour    White Heat
 *   bass    The Abyss      Glow Reef       Jelly Bloom    Leviathan
 *   guitar  Sunset Strip   Golden Hour     Neon Night     Headliner
 *   piano   Moonlit Hall   Lantern Light   Rose Window    First Dawn
 *   other   Aurora Field   Northern Glow   Violet Storm   Meteor Sky
 */
import { StemId } from '../types';
import { HighwayGeometry } from './geometry';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Rgb = readonly [number, number, number];

export type VenueStage = 0 | 1 | 2 | 3;

export const VENUE_STAGE_NAMES: Record<StemId, readonly [string, string, string, string]> = {
  drums: ['The Foundry', 'Stoked', 'Molten Pour', 'White Heat'],
  bass: ['The Abyss', 'Glow Reef', 'Jelly Bloom', 'Leviathan'],
  guitar: ['Sunset Strip', 'Golden Hour', 'Neon Night', 'Headliner'],
  piano: ['Moonlit Hall', 'Lantern Light', 'Rose Window', 'First Dawn'],
  other: ['Aurora Field', 'Northern Glow', 'Violet Storm', 'Meteor Sky'],
};

export function toVenueStage(value: number): VenueStage {
  return Math.max(0, Math.min(3, Math.floor(value) || 0)) as VenueStage;
}

export interface StageLook {
  sky: readonly [string, string, string];
  glow: Rgb;
}

/** Sky and horizon light for stages 1..3 (stage 0 is the venue's own theme). */
const LOOKS: Record<StemId, readonly [StageLook, StageLook, StageLook]> = {
  drums: [
    { sky: ['#190604', '#5C1807', '#0D0706'], glow: [255, 118, 28] },
    { sky: ['#260903', '#933104', '#130805'], glow: [255, 156, 20] },
    { sky: ['#3B1503', '#C4640C', '#190B05'], glow: [255, 224, 140] },
  ],
  bass: [
    { sky: ['#02101F', '#06405C', '#030A12'], glow: [30, 200, 230] },
    { sky: ['#12032B', '#47107A', '#0A0417'], glow: [200, 80, 255] },
    { sky: ['#020A2E', '#0B3FA8', '#05061A'], glow: [70, 230, 255] },
  ],
  guitar: [
    { sky: ['#2B0F2E', '#B4512A', '#180C0C'], glow: [255, 178, 60] },
    { sky: ['#08041C', '#3D0F62', '#0C0614'], glow: [255, 60, 170] },
    { sky: ['#05051A', '#1B1A6B', '#0A0712'], glow: [255, 190, 80] },
  ],
  piano: [
    { sky: ['#0E0F22', '#3A3560', '#0B0B13'], glow: [255, 196, 120] },
    { sky: ['#120A26', '#4B2168', '#0D0814'], glow: [214, 150, 255] },
    { sky: ['#1B2348', '#B8617A', '#150F18'], glow: [255, 206, 160] },
  ],
  other: [
    { sky: ['#021319', '#0A4A40', '#040D0E'], glow: [80, 255, 170] },
    { sky: ['#0A0724', '#2C1A66', '#07070F'], glow: [160, 110, 255] },
    { sky: ['#10062A', '#5A1565', '#06100F'], glow: [255, 110, 210] },
  ],
};

export function stageLook(stem: StemId, stage: VenueStage): StageLook | null {
  return stage === 0 ? null : LOOKS[stem][stage - 1];
}

/**
 * Shared placement. Portrait phones have a tall sky above the highway; wide
 * screens have almost none, so scenery moves into the two flanks instead.
 */
function layoutFor(g: HighwayGeometry) {
  const horizon = g.topY + g.depthSpan * 0.06;
  const portrait = g.topY > g.h * 0.25;
  const ground = portrait ? horizon : g.h * 0.62;
  const skyTop = portrait ? Math.min(g.h * 0.16, horizon * 0.46) : g.h * 0.14;
  const highwayAtGround = g.topHalfW + Math.max(0, (ground - g.topY) / g.depthSpan) * g.halfWDiff;
  const reach = portrait ? g.w / 2 : Math.max(60, g.centerX - highwayAtGround - 12);
  const unit = Math.max(0.55, Math.min(1.4, Math.min(g.w, g.h) / 420));
  /** f = 0 at the outer screen edge, 1 at the inner limit of that side. */
  const x = (side: number, f: number) => (side < 0 ? f * reach : g.w - f * reach);
  return { horizon, portrait, ground, skyTop, skyH: Math.max(40, ground - skyTop), reach, unit, x };
}

function css(c: Rgb, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function disc(ctx: Ctx, x: number, y: number, r: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function halo(ctx: Ctx, x: number, y: number, r: number, color: Rgb, alpha: number): void {
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, css(color, alpha));
  grad.addColorStop(1, css(color, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function gear(ctx: Ctx, x: number, y: number, r: number, teeth: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < teeth * 4; i++) {
    const a = (i / (teeth * 4)) * Math.PI * 2;
    const rr = i % 4 < 2 ? r : r * 0.82;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.moveTo(x + r * 0.38, y);
  ctx.arc(x, y, r * 0.38, 0, Math.PI * 2, true);
  ctx.fill();
}

/** Static additions for stages 1..3, painted on top of the venue's base scenery. */
export function paintStageScenery(
  ctx: Ctx,
  g: HighwayGeometry,
  stem: StemId,
  stage: VenueStage
): void {
  if (stage === 0) return;
  const L = layoutFor(g);
  const { unit: u, ground, skyTop, skyH, x, reach } = L;

  if (stem === 'drums') {
    if (stage === 3) {
      // Giant white-hot forge wheels rising behind the floor.
      for (const side of L.portrait ? [0] : [-1, 1]) {
        const cx = side === 0 ? g.centerX : x(side, 0.7);
        const cy = skyTop + skyH * (L.portrait ? 0.55 : 0.34);
        const r = L.portrait ? Math.min(skyH * 0.42, reach * 0.55) : Math.min(skyH * 0.3, reach * 0.24);
        halo(ctx, cx, cy, r * 2, [255, 214, 130], 0.6);
        gear(ctx, cx, cy, r, 16, '#FFC35A');
        disc(ctx, cx, cy, r * 0.3, '#FFF4D2');
      }
    }
    if (stage >= 2) {
      // Ladles pouring molten metal from the rafters.
      for (const side of [-1, 1]) {
        const cx = x(side, 0.34);
        const top = skyTop + skyH * 0.12;
        ctx.fillStyle = '#120605';
        ctx.fillRect(cx - 2 * u, 0, 4 * u, top);
        ctx.beginPath();
        ctx.moveTo(cx - 24 * u, top);
        ctx.lineTo(cx + 24 * u, top);
        ctx.lineTo(cx + 16 * u, top + 28 * u);
        ctx.lineTo(cx - 16 * u, top + 28 * u);
        ctx.closePath();
        ctx.fill();
        const pour = ctx.createLinearGradient(0, top + 28 * u, 0, ground);
        pour.addColorStop(0, '#FFF0B0');
        pour.addColorStop(1, '#FF5A14');
        ctx.fillStyle = pour;
        ctx.fillRect(cx - 4 * u, top + 28 * u, 8 * u, ground - top - 28 * u);
        halo(ctx, cx, ground, 70 * u, [255, 150, 40], 0.75);
      }
    }
    // Open furnace mouths along the floor.
    for (const side of [-1, 1]) {
      for (const f of [0.52, 0.76]) {
        const cx = x(side, f);
        const rw = Math.min(17 * u, reach * 0.11);
        halo(ctx, cx, ground - rw, rw * 4, [255, 110, 30], 0.5);
        ctx.fillStyle = '#100504';
        ctx.fillRect(cx - rw * 1.5, ground - rw * 3.4, rw * 3, rw * 3.4);
        ctx.fillStyle = stage === 3 ? '#FFE08A' : '#FF7A1E';
        ctx.beginPath();
        ctx.moveTo(cx - rw, ground);
        ctx.lineTo(cx - rw, ground - rw * 1.5);
        ctx.arc(cx, ground - rw * 1.5, rw, Math.PI, 0);
        ctx.lineTo(cx + rw, ground);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#100504';
        for (let b = -1; b <= 1; b++) ctx.fillRect(cx + b * rw * 0.5 - u, ground - rw * 2.4, 2 * u, rw * 2.4);
      }
    }
  } else if (stem === 'bass') {
    // A reef of glowing kelp and coral on both sides.
    const tints: Rgb[] = [
      [40, 240, 210],
      [255, 90, 200],
      [110, 170, 255],
    ];
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const cx = x(side, 0.04 + i * 0.15);
        const tint = tints[(i + stage) % 3];
        const tall = (38 + ((i * 37) % 50)) * u * (0.75 + stage * 0.2);
        halo(ctx, cx, ground, 44 * u, tint, 0.28);
        ctx.strokeStyle = css(tint, 0.7);
        ctx.lineWidth = 4 * u;
        ctx.beginPath();
        ctx.moveTo(cx, ground + 14 * u);
        ctx.bezierCurveTo(cx - 16 * u, ground - tall * 0.35, cx + 18 * u, ground - tall * 0.65, cx, ground - tall);
        ctx.stroke();
        disc(ctx, cx, ground - tall, 4 * u, css(tint, 1));
      }
    }
    ctx.lineCap = 'butt';
    if (stage >= 2) {
      // Shafts of light falling from the surface.
      ctx.fillStyle = css(LOOKS.bass[stage - 1].glow, 0.09);
      for (let i = 0; i < 5; i++) {
        const sx = g.w * (0.08 + i * 0.21);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx + 26 * u, 0);
        ctx.lineTo(sx + 70 * u - 90 * u, ground);
        ctx.lineTo(sx - 46 * u - 90 * u, ground);
        ctx.closePath();
        ctx.fill();
      }
    }
  } else if (stem === 'guitar') {
    if (stage === 1) {
      // Palms against the golden hour.
      for (const side of [-1, 1]) {
        for (const [f, k] of [
          [0.16, 1],
          [0.4, 0.68],
        ]) {
          const bx = x(side, f);
          const top = ground - Math.min(150 * u, skyH * 0.7) * k;
          // Back-light so the silhouettes still read where the sky has turned dark.
          halo(ctx, bx - side * 16 * u * k, top + 16 * u, 84 * u * k, [255, 140, 60], L.portrait ? 0.2 : 0.55);
          ctx.strokeStyle = '#1A0710';
          ctx.fillStyle = '#1A0710';
          ctx.lineWidth = 7 * u * k;
          ctx.beginPath();
          ctx.moveTo(bx, ground + 20 * u);
          ctx.quadraticCurveTo(bx - side * 4 * u, (top + ground) / 2, bx - side * 16 * u * k, top);
          ctx.stroke();
          const cx = bx - side * 16 * u * k;
          for (let i = 0; i < 6; i++) {
            const a = -Math.PI + (i / 5) * Math.PI;
            const len = 46 * u * k;
            ctx.beginPath();
            ctx.moveTo(cx, top);
            ctx.quadraticCurveTo(cx + Math.cos(a) * len * 0.6, top + Math.sin(a) * len - 8 * u, cx + Math.cos(a) * len, top + Math.sin(a) * len * 0.35 + 14 * u * k);
            ctx.quadraticCurveTo(cx + Math.cos(a) * len * 0.5, top + Math.sin(a) * len * 0.4 + 2 * u, cx, top + 6 * u * k);
            ctx.fill();
          }
        }
      }
    } else {
      // A neon city skyline; the headliner stage adds floodlight towers.
      for (const side of [-1, 1]) {
        for (let i = 0; i < 6; i++) {
          const bw = reach / 6;
          const cx = x(side, (i + 0.5) / 6);
          const tall = (42 + ((i * 53 + (side > 0 ? 29 : 0)) % 78)) * u;
          const top = ground - tall;
          ctx.fillStyle = '#0B0518';
          ctx.fillRect(cx - bw * 0.45, top, bw * 0.9, tall + 40 * u);
          ctx.fillStyle = i % 2 ? '#FF3FA8' : '#35E0FF';
          ctx.fillRect(cx - bw * 0.45, top, bw * 0.9, 2.5 * u);
          ctx.fillStyle = stage === 3 ? 'rgba(255,208,110,0.85)' : 'rgba(255,150,220,0.6)';
          for (let wy = top + 9 * u; wy < ground - 4 * u; wy += 11 * u) {
            for (let k = -1; k <= 1; k++) {
              if ((Math.round(wy) + i * 3 + k) % 3 === 0) continue;
              ctx.fillRect(cx + k * bw * 0.24 - 1.5 * u, wy, 3 * u, 4 * u);
            }
          }
        }
        if (stage === 3) {
          const tx = x(side, 0.2);
          const ty = skyTop + skyH * 0.16;
          ctx.fillStyle = '#07040F';
          ctx.fillRect(tx - 3 * u, ty, 6 * u, ground - ty);
          ctx.fillRect(tx - 24 * u, ty - 14 * u, 48 * u, 20 * u);
          halo(ctx, tx, ty - 4 * u, 74 * u, [255, 226, 160], 0.55);
          for (let k = -2; k <= 2; k++) disc(ctx, tx + k * 9 * u, ty - 4 * u, 3.5 * u, '#FFF6DA');
        }
      }
    }
  } else if (stem === 'piano') {
    if (stage >= 2) {
      // Stained-glass rose windows.
      const jewels = ['#E5678F', '#E5B04C', '#4FB6C9', '#8A6CE0'];
      for (const side of L.portrait ? [-1] : [-1, 1]) {
        const cx = L.portrait ? g.w * 0.28 : x(side, 0.5);
        const cy = skyTop + skyH * 0.36;
        const r = Math.min(skyH * 0.27, reach * 0.42);
        halo(ctx, cx, cy, r * 2.2, [220, 150, 255], 0.45);
        disc(ctx, cx, cy, r, '#140B22');
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          ctx.fillStyle = jewels[i % 4];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, r * 0.88, a + 0.04, a + Math.PI / 6 - 0.04);
          ctx.closePath();
          ctx.fill();
          const b = a + Math.PI / 12;
          disc(ctx, cx + Math.cos(b) * r * 0.6, cy + Math.sin(b) * r * 0.6, r * 0.11, '#FFF0D0');
        }
        disc(ctx, cx, cy, r * 0.26, '#FFE9B8');
      }
    }
    // Candle lanterns hung through the hall.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const cx = x(side, 0.14 + i * 0.27);
        const cy = skyTop + skyH * (0.62 + (i % 2) * 0.14);
        ctx.fillStyle = '#08080E';
        ctx.fillRect(cx - 0.75, 0, 1.5, cy - 9 * u);
        halo(ctx, cx, cy, 38 * u, [255, 184, 96], 0.55);
        ctx.fillRect(cx - 7 * u, cy - 11 * u, 14 * u, 3 * u);
        ctx.fillStyle = '#FFD58A';
        ctx.fillRect(cx - 5 * u, cy - 8 * u, 10 * u, 14 * u);
        ctx.fillStyle = '#08080E';
        ctx.fillRect(cx - 7 * u, cy + 6 * u, 14 * u, 3 * u);
      }
    }
  } else {
    // Snow-capped peaks, then bigger ringed moons as the storm builds.
    for (const side of [-1, 1]) {
      for (const [f, k] of [
        [0.14, 1],
        [0.48, 0.66],
      ]) {
        const cx = x(side, f);
        const tall = Math.min(130 * u, skyH * 0.6) * k;
        const half = tall * 0.95;
        ctx.fillStyle = '#071A1F';
        ctx.beginPath();
        ctx.moveTo(cx - half, ground + 20 * u);
        ctx.lineTo(cx, ground - tall);
        ctx.lineTo(cx + half, ground + 20 * u);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = css(LOOKS.other[stage - 1].glow, 0.45);
        ctx.lineWidth = 2 * u;
        ctx.stroke();
        ctx.fillStyle = css(LOOKS.other[stage - 1].glow, 0.75);
        const cap = tall * 0.3;
        const capHalf = (cap / (tall + 20 * u)) * half;
        ctx.beginPath();
        ctx.moveTo(cx, ground - tall);
        ctx.lineTo(cx + capHalf, ground - tall + cap);
        ctx.lineTo(cx, ground - tall + cap * 0.7);
        ctx.lineTo(cx - capHalf, ground - tall + cap);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (stage >= 2) {
      const cx = x(1, 0.42);
      const cy = skyTop + skyH * 0.2;
      const r = Math.min(30 * u, reach * 0.2) * (stage === 3 ? 1.35 : 1);
      halo(ctx, cx, cy, r * 3.2, LOOKS.other[stage - 1].glow, 0.42);
      disc(ctx, cx, cy, r, stage === 3 ? '#FFD3F0' : '#D9CCFF');
      ctx.strokeStyle = css(LOOKS.other[stage - 1].glow, 0.85);
      ctx.lineWidth = 3 * u;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 1.75, r * 0.42, -0.35, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

type SpriteName = 'jelly' | 'whale' | 'burstGold' | 'burstPink' | 'burstCyan' | 'beam' | 'note' | 'petal' | 'streak' | 'curtain';

const SPRITE_SIZE: Record<SpriteName, readonly [number, number]> = {
  jelly: [48, 72],
  whale: [256, 96],
  burstGold: [128, 128],
  burstPink: [128, 128],
  burstCyan: [128, 128],
  beam: [64, 256],
  note: [32, 48],
  petal: [24, 16],
  streak: [128, 8],
  curtain: [64, 192],
};

function paintSprite(c: Ctx, name: SpriteName): void {
  const [w, h] = SPRITE_SIZE[name];
  if (name === 'jelly') {
    halo(c, 24, 24, 24, [190, 130, 255], 0.55);
    c.fillStyle = 'rgba(214,180,255,0.85)';
    c.beginPath();
    c.arc(24, 26, 15, Math.PI, 0);
    c.quadraticCurveTo(24, 20, 9, 26);
    c.fill();
    c.strokeStyle = 'rgba(160,220,255,0.6)';
    c.lineWidth = 1.5;
    for (let i = 0; i < 5; i++) {
      const tx = 13 + i * 5.5;
      c.beginPath();
      c.moveTo(tx, 26);
      c.bezierCurveTo(tx - 5, 40, tx + 5, 52, tx - 2, 68);
      c.stroke();
    }
  } else if (name === 'whale') {
    c.fillStyle = 'rgba(3,10,34,0.92)';
    c.strokeStyle = 'rgba(110,235,255,0.75)';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(250, 50);
    c.bezierCurveTo(232, 12, 150, 8, 82, 40);
    c.quadraticCurveTo(48, 52, 30, 42);
    c.lineTo(4, 16);
    c.quadraticCurveTo(16, 46, 6, 80);
    c.lineTo(32, 56);
    c.bezierCurveTo(80, 78, 130, 74, 154, 68);
    c.lineTo(146, 92);
    c.quadraticCurveTo(176, 84, 184, 66);
    c.bezierCurveTo(218, 70, 246, 66, 250, 50);
    c.closePath();
    c.fill();
    c.stroke();
    disc(c, 222, 44, 3, '#BDF6FF');
    for (let i = 0; i < 9; i++) disc(c, 90 + i * 15, 56 + Math.sin(i) * 4, 1.8, 'rgba(120,240,255,0.8)');
  } else if (name === 'burstGold' || name === 'burstPink' || name === 'burstCyan') {
    const color: Rgb = name === 'burstGold' ? [255, 208, 100] : name === 'burstPink' ? [255, 100, 190] : [90, 225, 255];
    halo(c, 64, 64, 40, color, 0.4);
    c.strokeStyle = css(color, 0.95);
    c.lineWidth = 2.5;
    c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      const inner = i % 2 ? 22 : 34;
      const outer = i % 2 ? 46 : 60;
      c.moveTo(64 + Math.cos(a) * inner, 64 + Math.sin(a) * inner);
      c.lineTo(64 + Math.cos(a) * outer, 64 + Math.sin(a) * outer);
    }
    c.stroke();
  } else if (name === 'beam') {
    const grad = c.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(255,238,200,0.75)');
    grad.addColorStop(1, 'rgba(255,238,200,0)');
    c.fillStyle = grad;
    c.beginPath();
    c.moveTo(w / 2 - 3, 0);
    c.lineTo(w / 2 + 3, 0);
    c.lineTo(w, h);
    c.lineTo(0, h);
    c.closePath();
    c.fill();
  } else if (name === 'note') {
    c.fillStyle = 'rgba(255,232,190,0.95)';
    c.strokeStyle = c.fillStyle;
    c.lineWidth = 3;
    c.beginPath();
    c.ellipse(11, 38, 8, 6, -0.4, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(18, 37);
    c.lineTo(18, 8);
    c.quadraticCurveTo(30, 12, 27, 24);
    c.stroke();
  } else if (name === 'petal') {
    c.fillStyle = 'rgba(255,184,196,0.95)';
    c.beginPath();
    c.ellipse(12, 8, 11, 5.5, 0, 0, Math.PI * 2);
    c.fill();
  } else if (name === 'streak') {
    const grad = c.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255,190,240,0)');
    grad.addColorStop(1, 'rgba(255,255,255,1)');
    c.fillStyle = grad;
    c.fillRect(0, 2, w - 3, 3);
    disc(c, w - 4, 3.5, 3.5, '#FFFFFF');
  } else {
    // Violet aurora curtain layered over the green one.
    for (let px = 0; px < w; px++) {
      const edge = Math.sin((px / (w - 1)) * Math.PI) ** 2;
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, 'rgba(255,90,210,0)');
      grad.addColorStop(0.4, `rgba(255,90,210,${0.55 * edge})`);
      grad.addColorStop(0.75, `rgba(130,110,255,${0.8 * edge})`);
      grad.addColorStop(1, 'rgba(130,110,255,0)');
      c.fillStyle = grad;
      c.fillRect(px, 0, 1, h);
    }
  }
}

/** Per-frame stage animation: a handful of sprite blits, nothing allocated. */
export class StageEffects {
  private sprites = new Map<SpriteName, Surface>();

  constructor(private createSurface: (w: number, h: number) => Surface) {}

  private sprite(name: SpriteName): Surface {
    let s = this.sprites.get(name);
    if (s) return s;
    const [w, h] = SPRITE_SIZE[name];
    s = this.createSurface(w, h);
    const c = s.getContext('2d') as Ctx | null;
    if (c) paintSprite(c, name);
    this.sprites.set(name, s);
    return s;
  }

  /** Sprite drawn rotated about its top-centre (spotlights) or its centre. */
  private turned(ctx: Ctx, img: Surface, x: number, y: number, w: number, h: number, angle: number, fromTop: boolean): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    ctx.save();
    ctx.transform(cos, sin, -sin, cos, x, y);
    ctx.drawImage(img, -w / 2, fromTop ? 0 : -h / 2, w, h);
    ctx.restore();
  }

  draw(ctx: Ctx, g: HighwayGeometry, stem: StemId, stage: VenueStage, t: number, pulse: number): void {
    if (stage === 0) return;
    const L = layoutFor(g);
    const { unit: u, ground, skyTop, skyH, x, reach } = L;

    if (stem === 'drums') {
      if (stage >= 2) {
        // Glowing drops running down the molten streams.
        ctx.fillStyle = '#FFF3BE';
        const top = skyTop + skyH * 0.12 + 28 * u;
        ctx.globalAlpha = 0.85;
        for (const side of [-1, 1]) {
          const cx = x(side, 0.34);
          for (let i = 0; i < 4; i++) {
            const f = (t * 0.7 + i * 0.25 + (side > 0 ? 0.12 : 0)) % 1;
            ctx.fillRect(cx - 2.5 * u, top + f * f * (ground - top - 14 * u), 5 * u, 12 * u);
          }
        }
      }
      if (stage === 3) {
        const beam = this.sprite('beam');
        for (const side of [-1, 1]) {
          ctx.globalAlpha = 0.2 + 0.12 * pulse;
          this.turned(ctx, beam, x(side, 0.06), 0, 90 * u, ground * 0.95, side * (0.28 + Math.sin(t * 0.7 + side) * 0.2), true);
        }
      }
    } else if (stem === 'bass') {
      const jelly = this.sprite('jelly');
      const count = stage * 2;
      for (let i = 0; i < count; i++) {
        const side = i % 2 ? 1 : -1;
        const bob = Math.sin(t * 1.1 + i * 1.9);
        const size = (0.7 + ((i * 7) % 5) * 0.14) * u;
        const cx = x(side, 0.1 + ((i * 0.23) % 0.66));
        const cy = skyTop + skyH * (0.12 + ((i * 0.31) % 0.66)) + bob * 9 * u;
        ctx.globalAlpha = 0.55 + 0.2 * pulse;
        ctx.drawImage(jelly, cx - 24 * size, cy, 48 * size, 72 * size * (1 - bob * 0.06));
      }
      if (stage === 3) {
        const span = Math.min(g.w * 0.72, 420 * u);
        const run = (t * 0.035 + 0.45) % 1;
        ctx.globalAlpha = 0.9;
        ctx.drawImage(
          this.sprite('whale'),
          run * (g.w + span) - span,
          skyTop + skyH * 0.2 + Math.sin(t * 0.5) * 10 * u,
          span,
          span * 0.375
        );
      }
    } else if (stem === 'guitar') {
      if (stage >= 2) {
        const beam = this.sprite('beam');
        for (const side of [-1, 1]) {
          ctx.globalAlpha = 0.16 + 0.1 * pulse;
          const sweep = side * (0.5 + Math.sin(t * 0.8 + side * 1.3) * 0.3);
          // Beams rise from the floor, so they are turned upside down.
          this.turned(ctx, beam, x(side, 0.2), ground, 70 * u, skyH * 1.1, Math.PI - sweep, true);
        }
      }
      if (stage === 3) {
        const colors = ['burstGold', 'burstPink', 'burstCyan'] as const;
        for (let i = 0; i < 4; i++) {
          const phase = t * 0.55 + i * 0.27;
          const life = phase % 1;
          const turn = Math.floor(phase);
          const side = i % 2 ? 1 : -1;
          const cx = x(side, 0.18 + ((turn * 0.37 + i * 0.19) % 0.62));
          const cy = skyTop + skyH * (0.06 + ((turn * 0.23 + i * 0.29) % 0.4));
          const size = (30 + 92 * (1 - (1 - life) * (1 - life))) * u;
          ctx.globalAlpha = 1 - life * life;
          ctx.drawImage(this.sprite(colors[(turn + i) % 3]), cx - size / 2, cy - size / 2, size, size);
        }
      }
    } else if (stem === 'piano') {
      if (stage >= 2) {
        const note = this.sprite('note');
        for (let i = 0; i < 6; i++) {
          const rise = (t * 0.07 + i / 6) % 1;
          const side = i % 2 ? 1 : -1;
          const cx = x(side, 0.12 + ((i * 0.29) % 0.6)) + Math.sin(t + i * 2) * 12 * u;
          ctx.globalAlpha = Math.sin(rise * Math.PI) * (0.6 + 0.3 * pulse);
          ctx.drawImage(note, cx, ground - rise * skyH, 18 * u, 27 * u);
        }
      }
      if (stage === 3) {
        const petal = this.sprite('petal');
        ctx.globalAlpha = 0.75;
        for (let i = 0; i < 16; i++) {
          const fall = (t * (0.045 + (i % 4) * 0.008) + i * 0.137) % 1;
          const px = ((i * 0.618) % 1) * g.w + Math.sin(t * 0.9 + i) * 24 * u;
          this.turned(ctx, petal, px, fall * g.h, 14 * u, 9 * u, t * 0.8 + i, false);
        }
      }
    } else {
      if (stage >= 2) {
        const curtain = this.sprite('curtain');
        for (let i = 0; i < 4; i++) {
          const cx = g.w * (0.1 + i * 0.27) + Math.sin(t * 0.3 + i * 1.7) * g.w * 0.08;
          const cw = g.w * 0.2;
          ctx.globalAlpha = 0.3 + 0.14 * pulse;
          ctx.drawImage(curtain, cx - cw / 2, skyTop * 0.4, cw, skyH * (0.85 + 0.15 * Math.sin(t * 0.5 + i)));
        }
      }
      // Shooting stars: one, then two, then a shower.
      const streak = this.sprite('streak');
      const count = stage === 3 ? 6 : stage;
      for (let i = 0; i < count; i++) {
        const phase = t * (stage === 3 ? 0.6 : 0.3) + i * 0.37;
        const life = phase % 1;
        const turn = Math.floor(phase);
        const side = i % 2 ? 1 : -1;
        const sx = x(side, 0.05 + ((turn * 0.41 + i * 0.23) % 0.7));
        const sy = skyTop * 0.6 + skyH * ((turn * 0.17 + i * 0.13) % 0.45);
        ctx.globalAlpha = Math.sin(life * Math.PI);
        this.turned(ctx, streak, sx + (life - 0.5) * reach * 0.5, sy + life * 70 * u, 74 * u, 5 * u, 0.42, false);
      }
    }
  }
}
