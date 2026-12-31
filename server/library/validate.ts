/**
 * Server-side check that an uploaded file really is a Stemline song bundle, so the
 * library cannot be used to host arbitrary files. The game client always repacks
 * songs as an uncompressed ZIP with a flat list of known file names.
 */

export type ReadRange = (start: number, end: number) => Promise<Buffer>;

export interface BundleInfo {
  duration: number;
  bpm: number;
  stemCount: number;
  /** Byte ranges of the audio files, in name order, for duplicate hashing. */
  audioRanges: Array<{ start: number; end: number }>;
}

const AUDIO_NAME = /^(drums|bass|guitar|piano|other|vocals)\.(mp3|ogg|m4a|flac|wav)$/;
const MAX_ANALYSIS_BYTES = 8 * 1024 * 1024;

export class BundleError extends Error {}

function looksLikeAudio(head: Buffer, ext: string): boolean {
  const ascii = (from: number, to: number) => head.toString('latin1', from, to);
  if (ext === 'mp3') return ascii(0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  if (ext === 'ogg') return ascii(0, 4) === 'OggS';
  if (ext === 'flac') return ascii(0, 4) === 'fLaC';
  if (ext === 'wav') return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE';
  return ascii(4, 8) === 'ftyp';
}

export async function validateBundle(size: number, read: ReadRange): Promise<BundleInfo> {
  if (size < 100) throw new BundleError('File is too small to be a song bundle.');

  // The client writes no ZIP comment, so the end record is the last 22 bytes.
  const eocd = await read(size - 22, size);
  if (eocd.readUInt32LE(0) !== 0x06054b50) throw new BundleError('Not a valid ZIP bundle.');
  const count = eocd.readUInt16LE(10);
  const cdSize = eocd.readUInt32LE(12);
  const cdOffset = eocd.readUInt32LE(16);
  if (count < 2 || count > 7 || cdSize > 4096 || cdOffset + cdSize !== size - 22) {
    throw new BundleError('Bundle has an unexpected layout.');
  }

  const cd = await read(cdOffset, cdOffset + cdSize);
  const entries: Array<{ name: string; start: number; end: number }> = [];
  let cursor = 0;
  let expectedOffset = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > cd.length || cd.readUInt32LE(cursor) !== 0x02014b50) {
      throw new BundleError('Corrupt ZIP directory.');
    }
    const method = cd.readUInt16LE(cursor + 10);
    const compressed = cd.readUInt32LE(cursor + 20);
    const nameLength = cd.readUInt16LE(cursor + 28);
    const extra = cd.readUInt16LE(cursor + 30) + cd.readUInt16LE(cursor + 32);
    const offset = cd.readUInt32LE(cursor + 42);
    const name = cd.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (method !== 0 || extra !== 0 || offset !== expectedOffset) {
      throw new BundleError('Bundle has an unexpected layout.');
    }
    if (name !== 'analysis.json' && !AUDIO_NAME.test(name)) {
      throw new BundleError(`Unexpected file in bundle: ${name.slice(0, 60)}`);
    }
    const start = offset + 30 + nameLength;
    const end = start + compressed;
    if (end > cdOffset) throw new BundleError('Corrupt ZIP entry.');
    entries.push({ name, start, end });
    expectedOffset = end;
    cursor += 46 + nameLength;
  }
  // No unexplained bytes may hide between entries and the directory.
  if (expectedOffset !== cdOffset) throw new BundleError('Bundle has an unexpected layout.');
  if (new Set(entries.map((e) => e.name)).size !== entries.length) {
    throw new BundleError('Bundle lists a file twice.');
  }

  const analysisEntry = entries.find((e) => e.name === 'analysis.json');
  if (!analysisEntry) throw new BundleError('Bundle is missing analysis.json.');
  if (analysisEntry.end - analysisEntry.start > MAX_ANALYSIS_BYTES) {
    throw new BundleError('analysis.json is too large.');
  }

  let analysis: { duration?: unknown; bpm?: unknown; events?: unknown };
  try {
    analysis = JSON.parse((await read(analysisEntry.start, analysisEntry.end)).toString('utf8'));
  } catch {
    throw new BundleError('analysis.json is not valid JSON.');
  }
  const duration = Number(analysis?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 20 * 60 || typeof analysis.events !== 'object') {
    throw new BundleError('analysis.json is not a Stemline analysis (or the song is over 20 minutes).');
  }

  const audio = entries
    .filter((e) => e.name !== 'analysis.json')
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of audio) {
    const head = await read(entry.start, Math.min(entry.end, entry.start + 12));
    if (head.length < 12 || !looksLikeAudio(head, entry.name.split('.')[1])) {
      throw new BundleError(`${entry.name} is not a real audio file.`);
    }
  }
  // Vocals and the accompaniment are backing audio, not parts anyone plays.
  const stemCount = audio.filter((e) => !/^(vocals|other)\./.test(e.name)).length;
  if (stemCount === 0) throw new BundleError('Bundle has no playable stems.');

  return {
    duration,
    bpm: Number.isFinite(Number(analysis.bpm)) ? Number(analysis.bpm) : 120,
    stemCount,
    audioRanges: audio.map(({ start, end }) => ({ start, end })),
  };
}
