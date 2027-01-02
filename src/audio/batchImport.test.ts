import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { createFakeIndexedDb } from '../storage/fakeIndexedDb';
import { loadStoredTracks, saveStoredTracks } from '../storage/tracks';
import { importStemlineBatch } from './bundleImport';
import { extractStemlineBatchZip } from './zipLoader';

type Files = Array<[string, Uint8Array]>;

/** A minimal ZIP, stored or deflated. */
function zip(files: Files, deflate = false): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, raw] of files) {
    const nameBytes = Buffer.from(name);
    const data = deflate ? deflateRawSync(raw) : Buffer.from(raw);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(head, nameBytes, data);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const STEM = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);

const songFiles = (title: string, dir = ''): Files => [
  [
    `${dir}analysis.json`,
    Buffer.from(
      JSON.stringify({
        title,
        duration: 8,
        bpm: 120,
        beats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
        downbeats: [0, 2],
        events: { drums: [1, 2, 3, 4, 5].map((onset) => ({ onset, class: 36, velocity: 100 })) },
      })
    ),
  ],
  [`${dir}drums.wav`, STEM],
];

const batch = (titles: string[]) =>
  new File([zip(titles.flatMap((t) => songFiles(t, `${t}/`))) as BlobPart], 'batch.zip');

test('each song is handed over before the next one is charted', async () => {
  const log: string[] = [];
  await importStemlineBatch(
    [batch(['One', 'Two', 'Three'])],
    (p) => p.phase === 'charting' && log.push(`chart ${p.currentTitle}`),
    {
      onSong: async (b) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push(`kept ${b.song.title}`);
      },
    }
  );
  assert.deepEqual(log, ['chart One', 'kept One', 'chart Two', 'kept Two', 'chart Three', 'kept Three']);
});

test('songs saved one at a time keep the batch order after a reload', async () => {
  const globals = globalThis as { indexedDB?: unknown };
  const previous = globals.indexedDB;
  globals.indexedDB = createFakeIndexedDb().indexedDB;
  try {
    let saved = 0;
    const position = Date.now() * 1000;
    await importStemlineBatch([batch(['One', 'Two', 'Three'])], undefined, {
      onSong: (b) => saveStoredTracks([b], position - saved++),
    });
    assert.deepEqual(
      (await loadStoredTracks()).map((b) => b.song.title),
      ['One', 'Two', 'Three']
    );
  } finally {
    globals.indexedDB = previous;
  }
});

test('single-song ZIPs picked together report progress across all of them', async () => {
  const seen: string[] = [];
  const files = ['One', 'Two'].map((t) => new File([zip(songFiles(t)) as BlobPart], `${t}.zip`));
  await importStemlineBatch(files, (p) => p.phase === 'charting' && seen.push(`${p.current}/${p.total}`));
  assert.deepEqual(seen, ['1/2', '2/2']);
});

const bytesOf = async (source: Blob | ArrayBuffer | undefined) => {
  assert.ok(source instanceof Blob, 'audio stays out of the JS heap');
  return new Uint8Array(await source.arrayBuffer());
};

test('compressed and nested bundle ZIPs still give the same audio, as Blobs', async () => {
  const compressed = await extractStemlineBatchZip(new Blob([zip(songFiles('Packed'), true) as BlobPart]));
  assert.deepEqual(await bytesOf(compressed.songs[0].stemAudio.drums), STEM);

  for (const deflate of [false, true]) {
    const outer = zip([['inner.zip', zip(songFiles('Nested'))]], deflate);
    const nested = await extractStemlineBatchZip(new Blob([outer as BlobPart]));
    assert.equal(nested.songs[0].title, 'Nested');
    assert.deepEqual(await bytesOf(nested.songs[0].stemAudio.drums), STEM);
  }
});
