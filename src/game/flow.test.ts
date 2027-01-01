import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFlow, flowAt, NO_FLOW } from './flow';
import { DEMO_SONGS } from './demoSongs';
import type { HighwaySong } from './types';

const song: HighwaySong = {
  id: 'flow-test',
  title: 'Flow Test',
  bpm: 120,
  duration: 96,
  beats: Array.from({ length: 192 }, (_, i) => i * 0.5),
  downbeats: Array.from({ length: 48 }, (_, i) => i * 2),
  sections: [
    { start: 0, end: 16, label: 'intro' },
    { start: 16, end: 32, label: 'verse' },
    { start: 32, end: 48, label: 'chorus' },
    { start: 48, end: 64, label: 'verse' },
    { start: 64, end: 80, label: 'chorus' },
    { start: 80, end: 96, label: 'outro' },
  ],
  stems: {
    drums: Array.from({ length: 96 }, (_, i) => ({
      id: `d${i}`,
      stem: 'drums',
      spotTime: i,
      lane: i % 4,
      type: 'tap',
      length: 0,
    })),
    bass: [],
    guitar: [],
    piano: [],
  },
};

test('a chorus is faster, the last one most; verse is exactly the player speed', () => {
  const flow = buildFlow(song);
  const at = (t: number) => flowAt(flow, t);
  assert.equal(at(8), 0.95);
  assert.equal(at(24), 1);
  assert.equal(at(40), 1.1);
  assert.equal(at(72), 1.12);
  assert.ok(at(90) < 1);
  assert.deepEqual(flow.cues.map((c) => c.label), ['Chorus', 'Final chorus']);
});

test('the change is eased in before the downbeat, never jumps and stays gentle', () => {
  const flow = buildFlow(song);
  assert.equal(flowAt(flow, 32), flowAt(flow, 40), 'full speed by the chorus downbeat');
  assert.ok(flowAt(flow, 31) > 1 && flowAt(flow, 31) < flowAt(flow, 32));
  let prev = flowAt(flow, 0);
  for (let t = 0; t <= song.duration; t += 1 / 60) {
    const now = flowAt(flow, t);
    assert.ok(Math.abs(now - prev) < 0.004, `jump at ${t}`);
    assert.ok(now > 0.88 && now < 1.2);
    prev = now;
  }
});

test('without sections it follows how busy the chart is, or stays still', () => {
  assert.equal(buildFlow({ ...song, sections: [] }).values.every((v) => v === 1), true);
  const half = song.duration / 2;
  const stems = { ...song.stems };
  for (const stem of Object.keys(stems) as Array<keyof typeof stems>) {
    stems[stem] = stems[stem].filter((n, i) => n.spotTime > half || i % 4 === 0);
  }
  const dense = buildFlow({ ...song, sections: [], stems });
  assert.ok(flowAt(dense, song.duration - 10) > flowAt(dense, 10));
  assert.equal(flowAt(NO_FLOW, 12), 1);
  for (const d of DEMO_SONGS) assert.ok(buildFlow(d.song).times.every((t, i, a) => i === 0 || t >= a[i - 1]));
});
