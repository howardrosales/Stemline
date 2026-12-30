/**
 * The drum transcription model (Pierfrancesco/adt-str) does not write General
 * MIDI. Its MIDI files and our analysis.json carry the model's own compact class
 * numbers (utils/mapping_utils.py, GM_standard_midi_to_Gm_custom_Mapping), where
 * for example 50 is a tambourine (GM: high tom) and 46 a crash (GM: open hat).
 * Read as General MIDI that put tambourine on the tom lane, which also removed
 * the snare underneath it.
 *
 * This turns those numbers back into General MIDI, once, and marks the result so
 * it is never converted twice.
 */

/** Model class -> General MIDI. 35..42 are the same in both. */
export const ADT_TO_GM: Readonly<Record<number, number>> = {
  43: 44, // pedal hi-hat
  44: 46, // open hi-hat
  45: 47, // mid tom
  46: 49, // crash
  47: 50, // high tom
  48: 51, // ride
  49: 52, // china
  50: 54, // tambourine
  51: 55, // splash
  52: 56, // cowbell
  53: 58, // vibraslap
  54: 63, // congas and timbales
  55: 70, // shaker
  56: 71, // whistle
  57: 73, // guiro
  58: 75, // claves
  59: 78, // cuica
  60: 81, // triangle
};

interface DrumAnalysis {
  drumMap?: string;
  modelsRun?: string[];
  events: { drums?: Array<{ class: number }> };
}

export function normalizeDrumClasses<T extends DrumAnalysis>(analysis: T): T {
  if (analysis.drumMap === 'gm') return analysis;
  if (!analysis.modelsRun?.some((m) => typeof m === 'string' && m.startsWith('adt-str'))) return analysis;
  const drums = analysis.events.drums;
  if (!Array.isArray(drums)) return analysis;
  return {
    ...analysis,
    drumMap: 'gm',
    events: {
      ...analysis.events,
      drums: drums.map((e) => ({ ...e, class: ADT_TO_GM[e.class] ?? e.class })),
    },
  };
}
