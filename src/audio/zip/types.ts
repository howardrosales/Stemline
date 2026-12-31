/** Shapes shared by the ZIP readers. */
import type { AnalysisJson } from '../../game/charting';
import type { StemId } from '../../game/types';
import type { AudioSourceData, BackingTracks } from '../../model/bundle';

export interface ExtractedBundleFiles {
  analysis: AnalysisJson;
  stemWavBuffers: Partial<Record<StemId, ArrayBuffer>>;
  backingTracks?: BackingTracks<ArrayBuffer>;
}

export interface ZipBatchSongEntry {
  slug: string;
  title: string;
  sourceFile?: string;
  analysis: AnalysisJson;
  /** Lazy zero-copy Blob slices (for File/Blob imports) or independent ArrayBuffers. */
  stemAudio: Partial<Record<StemId, AudioSourceData>>;
  backingTracks?: BackingTracks;
}

export interface BatchManifestSong {
  slug: string;
  title?: string;
  sourceFile?: string;
  duration?: number;
  bpm?: number;
  error?: string;
}

export interface BatchManifest {
  version?: number;
  isBatch?: boolean;
  songs?: BatchManifestSong[];
  failed?: Array<{ sourceFile?: string; title?: string; error?: string }>;
}

export interface ZipEntry {
  name: string;
  method: number; // 0 = stored, 8 = deflate
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface BatchExtractOptions {
  fallbackTitle?: string;
  onSongDiscovered?: (index: number, total: number, title: string) => void;
}

export interface BatchExtractResult {
  songs: ZipBatchSongEntry[];
  failed: Array<{ title: string; error: string }>;
}
