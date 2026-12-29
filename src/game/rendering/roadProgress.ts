/**
 * How far the road has been built in the current run.
 *
 * Momentum is measured in seconds of the song played cleanly: each note is worth
 * the stretch of music it covers, scaled down by loose timing. So the levels
 * follow the length of the audio, a dense chart does not build faster than a
 * sparse one, and there is no note count that unlocks the top early. Misses take
 * some back. What grows beside the road is decided in roadGrowth.ts.
 * A read-only listener on engine feedback events, like the scorer: it never
 * changes what counts as a hit.
 */
import { EngineFeedbackEvent, HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import { RoadCell, RoadGrowth } from './roadGrowth';
import { hashString } from './seeded';

export const ROAD_LEVEL_NAMES = ['Open road', 'Kerbs', 'Guard rails', 'Roadside', 'Overdrive'] as const;
export const MAX_ROAD_LEVEL = 4;

/** Each level as a share of the goal (the goal itself is Overdrive). */
const LEVEL_SHARE = [0, 0.09, 0.25, 0.55, 1];
/** A silence longer than this between notes earns nothing. */
const MAX_COVER_SEC = 2;
const STREAK_MILESTONES = [25, 50, 100, 150, 200, 300, 400, 500, 750, 1000];

export interface RoadSignals {
  /** 0..4, see ROAD_LEVEL_NAMES. */
  level: number;
  /** 0..1 from the current streak: how hot the lights run. */
  heat: number;
  /** Bit i set = SPATIAL_STEM_ORDER[i] is locked. */
  locked: number;
  /** 0..1 share of the band that is locked. */
  band: number;
  /** Recent misses; heals within seconds. */
  scar: number;
  /** The most recent growth cells, oldest first. */
  trail: readonly RoadCell[];
}

export const IDLE_ROAD: RoadSignals = { level: 0, heat: 0, locked: 0, band: 0, scar: 0, trail: [] };

/**
 * A moment worth shaking the road for.
 * 'level' = a level reached for the first time this run, 'regain' = won back.
 */
export interface RoadImpact {
  kind: 'level' | 'regain' | 'streak' | 'lock' | 'fullband';
  level: number;
}

/** The slice of RunScorer this needs. */
export interface RunState {
  streak: number;
  available: readonly StemId[];
  isLocked(stem: StemId, time: number): boolean;
}

export interface RoadPlan {
  /** Seconds of clean playing that reach Overdrive. */
  goal: number;
  /** Seconds one flawless note of each stem is worth. */
  worth: Record<StemId, number>;
  beatSec: number;
  firstBeat: number;
  seed: number;
}

/** Seconds of music covered by notes at these times (sorted, no repeats). */
function coveredSec(times: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < times.length; i++) {
    const next = times[i + 1] ?? times[i] + 0.5;
    sum += Math.min(MAX_COVER_SEC, next - times[i]);
  }
  return sum;
}

/** Note times, each listed once. */
function targets(times: readonly number[]): number[] {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted.filter((t, i) => i === 0 || t - sorted[i - 1] > 0.005);
}

/**
 * Overdrive asks for a share of everything the song has to play. Short songs
 * leave little time, so they ask for more of it (80%) than long ones (64%).
 */
export function roadPlan(song: HighwaySong): RoadPlan {
  const worth = {} as Record<StemId, number>;
  const all: number[] = [];
  for (const stem of SPATIAL_STEM_ORDER) {
    const notes = song.stems[stem];
    const times = targets(notes.map((n) => n.spotTime));
    // A chord is one press; a kick and a hat on the same beat are two.
    const presses = new Set(notes.map((n) => n.chordId ?? n.id)).size;
    worth[stem] = presses ? coveredSec(times) / presses : 0;
    for (const t of times) all.push(t);
  }
  const length = Math.max(0, Math.min(1, (song.duration - 30) / 210));
  return {
    goal: Math.max(8, (0.8 - 0.16 * length) * coveredSec(targets(all))),
    worth,
    beatSec: 60 / Math.max(40, song.bpm || 120),
    firstBeat: song.beats[0] ?? 0,
    seed: hashString(`${song.id}|${song.title}|road`),
  };
}

export function levelThreshold(level: number, goal: number): number {
  return LEVEL_SHARE[level] * goal;
}

export class RoadProgress {
  private goal = 60;
  private worth: Record<StemId, number> | null = null;
  private growth = new RoadGrowth();
  /** All clean play this run; unlike momentum it is never taken back. */
  private earned = 0;
  private momentum = 0;
  private level = 0;
  private peak = 0;
  private streak = 0;
  private milestone = 0;
  private scar = 0;
  private time = 0;
  private locked = 0;
  private fullBand = false;
  private impacts: RoadImpact[] = [];
  private last: RoadSignals = IDLE_ROAD;

  /** `take` (the run number) starts the growth from a different seed. */
  reset(plan: RoadPlan | number = this.goal, take = 0): void {
    if (typeof plan === 'number') {
      this.goal = plan;
      this.worth = null;
      this.growth.reset(take + 1);
    } else {
      this.goal = plan.goal;
      this.worth = plan.worth;
      this.growth.reset((plan.seed + Math.imul(take, 7919)) >>> 0, plan.beatSec, plan.firstBeat);
    }
    this.earned = 0;
    this.momentum = 0;
    this.level = 0;
    this.peak = 0;
    this.streak = 0;
    this.milestone = 0;
    this.scar = 0;
    this.time = 0;
    this.locked = 0;
    this.fullBand = false;
    this.impacts = [];
    this.last = IDLE_ROAD;
  }

  private decayTo(time: number): void {
    const dt = time - this.time;
    if (dt <= 0) return;
    this.time = time;
    this.scar *= Math.pow(0.5, dt / 3);
  }

  private gain(amount: number): void {
    // A little headroom above the top level: one slip does not knock you off it.
    const cap = this.goal * 1.25;
    this.momentum = Math.max(0, Math.min(cap, this.momentum + amount));
  }

  private settleLevel(): void {
    while (
      this.level < MAX_ROAD_LEVEL &&
      this.momentum >= levelThreshold(this.level + 1, this.goal)
    ) {
      this.level += 1;
      const first = this.level > this.peak;
      this.peak = Math.max(this.peak, this.level);
      this.impacts.push({ kind: first ? 'level' : 'regain', level: this.level });
    }
    // Hysteresis: hovering around a threshold must not make the road flap.
    while (this.level > 0 && this.momentum < levelThreshold(this.level, this.goal) * 0.8) {
      this.level -= 1;
    }
  }

  apply(events: readonly EngineFeedbackEvent[]): void {
    for (const ev of events) {
      this.decayTo(ev.songTime);
      // Close any beat that ended before this event, so it lands in the right cell.
      this.advanceGrowth(ev.songTime);
      let grade = 0;
      if (ev.type === 'hit' || ev.type === 'hold_start') {
        const abs = Math.abs(ev.timingDelta ?? 0);
        grade = abs <= 0.035 ? 1 : abs <= 0.065 ? 0.8 : 0.5;
        this.streak += 1;
        // A streak only restores full value; it never multiplies it.
        this.earn(ev.stem, grade * (0.85 + 0.15 * Math.min(1, this.streak / 12)));
      } else if (ev.type === 'hold_complete') {
        this.earn(ev.stem, 0.15);
      } else if (ev.type === 'miss' && !ev.stale) {
        // Letting a sustain go ('hold_fail') is not a mistake: it just earns no more.
        this.streak = 0;
        this.scar = Math.min(1, this.scar + 0.5);
        this.gain(-(this.momentum * 0.1 + this.goal * 0.04));
      } else if (ev.type === 'empty_tap' && ev.overstrum) {
        this.streak = 0;
        this.scar = Math.min(1, this.scar + 0.25);
        this.gain(-this.goal * 0.02);
      }
      this.settleLevel();
      this.growth.note(ev, grade);
    }
  }

  private earn(stem: StemId, notes: number): void {
    const seconds = notes * (this.worth?.[stem] || 1);
    this.earned += seconds;
    this.gain(seconds);
    this.growth.evolve(this.earned / this.goal);
  }

  private advanceGrowth(time: number): void {
    this.growth.advance(time, this.level, 1 - Math.exp(-this.streak / 30));
  }

  /** Current signals. Returns the same object until something visibly changes. */
  read(run: RunState, time: number): RoadSignals {
    this.decayTo(time);
    this.advanceGrowth(time);
    let locked = 0;
    let count = 0;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (run.isLocked(SPATIAL_STEM_ORDER[i], time)) {
        locked |= 1 << i;
        count += 1;
      }
    }
    const fullBand = run.available.length >= 3 && count === run.available.length;
    if (fullBand && !this.fullBand) this.impacts.push({ kind: 'fullband', level: this.level });
    else if (locked & ~this.locked) this.impacts.push({ kind: 'lock', level: this.level });
    this.fullBand = fullBand;
    this.locked = locked;

    if (run.streak < (STREAK_MILESTONES[this.milestone - 1] ?? 0)) this.milestone = 0;
    let crossed = false;
    while (run.streak >= (STREAK_MILESTONES[this.milestone] ?? Infinity)) {
      this.milestone += 1;
      crossed = true;
    }
    if (crossed) this.impacts.push({ kind: 'streak', level: this.level });

    // Coarse steps keep worker messages from changing on every frame.
    const step = (v: number) => Math.round(v * 20) / 20;
    const next: RoadSignals = {
      level: this.level,
      heat: step(1 - Math.exp(-run.streak / 30)),
      locked,
      band: step(count / Math.max(1, run.available.length)),
      scar: step(this.scar),
      trail: this.growth.trail,
    };
    const prev = this.last;
    if (
      next.level === prev.level &&
      next.heat === prev.heat &&
      next.locked === prev.locked &&
      next.band === prev.band &&
      next.scar === prev.scar &&
      next.trail === prev.trail
    ) {
      return prev;
    }
    this.last = next;
    return next;
  }

  /** Impacts since the last call. */
  takeImpacts(): RoadImpact[] {
    if (this.impacts.length === 0) return this.impacts;
    const out = this.impacts;
    this.impacts = [];
    return out;
  }
}
