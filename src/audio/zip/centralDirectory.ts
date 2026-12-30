/** Finds and parses a ZIP (or ZIP64) central directory. */
import {
  CD_HEADER_SIGNATURE,
  EOCD_SIGNATURE,
  ZIP64_EOCD_LOCATOR_SIGNATURE,
  ZIP64_EOCD_SIGNATURE,
  decodeUtf8,
  readUint16,
  readUint32,
  readUint64,
} from './binary';
import type { ZipEntry } from './types';

/** Smallest possible end record, and the furthest from the end it can start. */
const EOCD_SIZE = 22;
const MAX_EOCD_SEARCH = 65557;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_SIZE = 56;

type EntrySizes = Pick<ZipEntry, 'compressedSize' | 'uncompressedSize' | 'localHeaderOffset'>;

interface DirectoryLocation {
  totalEntries: number;
  cdSize: number;
  cdOffset: number;
}

function parseZip64ExtraField(
  bytes: Uint8Array,
  extraStart: number,
  extraLen: number,
  entry: EntrySizes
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
      // Only the saturated fields are present, always in this order.
      const order = ['uncompressedSize', 'compressedSize', 'localHeaderOffset'] as const;
      for (const key of order) {
        if (entry[key] === 0xffffffff && fieldPos + 8 <= pos + dataSize) {
          entry[key] = readUint64(view, fieldPos);
          fieldPos += 8;
        }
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
    const sizes: EntrySizes = {
      compressedSize: readUint32(view, cursor + 20),
      uncompressedSize: readUint32(view, cursor + 24),
      localHeaderOffset: readUint32(view, cursor + 42),
    };
    const fileNameLen = readUint16(view, cursor + 28);
    const extraLen = readUint16(view, cursor + 30);
    const commentLen = readUint16(view, cursor + 32);

    const nameStart = cursor + 46;
    const extraStart = nameStart + fileNameLen;
    if (extraStart + extraLen > cdBytes.length) {
      throw new Error('Corrupt ZIP entry header.');
    }
    const name = decodeUtf8(cdBytes.subarray(nameStart, extraStart));

    if (Object.values(sizes).includes(0xffffffff)) {
      parseZip64ExtraField(cdBytes, extraStart, extraLen, sizes);
    }

    entries.push({ name, method, ...sizes });
    cursor = extraStart + extraLen + commentLen;
  }

  return entries;
}

/** Scans backwards for the end-of-central-directory record. */
function findEocd(view: DataView, minOffset: number): number {
  for (let i = view.byteLength - EOCD_SIZE; i >= minOffset; i--) {
    if (readUint32(view, i) === EOCD_SIGNATURE) return i;
  }
  throw new Error('Not a valid ZIP file (end of central directory not found).');
}

/** The classic end record, plus where the ZIP64 one is when a field overflowed. */
function readEndRecord(view: DataView, eocdOffset: number) {
  const location: DirectoryLocation = {
    totalEntries: readUint16(view, eocdOffset + 10),
    cdSize: readUint32(view, eocdOffset + 12),
    cdOffset: readUint32(view, eocdOffset + 16),
  };
  const overflowed =
    location.totalEntries === 0xffff ||
    location.cdSize === 0xffffffff ||
    location.cdOffset === 0xffffffff;
  const hasLocator =
    overflowed &&
    eocdOffset >= ZIP64_LOCATOR_SIZE &&
    readUint32(view, eocdOffset - ZIP64_LOCATOR_SIZE) === ZIP64_EOCD_LOCATOR_SIGNATURE;
  return { location, zip64Offset: hasLocator ? readUint64(view, eocdOffset - 12) : null };
}

/** Reads a ZIP64 end record at `offset` of `view`, if that is what is there. */
function readZip64Record(view: DataView, offset: number): DirectoryLocation | null {
  if (readUint32(view, offset) !== ZIP64_EOCD_SIGNATURE) return null;
  return {
    totalEntries: readUint64(view, offset + 32),
    cdSize: readUint64(view, offset + 40),
    cdOffset: readUint64(view, offset + 48),
  };
}

function assertInBounds({ cdOffset, cdSize }: DirectoryLocation, totalSize: number): void {
  if (cdOffset + cdSize > totalSize) {
    throw new Error('Corrupt ZIP central directory bounds.');
  }
}

/**
 * Parses a standard (or ZIP64) ZIP archive's central directory from an in-memory ArrayBuffer.
 */
export function parseZipDirectory(arrayBuffer: ArrayBuffer): ZipEntry[] {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const eocdOffset = findEocd(view, Math.max(0, bytes.length - MAX_EOCD_SEARCH));

  let { location, zip64Offset } = readEndRecord(view, eocdOffset);
  if (zip64Offset !== null && zip64Offset + ZIP64_EOCD_SIZE <= bytes.length) {
    location = readZip64Record(view, zip64Offset) ?? location;
  }

  assertInBounds(location, bytes.length);
  const { cdOffset, cdSize, totalEntries } = location;
  return parseCentralDirectoryBuffer(bytes.subarray(cdOffset, cdOffset + cdSize), totalEntries);
}

/**
 * Parses a ZIP directory directly from a Blob/File by reading ONLY the tail EOCD
 * and central directory — avoiding loading huge multi-song batch ZIPs into RAM!
 */
export async function parseZipDirectoryFromBlob(blob: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(blob.size, MAX_EOCD_SEARCH + ZIP64_LOCATOR_SIZE);
  const tailView = new DataView(await blob.slice(blob.size - tailSize, blob.size).arrayBuffer());
  const eocdOffset = findEocd(tailView, 0);

  let { location, zip64Offset } = readEndRecord(tailView, eocdOffset);
  if (zip64Offset !== null && zip64Offset + ZIP64_EOCD_SIZE <= blob.size) {
    const record = blob.slice(zip64Offset, zip64Offset + ZIP64_EOCD_SIZE);
    location = readZip64Record(new DataView(await record.arrayBuffer()), 0) ?? location;
  }

  assertInBounds(location, blob.size);
  const { cdOffset, cdSize, totalEntries } = location;
  const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  return parseCentralDirectoryBuffer(new Uint8Array(cdBuf), totalEntries);
}
