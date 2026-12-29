/**
 * Run scoring. A read-only listener on engine feedback events: it never changes
 * what counts as a hit, and never touches the charts.
 *
 * score per target = judgement points x chord bonus x multiplier
 * multiplier       = streak step (1..4) + 1 per locked stem (+2 for Full Band)
 */
import {
  ActiveHold,
  EngineFeedbackEvent,
  HIT_WINDOW_EARLY,
  HighwaySong,
  SPATIAL_STEM_ORDER,
  StemId,
} from '../types';

export type Judgement = 'pocket' | 'tight' | 'early' | 'late';

/** Grades inside the unchanged +/-101 ms hit window. */
export const POCKET_SEC = 0.035;
export const TIGHT_SEC = 0.065;

export const JUDGEMENT_POINTS: Record<Judgement, number> = {
  pocket: 100,
  tight: 80,
  early: 50,
  late: 50,
};

export const STREAK_STEPS: readonly number[] = [10, 25, 50];
export const SUSTAIN_POINTS_PER_SEC = 60;
export const FULL_BAND_BONUS = 2;
export const PACE_STEP_SEC = 2;

/** Clean targets that fill a stem's meter. Sparse parts ask for fewer, so every stem can be locked. */
export function lockHitsNeeded(noteCount: number): number {
  return Math.min(8, Math.max(4, Math.round(noteCount / 12)));
}

/** How long a lock lasts: eight bars of 4/4, kept sensible for very fast or slow songs. */
export function lockSeconds(bpm: number): number {
  return Math.min(24, Math.max(12, (32 * 60) / Math.max(40, bpm || 120)));
}

export function judge(deltaSec: number): Judgement {
  const abs = Math.abs(deltaSec);
  if (abs <= POCKET_SEC) return 'pocket';
  if (abs <= TIGHT_SEC) return 'tight';
  return deltaSec < 0 ? 'early' : 'late';
}

export function streakStep(streak: number): number {
  let step = 1;
  for (const at of STREAK_STEPS) if (streak >= at) step += 1;
  return step;
}

export interface StemTally {
  /** Charted notes / notes hit on this stem (drives coverage and mastery). */
  chartNotes: number;
  notesHit: number;
  /** Targets hit / missed (a barred chord is one target). */
  hits: number;
  misses: number;
  drops: number;
  overstrums: number;
  pocket: number;
  tight: number;
  early: number;
  late: number;
  offsets: number[];
  streak: number;
  bestStreak: number;
  chordsHit: number;
  chordsFaced: number;
  downbeatsHit: number;
  downbeatsFaced: number;
  sustains: number;
  sustainsHeld: number;
  sustainSecHeld: number;
  airtimeSec: number;
  points: number;
  locks: number;
}

export interface RouteSegment {
  stem: StemId;
  start: number;
  end: number;
}

export interface RunMark {
  kind: 'miss' | 'lock' | 'fullband';
  stem: StemId;
  time: number;
}

/** A target the run judged: which note of which part, and whether it was hit. */
export interface JudgedTarget {
  stem: StemId;
  /** The note's charted time, not when it was judged. */
  time: number;
  hit: boolean;
}

/** Something worth celebrating on screen, produced by apply(). */
export interface ScoreCallout {
  kind: 'lock' | 'fullband' | 'break';
  stem: StemId;
}

function emptyTally(chartNotes: number): StemTally {
  return {
    chartNotes,
    notesHit: 0,
    hits: 0,
    misses: 0,
    drops: 0,
    overstrums: 0,
    pocket: 0,
    tight: 0,
    early: 0,
    late: 0,
    offsets: [],
    streak: 0,
    bestStreak: 0,
    chordsHit: 0,
    chordsFaced: 0,
    downbeatsHit: 0,
    downbeatsFaced: 0,
    sustains: 0,
    sustainsHeld: 0,
    sustainSecHeld: 0,
    airtimeSec: 0,
    points: 0,
    locks: 0,
  };
}

function perStem<T>(make: (stem: StemId) => T): Record<StemId, T> {
  return {
    drums: make('drums'),
    bass: make('bass'),
    guitar: make('guitar'),
    piano: make('piano'),
    other: make('other'),
  };
}

export class RunScorer {
  score = 0;
  streak = 0;
  bestStreak = 0;
  maxLayers = 0;
  fullBands = 0;
  switches = 0;

  readonly available: StemId[];
  readonly stems: Record<StemId, StemTally>;
  /** Clean targets banked toward the next lock. */
  readonly charge: Record<StemId, number>;
  /** Clean targets needed to lock each stem. */
  readonly need: Record<StemId, number>;
  /** Song time at which each lock expires (0 = not locked). */
  readonly lockedUntil: Record<StemId, number>;
  readonly lockSec: number;
  readonly route: RouteSegment[] = [];
  readonly marks: RunMark[] = [];
  /** Every note hit or missed, for finding weak spots. */
  readonly targets: JudgedTarget[] = [];
  /** Score sampled every PACE_STEP_SEC, for racing your best run. */
  readonly pace: number[] = [];

  private activeStem: StemId;
  private activeFrom = 0;
  /** Seconds of each running sustain already paid out. */
  private paidSec = new Map<string, number>();
  private fullBandOn = false;
  private downbeats: number[];
  /** Charted times where a stem asks for two or more notes at once. */
  private chordTimes: Record<StemId, Set<number>>;

  constructor(song: HighwaySong, activeStem: StemId) {
    this.activeStem = activeStem;
    this.available = SPATIAL_STEM_ORDER.filter((s) => song.stems[s].length > 0);
    this.stems = perStem((s) => emptyTally(song.stems[s].length));
    this.charge = perStem(() => 0);
    this.need = perStem((s) => lockHitsNeeded(song.stems[s].length));
    this.lockedUntil = perStem(() => 0);
    this.lockSec = lockSeconds(song.bpm);
    this.downbeats = [...song.downbeats].sort((a, b) => a - b);
    this.chordTimes = perStem((s) => {
      const seen = new Set<number>();
      const chords = new Set<number>();
      for (const note of song.stems[s]) {
        const key = Math.round(note.spotTime * 200);
        if (seen.has(key)) chords.add(key);
        seen.add(key);
      }
      return chords;
    });
  }

  isLocked(stem: StemId, time: number): boolean {
    return this.lockedUntil[stem] > time;
  }

  layers(time: number): number {
    let n = 0;
    for (const s of this.available) if (this.isLocked(s, time)) n += 1;
    return n;
  }

  isFullBand(time: number): boolean {
    return this.available.length >= 3 && this.layers(time) === this.available.length;
  }

  multiplier(time: number): number {
    return (
      streakStep(this.streak) + this.layers(time) + (this.isFullBand(time) ? FULL_BAND_BONUS : 0)
    );
  }

  /**
   * Call once per frame with the active stem's holds: sustain points tick up
   * while the note is held, at whatever the multiplier is right then.
   */
  sustain(stem: StemId, holds: readonly ActiveHold[], judgeTime: number): void {
    for (const hold of holds) {
      if (hold.lifted) continue;
      const held = Math.min(hold.lengthSec, judgeTime - (hold.endTime - hold.lengthSec));
      this.paySustain(stem, hold.noteId, held, Math.max(0, judgeTime));
    }
  }

  /** Call once per frame: expires locks and samples the pace curve. */
  advance(time: number): void {
    if (this.fullBandOn && !this.isFullBand(time)) this.fullBandOn = false;
    while (time >= (this.pace.length + 1) * PACE_STEP_SEC) this.pace.push(this.score);
  }

  apply(events: readonly EngineFeedbackEvent[]): ScoreCallout[] {
    const out: ScoreCallout[] = [];
    for (const ev of events) {
      const time = Math.max(0, ev.songTime);
      const tally = this.stems[ev.stem];
      switch (ev.type) {
        case 'hit':
        case 'hold_start':
          this.registerHit(ev, time, out);
          break;
        case 'hold_complete': {
          tally.sustainsHeld += ev.changedNotes?.length ?? 1;
          if (ev.sustains) {
            for (const s of ev.sustains) this.paySustain(ev.stem, s.noteId, s.heldSec, time);
          } else {
            const sec = ev.holdSec ?? 0;
            tally.sustainSecHeld += sec;
            this.award(tally, Math.round(sec * SUSTAIN_POINTS_PER_SEC) * this.multiplier(time));
          }
          break;
        }
        case 'miss':
          if (ev.stale) break;
          tally.misses += 1;
          if (this.isChordTime(ev.stem, ev.noteTime)) {
            tally.chordsFaced += ev.changedNotes?.length ?? 1;
          }
          if (this.isDownbeat(ev.noteTime)) tally.downbeatsFaced += 1;
          this.marks.push({ kind: 'miss', stem: ev.stem, time });
          if (ev.noteTime !== undefined) this.targets.push({ stem: ev.stem, time: ev.noteTime, hit: false });
          this.breakRun(ev.stem, time, true, out);
          break;
        case 'hold_fail':
          // As in Guitar Hero: letting a sustain go only stops its points. What was
          // earned stays, and the streak, meter and lock are untouched.
          tally.drops += ev.changedNotes?.length ?? 1;
          for (const s of ev.sustains ?? []) this.paySustain(ev.stem, s.noteId, s.heldSec, time);
          break;
        case 'empty_tap':
          if (!ev.overstrum) break;
          tally.overstrums += 1;
          // A bad strum costs the streak and the meter, but not a lock already earned.
          this.breakRun(ev.stem, time, false, out);
          break;
        case 'switch':
          this.closeSegment(time);
          if (ev.stem !== this.activeStem && ev.songTime > 0) this.switches += 1;
          this.activeStem = ev.stem;
          break;
      }
    }
    return out;
  }

  /** Closes the route and pace curve at the end of the song. */
  finish(duration: number): void {
    this.closeSegment(duration);
    this.advance(duration);
  }

  private registerHit(ev: EngineFeedbackEvent, time: number, out: ScoreCallout[]): void {
    const stem = ev.stem;
    const tally = this.stems[stem];
    const delta = Math.max(-HIT_WINDOW_EARLY, Math.min(HIT_WINDOW_EARLY, ev.timingDelta ?? 0));
    const grade = judge(delta);
    const size = Math.max(1, ev.changedNotes?.length ?? 1);

    if (ev.noteTime !== undefined) this.targets.push({ stem, time: ev.noteTime, hit: true });
    tally.hits += 1;
    tally.notesHit += size;
    tally[grade] += 1;
    tally.offsets.push(delta);
    if (this.isChordTime(stem, ev.noteTime)) {
      tally.chordsHit += size;
      tally.chordsFaced += size;
    }
    if (this.isDownbeat(ev.noteTime)) {
      tally.downbeatsHit += 1;
      tally.downbeatsFaced += 1;
    }
    tally.sustains += ev.changedNotes?.filter((n) => n.status === 'holding').length ?? 0;

    this.streak += 1;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    tally.streak += 1;
    tally.bestStreak = Math.max(tally.bestStreak, tally.streak);

    this.charge[stem] += 1;
    if (this.charge[stem] >= this.need[stem]) {
      this.charge[stem] = 0;
      const fresh = !this.isLocked(stem, time);
      this.lockedUntil[stem] = time + this.lockSec;
      if (fresh) {
        tally.locks += 1;
        this.marks.push({ kind: 'lock', stem, time });
        out.push({ kind: 'lock', stem });
      }
      this.maxLayers = Math.max(this.maxLayers, this.layers(time));
      if (!this.fullBandOn && this.isFullBand(time)) {
        this.fullBandOn = true;
        this.fullBands += 1;
        this.marks.push({ kind: 'fullband', stem, time });
        out.push({ kind: 'fullband', stem });
      }
    }

    const chordBonus = Math.min(2, 1 + 0.5 * (size - 1));
    this.award(tally, Math.round(JUDGEMENT_POINTS[grade] * chordBonus) * this.multiplier(time));
  }

  private paySustain(stem: StemId, noteId: string, heldSec: number, time: number): void {
    const key = `${stem}:${noteId}`;
    const paid = this.paidSec.get(key) ?? 0;
    if (heldSec <= paid) return;
    this.paidSec.set(key, heldSec);
    const tally = this.stems[stem];
    tally.sustainSecHeld += heldSec - paid;
    // Differences of rounded totals, so frame-by-frame pay adds up exactly.
    const base =
      Math.round(heldSec * SUSTAIN_POINTS_PER_SEC) - Math.round(paid * SUSTAIN_POINTS_PER_SEC);
    this.award(tally, base * this.multiplier(time));
  }

  private award(tally: StemTally, points: number): void {
    this.score += points;
    tally.points += points;
  }

  private breakRun(stem: StemId, time: number, dropLock: boolean, out: ScoreCallout[]): void {
    this.streak = 0;
    this.stems[stem].streak = 0;
    this.charge[stem] = 0;
    if (dropLock && this.isLocked(stem, time)) {
      this.lockedUntil[stem] = 0;
      this.fullBandOn = false;
      out.push({ kind: 'break', stem });
    }
  }

  private closeSegment(time: number): void {
    const end = Math.max(this.activeFrom, time);
    if (end > this.activeFrom) {
      this.route.push({ stem: this.activeStem, start: this.activeFrom, end });
      this.stems[this.activeStem].airtimeSec += end - this.activeFrom;
    }
    this.activeFrom = end;
  }

  private isChordTime(stem: StemId, noteTime: number | undefined): boolean {
    return noteTime !== undefined && this.chordTimes[stem].has(Math.round(noteTime * 200));
  }

  private isDownbeat(noteTime: number | undefined): boolean {
    if (noteTime === undefined) return false;
    const d = this.downbeats;
    let lo = 0;
    let hi = d.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (d[mid] < noteTime - 0.07) lo = mid + 1;
      else hi = mid;
    }
    return lo < d.length && d[lo] <= noteTime + 0.07;
  }
}
