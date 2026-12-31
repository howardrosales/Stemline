/** The original single-song reader. */
import { readAnalysisEntry } from './analysis';
import { parseZipDirectory } from './centralDirectory';
import { extractEntryBytes } from './entries';
import { getBaseName } from './paths';
import { readStemAudio } from './stemFiles';
import type { ExtractedBundleFiles } from './types';

/**
 * Legacy single-song extractor (kept intact for backwards compatibility and unit tests).
 */
export async function extractStemlineBundleZip(
  arrayBuffer: ArrayBuffer
): Promise<ExtractedBundleFiles> {
  const entries = parseZipDirectory(arrayBuffer);
  const analysisEntry = entries.find((e) => getBaseName(e.name) === 'analysis.json');
  if (!analysisEntry) {
    throw new Error('Bundle ZIP is missing analysis.json.');
  }

  const analysis = await readAnalysisEntry(arrayBuffer, analysisEntry);
  const { stems, backing } = await readStemAudio(entries, (entry) =>
    extractEntryBytes(arrayBuffer, entry)
  );

  return { analysis, stemWavBuffers: stems, backingTracks: backing };
}
