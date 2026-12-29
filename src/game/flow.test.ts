import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFlow, flowAt, NO_FLOW } from './flow';
import { DEMO_SONGS } from './demoSongs';
import { seededChart } from './tierFixture';

const { song } = seededChart(2, 120, 4); // intro verse CHORUS verse CHORUS outro, 16 s each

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
  for (const tier of [undefined, 2, 3] as const) {
    const flow = buildFlow({ ...song, tier });
    assert.equal(flowAt(flow, 32), flowAt(flow, 40), 'full speed by the chorus downbeat');
    assert.ok(flowAt(flow, 31) > 1 && flowAt(flow, 31) < flowAt(flow, 32));
    let prev = flowAt(flow, 0);
    for (let t = 0; t <= song.duration; t += 1 / 60) {
      const now = flowAt(flow, t);
      assert.ok(Math.abs(now - prev) < 0.004, `jump at ${t}`);
      assert.ok(now > 0.88 && now < 1.2);
      prev = now;
    }
  }
  assert.ok(flowAt(buildFlow({ ...song, tier: 3 }), 40) > flowAt(buildFlow(song), 40));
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
