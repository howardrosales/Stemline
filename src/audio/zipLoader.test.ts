import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractStemlineBatchZip,
  extractStemlineBundleZip,
  parseZipDirectory,
  validateAnalysisJson,
} from './zipLoader';
import { importStemlineBatch } from './bundleImport';

/**
 * Builds a minimal valid ZIP_STORED buffer for unit testing without external tools.
 */
function buildStoredZip(files: Array<{ name: string; data: Uint8Array }>): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = encoder.encode(f.name);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // ZIP_STORED
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, f.data);

    const cdHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true); // ZIP_STORED
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdHeader.set(nameBytes, 46);
    cdParts.push(cdHeader);

    offset += localHeader.length + f.data.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out.buffer;
}

test('parseZipDirectory and extractStemlineBundleZip read stored analysis.json and stem wavs', async () => {
  const analysisPayload = JSON.stringify({
    version: 2,
    duration: 4.5,
    bpm: 120,
    beats: [0, 0.5, 1.0],
    downbeats: [0],
    events: { drums: [{ onset: 0.5, class: 36, velocity: 100 }] },
  });
  const fakeWav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
  const zip = buildStoredZip([
    { name: 'analysis.json', data: new TextEncoder().encode(analysisPayload) },
    { name: 'drums.wav', data: fakeWav },
  ]);

  const entries = parseZipDirectory(zip);
  assert.equal(entries.length, 2);

  const extracted = await extractStemlineBundleZip(zip);
  assert.equal(extracted.analysis.duration, 4.5);
  assert.equal(extracted.analysis.bpm, 120);
  assert.equal(extracted.analysis.events.drums?.length, 1);
  assert.ok(extracted.stemWavBuffers.drums);
  assert.deepEqual(new Uint8Array(extracted.stemWavBuffers.drums!), fakeWav);
});

test('extractStemlineBundleZip extracts mp3 playable stems and vocals background track', async () => {
  const analysisPayload = JSON.stringify({
    version: 2,
    duration: 10.0,
    bpm: 140,
    beats: [0, 0.5],
    downbeats: [0],
    events: { drums: [{ onset: 0.5, class: 36, velocity: 100 }] },
  });
  const fakeDrums = new Uint8Array([73, 68, 51, 3, 0, 1]);
  const fakeVocals = new Uint8Array([73, 68, 51, 3, 0, 9]);
  const zip = buildStoredZip([
    { name: 'analysis.json', data: new TextEncoder().encode(analysisPayload) },
    { name: 'drums.mp3', data: fakeDrums },
    { name: 'vocals.mp3', data: fakeVocals },
  ]);

  const extracted = await extractStemlineBundleZip(zip);
  assert.ok(extracted.stemWavBuffers.drums);
  assert.deepEqual(new Uint8Array(extracted.stemWavBuffers.drums!), fakeDrums);
  assert.ok(extracted.backingTracks?.vocals);
  assert.deepEqual(new Uint8Array(extracted.backingTracks!.vocals!), fakeVocals);
});

test('extractStemlineBundleZip rejects zip missing analysis.json', async () => {
  const zip = buildStoredZip([{ name: 'drums.wav', data: new Uint8Array([1, 2, 3]) }]);
  await assert.rejects(() => extractStemlineBundleZip(zip), /missing analysis\.json/i);
});

test('validateAnalysisJson preserves optional title', () => {
  const parsed = validateAnalysisJson({
    title: 'StateOfMind Full Preview',
    duration: 120,
    bpm: 143,
    beats: [],
    downbeats: [],
    events: {},
  });
  assert.equal(parsed.title, 'StateOfMind Full Preview');
});

test('extractStemlineBatchZip reads Blob-backed batch ZIP with manifest ordering, exact titles, and fault isolation', async () => {
  const enc = new TextEncoder();
  const s1Drums = new Uint8Array([1, 2, 3, 4]);
  const s2Vocals = new Uint8Array([9, 8, 7, 6]);
  const manifest = {
    version: 2,
    isBatch: true,
    songs: [
      { slug: 'song_b', title: 'Midnight Echoes (Live)', sourceFile: 'Midnight Echoes (Live).mp3' },
      { slug: 'song_a', title: 'StateOfMind_Full_Preview', sourceFile: 'StateOfMind_Full_Preview.mp3' },
    ],
    failed: [{ sourceFile: 'corrupt.mp3', error: 'decode failed' }],
  };
  const a1 = JSON.stringify({
    version: 2,
    title: 'StateOfMind_Full_Preview',
    duration: 100,
    bpm: 142,
    beats: [0, 0.5],
    downbeats: [0],
    events: { drums: [{ onset: 0.5, class: 36 }] },
  });
  const a2 = JSON.stringify({
    version: 2,
    title: 'Midnight Echoes (Live)',
    duration: 200,
    bpm: 118,
    beats: [0, 0.5],
    downbeats: [0],
    events: { bass: [{ onset: 0.5, offset: 1.0, pitch: 40 }] },
  });
  const zipBuf = buildStoredZip([
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) },
    { name: 'song_a/analysis.json', data: enc.encode(a1) },
    { name: 'song_a/drums.mp3', data: s1Drums },
    { name: 'song_b/analysis.json', data: enc.encode(a2) },
    { name: 'song_b/vocals.mp3', data: s2Vocals },
    { name: 'broken_song/analysis.json', data: enc.encode('{not json') },
  ]);

  // Pass as Blob to exercise zero-copy Blob.slice() path!
  const res = await extractStemlineBatchZip(new Blob([zipBuf]));
  assert.equal(res.songs.length, 2);
  // Preserves manifest order: song_b first, song_a second
  assert.equal(res.songs[0].title, 'Midnight Echoes (Live)');
  assert.equal(res.songs[1].title, 'StateOfMind_Full_Preview');
  // Zero-copy Blob slice retained for stored audio
  assert.ok(res.songs[1].stemAudio.drums instanceof Blob);
  assert.deepEqual(new Uint8Array(await (res.songs[1].stemAudio.drums as Blob).arrayBuffer()), s1Drums);
  assert.ok(res.songs[0].backingTracks?.vocals instanceof Blob);
  assert.deepEqual(new Uint8Array(await (res.songs[0].backingTracks!.vocals as Blob).arrayBuffer()), s2Vocals);
  // Captures both manifest failures and corrupt folder JSON without aborting valid songs
  assert.equal(res.failed.length, 2);
});

test('extractStemlineBatchZip supports nested zip bundles inside a batch archive', async () => {
  const enc = new TextEncoder();
  const inner = buildStoredZip([
    {
      name: 'analysis.json',
      data: enc.encode(JSON.stringify({ duration: 30, bpm: 128, beats: [0], downbeats: [0], events: {} })),
    },
    { name: 'drums.mp3', data: new Uint8Array([5, 6, 7]) },
  ]);
  const outer = buildStoredZip([{ name: 'My Cool Song.zip', data: new Uint8Array(inner) }]);

  const res = await extractStemlineBatchZip(outer);
  assert.equal(res.songs.length, 1);
  assert.equal(res.songs[0].title, 'My Cool Song');
  assert.ok(res.songs[0].stemAudio.drums);
});

test('importStemlineBatch skips duplicate track names matching existing uploads or earlier batch entries', async () => {
  const enc = new TextEncoder();
  const makeAnalysis = (title: string) =>
    enc.encode(
      JSON.stringify({
        duration: 12,
        bpm: 120,
        beats: [0, 0.5, 1.0, 1.5, 2.0],
        downbeats: [0, 2.0],
        events: { drums: [{ onset: 0, class: 36, velocity: 100 }] },
        title,
      })
    );

  const zipBuf = buildStoredZip([
    {
      name: 'manifest.json',
      data: enc.encode(
        JSON.stringify({
          isBatch: true,
          songs: [
            { slug: 'a_existing', title: 'Existing Track' },
            { slug: 'b_new_1', title: 'Fresh Song' },
            { slug: 'c_new_dup', title: '  fresh   song  ' },
          ],
        })
      ),
    },
    { name: 'a_existing/analysis.json', data: makeAnalysis('Existing Track') },
    { name: 'b_new_1/analysis.json', data: makeAnalysis('Fresh Song') },
    { name: 'c_new_dup/analysis.json', data: makeAnalysis('  fresh   song  ') },
  ]);

  const file = new File([zipBuf], 'stemline_batch.zip', { type: 'application/zip' });
  const res = await importStemlineBatch([file], 4, undefined, {
    existingTitles: ['existing track'],
  });
  assert.equal(res.bundles.length, 1);
  assert.equal(res.bundles[0].song.title, 'Fresh Song');
  assert.equal(res.duplicates.length, 2);

  // Uploading the exact same batch again should skip everything cleanly without throwing
  const second = await importStemlineBatch([file], 4, undefined, {
    existingTitles: ['Existing Track', 'Fresh Song'],
  });
  assert.equal(second.bundles.length, 0);
  assert.equal(second.duplicates.length, 3);
});

