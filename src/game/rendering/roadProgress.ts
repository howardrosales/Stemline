/**
 * How far the road has been built in the current run.
 *
 * Clean hits bank momentum (better timing and longer streaks bank more), holds
 * and chords add to it, misses take some back. Momentum sets the road level.
 * A read-only listener on engine feedback events, like the scorer: it never
 * changes what counts as a hit.
 */
import { EngineFeedbackEvent, HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';

export const ROAD_LEVEL_NAMES = ['Open road', 'Kerbs', 'Guard rails', 'Roadside', 'Overdrive'] as const;
export const MAX_ROAD_LEVEL = 4;

/** Share of the song's goal, and a floor, needed to reach each level. */
const LEVEL_SHARE = [0, 0.06, 0.2, 0.45, 0.75];
const LEVEL_FLOOR = [0, 6, 16, 30, 48];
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
}

export const IDLE_ROAD: RoadSignals = { level: 0, heat: 0, locked: 0, band: 0, scar: 0 };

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

/** Scaled to the chart, so short and long songs can both reach Overdrive. */
export function roadGoal(song: HighwaySong): number {
  const counts = SPATIAL_STEM_ORDER.map((s) => song.stems[s].length).filter((n) => n > 0);
  const average = counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length);
  return Math.max(60, Math.min(420, average * 0.8));
}

export function levelThreshold(level: number, goal: number): number {
  return Math.max(LEVEL_FLOOR[level], LEVEL_SHARE[level] * goal);
}

export class RoadProgress {
  private goal = 60;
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

  reset(goal = this.goal): void {
    this.goal = goal;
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
    const cap = levelThreshold(MAX_ROAD_LEVEL, this.goal) * 1.25;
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
      if (ev.type === 'hit' || ev.type === 'hold_start') {
        const abs = Math.abs(ev.timingDelta ?? 0);
        const grade = abs <= 0.035 ? 1 : abs <= 0.065 ? 0.8 : 0.5;
        this.streak += 1;
        this.gain(grade * (1 + Math.min(40, this.streak) / 80) + (ev.chord ? 0.25 : 0));
      } else if (ev.type === 'hold_complete') {
        this.gain(1.5);
      } else if (ev.type === 'hold_fail' && ev.bySwitch) {
        // Leaving a sustain to play another part ends the streak, but keeps the road.
        this.streak = 0;
      } else if ((ev.type === 'miss' && !ev.stale) || ev.type === 'hold_fail') {
        this.streak = 0;
        this.scar = Math.min(1, this.scar + 0.5);
        this.gain(-(this.momentum * 0.12 + levelThreshold(MAX_ROAD_LEVEL, this.goal) * 0.03));
      } else if (ev.type === 'empty_tap' && ev.overstrum) {
        this.streak = 0;
        this.scar = Math.min(1, this.scar + 0.25);
        this.gain(-1.5);
      }
      this.settleLevel();
    }
  }

  /** Current signals. Returns the same object until something visibly changes. */
  read(run: RunState, time: number): RoadSignals {
    this.decayTo(time);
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
    };
    const prev = this.last;
    if (
      next.level === prev.level &&
      next.heat === prev.heat &&
      next.locked === prev.locked &&
      next.band === prev.band &&
      next.scar === prev.scar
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
