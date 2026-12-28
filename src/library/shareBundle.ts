/**
 * Turns whatever the player picked (single bundle or Kaggle batch) into one clean
 * single-song ZIP: analysis.json plus the stem audio, stored uncompressed. MIDI and
 * other extras the game never reads are left out to save library space.
 */
import { AudioSourceData, extractStemlineBatchZip, ZipBatchSongEntry } from '../audio/zipLoader';

export function readShareableSongs(file: File): Promise<ZipBatchSongEntry[]> {
  return extractStemlineBatchZip(file, { fallbackTitle: file.name }).then(({ songs, failed }) => {
    if (songs.length === 0) {
      throw new Error(failed[0]?.error ?? 'No song found. Pick a single or batch Stemline .zip.');
    }
    return songs;
  });
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Sliced uploads lose their MIME type, so the extension comes from the file itself. */
function audioExtension(head: Uint8Array): string {
  const tag = String.fromCharCode(...head.slice(0, 4));
  if (tag === 'OggS') return 'ogg';
  if (tag === 'fLaC') return 'flac';
  if (tag === 'RIFF') return 'wav';
  if (String.fromCharCode(...head.slice(4, 8)) === 'ftyp') return 'm4a';
  return 'mp3';
}

async function toBytes(source: AudioSourceData): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(source instanceof ArrayBuffer ? source : await source.arrayBuffer());
}

export async function buildShareZip(entry: ZipBatchSongEntry, title: string): Promise<Blob> {
  const encoder = new TextEncoder();
  const files: Array<{ name: string; data: Uint8Array<ArrayBuffer> }> = [
    { name: 'analysis.json', data: encoder.encode(JSON.stringify({ ...entry.analysis, title })) },
  ];
  const audio: Array<[string, AudioSourceData | undefined]> = [
    ...Object.entries(entry.stemAudio),
    ['vocals', entry.backingAudio],
  ];
  for (const [name, source] of audio) {
    if (!source) continue;
    const data = await toBytes(source);
    files.push({ name: `${name}.${audioExtension(data)}`, data });
  }

  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { name, data } of files) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(local.buffer, nameBytes, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    directory.push(central.buffer, nameBytes);

    offset += 30 + nameBytes.length + data.length;
    directorySize += 46 + nameBytes.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
}
