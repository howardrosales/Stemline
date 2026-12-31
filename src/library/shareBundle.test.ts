import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBundle } from '../../server/library/validate';
import { extractStemlineBatchZip } from '../audio/zipLoader';
import { CHARTER_VERSION } from '../game/charter/charterVersion';
import { buildShareZip, savedTrackEntry } from './shareBundle';
import { unpackChart } from './sharedChart';

const audio = new Uint8Array(64);
audio.set([0x49, 0x44, 0x33]); // "ID3": the start of an MP3

test('the bundle the browser packs is accepted by the server', async () => {
  const zip = await buildShareZip(
    {
      slug: 'demo',
      title: 'Demo',
      analysis: { version: 2, duration: 12, bpm: 100, events: {} } as never,
      stemAudio: { drums: new Blob([audio]) },
      backingTracks: { vocals: new Blob([audio]) },
    },
    'Renamed'
  );
  const bytes = Buffer.from(await zip.arrayBuffer());
  const info = await validateBundle(bytes.length, async (a, b) => bytes.subarray(a, b));
  assert.equal(info.stemCount, 1);
  assert.equal(info.duration, 12);

  const [song] = (await extractStemlineBatchZip(new File([zip], 'demo.zip'))).songs;
  assert.equal(song.title, 'Renamed');
});

test('the server rejects a file that is not a song bundle', async () => {
  const junk = Buffer.alloc(500, 7);
  await assert.rejects(validateBundle(junk.length, async (a, b) => junk.subarray(a, b)), /ZIP/);
});

const note = { id: 'd1', stem: 'drums' as const, spotTime: 1, lane: 2, type: 'tap' as const, length: 0 };
const saved = {
  song: {
    id: 'imported-1',
    title: '  My   Saved Song ',
    bpm: 100,
    duration: 12,
    nativeLaneCount: 4 as const,
    charterVersion: CHARTER_VERSION,
    beats: [0, 0.6],
    downbeats: [0],
    sections: [],
    stems: { drums: [note], bass: [], guitar: [], piano: [] },
  },
  audioBuffers: { drums: new Blob([audio]) },
};

test('a saved track is shared under its own name with its chart', async () => {
  const entry = savedTrackEntry(saved);
  assert.equal(entry.title, 'My Saved Song');
  const zip = await buildShareZip(entry, entry.title);
  const bytes = Buffer.from(await zip.arrayBuffer());
  await validateBundle(bytes.length, async (a, b) => bytes.subarray(a, b));

  const [received] = (await extractStemlineBatchZip(new File([zip], 'song.zip'))).songs;
  assert.deepEqual(unpackChart(received.analysis.chart)?.stems.drums, [note]);
  assert.equal(received.analysis.events.drums?.[0].onset, 1);
});

test('the original analysis is shared when the track still has it', () => {
  const analysis = { duration: 12, bpm: 100, beats: [], downbeats: [], events: { drums: [{ onset: 1.02, class: 36 }] } };
  assert.deepEqual(savedTrackEntry({ ...saved, analysis }).analysis.events, analysis.events);
});

test('a chart with bad data is ignored', () => {
  const chart = savedTrackEntry(saved).analysis.chart as { stems: typeof saved.song.stems };
  assert.equal(unpackChart({ ...chart, stems: { ...chart.stems, drums: [{ ...note, lane: 9 }] } }), undefined);
  assert.equal(unpackChart({ ...chart, stems: { ...chart.stems, drums: [null] } }), undefined);
  assert.equal(unpackChart('nonsense'), undefined);
});
