/** Where the tier arranger finds "what was really played" for a bundle. */
import type { DemoSongBundle, SynthEvent, PlayableSongBundle } from '../model/bundle';
import type { AnalysisJson } from './charting';
import type { SourceEvent } from './charter/common';
import { normalizeDrumClasses } from './drumClasses';
import { arrangements, Arrangements, TierEvents } from './tiers';
import { SPATIAL_STEM_ORDER } from './types';

const DRUM_CLASS: Record<NonNullable<SynthEvent['drumKind']>, number> = {
  kick: 36, snare: 38, clap: 39, hat: 42, tom: 45,
};

/** A demo song's synth score, read the way a transcription is. */
export function demoEvents(synth: DemoSongBundle['synthEvents']): TierEvents {
  const out: TierEvents = {};
  for (const e of synth) {
    if (e.stem === 'backing') continue;
    const event: SourceEvent = {
      onset: e.time,
      offset: e.time + e.duration,
      velocity: Math.round(e.gain * 100),
      ...(e.freq ? { pitch: Math.round(69 + 12 * Math.log2(e.freq / 440)) } : {}),
      ...(e.drumKind ? { class: DRUM_CLASS[e.drumKind] } : {}),
    };
    (out[e.stem] ??= []).push(event);
  }
  return out;
}

export function analysisEvents(analysis: AnalysisJson | undefined): TierEvents {
  if (!analysis?.events) return {};
  const events = normalizeDrumClasses(analysis).events;
  const out: TierEvents = {};
  for (const stem of SPATIAL_STEM_ORDER) {
    const list = events[stem];
    if (Array.isArray(list)) out[stem] = list as SourceEvent[];
  }
  return out;
}

export function bundleArrangements(bundle: PlayableSongBundle): Arrangements {
  return arrangements(bundle.song, () =>
    'synthEvents' in bundle ? demoEvents(bundle.synthEvents) : analysisEvents(bundle.analysis)
  );
}
