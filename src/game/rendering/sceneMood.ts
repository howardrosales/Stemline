/**
 * What the venue looks like THIS time.
 *
 * The venue still belongs to the instrument (the Foundry is always the drums'),
 * but its light, weather, sky feature and layout are drawn again for every run,
 * and the lighting changes as the song moves through its sections.
 *
 * Nothing here depends on tempo or genre, so the look cannot be guessed from the
 * kind of song. Colour and weather are dealt like a shuffled deck: two runs in a
 * row never share them, and all of them come round before any set repeats.
 *
 * Pure data (no canvas, no DOM) so it can be tested and posted to the worker.
 */
import type { HighwaySong, SongSection, StemId } from '../types';
import { hashString, seededRandom } from './seeded';

export type Rgb = readonly [number, number, number];

export type Weather = 'clear' | 'rain' | 'snow' | 'fireflies' | 'rising' | 'bubbles' | 'meteors';
export type SkyFeature = 'none' | 'nebula' | 'planet' | 'twin' | 'constellation';
export type LightShow = 'glow' | 'beams' | 'rings' | 'orbs' | 'rays' | 'sparks';
export type SectionTone = 'calm' | 'steady' | 'rise' | 'peak' | 'drift' | 'solo';

export interface Palette {
  name: string;
  /** Null = the venue's own sky. */
  sky: readonly [string, string, string] | null;
  glow: Rgb | null;
  /** Two light colours the sections choose between. */
  lights: readonly [Rgb, Rgb];
}

const P = (
  name: string,
  sky: Palette['sky'],
  glow: Rgb | null,
  a: Rgb,
  b: Rgb
): Palette => ({ name, sky, glow, lights: [a, b] });

export const PALETTES: Record<StemId, readonly Palette[]> = {
  drums: [
    P('Ember shift', null, null, [255, 120, 50], [255, 200, 90]),
    P('Cold forge', ['#05090F', '#15314A', '#06090E'], [80, 160, 220], [110, 200, 255], [220, 240, 255]),
    P('Green flame', ['#050D08', '#14361C', '#060B07'], [90, 220, 100], [120, 255, 140], [230, 255, 150]),
    P('Violet smelt', ['#0E0614', '#35104A', '#0B0610'], [180, 80, 255], [200, 110, 255], [255, 130, 200]),
    P('Gold pour', ['#130B02', '#4A3006', '#0D0903'], [255, 184, 40], [255, 214, 90], [255, 140, 40]),
  ],
  bass: [
    P('Deep indigo', null, null, [120, 100, 255], [110, 200, 255]),
    P('Lagoon', ['#011012', '#064A48', '#021010'], [40, 220, 190], [70, 240, 210], [190, 255, 120]),
    P('Red tide', ['#12040C', '#4A0E30', '#0D040A'], [240, 70, 130], [255, 90, 150], [255, 170, 110]),
    P('Sunlit shallows', ['#04121F', '#0E5478', '#051019'], [110, 210, 255], [160, 235, 255], [255, 230, 160]),
    P('Black water', ['#020204', '#0E0E1C', '#020203'], [90, 120, 180], [130, 255, 240], [180, 130, 255]),
  ],
  guitar: [
    P('Golden dusk', null, null, [255, 170, 60], [255, 90, 120]),
    P('Violet hour', ['#0E0824', '#472070', '#0C0712'], [190, 100, 255], [200, 120, 255], [255, 120, 180]),
    P('Rose dawn', ['#1A1028', '#9A4560', '#160B10'], [255, 140, 150], [255, 160, 170], [255, 210, 140]),
    P('Blue midnight', ['#040818', '#12285A', '#06080F'], [90, 140, 255], [110, 170, 255], [255, 190, 90]),
    P('Desert noon', ['#0A2230', '#8A5A22', '#140E08'], [255, 205, 100], [255, 224, 130], [90, 210, 220]),
  ],
  piano: [
    P('Moonlight', null, null, [170, 208, 240], [232, 242, 255]),
    P('Candle hall', ['#140D08', '#4A2E18', '#0E0A08'], [255, 180, 100], [255, 190, 110], [255, 230, 180]),
    P('Stained glass', ['#100820', '#3C1C5A', '#0C0814'], [210, 140, 255], [220, 150, 255], [120, 220, 255]),
    P('Winter green', ['#06110F', '#1C453C', '#070E0C'], [150, 230, 200], [170, 255, 220], [220, 235, 255]),
    P('Blood moon', ['#14070A', '#4A1820', '#0D0608'], [255, 110, 100], [255, 130, 110], [255, 200, 170]),
  ],
  other: [
    P('Northern green', null, null, [70, 240, 180], [140, 120, 255]),
    P('Violet storm', ['#08041A', '#261250', '#06050E'], [160, 110, 255], [180, 130, 255], [255, 110, 210]),
    P('Arctic blue', ['#020B18', '#083A5C', '#040A10'], [80, 190, 255], [100, 210, 255], [190, 255, 230]),
    P('Solar wind', ['#140610', '#4A1C28', '#0C0608'], [255, 120, 140], [255, 130, 150], [255, 214, 120]),
    P('Emerald night', ['#020E08', '#0A4024', '#040B07'], [90, 255, 140], [110, 255, 150], [220, 255, 120]),
  ],
};

export const WEATHER: Record<StemId, readonly Weather[]> = {
  drums: ['rising', 'clear', 'rain', 'snow', 'meteors'],
  bass: ['bubbles', 'fireflies', 'snow', 'clear', 'rising'],
  guitar: ['clear', 'fireflies', 'rain', 'meteors', 'rising'],
  piano: ['snow', 'rain', 'fireflies', 'clear', 'meteors'],
  other: ['clear', 'snow', 'meteors', 'fireflies', 'rain'],
};

export const WEATHER_NAMES: Record<Weather, string> = {
  clear: 'clear sky',
  rain: 'rain',
  snow: 'snowfall',
  fireflies: 'fireflies',
  rising: 'sparks rising',
  bubbles: 'bubbles',
  meteors: 'shooting stars',
};

const FEATURES: readonly SkyFeature[] = ['none', 'nebula', 'planet', 'twin', 'constellation'];

export interface StemScene {
  /** Changes whenever the backdrop has to be repainted. */
  key: string;
  palette: number;
  weather: Weather;
  feature: SkyFeature;
  /** Seeds the layout: moon and sun position, ridge lines, stars. */
  seed: number;
}

/** Item `take` of an endless reshuffled deck of `n`, never the same twice in a row. */
export function deal(n: number, take: number, seed: number): number {
  const deck = (cycle: number): number[] => {
    const rand = seededRandom((seed ^ Math.imul(cycle + 1, 2654435761)) >>> 0);
    const cards = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    return cards;
  };
  if (n < 2) return 0;
  const t = Math.max(0, Math.floor(take));
  const cycle = Math.floor(t / n);
  const cards = deck(cycle);
  // The seam between decks: do not open with the card the last one closed on.
  // (Swapping the first two leaves the last card alone, for n > 2.)
  if (cycle > 0 && n > 2 && cards[0] === deck(cycle - 1)[n - 1]) [cards[0], cards[1]] = [cards[1], cards[0]];
  if (n === 2) return (t + (seed >>> 0)) % 2;
  return cards[t % n];
}

export function stemScene(song: Pick<HighwaySong, 'id' | 'title'>, stem: StemId, take: number): StemScene {
  const base = hashString(`${song.id}|${song.title}|${stem}|scene`);
  const palette = deal(PALETTES[stem].length, take, base);
  const weather = WEATHER[stem][deal(WEATHER[stem].length, take, base ^ 0x5bd1e995)];
  const feature = FEATURES[deal(FEATURES.length, take, base ^ 0x27d4eb2f)];
  const seed = (base + Math.imul(take + 1, 40503)) >>> 0;
  return { key: `${stem}.${palette}.${feature}.${seed}`, palette, weather, feature, seed };
}

/** One lighting state, lasting from `start` to the next one. */
export interface SceneChapter {
  start: number;
  tone: SectionTone;
  show: LightShow;
  /** Which of the palette's two light colours. */
  light: 0 | 1;
  /** 0..1 */
  power: number;
}

const TONE_POWER: Record<SectionTone, number> = {
  calm: 0.3,
  drift: 0.45,
  steady: 0.5,
  rise: 0.7,
  solo: 0.85,
  peak: 1,
};

const TONE_SHOWS: Record<SectionTone, readonly LightShow[]> = {
  calm: ['glow', 'orbs'],
  drift: ['orbs', 'rings', 'glow'],
  steady: ['glow', 'orbs', 'rays'],
  rise: ['rings', 'rays', 'sparks'],
  solo: ['beams', 'rings', 'sparks'],
  peak: ['beams', 'sparks', 'rays'],
};

const SECTION_TONE: Record<string, SectionTone> = {
  intro: 'calm',
  outro: 'calm',
  silence: 'calm',
  verse: 'steady',
  'pre-chorus': 'rise',
  chorus: 'peak',
  bridge: 'drift',
  inst: 'solo',
};

/** Without useful sections, chapters come from how busy the arrangement is. */
function tonesFromIntensity(intensity: readonly number[], beatSec: number): Array<[number, SectionTone]> {
  const step = Math.max(8, Math.round(beatSec * 32));
  const out: Array<[number, SectionTone]> = [];
  for (let at = 0; at < intensity.length; at += step) {
    const slice = intensity.slice(at, at + step);
    const mean = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
    const tone: SectionTone = mean > 0.72 ? 'peak' : mean > 0.52 ? 'rise' : mean > 0.28 ? 'steady' : 'calm';
    if (!out.length || out[out.length - 1][1] !== tone) out.push([at, tone]);
  }
  return out;
}

/**
 * The song's lighting cues. A returning chorus gets the same light as before
 * (so it is recognised), and a new run deals the lights again.
 */
export function sceneChapters(
  song: Pick<HighwaySong, 'id' | 'title'> & { sections: readonly SongSection[] },
  intensity: readonly number[],
  beatSec: number,
  take: number
): SceneChapter[] {
  const base = hashString(`${song.id}|${song.title}|lights`);
  const sections = [...song.sections].sort((a, b) => a.start - b.start);
  const useful = new Set(sections.map((s) => s.label)).size >= 2;
  const cues: Array<[number, SectionTone]> = useful
    ? sections.map((s) => [s.start, SECTION_TONE[s.label] ?? 'steady'])
    : tonesFromIntensity(intensity, beatSec);

  const chosen = new Map<SectionTone, { show: LightShow; light: 0 | 1 }>();
  const chapters: SceneChapter[] = [];
  let previous: LightShow | null = null;
  for (const [start, tone] of cues) {
    if (chapters.length && chapters[chapters.length - 1].tone === tone) continue;
    let look = chosen.get(tone);
    if (!look) {
      const toneSeed = base ^ hashString(tone);
      const shows = TONE_SHOWS[tone];
      let index = deal(shows.length, take, toneSeed);
      // Neighbouring parts should not look alike.
      if (shows[index] === previous) index = (index + 1) % shows.length;
      look = { show: shows[index], light: deal(2, take, toneSeed) as 0 | 1 };
      chosen.set(tone, look);
    }
    previous = look.show;
    chapters.push({ start, tone, ...look, power: TONE_POWER[tone] });
  }
  return chapters;
}
