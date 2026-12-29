/**
 * Roadside landmarks, two per venue. Each is painted once into a small sprite
 * and only scaled and blitted while playing. The sprite stands on the middle of
 * its bottom edge; `lampX/lampY` is where its light sits (fractions of the sprite).
 */
import { StemId } from '../types';
import { STEM_THEMES, rgba } from './atmosphere';

export type Surface = HTMLCanvasElement | OffscreenCanvas;
export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const SPRITE_W = 128;
export const SPRITE_H = 256;

export interface Landmark {
  surface: Surface;
  lampX: number;
  lampY: number;
  /** Size of the light halo, relative to the other venues' lamps. */
  lampScale: number;
}

function poly(c: Ctx, fill: string, points: readonly number[]): void {
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.closePath();
  c.fill();
}

function disc(c: Ctx, x: number, y: number, r: number, fill: string): void {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

function curve(c: Ctx, color: string, width: number, p: readonly number[]): void {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(p[0], p[1]);
  c.quadraticCurveTo(p[2], p[3], p[4], p[5]);
  c.stroke();
}

/** Painted for the LEFT side of the road; the right side mirrors it. */
export function paintLandmark(c: Ctx, stem: StemId, variant: 0 | 1): { x: number; y: number; scale?: number } {
  const th = STEM_THEMES[stem];
  const rim = rgba(th.rail, 0.9);
  const soft = rgba(th.rail, 0.4);
  c.lineCap = 'round';

  if (stem === 'drums') {
    if (variant === 0) {
      // Foundry brazier: riveted iron column with a bowl of fire.
      poly(c, '#24100C', [50, 256, 56, 96, 72, 96, 78, 256]);
      poly(c, soft, [70, 98, 73, 98, 79, 256, 75, 256]);
      for (const y of [130, 176, 222]) {
        poly(c, '#3A1A12', [50, y, 78, y, 78, y + 9, 50, y + 9]);
        disc(c, 56, y + 4.5, 2, rim);
        disc(c, 72, y + 4.5, 2, rim);
      }
      poly(c, '#3A1A12', [30, 76, 98, 76, 82, 100, 46, 100]);
      poly(c, rim, [28, 72, 100, 72, 98, 78, 30, 78]);
      poly(c, '#E2561F', [36, 72, 44, 40, 54, 56, 64, 18, 76, 52, 86, 38, 92, 72]);
      poly(c, '#FFB04A', [46, 72, 56, 48, 62, 58, 68, 38, 80, 72]);
      poly(c, '#FFE7B0', [56, 72, 65, 54, 72, 72]);
      return { x: 0.5, y: 56 / 256 };
    }
    // Smokestack with a glowing crown.
    poly(c, '#1E0D0A', [42, 256, 50, 56, 78, 56, 86, 256]);
    poly(c, soft, [75, 58, 78, 58, 86, 256, 82, 256]);
    poly(c, '#3A1A12', [44, 46, 84, 46, 82, 62, 46, 62]);
    for (const y of [70, 88]) poly(c, rim, [49, y, 79, y, 80, y + 6, 48, y + 6]);
    for (let y = 130; y < 240; y += 36) {
      poly(c, '#FF8A3C', [58, y, 70, y, 70, y + 16, 58, y + 16]);
    }
    disc(c, 58, 30, 15, 'rgba(170,100,84,0.4)');
    disc(c, 74, 18, 18, 'rgba(170,100,84,0.25)');
    return { x: 0.5, y: 50 / 256 };
  }

  if (stem === 'bass') {
    if (variant === 0) {
      // Speaker tower.
      for (const [y, h, w] of [
        [176, 80, 76],
        [104, 70, 66],
        [48, 54, 54],
      ]) {
        const x = 64 - w / 2;
        poly(c, '#15123A', [x, y, x + w, y, x + w, y + h, x, y + h]);
        c.strokeStyle = soft;
        c.lineWidth = 3;
        c.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
        const cy = y + h / 2;
        const r = Math.min(w, h) * 0.38;
        disc(c, 64, cy, r, '#07061A');
        c.strokeStyle = rim;
        c.lineWidth = 4;
        c.beginPath();
        c.arc(64, cy, r * 0.78, 0, Math.PI * 2);
        c.stroke();
        disc(c, 64, cy, r * 0.3, rgba(th.spark, 0.85));
      }
      return { x: 0.5, y: 75 / 256 };
    }
    // Deep-sea lure: a bending stalk with a glowing bulb.
    curve(c, '#1C1850', 11, [62, 256, 20, 130, 74, 58]);
    curve(c, soft, 4, [66, 256, 26, 130, 78, 58]);
    curve(c, '#1C1850', 6, [58, 256, 100, 190, 84, 140]);
    curve(c, '#1C1850', 6, [62, 256, 4, 206, 26, 164]);
    disc(c, 84, 140, 6, rim);
    disc(c, 26, 164, 5, rim);
    disc(c, 76, 56, 19, rgba(th.glow, 0.55));
    disc(c, 76, 56, 11, rgba(th.spark, 1));
    disc(c, 73, 52, 4, '#FFFFFF');
    return { x: 76 / 128, y: 56 / 256 };
  }

  if (stem === 'guitar') {
    if (variant === 0) {
      // Sunset Strip palm.
      curve(c, '#1C0B12', 11, [58, 256, 76, 150, 60, 70]);
      curve(c, rim, 3.5, [63, 254, 81, 150, 65, 74]);
      for (const [mx, my, ex, ey] of [
        [30, 28, 6, 78],
        [42, 14, 14, 38],
        [70, 10, 66, 22],
        [94, 18, 114, 46],
        [100, 42, 122, 86],
        [24, 58, 26, 104],
      ]) {
        curve(c, '#1C0B12', 10, [60, 70, mx, my, ex, ey]);
        curve(c, rim, 2.5, [60, 66, mx, my - 5, ex, ey - 3]);
      }
      disc(c, 54, 76, 7, '#2A1018');
      disc(c, 68, 76, 7, '#2A1018');
      return { x: 60 / 128, y: 70 / 256 };
    }
    // Retro strip streetlamp with a neon arm.
    poly(c, '#1C0E14', [40, 256, 45, 54, 55, 54, 60, 256]);
    poly(c, soft, [55, 56, 57, 56, 62, 256, 59, 256]);
    curve(c, '#1C0E14', 9, [50, 60, 52, 24, 96, 38]);
    curve(c, rim, 3, [50, 54, 54, 19, 96, 33]);
    poly(c, '#3A1C22', [82, 36, 110, 36, 116, 52, 76, 52]);
    poly(c, '#FFE6A8', [80, 52, 112, 52, 108, 60, 84, 60]);
    for (const y of [112, 132, 152]) poly(c, rim, [40, y, 62, y - 8, 62, y - 2, 40, y + 6]);
    return { x: 96 / 128, y: 55 / 256 };
  }

  if (stem === 'piano') {
    // Fluted column carrying a lantern (0) or a three-candle branch (1).
    poly(c, '#1B2533', [48, 256, 52, 240, 76, 240, 80, 256]);
    poly(c, '#222F40', [55, 240, 57, 100, 71, 100, 73, 240]);
    for (const x of [60, 64, 68]) poly(c, soft, [x, 104, x + 1.5, 104, x + 1.5, 238, x, 238]);
    poly(c, '#2C3B50', [48, 92, 80, 92, 74, 102, 54, 102]);
    if (variant === 0) {
      poly(c, '#111823', [46, 48, 82, 48, 76, 92, 52, 92]);
      poly(c, '#FFE9BC', [52, 54, 76, 54, 71, 86, 57, 86]);
      poly(c, '#111823', [63, 52, 65, 52, 65, 90, 63, 90]);
      poly(c, rim, [40, 48, 64, 24, 88, 48]);
      disc(c, 64, 22, 4, rim);
      return { x: 0.5, y: 70 / 256 };
    }
    curve(c, '#2C3B50', 7, [28, 62, 30, 94, 64, 94]);
    curve(c, '#2C3B50', 7, [100, 62, 98, 94, 64, 94]);
    for (const [x, y] of [
      [28, 62],
      [64, 50],
      [100, 62],
    ]) {
      poly(c, '#E9F1FA', [x - 4, y, x + 4, y, x + 4, y + 26, x - 4, y + 26]);
      poly(c, '#FFD37A', [x - 5, y - 4, x, y - 22, x + 5, y - 4, x, y]);
    }
    return { x: 0.5, y: 46 / 256 };
  }

  if (variant === 0) {
    // Aurora crystal cluster: faceted prisms growing out of a snow mound.
    const prism = (x: number, tipX: number, tipY: number, half: number) => {
      const shoulder = tipY + half * 1.7;
      poly(c, '#0B332E', [x - half, 250, tipX - half, shoulder, tipX - half * 0.2, shoulder + 7, x - half * 0.2, 250]);
      poly(c, '#17614F', [x - half * 0.2, 250, tipX - half * 0.2, shoulder + 7, tipX + half * 0.65, shoulder + 3, x + half * 0.65, 250]);
      poly(c, '#104A3F', [x + half * 0.65, 250, tipX + half * 0.65, shoulder + 3, tipX + half, shoulder - 3, x + half, 250]);
      poly(c, '#238069', [tipX, tipY, tipX - half, shoulder, tipX - half * 0.2, shoulder + 7]);
      poly(c, '#86F2CF', [tipX, tipY, tipX - half * 0.2, shoulder + 7, tipX + half * 0.65, shoulder + 3]);
      poly(c, '#3FB797', [tipX, tipY, tipX + half * 0.65, shoulder + 3, tipX + half, shoulder - 3]);
      poly(c, soft, [tipX - half * 0.2, shoulder + 7, tipX + half * 0.05, shoulder + 6, x + half * 0.05, 250, x - half * 0.2, 250]);
    };
    prism(36, 18, 148, 12);
    prism(92, 112, 126, 13);
    prism(62, 66, 34, 19);
    prism(48, 38, 108, 11);
    prism(79, 90, 176, 10);
    c.fillStyle = '#12403B';
    c.beginPath();
    c.ellipse(64, 256, 54, 18, 0, Math.PI, 0);
    c.fill();
    curve(c, 'rgba(190,250,232,0.55)', 3, [16, 250, 52, 233, 108, 249]);
    return { x: 66 / 128, y: 52 / 256, scale: 0.8 };
  }
  // Snow-laden northern pine: overlapping bough layers, lit from the road side.
  poly(c, '#0A1D1B', [57, 256, 60, 212, 68, 212, 71, 256]);
  // Bottom layer first, so each layer above rests on the one below.
  for (const [apex, base, half] of [
    [160, 232, 55],
    [128, 196, 48],
    [99, 160, 40],
    [72, 124, 32],
    [48, 90, 23],
    [28, 58, 14],
  ]) {
    const tall = base - apex;
    // Boughs: two swept flanks and a ragged skirt.
    c.fillStyle = '#0F3A34';
    c.beginPath();
    c.moveTo(64, apex);
    c.quadraticCurveTo(64 + half * 0.3, apex + tall * 0.7, 64 + half, base);
    for (let i = 1; i <= 6; i++) {
      const x = 64 + half - (i * half) / 3;
      c.lineTo(x + half / 6, base - (i % 2 ? 11 : 9));
      c.lineTo(x, base + (i === 3 ? 3 : -1));
    }
    c.quadraticCurveTo(64 - half * 0.3, apex + tall * 0.7, 64, apex);
    c.fill();
    // Snow: a thick scalloped cap, brighter on the side that faces the road.
    for (const [side, color] of [
      [-1, 'rgba(104,164,156,0.68)'],
      [1, 'rgba(182,234,220,0.82)'],
    ] as const) {
      const at = (dx: number, dy: number) => [64 + side * half * dx, apex + tall * dy] as const;
      c.fillStyle = color;
      c.beginPath();
      c.moveTo(64, apex);
      c.quadraticCurveTo(...at(0.28, 0.6), ...at(0.84, 0.9));
      c.quadraticCurveTo(...at(0.68, 0.92), ...at(0.55, 0.66));
      c.quadraticCurveTo(...at(0.44, 0.9), ...at(0.28, 0.6));
      c.quadraticCurveTo(...at(0.16, 0.8), ...at(0, 0.48));
      c.closePath();
      c.fill();
    }
  }
  disc(c, 64, 27, 3.5, rgba(th.spark, 1));
  return { x: 0.5, y: 27 / 256, scale: 0.45 };
}
