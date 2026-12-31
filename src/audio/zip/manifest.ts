/** The optional root manifest.json written by stemline_kaggle.ipynb in batch mode. */
import { decodeUtf8 } from './binary';
import { extractEntryBytes } from './entries';
import { getBaseName, normalizePath } from './paths';
import type {
  BatchExtractResult,
  BatchManifest,
  BatchManifestSong,
  ZipEntry,
} from './types';
import type { AudioSourceData } from '../../model/bundle';

/**
 * Returns the manifest's songs by slug, in its order, and adds the tracks Kaggle
 * could not process to `failed`.
 */
export async function readBatchManifest(
  source: AudioSourceData,
  entries: ZipEntry[],
  failed: BatchExtractResult['failed']
): Promise<Map<string, BatchManifestSong>> {
  const bySlug = new Map<string, BatchManifestSong>();
  const manifestEntry = entries.find(
    (e) => getBaseName(e.name) === 'manifest.json' && !normalizePath(e.name).includes('/')
  );
  if (!manifestEntry) return bySlug;

  try {
    const bytes = new Uint8Array(await extractEntryBytes(source, manifestEntry));
    const parsed = JSON.parse(decodeUtf8(bytes)) as BatchManifest;
    if (Array.isArray(parsed.songs)) {
      for (const s of parsed.songs) {
        if (s && typeof s.slug === 'string') bySlug.set(s.slug, s);
      }
    }
    if (Array.isArray(parsed.failed)) {
      for (const f of parsed.failed) {
        failed.push({
          title: f.title || f.sourceFile || 'Unknown track',
          error: f.error || 'Failed during Kaggle processing',
        });
      }
    }
  } catch {
    // Malformed manifest shouldn't block loading valid song folders
  }
  return bySlug;
}
