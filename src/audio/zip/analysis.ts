/** Checks and tidies a parsed analysis.json. */
import type { AnalysisJson } from '../../game/charting';
import { normalizeDrumClasses } from '../../game/drumClasses';
import { playableOnly } from '../../model/retiredStem';
import { decodeUtf8 } from './binary';
import { extractEntryBytes } from './entries';
import type { ZipEntry } from './types';
import type { AudioSourceData } from '../../model/bundle';

const isNote = (e: unknown): boolean => {
  const n = e as { onset?: unknown; pitch?: unknown } | null;
  return Boolean(n) && Number.isFinite(n!.onset) && Number.isFinite(n!.pitch);
};

/** The second transcriber's own notes, kept for the parts the charter asks it about. */
function candidateNotes(raw: AnalysisJson['candidates']): Pick<AnalysisJson, 'candidates'> {
  const kept: NonNullable<AnalysisJson['candidates']> = {};
  for (const stem of ['bass', 'guitar'] as const) {
    const notes = raw?.[stem];
    if (Array.isArray(notes)) kept[stem] = notes.filter(isNote);
  }
  return Object.keys(kept).length ? { candidates: kept } : {};
}

/** What SongFormer alone called silence. Read from the script's output, or from an earlier tidy of it. */
function silenceSpans(raw: unknown): Pick<AnalysisJson, 'heardSilence'> {
  const obj = raw as { sectionsByModel?: { songformer?: unknown }; heardSilence?: unknown };
  const list = obj.sectionsByModel?.songformer ?? obj.heardSilence;
  if (!Array.isArray(list)) return {};
  const spans = (list as Array<{ start?: unknown; end?: unknown; label?: unknown } | null>).flatMap((s) =>
    s && s.label === 'silence' && Number.isFinite(s.start) && Number.isFinite(s.end) && (s.end as number) > (s.start as number)
      ? [{ start: s.start as number, end: s.end as number, label: 'silence' as const }]
      : []
  );
  return spans.length ? { heardSilence: spans } : {};
}

export function validateAnalysisJson(raw: unknown): AnalysisJson {
  if (!raw || typeof raw !== 'object') {
    throw new Error('analysis.json must be a JSON object.');
  }
  const obj = raw as Partial<AnalysisJson>;
  if (typeof obj.duration !== 'number' || !Number.isFinite(obj.duration) || obj.duration <= 0) {
    throw new Error('analysis.json is missing a valid duration.');
  }
  if (!obj.events || typeof obj.events !== 'object') {
    throw new Error('analysis.json is missing the events object.');
  }
  const validStemEnergy =
    obj.stemEnergy && typeof obj.stemEnergy === 'object'
      ? (obj.stemEnergy as AnalysisJson['stemEnergy'])
      : undefined;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;

  // Bundles from older scripts also list notes for the backing audio.
  return normalizeDrumClasses(playableOnly({
    version: obj.version ?? 2,
    ...(title ? { title } : {}),
    duration: obj.duration,
    bpm: typeof obj.bpm === 'number' && Number.isFinite(obj.bpm) ? obj.bpm : 120,
    beats: Array.isArray(obj.beats) ? obj.beats : [],
    downbeats: Array.isArray(obj.downbeats) ? obj.downbeats : [],
    sections: Array.isArray(obj.sections) ? obj.sections : [],
    ...silenceSpans(raw),
    stemEnergy: validStemEnergy,
    events: obj.events,
    ...candidateNotes(obj.candidates),
    ...(obj.engines && typeof obj.engines === 'object' ? { engines: obj.engines } : {}),
    stemsReady: Boolean(obj.stemsReady),
    modelsRun: Array.isArray(obj.modelsRun) ? obj.modelsRun : [],
    ...(obj.drumMap === 'gm' ? { drumMap: 'gm' as const } : {}),
    ...(obj.chart ? { chart: obj.chart } : {}),
  }));
}

export async function readAnalysisEntry(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<AnalysisJson> {
  const bytes = new Uint8Array(await extractEntryBytes(source, entry));
  return validateAnalysisJson(JSON.parse(decodeUtf8(bytes)));
}
