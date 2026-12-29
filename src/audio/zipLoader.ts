import { normalizeDrumClasses } from '../game/drumClasses';
import { AnalysisJson } from '../game/charting';
import { SPATIAL_STEM_ORDER, StemId } from '../game/types';

export interface ExtractedBundleFiles {
  analysis: AnalysisJson;
  stemWavBuffers: Partial<Record<StemId, ArrayBuffer>>;
  backingAudio?: ArrayBuffer;
}

export type AudioSourceData = ArrayBuffer | Blob;

export interface ZipBatchSongEntry {
  slug: string;
  title: string;
  sourceFile?: string;
  analysis: AnalysisJson;
  /** Lazy zero-copy Blob slices (for File/Blob imports) or independent ArrayBuffers. */
  stemAudio: Partial<Record<StemId, AudioSourceData>>;
  backingAudio?: AudioSourceData;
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

const SUPPORTED_AUDIO_EXTS = ['.mp3', '.flac', '.m4a', '.ogg', '.wav'] as const;

export interface ZipEntry {
  name: string;
  method: number; // 0 = stored, 8 = deflate
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CD_HEADER_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

function readUint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function readUint64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function parseZip64ExtraField(
  bytes: Uint8Array,
  extraStart: number,
  extraLen: number,
  entry: { compressedSize: number; uncompressedSize: number; localHeaderOffset: number }
): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = extraStart;
  const end = extraStart + extraLen;
  while (pos + 4 <= end) {
    const headerId = readUint16(view, pos);
    const dataSize = readUint16(view, pos + 2);
    pos += 4;
    if (headerId === 0x0001 && pos + dataSize <= end) {
      let fieldPos = pos;
      if (entry.uncompressedSize === 0xffffffff && fieldPos + 8 <= pos + dataSize) {
        entry.uncompressedSize = readUint64(view, fieldPos);
        fieldPos += 8;
      }
      if (entry.compressedSize === 0xffffffff && fieldPos + 8 <= pos + dataSize) {
        entry.compressedSize = readUint64(view, fieldPos);
        fieldPos += 8;
      }
      if (entry.localHeaderOffset === 0xffffffff && fieldPos + 8 <= pos + dataSize) {
        entry.localHeaderOffset = readUint64(view, fieldPos);
      }
      return;
    }
    pos += dataSize;
  }
}

function parseCentralDirectoryBuffer(cdBytes: Uint8Array, totalEntries: number): ZipEntry[] {
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const entries: ZipEntry[] = [];
  let cursor = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdBytes.length || readUint32(view, cursor) !== CD_HEADER_SIGNATURE) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = readUint16(view, cursor + 10);
    let compressedSize = readUint32(view, cursor + 20);
    let uncompressedSize = readUint32(view, cursor + 24);
    const fileNameLen = readUint16(view, cursor + 28);
    const extraLen = readUint16(view, cursor + 30);
    const commentLen = readUint16(view, cursor + 32);
    let localHeaderOffset = readUint32(view, cursor + 42);

    const nameStart = cursor + 46;
    const extraStart = nameStart + fileNameLen;
    if (extraStart + extraLen > cdBytes.length) {
      throw new Error('Corrupt ZIP entry header.');
    }
    const name = decodeUtf8(cdBytes.subarray(nameStart, extraStart));

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      const zip64 = { compressedSize, uncompressedSize, localHeaderOffset };
      parseZip64ExtraField(cdBytes, extraStart, extraLen, zip64);
      compressedSize = zip64.compressedSize;
      uncompressedSize = zip64.uncompressedSize;
      localHeaderOffset = zip64.localHeaderOffset;
    }

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor = extraStart + extraLen + commentLen;
  }

  return entries;
}

/**
 * Parses a standard (or ZIP64) ZIP archive's central directory from an in-memory ArrayBuffer.
 */
export function parseZipDirectory(arrayBuffer: ArrayBuffer): ZipEntry[] {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const minEocdOffset = Math.max(0, bytes.length - 65557);

  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (readUint32(view, i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Not a valid ZIP file (end of central directory not found).');
  }

  let totalEntries = readUint16(view, eocdOffset + 10);
  let cdSize = readUint32(view, eocdOffset + 12);
  let cdOffset = readUint32(view, eocdOffset + 16);

  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdOffset >= 20 &&
    readUint32(view, eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIGNATURE
  ) {
    const zip64EocdOffset = readUint64(view, eocdOffset - 12);
    if (zip64EocdOffset + 56 <= bytes.length && readUint32(view, zip64EocdOffset) === ZIP64_EOCD_SIGNATURE) {
      totalEntries = readUint64(view, zip64EocdOffset + 32);
      cdSize = readUint64(view, zip64EocdOffset + 40);
      cdOffset = readUint64(view, zip64EocdOffset + 48);
    }
  }

  if (cdOffset + cdSize > bytes.length) {
    throw new Error('Corrupt ZIP central directory bounds.');
  }
  return parseCentralDirectoryBuffer(bytes.subarray(cdOffset, cdOffset + cdSize), totalEntries);
}

/**
 * Parses a ZIP directory directly from a Blob/File by reading ONLY the tail EOCD
 * and central directory — avoiding loading huge multi-song batch ZIPs into RAM!
 */
export async function parseZipDirectoryFromBlob(blob: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(blob.size, 65557 + 20);
  const tailStart = blob.size - tailSize;
  const tailBuf = await blob.slice(tailStart, blob.size).arrayBuffer();
  const tailBytes = new Uint8Array(tailBuf);
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBytes.length - 22; i >= 0; i--) {
    if (readUint32(tailView, i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Not a valid ZIP file (end of central directory not found).');
  }

  let totalEntries = readUint16(tailView, eocdOffset + 10);
  let cdSize = readUint32(tailView, eocdOffset + 12);
  let cdOffset = readUint32(tailView, eocdOffset + 16);

  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdOffset >= 20 &&
    readUint32(tailView, eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIGNATURE
  ) {
    const zip64EocdOffset = readUint64(tailView, eocdOffset - 12);
    if (zip64EocdOffset + 56 <= blob.size) {
      const z64Buf = await blob.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
      const z64View = new DataView(z64Buf);
      if (readUint32(z64View, 0) === ZIP64_EOCD_SIGNATURE) {
        totalEntries = readUint64(z64View, 32);
        cdSize = readUint64(z64View, 40);
        cdOffset = readUint64(z64View, 48);
      }
    }
  }

  if (cdOffset + cdSize > blob.size) {
    throw new Error('Corrupt ZIP central directory bounds.');
  }

  const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  return parseCentralDirectoryBuffer(new Uint8Array(cdBuf), totalEntries);
}

async function resolveDataRange(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<{ dataStart: number; dataEnd: number }> {
  const offset = entry.localHeaderOffset;
  const totalSize = source instanceof ArrayBuffer ? source.byteLength : source.size;
  if (offset + 30 > totalSize) {
    throw new Error(`Corrupt local header for "${entry.name}".`);
  }
  const headerBuf =
    source instanceof ArrayBuffer
      ? source.slice(offset, offset + 30)
      : await source.slice(offset, offset + 30).arrayBuffer();
  const view = new DataView(headerBuf);
  if (readUint32(view, 0) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`Corrupt local header for "${entry.name}".`);
  }
  const fileNameLen = readUint16(view, 26);
  const extraLen = readUint16(view, 28);
  const dataStart = offset + 30 + fileNameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > totalSize) {
    throw new Error(`Truncated ZIP entry "${entry.name}".`);
  }
  return { dataStart, dataEnd };
}

async function extractEntryBytes(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<ArrayBuffer> {
  const { dataStart, dataEnd } = await resolveDataRange(source, entry);
  const rawBuf =
    source instanceof ArrayBuffer
      ? source.slice(dataStart, dataEnd)
      : await source.slice(dataStart, dataEnd).arrayBuffer();

  if (entry.method === 0) {
    return rawBuf;
  }

  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Deflated ZIP entries are not supported in this runtime.');
    }
    const stream = new Blob([rawBuf])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer();
  }

  throw new Error(`Unsupported ZIP compression method (${entry.method}) for "${entry.name}".`);
}

async function extractEntryAudioSource(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<AudioSourceData> {
  if (source instanceof Blob && entry.method === 0) {
    // Zero-copy Blob slice: keeps huge multi-song batch ZIPs off the JS heap!
    const { dataStart, dataEnd } = await resolveDataRange(source, entry);
    return source.slice(dataStart, dataEnd);
  }
  // For ArrayBuffer sources or deflated entries, return an independent ArrayBuffer
  return extractEntryBytes(source, entry);
}

function normalizePath(entryName: string): string {
  return entryName.replace(/\\/g, '/').replace(/^\/+/, '');
}

function getDirName(entryName: string): string {
  const norm = normalizePath(entryName);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

function getBaseName(entryName: string): string {
  const norm = normalizePath(entryName);
  const idx = norm.lastIndexOf('/');
  return (idx === -1 ? norm : norm.slice(idx + 1)).toLowerCase();
}

function isIgnorableEntry(entryName: string): boolean {
  const norm = normalizePath(entryName);
  if (!norm || norm.endsWith('/')) return true;
  if (norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return true;
  const base = getBaseName(norm);
  return base.startsWith('._') || base === '.ds_store';
}

function humanizeSlug(name: string): string {
  return name
    .replace(/\.(zip|json|mp3|flac|m4a|ogg|wav)$/i, '')
    .replace(/^stemline[_-]?(bundle|batch)$/i, 'Imported Track')
    .replace(/[_-]+/g, ' ')
    .trim();
}

function findStemEntryInList(entries: ZipEntry[], stemName: string): ZipEntry | undefined {
  for (const ext of SUPPORTED_AUDIO_EXTS) {
    const match = entries.find((e) => getBaseName(e.name) === `${stemName}${ext}`);
    if (match) return match;
  }
  return undefined;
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

  return normalizeDrumClasses({
    version: obj.version ?? 2,
    ...(title ? { title } : {}),
    duration: obj.duration,
    bpm: typeof obj.bpm === 'number' && Number.isFinite(obj.bpm) ? obj.bpm : 120,
    beats: Array.isArray(obj.beats) ? obj.beats : [],
    downbeats: Array.isArray(obj.downbeats) ? obj.downbeats : [],
    sections: Array.isArray(obj.sections) ? obj.sections : [],
    stemEnergy: validStemEnergy,
    events: obj.events,
    stemsReady: Boolean(obj.stemsReady),
    modelsRun: Array.isArray(obj.modelsRun) ? obj.modelsRun : [],
    ...(obj.drumMap === 'gm' ? { drumMap: 'gm' as const } : {}),
    ...(obj.chart ? { chart: obj.chart } : {}),
  });
}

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

  const analysisBuf = await extractEntryBytes(arrayBuffer, analysisEntry);
  const analysisText = decodeUtf8(new Uint8Array(analysisBuf));
  const analysis = validateAnalysisJson(JSON.parse(analysisText));

  const stemWavBuffers: Partial<Record<StemId, ArrayBuffer>> = {};
  for (const stem of SPATIAL_STEM_ORDER) {
    const audioEntry = findStemEntryInList(entries, stem);
    if (audioEntry) {
      stemWavBuffers[stem] = await extractEntryBytes(arrayBuffer, audioEntry);
    }
  }

  let backingAudio: ArrayBuffer | undefined;
  const vocalsEntry = findStemEntryInList(entries, 'vocals');
  if (vocalsEntry) {
    backingAudio = await extractEntryBytes(arrayBuffer, vocalsEntry);
  }

  return { analysis, stemWavBuffers, backingAudio };
}

export interface BatchExtractOptions {
  fallbackTitle?: string;
  onSongDiscovered?: (index: number, total: number, title: string) => void;
}

export interface BatchExtractResult {
  songs: ZipBatchSongEntry[];
  failed: Array<{ title: string; error: string }>;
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
  const entries = (
    source instanceof Blob
      ? await parseZipDirectoryFromBlob(source)
      : parseZipDirectory(source)
  ).filter((e) => !isIgnorableEntry(e.name));

  const songs: ZipBatchSongEntry[] = [];
  const failed: Array<{ title: string; error: string }> = [];

  // Optional root manifest.json written by stemline_kaggle.py batch mode
  const manifestBySlug = new Map<string, BatchManifestSong>();
  const manifestEntry = entries.find(
    (e) => getBaseName(e.name) === 'manifest.json' && !normalizePath(e.name).includes('/')
  );
  if (manifestEntry) {
    try {
      const mBuf = await extractEntryBytes(source, manifestEntry);
      const parsed = JSON.parse(decodeUtf8(new Uint8Array(mBuf))) as BatchManifest;
      if (Array.isArray(parsed.songs)) {
        for (const s of parsed.songs) {
          if (s && typeof s.slug === 'string') {
            manifestBySlug.set(s.slug, s);
          }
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
  }

  // Group entries by folder containing analysis.json
  const analysisEntries = entries.filter((e) => getBaseName(e.name) === 'analysis.json');
  const nestedZipEntries = entries.filter((e) => getBaseName(e.name).endsWith('.zip'));

  const totalCount = analysisEntries.length + nestedZipEntries.length;
  if (totalCount === 0) {
    throw new Error('Bundle ZIP is missing analysis.json.');
  }

  let processed = 0;

  // 1) Folder-based songs (single root or multi-song batch folders)
  const dirToEntries = new Map<string, ZipEntry[]>();
  for (const e of entries) {
    const dir = getDirName(e.name);
    let list = dirToEntries.get(dir);
    if (!list) {
      list = [];
      dirToEntries.set(dir, list);
    }
    list.push(e);
  }

  for (const analysisEntry of analysisEntries) {
    const dir = getDirName(analysisEntry.name);
    const dirBase = dir ? dir.split('/').pop() || dir : '';
    const manifestMeta = manifestBySlug.get(dir) || manifestBySlug.get(dirBase);
    const prelimTitle =
      manifestMeta?.title ||
      (dirBase ? humanizeSlug(dirBase) : '') ||
      (options.fallbackTitle ? humanizeSlug(options.fallbackTitle) : '') ||
      'Imported Track';

    processed += 1;
    options.onSongDiscovered?.(processed, totalCount, prelimTitle);

    try {
      const analysisBuf = await extractEntryBytes(source, analysisEntry);
      const analysis = validateAnalysisJson(JSON.parse(decodeUtf8(new Uint8Array(analysisBuf))));
      const folderEntries = dirToEntries.get(dir) ?? [];

      const stemAudio: Partial<Record<StemId, AudioSourceData>> = {};
      for (const stem of SPATIAL_STEM_ORDER) {
        const audioEntry = findStemEntryInList(folderEntries, stem);
        if (audioEntry) {
          stemAudio[stem] = await extractEntryAudioSource(source, audioEntry);
        }
      }

      let backingAudio: AudioSourceData | undefined;
      const vocalsEntry = findStemEntryInList(folderEntries, 'vocals');
      if (vocalsEntry) {
        backingAudio = await extractEntryAudioSource(source, vocalsEntry);
      }

      const finalTitle =
        manifestMeta?.title ||
        analysis.title ||
        (dirBase ? humanizeSlug(dirBase) : '') ||
        (options.fallbackTitle ? humanizeSlug(options.fallbackTitle) : '') ||
        'Imported Track';

      songs.push({
        slug: dirBase || `track-${processed}`,
        title: finalTitle,
        sourceFile: manifestMeta?.sourceFile,
        analysis: { ...analysis, title: finalTitle },
        stemAudio,
        backingAudio,
      });
    } catch (err) {
      failed.push({
        title: prelimTitle,
        error: err instanceof Error ? err.message : 'Could not parse song bundle.',
      });
    }

    // Cooperative yield so the browser stays responsive and paints progress during big batches
    if (totalCount > 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // 2) Nested *.zip bundles inside a batch ZIP (fallback compatibility)
  for (const zipEntry of nestedZipEntries) {
    const zipBase = zipEntry.name.split('/').pop() || zipEntry.name;
    const prelimTitle = humanizeSlug(zipBase) || 'Imported Track';
    processed += 1;
    options.onSongDiscovered?.(processed, totalCount, prelimTitle);

    try {
      const innerBuf = await extractEntryBytes(source, zipEntry);
      const innerRes = await extractStemlineBatchZip(innerBuf, { fallbackTitle: zipBase });
      songs.push(...innerRes.songs);
      failed.push(...innerRes.failed);
    } catch (err) {
      failed.push({
        title: prelimTitle,
        error: err instanceof Error ? err.message : 'Could not read nested ZIP.',
      });
    }

    if (totalCount > 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Preserve manifest ordering when available so batch tracks match Kaggle order
  if (manifestBySlug.size > 0 && songs.length > 1) {
    const order = new Map<string, number>();
    let idx = 0;
    for (const slug of manifestBySlug.keys()) {
      order.set(slug, idx++);
    }
    songs.sort((a, b) => (order.get(a.slug) ?? 9999) - (order.get(b.slug) ?? 9999));
  }

  if (songs.length === 0) {
    const firstErr = failed[0]?.error || 'No valid song bundles found in ZIP.';
    throw new Error(firstErr);
  }

  return { songs, failed };
}
