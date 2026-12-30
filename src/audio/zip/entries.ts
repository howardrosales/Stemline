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

  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Deflated ZIP entries are not supported in this runtime.');
    }
    const stream = new Blob([rawBuf]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer();
  }

  throw new Error(`Unsupported ZIP compression method (${entry.method}) for "${entry.name}".`);
}

export async function extractEntryAudioSource(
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
