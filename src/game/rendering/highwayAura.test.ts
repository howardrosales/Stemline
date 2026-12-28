import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SongRecord } from '../../audio/runRecords';
import { DEMO_SONGS } from '../demoSongs';
import { EngineFeedbackEvent } from '../types';
import { EdgeRipple, geneStrength } from './edgeAura';
import { BASE_GENES, GENE_KINDS, buildHighwayDna, buildSongDna } from './highwayDna';
import { IDLE_VITALS, RunState, VitalsTracker } from './vitals';

const song = DEMO_SONGS[0].song;

function record(feats: string[]): SongRecord {
  return {
    chart: '',
    plays: 1,
    bestScore: 1,
    bestAccuracy: 0.9,
    bestStreak: 10,
    bestLayers: 0,
    pace: [],
    mastered: [],
    stemAccuracy: {},
    recent: [],
    feats,
  };
}

const run = (streak: number): RunState => ({
  streak,
  available: ['drums', 'bass'],
  isLocked: (stem) => stem === 'bass' && streak > 5,
});

const hit = (songTime: number, timingDelta = 0): EngineFeedbackEvent => ({
  type: 'hit',
  stem: 'guitar',
  lanes: [0],
  songTime,
  chord: false,
  timingDelta,
});

test('the same song and history always grow the same highway', () => {
  assert.deepEqual(buildSongDna(song, record(['Clean take'])), buildSongDna(song, record(['Clean take'])));
});

test('different songs grow different highways', () => {
  const looks = new Set<string>();
  for (let i = 0; i < 24; i++) {
    const dna = buildHighwayDna({ ...song, id: `song-${i}` }, 'guitar', null);
    looks.add(dna.rail + dna.genes.map((g) => g.kind).join());
  }
  assert.ok(looks.size > 18, `only ${looks.size} distinct looks`);
});

test('a new song is plain until the run earns something', () => {
  const dna = buildHighwayDna(song, 'guitar', null);
  assert.equal(dna.genes.length, BASE_GENES);
  for (const gene of dna.genes) assert.equal(geneStrength(gene, IDLE_VITALS), 0);
});

test('feats wake more genes, and they stay visible between runs', () => {
  const dna = buildHighwayDna(song, 'guitar', record(['Clean take', 'Deep pocket']));
  assert.equal(dna.genes.length, BASE_GENES + 2);
  assert.ok(geneStrength(dna.genes[0], IDLE_VITALS) > 0);
  const many = record(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  assert.ok(buildHighwayDna(song, 'guitar', many).genes.length <= GENE_KINDS.length);
});

test('which feats were earned matters, not only how many', () => {
  const a = buildHighwayDna(song, 'guitar', record(['Clean take']));
  const b = buildHighwayDna(song, 'guitar', record(['Iron grip']));
  assert.notDeepEqual(a.genes, b.genes);
});

test('intensity is one bounded value per second', () => {
  const { intensity } = buildSongDna(song, null);
  assert.equal(intensity.length, Math.ceil(song.duration));
  assert.ok(intensity.every((v) => v >= 0 && v <= 1));
});

test('vitals follow the run, heal after misses, and are stable when nothing changes', () => {
  const tracker = new VitalsTracker();
  for (let i = 0; i < 30; i++) tracker.apply([hit(i * 0.2, 0.05)]);
  const good = tracker.read(run(30), 6);
  assert.ok(good.flow > 0.5 && good.finesse > 0.5 && good.lean > 0.3);
  assert.equal(good.locked, 0b10);
  assert.equal(tracker.read(run(30), 6), good);

  tracker.apply([{ ...hit(6), type: 'miss' }]);
  const hurt = tracker.read(run(0), 6);
  assert.ok(hurt.scar > 0.3);
  assert.ok(tracker.read(run(0), 30).scar < 0.05);

  tracker.reset();
  assert.deepEqual(tracker.read(run(0), 0), IDLE_VITALS);
});

test('a pluck travels up the edge and then dies away', () => {
  const ripple = new EdgeRipple();
  ripple.pluck(36, 1.5);
  for (let i = 0; i < 20; i++) ripple.step(1 / 60);
  assert.ok(Math.abs(ripple.u[24]) > 0.01, 'wave should have moved toward the horizon');
  for (let i = 0; i < 600; i++) ripple.step(1 / 60);
  assert.equal(ripple.energy, 0);
});
