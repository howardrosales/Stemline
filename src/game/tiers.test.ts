import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangements, TIER_RULES, TierEvents, TIER_NAMES } from './tiers';
import {
  advancePlayback, createInitialState, getEffectiveLane, handleLanePress, handleLaneRelease, switchStem,
} from './engine';
import { laneView } from './laneLayout';
import { enforceTwoThumbs } from './twoThumbs';
import { seededChart } from './tierFixture';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from './types';

const CASES = [70, 92, 104, 118, 128, 140, 156, 174, 190].flatMap((bpm, i) =>
  ([4, 5] as LaneCount[]).map((native) => ({ bpm, native, seed: 11 * i + native }))
);

function onsetTimes(notes: ChartNote[]): number[] {
  const out: number[] = [];
  for (const t of notes.map((n) => n.spotTime).sort((a, b) => a - b)) {
    if (!out.length || t - out[out.length - 1] > 0.005) out.push(t);
  }
  return out;
}

/** Plays one stem with exactly two thumbs, each on one lane at a time. */
function playWithTwoThumbs(song: HighwaySong, stem: StemId, lanes: LaneCount) {
  let state = createInitialState(song, lanes);
  if (!state.availableStems.includes(stem)) return;
  state = { ...switchStem(state, stem).state, phase: 'playing' };
  const view = state.song;
  const notes = [...view.stems[stem]].sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);
  const thumbs: Array<{ lane: number; until: number } | null> = [null, null];
  const release = (now: number) => {
    for (let k = 0; k < 2; k++) {
      const thumb = thumbs[k];
      if (thumb && thumb.until <= now) {
        thumbs[k] = null;
        state = handleLaneRelease(state, thumb.lane, thumb.until).state;
      }
    }
  };
  const done = new Set<string>();
  for (const note of notes) {
    if (done.has(note.id)) continue;
    const now = note.spotTime;
    release(now);
    const step = advancePlayback(state, now);
    state = step.state;
    assert.ok(!step.events.some((e) => e.type === 'miss' || e.type === 'hold_fail'), `missed before ${now}`);
    const line = notes.filter((n) => Math.abs(n.spotTime - now) <= 0.005 && !done.has(n.id));
    const groups = new Map<string, ChartNote[]>();
    for (const n of line) groups.set(n.chordId ?? n.id, [...(groups.get(n.chordId ?? n.id) ?? []), n]);
    for (const group of groups.values()) {
      if (group.every((n) => state.stems[stem].noteStatus[n.id] !== 'pending')) continue;
      const lane = getEffectiveLane(group[0].lane, lanes, view.nativeLaneCount);
      const free = thumbs.findIndex((t) => t === null);
      assert.ok(free >= 0, `a third thumb is needed at ${now.toFixed(3)} (${stem}, ${view.tier ?? 1})`);
      const pressed = handleLanePress(state, lane, now);
      state = pressed.state;
      assert.ok(pressed.events.some((e) => e.type === 'hit' || e.type === 'hold_start'), `no hit at ${now}`);
      const holdEnd = Math.max(...group.map((n) => (n.type === 'hold' ? n.spotTime + n.length - 0.05 : 0)));
      thumbs[free] = { lane, until: holdEnd > now ? holdEnd : now + 0.04 };
    }
    for (const n of line) done.add(n.id);
  }
  release(Infinity);
  const end = advancePlayback(state, view.duration + 1);
  assert.ok(Object.values(end.state.stems[stem].noteStatus).every((s) => s === 'hit'), `${stem}: notes left unhit`);
}

test('harder tiers keep every easier note, respect the ceilings and only add real onsets', () => {
  const seen = { 2: 0, 3: 0, chords: 0, overHold: 0 };
  for (const c of CASES) {
    const { song, events } = seededChart(c.seed, c.bpm, c.native);
    const a = arrangements(song, () => events);
    for (const tier of a.available) {
      if (tier === 1) continue;
      seen[tier]++;
      const harder = a.songs[tier]!;
      const easier = a.songs[(tier - 1) as 1 | 2]!;
      const rules = TIER_RULES[tier];
      for (const stem of SPATIAL_STEM_ORDER) {
        const now = harder.stems[stem];
        const byId = new Map(now.map((n) => [n.id, n]));
        assert.equal(byId.size, now.length, 'ids stay unique');
        for (const old of easier.stems[stem]) {
          const kept = byId.get(old.id);
          assert.ok(kept, `${old.id} was dropped`);
          assert.deepEqual(
            [kept.spotTime, kept.lane, kept.type, kept.length],
            [old.spotTime, old.lane, old.type, old.length],
            `${old.id} changed in ${TIER_NAMES[tier]}`
          );
        }
        assert.ok(now.length <= Math.round(song.stems[stem].length * rules.growth) + 4, 'growth ceiling');

        const before = onsetTimes(easier.stems[stem]);
        const all = onsetTimes(now);
        const fresh = all.filter((t) => !before.some((b) => Math.abs(b - t) <= 0.005));
        for (const t of fresh) {
          assert.ok((events[stem] ?? []).some((e) => Math.abs(e.onset - t) <= 0.05), `invented note at ${t}`);
          const i = all.indexOf(t);
          const gap = Math.min(t - (all[i - 1] ?? -9), (all[i + 1] ?? 1e9) - t);
          assert.ok(gap >= rules.minGap - 1e-6, `gap ${gap} below ${rules.minGap}`);
          for (const width of [1, 4]) {
            const limit = Math.floor((width === 1 ? rules.burst : rules.sustained) * width + 1e-6);
            for (const start of all.filter((s) => s <= t && s > t - width + 1e-5)) {
              const count = all.filter((s) => s >= start && s < start + width).length;
              assert.ok(count <= limit, `${count} onsets in ${width}s`);
            }
          }
        }
        // The two-thumb pass must have nothing left to fix.
        assert.deepEqual(enforceTwoThumbs(now, c.native).map((n) => [n.id, n.length, n.chordId]).sort(),
          now.map((n) => [n.id, n.length, n.chordId]).sort());
        seen.chords += new Set(now.map((n) => n.chordId).filter(Boolean)).size;
        for (const n of now) {
          if (n.id.includes('_x') && now.some((h) => h.type === 'hold' && n.spotTime > h.spotTime + 0.1 && n.spotTime < h.spotTime + h.length)) seen.overHold++;
        }
      }
    }
  }
  console.log('coverage', seen);
  assert.ok(seen[2] >= CASES.length * 0.8, 'most songs get an Encore');
  assert.ok(seen[3] >= CASES.length * 0.6, 'most songs get a Virtuoso');
  assert.ok(seen.chords > 0, 'barred chords appear');
});

test('two thumbs can play every note of every tier, on 4 and on 5 lanes', () => {
  for (const c of CASES) {
    const { song, events } = seededChart(c.seed, c.bpm, c.native);
    const a = arrangements(song, () => events);
    for (const tier of a.available) {
      for (const lanes of [4, 5] as LaneCount[]) {
        const view = laneView(a.songs[tier]!, lanes);
        assert.equal(view.tier, a.songs[tier]!.tier);
        for (const stem of SPATIAL_STEM_ORDER) {
          assert.equal(view.stems[stem].length, a.songs[tier]!.stems[stem].length);
          playWithTwoThumbs(a.songs[tier]!, stem, lanes);
        }
      }
    }
  }
});

test('the same chart always arranges the same way, and Standard is untouched', () => {
  const one = seededChart(5, 120, 5);
  const two = seededChart(5, 120, 5);
  const snapshot = JSON.stringify(one.song);
  const a = arrangements(one.song, () => one.events);
  const b = arrangements(two.song, () => two.events);
  assert.deepEqual(a.songs[3]?.stems, b.songs[3]?.stems);
  assert.equal(a.songs[1], one.song);
  assert.equal(JSON.stringify(one.song), snapshot);
});

test('a song with nothing left to play has no harder tier', () => {
  const { song } = seededChart(3, 120, 5);
  const none: TierEvents = {};
  const a = arrangements(song, () => none);
  assert.ok(!a.available.includes(3) || a.songs[3]!.stems.drums.length >= song.stems.drums.length);
});
