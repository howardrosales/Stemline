import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBundle } from '../../server/library/validate';
import { buildShareZip, readShareableSongs } from './shareBundle';

const audio = new Uint8Array(64);
audio.set([0x49, 0x44, 0x33]); // "ID3": the start of an MP3

test('the bundle the browser packs is accepted by the server', async () => {
  const zip = await buildShareZip(
    {
      slug: 'demo',
      title: 'Demo',
      analysis: { version: 2, duration: 12, bpm: 100, events: {} } as never,
      stemAudio: { drums: new Blob([audio]) },
      backingAudio: new Blob([audio]),
    },
    'Renamed'
  );
  const bytes = Buffer.from(await zip.arrayBuffer());
  const info = await validateBundle(bytes.length, async (a, b) => bytes.subarray(a, b));
  assert.equal(info.stemCount, 1);
  assert.equal(info.duration, 12);

  const [song] = await readShareableSongs(new File([zip], 'demo.zip'));
  assert.equal(song.title, 'Renamed');
});

test('the server rejects a file that is not a song bundle', async () => {
  const junk = Buffer.alloc(500, 7);
  await assert.rejects(validateBundle(junk.length, async (a, b) => junk.subarray(a, b)), /ZIP/);
});
