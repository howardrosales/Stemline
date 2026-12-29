import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SONGS } from './demoSongs';
import { laneView, relaneNotes } from './laneLayout';
import { ChartNote, LaneCount, SPATIAL_STEM_ORDER } from './types';

const line = (lanes: number[], from = 0): ChartNote[] =>
  lanes.map((lane, i) => ({
    id: `n${from + i}`,
    stem: 'guitar',
    spotTime: from + i,
    lane,
    type: 'tap',
    length: 0,
  }));

const relane = (lanes: number[], from: LaneCount, to: LaneCount) =>
  relaneNotes(line(lanes), from, to, 'guitar', [0]).map((n) => n.lane);

test('a run keeps moving whenever four frets are enough', () => {
  assert.deepEqual(relane([1, 2, 3, 4, 3], 5, 4), [0, 1, 2, 3, 2]);
  assert.deepEqual(relane([0, 1, 2, 3], 5, 4), [0, 1, 2, 3]);
});

test('4 to 5 keeps the contour and uses the middle lane', () => {
  assert.deepEqual(relane([0, 1, 2, 1, 3], 4, 5), [0, 2, 3, 2, 4]);
});

test('chords keep one shape per chord in both directions', () => {
  for (const [wide, narrow] of [[[0, 2], [0, 1]], [[1, 3], [1, 2]], [[2, 4], [2, 3]]]) {
    const chord = (lanes: number[]) => lanes.map((lane, i) => ({ ...line([lane])[0], id: `c${i}` }));
    const lanesOf = (n: ChartNote[]) => n.map((x) => x.lane);
    assert.deepEqual(lanesOf(relaneNotes(chord(wide), 5, 4, 'guitar', [0])), narrow);
    assert.deepEqual(lanesOf(relaneNotes(chord(narrow), 4, 5, 'guitar', [0])), wide);
  }
});

test('a view keeps every note and time, stays in range, and switching back restores the chart', () => {
  for (const { song } of DEMO_SONGS) {
    const view = laneView(song, 4);
    assert.equal(laneView(song, 4), view);
    assert.equal(laneView(view, 5), song);
    for (const stem of SPATIAL_STEM_ORDER) {
      const key = (n: ChartNote) => `${n.id}@${n.spotTime}`;
      assert.deepEqual(view.stems[stem].map(key).sort(), song.stems[stem].map(key).sort());
      assert.ok(view.stems[stem].every((n) => n.lane >= 0 && n.lane < 4));
    }
  }
});
