import { prepareSongInBackground } from '../background/tasks';
import type { AnalysisJson } from '../game/charting';
import { SPATIAL_STEM_ORDER, StemId } from '../game/types';
import { BACKING_IDS, RealStemSongBundle, AudioSourceData, BackingTracks } from '../model/bundle';
import type { HighwaySong } from '../game/types';
import { applyAudioCharts, measureSongBounds } from './audioCharting';
import { extractStemlineBatchZip, validateAnalysisJson } from './zipLoader';

const SUPPORTED_EXTS = ['.mp3', '.flac', '.m4a', '.ogg', '.wav'] as const;

export interface ImportProgress {
  phase: 'reading' | 'charting' | 'done';
  current: number;
  total: number;
  currentTitle: string;
}

export interface BatchImportResult {
  bundles: RealStemSongBundle[];
  failed: Array<{ title: string; error: string }>;
  duplicates: string[];
}

export interface BatchImportOptions {
  /** Titles of already-uploaded tracks to ignore when duplicated in a new upload. */
  existingTitles?: Iterable<string>;
  /**
   * Called with each song as soon as it is charted, and awaited, so it can be
   * saved before the next one starts. An interrupted batch then keeps what it finished.
   */
  onSong?: (bundle: RealStemSongBundle) => Promise<void>;
}

/**
 * Normalizes a track title for duplicate comparison (trim, collapse whitespace, lowercase).
 */
export function normalizeTrackTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase();
}

let importIdSeq = 0;

function nextImportId(slug?: string): string {
  importIdSeq += 1;
  const clean = (slug || 'track')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `imported-${Date.now()}-${importIdSeq}-${clean || 'track'}`;
}

function cleanTrackTitle(fileName: string): string {
  const base = fileName
    .replace(/\.(zip|json|mp3|flac|m4a|ogg|wav)$/i, '')
    .replace(/^stemline[_-]?(bundle|batch)$/i, 'Imported Track')
    .replace(/[_-]+/g, ' ')
    .trim();
  return base || 'Imported Track';
}

function matchesStemFile(fileName: string, stemName: string): boolean {
  const lower = fileName.toLowerCase();
  return SUPPORTED_EXTS.some(
    (ext) => lower === `${stemName}${ext}` || lower.endsWith(`/${stemName}${ext}`)
  );
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A chart that came with the song is used as is, so everyone plays the sharer's
 * notes. Without one, the audio is charted here.
 */
async function chartImportedSong(
  analysis: AnalysisJson,
  carried: unknown,
  identity: { id: string; title: string },
  stemAudio: Partial<Record<StemId, AudioSourceData>>,
  backingTracks?: BackingTracks
): Promise<HighwaySong> {
  const prepared = await prepareSongInBackground({ analysis, carried, identity });
  const song = prepared.charted
    ? await measureSongBounds(prepared.song, stemAudio, backingTracks, analysis.heardSilence)
    : await applyAudioCharts(prepared.song, stemAudio, analysis.events, backingTracks, analysis);
  // A song of nothing but vocals and accompaniment has no highway to play.
  if (SPATIAL_STEM_ORDER.every((stem) => song.stems[stem].length === 0)) {
    throw new Error('No drums, bass, guitar or piano notes to play in this song.');
  }
  return song;
}

/**
 * Loads one or many Stemline song bundles without freezing the UI or loading giant ZIPs into RAM:
 * - Single-song `stemline_bundle.zip`
 * - Batch `stemline_batch.zip` (multiple `<slug>/analysis.json` folders + optional `manifest.json`,
 *   or nested `*.zip` song bundles)
 * - Multiple selected `.zip` files at once
 * - Multi-selected unzipped files (`analysis.json` + `{drums,bass,guitar,piano}.*` and the backing `{other,vocals}.*`)
 *
 * Uses zero-copy `Blob.slice()` pointers for stored stem audio and yields cooperatively
 * between charting each track so mobile browsers remain smooth during large imports.
 * Any track whose normalized title matches `options.existingTitles` or an earlier entry
 * in the same upload is silently skipped and listed in `duplicates`.
 */
export async function importStemlineBatch(
  fileList: FileList | File[],
  onProgress?: (progress: ImportProgress) => void,
  options: BatchImportOptions = {}
): Promise<BatchImportResult> {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('No file selected.');
  }

  const seenTitles = new Set<string>();
  if (options.existingTitles) {
    for (const t of options.existingTitles) {
      const key = normalizeTrackTitle(t);
      if (key) seenTitles.add(key);
    }
  }

  const zipFiles = files.filter((f) => f.name.toLowerCase().endsWith('.zip'));
  if (zipFiles.length > 0) {
    const bundles: RealStemSongBundle[] = [];
    const failed: Array<{ title: string; error: string }> = [];
    const duplicates: string[] = [];

    for (let zIdx = 0; zIdx < zipFiles.length; zIdx++) {
      const zipFile = zipFiles[zIdx];
      onProgress?.({
        phase: 'reading',
        current: zIdx + 1,
        total: zipFiles.length,
        currentTitle: zipFile.name,
      });

      try {
        const extracted = await extractStemlineBatchZip(zipFile, {
          fallbackTitle: zipFile.name,
          onSongDiscovered: (idx, total, title) => {
            onProgress?.({
              phase: 'reading',
              current: idx,
              total,
              currentTitle: title,
            });
          },
        });
        failed.push(...extracted.failed);

        const totalSongs = extracted.songs.length;
        // Several single-song ZIPs picked together count as one batch.
        const perZip = totalSongs === 1 && zipFiles.length > 1;
        for (let sIdx = 0; sIdx < totalSongs; sIdx++) {
          const entry = extracted.songs[sIdx];
          const titleKey = normalizeTrackTitle(entry.title);
          if (titleKey && seenTitles.has(titleKey)) {
            duplicates.push(entry.title);
            continue;
          }

          onProgress?.({
            phase: 'charting',
            current: perZip ? zIdx + 1 : sIdx + 1,
            total: perZip ? zipFiles.length : totalSongs,
            currentTitle: entry.title,
          });
          await yieldToMain();

          let bundle: RealStemSongBundle;
          try {
            const { chart: carried, ...analysis } = entry.analysis;
            const song = await chartImportedSong(
              analysis,
              carried,
              { id: nextImportId(entry.slug), title: entry.title },
              entry.stemAudio,
              entry.backingTracks
            );
            bundle = {
              song,
              audioBuffers: entry.stemAudio,
              backingTracks: entry.backingTracks,
              analysis,
            };
          } catch (err) {
            failed.push({
              title: entry.title,
              error: err instanceof Error ? err.message : 'Failed to build chart.',
            });
            continue;
          }
          if (titleKey) seenTitles.add(titleKey);
          bundles.push(bundle);
          await options.onSong?.(bundle);
        }
      } catch (err) {
        failed.push({
          title: cleanTrackTitle(zipFile.name),
          error: err instanceof Error ? err.message : 'Could not read ZIP file.',
        });
      }
    }

    if (bundles.length === 0 && duplicates.length === 0) {
      throw new Error(failed[0]?.error || 'No valid song bundles found.');
    }
    if (bundles.length > 0) {
      onProgress?.({
        phase: 'done',
        current: bundles.length,
        total: bundles.length,
        currentTitle: bundles[0].song.title,
      });
    }
    return { bundles, failed, duplicates };
  }

  // Fallback: multi-selected unzipped files (analysis.json + stem audio files)
  const analysisFile = files.find((f) => f.name.toLowerCase().endsWith('.json'));
  if (!analysisFile) {
    throw new Error('Select a Stemline .zip (single or batch) or include analysis.json.');
  }

  onProgress?.({
    phase: 'reading',
    current: 1,
    total: 1,
    currentTitle: analysisFile.name,
  });

  const rawText = await analysisFile.text();
  const analysis = validateAnalysisJson(JSON.parse(rawText));
  const title =
    analysis.title ||
    cleanTrackTitle(analysisFile.name === 'analysis.json' ? 'Imported Track' : analysisFile.name);
  const titleKey = normalizeTrackTitle(title);
  if (titleKey && seenTitles.has(titleKey)) {
    return { bundles: [], failed: [], duplicates: [title] };
  }

  const stemAudio: Partial<Record<StemId, AudioSourceData>> = {};
  const backing: BackingTracks = {};

  for (const file of files) {
    for (const id of BACKING_IDS) {
      if (matchesStemFile(file.name, id)) backing[id] = file;
    }
    for (const stem of SPATIAL_STEM_ORDER) {
      if (matchesStemFile(file.name, stem)) {
        stemAudio[stem] = file;
      }
    }
  }

  onProgress?.({ phase: 'charting', current: 1, total: 1, currentTitle: title });
  await yieldToMain();

  const backingTracks = Object.keys(backing).length ? backing : undefined;
  const { chart: carried, ...plain } = analysis;
  const song = await chartImportedSong(
    plain,
    carried,
    { id: nextImportId(title), title },
    stemAudio,
    backingTracks
  );
  const bundle = { song, audioBuffers: stemAudio, backingTracks, analysis: plain };
  await options.onSong?.(bundle);
  onProgress?.({ phase: 'done', current: 1, total: 1, currentTitle: title });
  return {
    bundles: [bundle],
    failed: [],
    duplicates: [],
  };
}

/**
 * Legacy single-bundle helper kept for compatibility.
 */
export async function importStemlineFiles(
  fileList: FileList | File[]
): Promise<RealStemSongBundle> {
  const { bundles } = await importStemlineBatch(fileList);
  return bundles[0];
}
