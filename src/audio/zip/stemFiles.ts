/** Picks the stem and backing audio out of a song's files. */
import { SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import { BACKING_IDS, BackingTracks } from '../../model/bundle';
import { getBaseName } from './paths';
import type { ZipEntry } from './types';

const SUPPORTED_AUDIO_EXTS = ['.mp3', '.flac', '.m4a', '.ogg', '.wav'] as const;

function findStemEntry(entries: ZipEntry[], stemName: string): ZipEntry | undefined {
  for (const ext of SUPPORTED_AUDIO_EXTS) {
    const match = entries.find((e) => getBaseName(e.name) === `${stemName}${ext}`);
    if (match) return match;
  }
  return undefined;
}

/** Reads every stem present, one at a time, then the backing audio. */
export async function readStemAudio<T>(
  entries: ZipEntry[],
  read: (entry: ZipEntry) => Promise<T>
): Promise<{ stems: Partial<Record<StemId, T>>; backing: BackingTracks<T> | undefined }> {
  const stems: Partial<Record<StemId, T>> = {};
  for (const stem of SPATIAL_STEM_ORDER) {
    const entry = findStemEntry(entries, stem);
    if (entry) stems[stem] = await read(entry);
  }
  const backing: BackingTracks<T> = {};
  for (const id of BACKING_IDS) {
    const entry = findStemEntry(entries, id);
    if (entry) backing[id] = await read(entry);
  }
  return { stems, backing: Object.keys(backing).length ? backing : undefined };
}
