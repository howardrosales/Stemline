/**
 * The highway's "DNA": what the edges of one song's highway are able to grow.
 *
 * There are no stages and no hand-drawn looks. A look is what comes out when
 * independent ingredients meet:
 *
 *   the chart     tempo, density, chords, sustains, syncopation, song id
 *                 -> which genes this song leans toward and how they are shaped
 *   your history  feats, mastery, plays, best streak on THIS song
 *                 -> how many genes are awake, and mutations to their shape
 *   the run       see vitals.ts
 *                 -> how strongly each gene shows right now
 *
 * Deterministic: the same song and history always grow the same highway.
 * Pure data (no canvas, no DOM) so it can be tested and posted to the worker.
 */
import type { SongRecord } from '../../audio/runRecords';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';

export type Rgb = readonly [number, number, number];

export const GENE_KINDS = [
  'braid', // two filaments weaving around each other
  'beads', // points of light spaced in musical time
  'rungs', // short ticks reaching out on the grid
  'veil', // soft curtain flaring away from the edge
  'echo', // ghost rails stepping outward
  'shard', // angular, broken filament
  'motes', // embers shed by the edge
  'seam', // lit segments in the edge itself
] as const;
export type GeneKind = (typeof GENE_KINDS)[number];

/** Live signals a gene can listen to (all 0..1, see Vitals). */
export type Driver = 'flow' | 'finesse' | 'hold' | 'chord' | 'ensemble' | 'depth';

export interface Gene {
  kind: GeneKind;
  /** Signal that makes the gene appear. */
  driver: Driver;
  /** Second signal that bends its shape: where the interactions come from. */
  partner: Driver;
  /** Driver level where it starts to show. */
  threshold: number;
  /** Strength it keeps with no run at all, earned from history. */
  legacy: number;
  /** Cycles per beat. */
  freq: number;
  /** Ratio of the second harmonic. */
  harmonic: number;
  phase: number;
  /** How far from the edge it reaches (multiplier). */
  reach: number;
  /** 0 = stem accent, 1 = the song's second colour. */
  tone: 0 | 1;
  /** Extra distance from the rail, so genes layer instead of piling up. */
  lift: number;
  /** The first gene leads and sets the silhouette; the rest support it. */
  weight: number;
}

/** How the rail itself is redrawn as the highway grows. */
export type RailStyle = 'double' | 'bars' | 'flare';

export interface HighwayDna {
  accent: Rgb;
  second: Rgb;
  beatSec: number;
  firstBeat: number;
  rail: RailStyle;
  genes: Gene[];
}

export interface SongDna {
  stems: Record<StemId, HighwayDna>;
  /** Song intensity 0..1, one value per second: the edges breathe with the arrangement. */
  intensity: number[];
}

/** Stem colours, matching the rails in atmosphere.ts. */
export const STEM_EDGE_COLORS: Record<StemId, Rgb> = {
  drums: [255, 107, 69],
  bass: [139, 124, 255],
  guitar: [255, 176, 58],
  piano: [169, 203, 232],
  other: [79, 227, 176],
};

export const BASE_GENES = 3;

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotateHue([r, g, b]: Rgb, degrees: number): Rgb {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
  }
  h = (((h * 60 + degrees) % 360) + 360) % 360;
  const sat = Math.max(0.6, s);
  const light = Math.max(0.6, Math.min(0.72, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = light - c / 2;
  const [a, e, f] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((a + m) * 255), Math.round((e + m) * 255), Math.round((f + m) * 255)];
}

export interface ChartTraits {
  /** Notes per second. */
  density: number;
  chords: number;
  sustains: number;
  /** Share of notes that fall between beats. */
  offbeat: number;
  /** How evenly the lanes are used. */
  spread: number;
}

export function chartTraits(song: HighwaySong, stem: StemId): ChartTraits {
  const notes = song.stems[stem];
  const n = notes.length;
  if (n === 0) return { density: 0, chords: 0, sustains: 0, offbeat: 0, spread: 0 };
  const beatSec = 60 / Math.max(40, song.bpm || 120);
  const first = song.beats[0] ?? 0;
  const lanes = [0, 0, 0, 0, 0];
  let chords = 0;
  let sustains = 0;
  let offbeat = 0;
  for (const note of notes) {
    if (note.chordId) chords += 1;
    if (note.type === 'hold') sustains += 1;
    const pos = (note.spotTime - first) / beatSec;
    if (Math.abs(pos - Math.round(pos)) > 0.14) offbeat += 1;
    lanes[Math.max(0, Math.min(4, note.lane))] += 1;
  }
  let entropy = 0;
  for (const count of lanes) {
    if (count > 0) entropy -= (count / n) * Math.log(count / n);
  }
  return {
    density: n / Math.max(1, song.duration),
    chords: chords / n,
    sustains: sustains / n,
    offbeat: offbeat / n,
    spread: entropy / Math.log(5),
  };
}

/** Genes woken by history, beyond the three every song starts with. */
export function legacyLevel(record: SongRecord | null, stem: StemId): number {
  if (!record) return 0;
  let level = record.feats?.length ?? 0;
  if (record.mastered.includes(stem)) level += 1;
  if (record.plays >= 3) level += 1;
  if (record.bestStreak >= 50) level += 1;
  return Math.min(GENE_KINDS.length - BASE_GENES, level);
}

export function buildHighwayDna(
  song: HighwaySong,
  stem: StemId,
  record: SongRecord | null
): HighwayDna {
  const seed = hashString(`${song.id}|${song.title}|${stem}`);
  const rand = seededRandom(seed);
  const traits = chartTraits(song, stem);
  const bpm = Math.max(40, song.bpm || 120);

  const affinity: Record<GeneKind, number> = {
    braid: traits.chords * 2,
    beads: Math.min(1, traits.density / 3),
    rungs: traits.offbeat,
    veil: traits.sustains * 3,
    echo: Math.max(0, (110 - bpm) / 60),
    shard: traits.offbeat * 0.7 + Math.max(0, (bpm - 125) / 70),
    motes: traits.spread * 0.6,
    seam: 0.3,
  };
  // The chart tilts the draw; chance still decides.
  const order = GENE_KINDS.map((kind) => ({ kind, score: rand() + affinity[kind] * 0.6 }))
    .sort((a, b) => b.score - a.score)
    .map((e) => e.kind);

  // Only listen for things this chart can actually produce.
  const others: Driver[] = ['ensemble', 'depth'];
  if (traits.sustains > 0.03) others.push('hold');
  if (traits.chords > 0.03) others.push('chord');
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  const drivers: Driver[] = ['flow', 'finesse', ...others];

  const unlocked = legacyLevel(record, stem);
  const accuracy = record?.stemAccuracy[stem] ?? record?.bestAccuracy ?? 0;
  const freqs = [0.125, 0.25, 0.5, 0.75, 1, 1.5];
  const genes: Gene[] = order.slice(0, BASE_GENES + unlocked).map((kind, i) => {
    const driver = drivers[i % drivers.length];
    let partner = drivers[Math.floor(rand() * drivers.length)];
    if (partner === driver) partner = drivers[(i + 1) % drivers.length];
    return {
      kind,
      driver,
      partner,
      threshold: i === 0 ? 0.08 : 0.1 + rand() * 0.25,
      legacy: i < unlocked ? 0.18 + 0.22 * accuracy : 0,
      freq: freqs[Math.floor(rand() * freqs.length)],
      harmonic: 1.5 + rand() * 2,
      phase: rand(),
      reach: 0.75 + rand() * 0.6,
      tone: rand() < 0.45 ? 1 : 0,
      lift: i === 0 ? 0 : 3 + rand() * 11,
      weight: i === 0 ? 1.4 : 0.65 + rand() * 0.3,
    };
  });

  // WHICH feats were earned matters, not only how many: each one bends one gene.
  for (const feat of [...(record?.feats ?? [])].sort()) {
    const mutate = seededRandom(seed ^ hashString(feat));
    const gene = genes[Math.floor(mutate() * genes.length)];
    gene.phase = (gene.phase + mutate()) % 1;
    gene.reach = Math.min(1.7, gene.reach * (0.9 + mutate() * 0.45));
    gene.harmonic = 1.5 + mutate() * 2.5;
    if (mutate() < 0.5) gene.tone = gene.tone === 0 ? 1 : 0;
  }

  // Each play nudges the phases, so two runs never line up exactly.
  const drift = seededRandom(seed + (record?.plays ?? 0));
  for (const gene of genes) gene.phase = (gene.phase + drift() * 0.2) % 1;

  const accent = STEM_EDGE_COLORS[stem];
  const turn = (rand() < 0.5 ? -1 : 1) * (24 + rand() * 36);
  return {
    accent,
    second: rotateHue(accent, turn),
    beatSec: 60 / bpm,
    firstBeat: song.beats[0] ?? 0,
    rail: (['double', 'bars', 'flare'] as const)[Math.floor(rand() * 3)],
    genes,
  };
}

/** Arrangement intensity per second from all parts, lifted in choruses. */
export function songIntensity(song: HighwaySong): number[] {
  const length = Math.max(1, Math.ceil(song.duration));
  const raw = new Array<number>(length).fill(0);
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const note of song.stems[stem]) {
      const i = Math.floor(note.spotTime);
      if (i >= 0 && i < length) raw[i] += 1;
    }
  }
  // Smooth over a few seconds so it swells instead of flickering.
  const smooth = raw.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(length - 1, i + 3); k++) {
      sum += raw[k];
      count += 1;
    }
    return sum / count;
  });
  const sorted = [...smooth].sort((a, b) => a - b);
  const peak = Math.max(0.001, sorted[Math.floor((sorted.length - 1) * 0.92)]);
  return smooth.map((v, i) => {
    const section = song.sections.find((s) => i >= s.start && i < s.end)?.label;
    const lift = section === 'chorus' ? 0.25 : section === 'silence' ? -0.3 : 0;
    return Math.round(Math.max(0, Math.min(1, v / peak + lift)) * 100) / 100;
  });
}

export function buildSongDna(song: HighwaySong, record: SongRecord | null): SongDna {
  const stems = {} as Record<StemId, HighwayDna>;
  for (const stem of SPATIAL_STEM_ORDER) stems[stem] = buildHighwayDna(song, stem, record);
  return { stems, intensity: songIntensity(song) };
}
