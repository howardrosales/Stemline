/** Pulls one entry's bytes out of a ZIP, held in memory or left on disk as a Blob. */
import { LOCAL_HEADER_SIGNATURE, readUint16, readUint32 } from './binary';
import type { ZipEntry } from './types';
import type { AudioSourceData } from '../../model/bundle';

async function readRange(
  source: AudioSourceData,
  start: number,
  end: number
): Promise<ArrayBuffer> {
  return source instanceof ArrayBuffer
    ? source.slice(start, end)
    : source.slice(start, end).arrayBuffer();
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
  const view = new DataView(await readRange(source, offset, offset + 30));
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

export async function extractEntryBytes(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<ArrayBuffer> {
  const { dataStart, dataEnd } = await resolveDataRange(source, entry);
  const rawBuf = await readRange(source, dataStart, dataEnd);

  if (entry.method === 0) {
    return rawBuf;
  }

  if (entry.method === 8) return inflate(new Blob([rawBuf])).arrayBuffer();

  throw unsupported(entry);
}

function unsupported(entry: ZipEntry): Error {
  return new Error(`Unsupported ZIP compression method (${entry.method}) for "${entry.name}".`);
}

function inflate(compressed: Blob): Response {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Deflated ZIP entries are not supported in this runtime.');
  }
  return new Response(compressed.stream().pipeThrough(new DecompressionStream('deflate-raw')));
}

export async function extractEntryAudioSource(
  source: AudioSourceData,
  entry: ZipEntry
): Promise<AudioSourceData> {
  // For ArrayBuffer sources, return an independent ArrayBuffer.
  if (!(source instanceof Blob)) return extractEntryBytes(source, entry);

  const { dataStart, dataEnd } = await resolveDataRange(source, entry);
  const slice = source.slice(dataStart, dataEnd);
  // Zero-copy Blob slice: keeps huge multi-song batch ZIPs off the JS heap!
  if (entry.method === 0) return slice;
  // Re-zipped with compression: inflate as a stream into a Blob, which the
  // browser can keep out of the JS heap, instead of holding every song in memory.
  if (entry.method === 8) return inflate(slice).blob();
  throw unsupported(entry);
}
