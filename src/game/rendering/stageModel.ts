/**
 * The rules of the stage, with no canvas or DOM so they can be tested.
 *
 * One venue for the whole song, four zones that never overlap:
 *
 *   Key Rig (piano)      overhead, across the top
 *   Back Riser (drums)   centre, where the road ends
 *   Amp Wall (guitar)    both sides of the riser
 *   Low-End Floor (bass) the floor, both sides of the road
 *
 * A zone's light says one thing: dim = idle, lit = locked, spotlit = being
 * played, everything blazing = full band.
 */
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import type { Rgb } from './atmosphere';
import type { HighwayGeometry } from './geometry';

/** Brightness 0..1 of a zone in each state. */
export const ZONE_IDLE = 0.07;
export const ZONE_LOCKED = 0.72;
export const ZONE_ACTIVE = 1;

/**
 * Where each zone should be heading, in SPATIAL_STEM_ORDER.
 * `locked` has bit i set when SPATIAL_STEM_ORDER[i] is locked.
 */
export function zoneTargets(
  active: StemId,
  locked: number,
  fullBand: boolean,
  /** Reused by the painter so a frame allocates nothing. */
  out: number[] = []
): number[] {
  for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
    out[i] =
      fullBand || SPATIAL_STEM_ORDER[i] === active
        ? ZONE_ACTIVE
        : (locked >> i) & 1
          ? ZONE_LOCKED
          : ZONE_IDLE;
  }
  return out;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StageLayout {
  unit: number;
  horizon: number;
  /** Where the back wall meets the floor. */
  stageY: number;
  /** Half-width of the centre column that belongs to the drums. */
  column: number;
  kitBase: number;
  kitHeight: number;
  trussY: number;
  /** Bottom of the overhead rig. */
  rigBottom: number;
  subSize: number;
  subBaseY: number;
  /** Screen area of each zone. Together they tile the screen exactly. */
  zones: Record<StemId, Rect[]>;
  /** Where the two spotlights point for each zone: [leftX, y, rightX, y]. */
  aim: Record<StemId, readonly [number, number, number, number]>;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Half-width of the road at a screen row. */
export function roadHalfAt(g: HighwayGeometry, y: number): number {
  return g.topHalfW + Math.max(0, (y - g.topY) / g.depthSpan) * g.halfWDiff;
}

/** The screen row where the road's edges would meet: the room's eye level. */
export function vanishingY(g: HighwayGeometry): number {
  return g.topY - (g.topHalfW * g.depthSpan) / Math.max(1, g.halfWDiff);
}

export interface Arch {
  /** Half-width and height of a half ellipse standing on the floor line, at centerX. */
  rx: number;
  ry: number;
}

/** The lighting arches behind the stage, farthest (smallest) first. */
export function venueArches(g: HighwayGeometry, s: StageLayout): Arch[] {
  const tall = Math.max(40, s.stageY - s.trussY * 0.5);
  return (
    [
      [1.18, 0.23, 0.6],
      [1.65, 0.37, 0.8],
      [2.25, 0.52, 1],
    ] as const
  ).map(([col, wide, high]) => ({ rx: Math.max(s.column * col, g.w * wide), ry: tall * high }));
}

export function stageLayout(g: HighwayGeometry): StageLayout {
  const { w, h, centerX } = g;
  const unit = clamp(Math.min(w, h) / 720, 0.55, 1.4);
  const horizon = g.topY + g.depthSpan * 0.06;
  const stageY = Math.round(clamp(Math.max(horizon + 40 * unit, h * 0.5), horizon + 16, h * 0.66));
  // Wider on wide screens, so the drum zone reaches past the HUD above it.
  const column = Math.round(clamp(w * (w > h ? 0.2 : 0.17), 74, 270));
  const kitBase = horizon + 8 * unit;
  const kitHeight = Math.max(30, Math.min(column * 0.9, kitBase - h * 0.045));
  const portrait = h > w;
  const trussY = Math.round(h * (portrait ? 0.19 : 0.105));
  const rigBottom = Math.round(Math.min(h * (portrait ? 0.31 : 0.27), stageY - 40));
  const drumTop = Math.round(clamp(kitBase - kitHeight - 14 * unit, 0, rigBottom));

  const left = Math.round(centerX - column);
  const right = Math.round(centerX + column);
  const zones: Record<StemId, Rect[]> = {
    piano: [
      { x: 0, y: 0, w: left, h: rigBottom },
      { x: right, y: 0, w: w - right, h: rigBottom },
      { x: left, y: 0, w: right - left, h: drumTop },
    ],
    drums: [{ x: left, y: drumTop, w: right - left, h: stageY - drumTop }],
    guitar: [
      { x: 0, y: rigBottom, w: left, h: stageY - rigBottom },
      { x: right, y: rigBottom, w: w - right, h: stageY - rigBottom },
    ],
    bass: [{ x: 0, y: stageY, w, h: h - stageY }],
  };

  // Subwoofers stand on the floor just outside the road.
  const subSize = Math.round(clamp((h - stageY) * 0.3, 30, 112 * unit));
  const roomAtSub = centerX - roadHalfAt(g, stageY + subSize + 6);
  const subFit = Math.max(26, Math.min(subSize, roomAtSub * 0.7));
  const subBaseY = stageY + subFit + 8 * unit;
  const subX = Math.max(subFit * 0.55, centerX - roadHalfAt(g, subBaseY) - subFit * 0.65);
  const ampX = Math.max(30, (centerX - column) * 0.6);
  const rigX = Math.min(centerX * 0.8, Math.max(column + 40 * unit, w * 0.3));

  // With a tall riser front, the drum lights land on it, beside the road: the
  // kit itself can be behind the HUD on wide screens.
  const face = stageY - kitBase;
  const drumY = face > 60 * unit ? kitBase + face * 0.35 : kitBase - kitHeight * 0.4;
  const drumX = face > 60 * unit ? Math.min(column * 0.9, (roadHalfAt(g, drumY) + column) / 2) : column * 0.22;

  const pair = (dx: number, y: number) => [centerX - dx, y, centerX + dx, y] as const;
  return {
    unit,
    horizon,
    stageY,
    column,
    kitBase,
    kitHeight,
    trussY,
    rigBottom,
    subSize: subFit,
    subBaseY,
    zones,
    aim: {
      drums: pair(drumX, drumY),
      bass: pair(centerX - subX, subBaseY - subFit * 0.45),
      guitar: pair(centerX - ampX, (rigBottom + stageY) / 2 + 10 * unit),
      piano: pair(rigX, (trussY + rigBottom) / 2 + 8 * unit),
    },
  };
}

// ---- The room's mood -------------------------------------------------------

export interface Mood {
  name: string;
  /** Ceiling, back wall at the floor line, floor. */
  sky: readonly [string, string, string];
  /** Colour of the house lights. */
  house: Rgb;
}

export const MOODS: readonly Mood[] = [
  { name: 'Blue Hour', sky: ['#04070F', '#0F1B33', '#05070C'], house: [80, 130, 215] },
  { name: 'Velvet Lounge', sky: ['#0C060B', '#27101F', '#0A0609'], house: [200, 80, 130] },
  { name: 'Club Night', sky: ['#04090C', '#0A2529', '#05080A'], house: [40, 190, 190] },
  { name: 'Arena', sky: ['#0A0807', '#2A1B10', '#090706'], house: [255, 190, 110] },
];

/**
 * The same song always gets the same room. It follows how fast the song is and
 * how busy its parts are; slow and sparse is cool and quiet, fast and dense is
 * the big warm room.
 */
export function songMood(song: Pick<HighwaySong, 'bpm' | 'duration' | 'stems'>): Mood {
  const parts = SPATIAL_STEM_ORDER.map((s) => song.stems[s].length).filter((n) => n > 0);
  const perPart = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
  const pace = clamp(((song.bpm || 120) - 70) / 90, 0, 1);
  const busy = clamp((perPart / Math.max(1, song.duration) - 0.5) / 2.5, 0, 1);
  const energy = pace * 0.7 + busy * 0.3;
  return MOODS[energy < 0.28 ? 0 : energy < 0.46 ? 1 : energy < 0.68 ? 2 : 3];
}

/**
 * How hard a mood's house colour may be pushed: pale colours (Arena, Club
 * Night) would turn to milk at the strength a deep blue needs.
 */
export function moodGain(mood: Mood): number {
  const [r, g, b] = mood.house;
  return clamp(130 / (0.2126 * r + 0.7152 * g + 0.0722 * b), 0.62, 1);
}
