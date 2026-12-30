/**
 * The ZIP reader's public surface. The implementation lives in ./zip/;
 * everything outside that folder keeps importing from here.
 */
export type {
  AudioSourceData,
  BatchExtractOptions,
  BatchExtractResult,
  BatchManifest,
  BatchManifestSong,
  ExtractedBundleFiles,
  ZipBatchSongEntry,
  ZipEntry,
} from './zip/types';
export { parseZipDirectory, parseZipDirectoryFromBlob } from './zip/centralDirectory';
export { validateAnalysisJson } from './zip/analysis';
export { extractStemlineBundleZip } from './zip/bundle';
export { extractStemlineBatchZip } from './zip/batch';
