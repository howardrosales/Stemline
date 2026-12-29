/** Turns a finished run into the numbers, stories and goals shown on the results screen. */
import { STEM_LABELS, StemId } from '../types';
import { JudgedTarget, RouteSegment, RunMark, RunScorer, StemTally } from './scorer';

export const MASTERY_COVERAGE = 0.5;
export const MASTERY_ACCURACY = 0.9;
/** A stem needs this share of its notes played before its accuracy can be a record. */
export const RECORD_COVERAGE = 0.25;

const TIMING_WEIGHT = { pocket: 1, tight: 0.85, early: 0.6, late: 0.6 };

export interface StemReport {
  stem: StemId;
  tally: StemTally;
  /** 0..1, or null when the stem was never judged. */
  accuracy: number | null;
  coverage: number;
  avgOffsetMs: number | null;
  /** Nine-bin histogram from early (left) to late (right). */
  timingBins: number[];
  signature: { label: string; value: string };
  mastered: boolean;
}

export interface RunReport {
  score: number;
  accuracy: number;
  bestStreak: number;
  maxLayers: number;
  fullBands: number;
  switches: number;
  totalHits: number;
  totalMissed: number;
  overstrums: number;
  pocket: number;
  tight: number;
  early: number;
  late: number;
  avgOffsetMs: number | null;
  jitterMs: number | null;
  stems: StemReport[];
  route: RouteSegment[];
  marks: RunMark[];
  targets: JudgedTarget[];
  pace: number[];
  identity: { title: string; line: string };
  feats: Array<{ name: string; detail: string }>;
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function jitter(values: number[]): number | null {
  const m = mean(values);
  if (m === null || values.length < 4) return null;
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length);
}

export function accuracyOf(t: {
  pocket: number;
  tight: number;
  early: number;
  late: number;
  misses: number;
  drops: number;
}): number | null {
  // A dropped sustain is not a miss: the note was hit (Guitar Hero).
  const judged = t.pocket + t.tight + t.early + t.late + t.misses;
  if (judged === 0) return null;
  const earned =
    t.pocket * TIMING_WEIGHT.pocket +
    t.tight * TIMING_WEIGHT.tight +
    t.early * TIMING_WEIGHT.early +
    t.late * TIMING_WEIGHT.late;
  return earned / judged;
}

function timingBins(offsets: number[]): number[] {
  const bins = new Array<number>(9).fill(0);
  for (const o of offsets) {
    const i = Math.max(0, Math.min(8, Math.floor(((o + 0.101) / 0.202) * 9)));
    bins[i] += 1;
  }
  return bins;
}

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '–');
const ratio = (a: number, b: number) => (b > 0 ? `${a}/${b}` : '–');

/** Each instrument is measured by the thing that instrument is known for. */
function signatureFor(stem: StemId, t: StemTally): { label: string; value: string } {
  switch (stem) {
    case 'drums': {
      const j = jitter(t.offsets);
      return { label: 'Steadiness', value: j === null ? '–' : `±${Math.round(j * 1000)} ms` };
    }
    case 'bass':
      return { label: 'On the one', value: ratio(t.downbeatsHit, t.downbeatsFaced) };
    case 'guitar':
      return { label: 'Chord notes', value: ratio(t.chordsHit, t.chordsFaced) };
    case 'piano':
      return { label: 'Touch (in pocket)', value: pct(t.pocket, t.hits) };
    default:
      return { label: 'Sustains carried', value: ratio(t.sustainsHeld, t.sustains) };
  }
}

function identityFor(
  scorer: RunScorer,
  stems: StemReport[],
  hits: number,
  avgMs: number | null,
  jitterMs: number | null
): RunReport['identity'] {
  if (hits < 8) return { title: 'Warming up', line: 'Play a few more notes to show your style.' };
  if (scorer.fullBands > 0) {
    return { title: 'Bandleader', line: 'You had every part locked at once.' };
  }
  const air = stems.reduce((a, s) => a + s.tally.airtimeSec, 0);
  const top = [...stems].sort((a, b) => b.tally.airtimeSec - a.tally.airtimeSec)[0];
  if (scorer.switches >= 6 && scorer.maxLayers >= 2) {
    return { title: 'Juggler', line: `${scorer.switches} switches, up to ${scorer.maxLayers} parts in the air.` };
  }
  if (jitterMs !== null && jitterMs < 24) {
    return { title: 'Human metronome', line: `Your timing only wandered ±${Math.round(jitterMs)} ms.` };
  }
  if (avgMs !== null && avgMs < -22) {
    return { title: 'Front-runner', line: 'You push ahead of the beat.' };
  }
  if (avgMs !== null && avgMs > 22) {
    return { title: 'Laid back', line: 'You sit behind the beat.' };
  }
  if (top && air > 0 && top.tally.airtimeSec / air > 0.8) {
    return { title: `${STEM_LABELS[top.stem]} loyalist`, line: 'You stayed with one part and made it yours.' };
  }
  return { title: 'Session player', line: 'Solid work across the band.' };
}

export function buildReport(scorer: RunScorer): RunReport {
  const stems: StemReport[] = scorer.available.map((stem) => {
    const t = scorer.stems[stem];
    const accuracy = accuracyOf(t);
    const coverage = t.chartNotes > 0 ? Math.min(1, t.notesHit / t.chartNotes) : 0;
    const avg = mean(t.offsets);
    return {
      stem,
      tally: t,
      accuracy,
      coverage,
      avgOffsetMs: avg === null ? null : avg * 1000,
      timingBins: timingBins(t.offsets),
      signature: signatureFor(stem, t),
      mastered:
        coverage >= MASTERY_COVERAGE && accuracy !== null && accuracy >= MASTERY_ACCURACY,
    };
  });

  const sum = (pick: (t: StemTally) => number) => stems.reduce((a, s) => a + pick(s.tally), 0);
  const totals = {
    pocket: sum((t) => t.pocket),
    tight: sum((t) => t.tight),
    early: sum((t) => t.early),
    late: sum((t) => t.late),
    misses: sum((t) => t.misses),
    drops: sum((t) => t.drops),
  };
  const offsets = stems.flatMap((s) => s.tally.offsets);
  const avg = mean(offsets);
  const jit = jitter(offsets);
  const avgOffsetMs = avg === null ? null : avg * 1000;
  const jitterMs = jit === null ? null : jit * 1000;
  const hits = sum((t) => t.hits);
  const totalMissed = totals.misses;
  const overstrums = sum((t) => t.overstrums);
  const sustains = sum((t) => t.sustains);

  const feats: RunReport['feats'] = [];
  if (hits >= 30 && totalMissed === 0 && totals.drops === 0 && overstrums === 0) {
    feats.push({ name: 'Clean take', detail: 'No misses, drops or bad strums' });
  }
  if (scorer.fullBands > 0) feats.push({ name: 'Full Band', detail: 'Every stem locked at once' });
  if (scorer.available.length > 1 && stems.every((s) => s.tally.locks > 0)) {
    feats.push({ name: 'Multi-instrumentalist', detail: 'Locked every stem in one run' });
  }
  if (hits >= 30 && totals.pocket / hits >= 0.7) {
    feats.push({ name: 'Deep pocket', detail: '70% or more in the pocket' });
  }
  if (sustains >= 5 && totals.drops === 0 && sum((t) => t.sustainsHeld) >= sustains) {
    feats.push({ name: 'Iron grip', detail: 'Every sustain carried to the end' });
  }
  if (scorer.bestStreak >= 100) feats.push({ name: 'Long ride', detail: '100+ note streak' });

  return {
    score: scorer.score,
    accuracy: accuracyOf(totals) ?? 0,
    bestStreak: scorer.bestStreak,
    maxLayers: scorer.maxLayers,
    fullBands: scorer.fullBands,
    switches: scorer.switches,
    totalHits: hits,
    totalMissed,
    overstrums,
    pocket: totals.pocket,
    tight: totals.tight,
    early: totals.early,
    late: totals.late,
    avgOffsetMs,
    jitterMs,
    stems,
    route: [...scorer.route],
    marks: [...scorer.marks],
    targets: [...scorer.targets],
    pace: [...scorer.pace],
    identity: identityFor(scorer, stems, hits, avgOffsetMs, jitterMs),
    feats,
  };
}
