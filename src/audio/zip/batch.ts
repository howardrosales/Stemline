/** Reads a single-song or batch ZIP. */
import { readAnalysisEntry } from './analysis';
import { parseZipDirectory, parseZipDirectoryFromBlob } from './centralDirectory';
import { extractEntryAudioSource } from './entries';
import { readBatchManifest } from './manifest';
import { getBaseName, getDirName, humanizeSlug, isIgnorableEntry } from './paths';
import { readStemAudio } from './stemFiles';
import type {
  BatchExtractOptions,
  BatchExtractResult,
  BatchManifestSong,
  ZipBatchSongEntry,
  ZipEntry,
} from './types';
import type { AudioSourceData } from '../../model/bundle';

/** One song waiting to be read, whichever way it is packed. */
interface PendingSong {
  /** Shown while loading, and against the error if it fails. */
  title: string;
  fallbackError: string;
  /** Reads it and adds what it finds to the result. `position` counts from 1. */
  load: (position: number) => Promise<void>;
}

function groupByDir(entries: ZipEntry[]): Map<string, ZipEntry[]> {
  const byDir = new Map<string, ZipEntry[]>();
  for (const e of entries) {
    const dir = getDirName(e.name);
    const list = byDir.get(dir);
    if (list) list.push(e);
    else byDir.set(dir, [e]);
  }
  return byDir;
}

/** A song stored as a folder (or the ZIP root) holding analysis.json and its stems. */
function folderSong(
  source: AudioSourceData,
  analysisEntry: ZipEntry,
  folderEntries: ZipEntry[],
  manifest: Map<string, BatchManifestSong>,
  options: BatchExtractOptions,
  result: BatchExtractResult
): PendingSong {
  const dir = getDirName(analysisEntry.name);
  const dirBase = dir ? dir.split('/').pop() || dir : '';
  const meta = manifest.get(dir) || manifest.get(dirBase);
  const nameTitle = () =>
    (dirBase ? humanizeSlug(dirBase) : '') ||
    (options.fallbackTitle ? humanizeSlug(options.fallbackTitle) : '') ||
    'Imported Track';

  return {
    title: meta?.title || nameTitle(),
    fallbackError: 'Could not parse song bundle.',
    load: async (position) => {
      const analysis = await readAnalysisEntry(source, analysisEntry);
      const { stems, backing } = await readStemAudio(folderEntries, (entry) =>
        extractEntryAudioSource(source, entry)
      );
      const title = meta?.title || analysis.title || nameTitle();
      result.songs.push({
        slug: dirBase || `track-${position}`,
        title,
        sourceFile: meta?.sourceFile,
        analysis: { ...analysis, title },
        stemAudio: stems,
        backingTracks: backing,
      });
    },
  };
}

/** A bundle ZIP inside the batch ZIP (fallback compatibility). */
function nestedZipSong(
  source: AudioSourceData,
  zipEntry: ZipEntry,
  result: BatchExtractResult
): PendingSong {
  const zipBase = zipEntry.name.split('/').pop() || zipEntry.name;
  return {
    title: humanizeSlug(zipBase) || 'Imported Track',
    fallbackError: 'Could not read nested ZIP.',
    load: async () => {
      // Stored inner ZIPs stay on disk, like any other stored entry.
      const inner = await extractEntryAudioSource(source, zipEntry);
      const { songs, failed } = await extractStemlineBatchZip(inner, { fallbackTitle: zipBase });
      result.songs.push(...songs);
      result.failed.push(...failed);
    },
  };
}

/** Loads the songs one by one; a broken one is reported and the rest carry on. */
async function loadSongs(
  pending: PendingSong[],
  options: BatchExtractOptions,
  failed: BatchExtractResult['failed']
): Promise<void> {
  const total = pending.length;
  for (let i = 0; i < total; i++) {
    const { title, fallbackError, load } = pending[i];
    options.onSongDiscovered?.(i + 1, total, title);
    try {
      await load(i + 1);
    } catch (err) {
      failed.push({ title, error: err instanceof Error ? err.message : fallbackError });
    }

    // Cooperative yield so the browser stays responsive and paints progress during big batches
    if (total > 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}

/** Preserve manifest ordering so batch tracks match Kaggle order. */
function sortByManifest(
  songs: ZipBatchSongEntry[],
  manifest: Map<string, BatchManifestSong>
): void {
  if (manifest.size === 0 || songs.length <= 1) return;
  const order = new Map([...manifest.keys()].map((slug, index) => [slug, index]));
  songs.sort((a, b) => (order.get(a.slug) ?? 9999) - (order.get(b.slug) ?? 9999));
}

/**
 * Memory-efficient single-OR-batch ZIP reader supporting:
 *  - Single-song bundle ZIP (analysis.json at root or inside 1 folder)
 *  - Batch ZIP containing `<slug>/analysis.json` + stems (with optional root `manifest.json`)
 *  - Batch ZIP containing nested `*.zip` song bundles
 *
 * When passed a `File` or `Blob`, reads only the central directory + `analysis.json` files
 * up front and stores zero-copy `Blob.slice()` pointers for stored stem audio.
 */
export async function extractStemlineBatchZip(
  source: AudioSourceData,
  options: BatchExtractOptions = {}
): Promise<BatchExtractResult> {
  const allEntries =
    source instanceof Blob ? await parseZipDirectoryFromBlob(source) : parseZipDirectory(source);
  const entries = allEntries.filter((e) => !isIgnorableEntry(e.name));

  const result: BatchExtractResult = { songs: [], failed: [] };
  const manifest = await readBatchManifest(source, entries, result.failed);

  const analysisEntries = entries.filter((e) => getBaseName(e.name) === 'analysis.json');
  const nestedZipEntries = entries.filter((e) => getBaseName(e.name).endsWith('.zip'));
  if (analysisEntries.length + nestedZipEntries.length === 0) {
    throw new Error('Bundle ZIP is missing analysis.json.');
  }

  const byDir = groupByDir(entries);
  const pending = [
    ...analysisEntries.map((entry) => {
      const folder = byDir.get(getDirName(entry.name)) ?? [];
      return folderSong(source, entry, folder, manifest, options, result);
    }),
    ...nestedZipEntries.map((entry) => nestedZipSong(source, entry, result)),
  ];
  await loadSongs(pending, options, result.failed);
  sortByManifest(result.songs, manifest);

  if (result.songs.length === 0) {
    throw new Error(result.failed[0]?.error || 'No valid song bundles found in ZIP.');
  }
  return result;
}
