/**
 * What grows beside the road, decided by a few small rules.
 *
 * Nothing here is a drawn "look". Once per beat the road lays one cell, and the
 * cell is worked out from only two things: the cell before it, and what the
 * player just did.
 *
 *   side hit        -> that side grows taller (left lanes left, right lanes right)
 *   chords, density -> it forks more
 *   early / late    -> it leans
 *   clean timing    -> it forks evenly; loose timing makes it lopsided
 *   sustains        -> it bends over toward the road
 *   misses          -> it is cut back, and regrows from what is left
 *   neighbours      -> two forked cells in a row join into a canopy
 *
 * A one-dimensional cellular automaton (8 bits, one rule) picks which branches
 * carry on and which tips bud. The lanes played are mixed into it, so the same
 * song never grows the same way twice unless it is played the same way.
 * Continuity comes from inheritance: every value is mostly the previous one.
 *
 * There is no top: each further stretch of clean playing flips one bit of the
 * rule and nudges the shape, ever more slowly, for as long as the song lasts.
 *
 * Pure data (no canvas, no DOM) so it can be tested and posted to the worker.
 */
import { EngineFeedbackEvent } from '../types';
import { hashString, seededRandom } from './seeded';

export interface RoadCell {
  /** Song time the cell was laid (a beat boundary). */
  at: number;
  /** 0..1 size per side. */
  left: number;
  right: number;
  /** How many times a stalk forks, 0..3. */
  depth: number;
  /** Angle between forks, radians. */
  spread: number;
  /** Bend of each segment, -1..1. */
  curl: number;
  /** Length of a child segment relative to its parent. */
  ratio: number;
  /** -1 early .. 1 late. */
  lean: number;
  /** 0..1 bend over the road, from sustains. */
  arch: number;
  /** 0..1 evenness, from timing accuracy. */
  order: number;
  /** The automaton row. */
  bits: number;
  /** Joins the cell before it. */
  link: boolean;
  /** Generation it was laid in: how much clean play had happened. */
  gen: number;
}

/** Cells kept: more than can ever be on screen at once. */
export const TRAIL_LENGTH = 24;
const START_RULES = [30, 45, 54, 60, 90, 105, 110, 150] as const;
const NO_TRAIL: readonly RoadCell[] = [];

/** Elementary cellular automaton on a ring of 8 cells. */
export function stepRule(rule: number, row: number): number {
  let next = 0;
  for (let i = 0; i < 8; i++) {
    const n = (((row >> ((i + 1) % 8)) & 1) << 2) | (((row >> i) & 1) << 1) | ((row >> ((i + 7) % 8)) & 1);
    next |= ((rule >> n) & 1) << i;
  }
  return next;
}

/**
 * Clean play needed for generation `gen`, as a share of the road's goal.
 * Unbounded, and each one costs more than the last.
 */
export function generationCost(gen: number): number {
  return 0.16 * Math.pow(gen, 1.35);
}

export class RoadGrowth {
  private beatSec = 0.5;
  private firstBeat = 0;
  private seed = 1;
  private bucket: number | null = null;
  private cells: readonly RoadCell[] = NO_TRAIL;

  private gen = 0;
  private rule = 90;
  private spread = 0.6;
  private curl = 0;
  private ratio = 0.68;
  private bits = 1;

  // What happened in the beat being played.
  private leftHits = 0;
  private rightHits = 0;
  private chords = 0;
  private misses = 0;
  private gradeSum = 0;
  private deltaSum = 0;
  private timed = 0;
  private lanes = 0;
  private holding = false;

  reset(seed = 1, beatSec = 0.5, firstBeat = 0): void {
    this.seed = seed >>> 0;
    this.beatSec = Math.max(0.2, beatSec);
    this.firstBeat = firstBeat;
    this.bucket = null;
    this.cells = NO_TRAIL;
    this.gen = 0;
    const rand = seededRandom(this.seed ^ hashString('growth'));
    this.rule = START_RULES[Math.floor(rand() * START_RULES.length)];
    this.spread = 0.42 + rand() * 0.5;
    this.curl = rand() * 1.2 - 0.6;
    this.ratio = 0.6 + rand() * 0.16;
    this.bits = (Math.floor(rand() * 255) + 1) & 0xff;
    this.holding = false;
    this.clearBeat();
  }

  get trail(): readonly RoadCell[] {
    return this.cells;
  }

  get generation(): number {
    return this.gen;
  }

  private clearBeat(): void {
    this.leftHits = 0;
    this.rightHits = 0;
    this.chords = 0;
    this.misses = 0;
    this.gradeSum = 0;
    this.deltaSum = 0;
    this.timed = 0;
    this.lanes = 0;
  }

  /** Feed one engine event. `grade` is 0..1 timing quality for hits. */
  note(ev: EngineFeedbackEvent, grade: number): void {
    if (ev.type === 'hit' || ev.type === 'hold_start') {
      for (const lane of ev.lanes) {
        // Lane 2 sits in the middle of a 5-lane road, so it feeds both sides.
        if (lane <= 2) this.leftHits += 1;
        if (lane >= 2) this.rightHits += 1;
        this.lanes |= 1 << lane;
      }
      if (ev.chord) this.chords += 1;
      this.gradeSum += grade;
      this.deltaSum += ev.timingDelta ?? 0;
      this.timed += 1;
      if (ev.type === 'hold_start') this.holding = true;
    } else if (ev.type === 'miss') {
      if (!ev.stale) this.misses += 1;
    } else if (ev.type === 'empty_tap') {
      if (ev.overstrum) this.misses += 1;
    } else {
      // Sustain finished or let go, or the highway was switched.
      this.holding = false;
    }
  }

  /** Each new generation changes the rule by one bit and drifts the shape. */
  evolve(earnedShare: number): void {
    while (earnedShare >= generationCost(this.gen + 1)) {
      this.gen += 1;
      const rand = seededRandom(this.seed ^ Math.imul(this.gen, 2654435761));
      this.rule ^= 1 << Math.floor(rand() * 8);
      const bounce = (v: number, step: number, lo: number, hi: number) => {
        const next = v + step;
        return next < lo ? 2 * lo - next : next > hi ? 2 * hi - next : next;
      };
      this.spread = bounce(this.spread, (rand() - 0.5) * 0.36, 0.3, 1.05);
      this.curl = bounce(this.curl, (rand() - 0.5) * 0.7, -0.8, 0.8);
      this.ratio = bounce(this.ratio, (rand() - 0.5) * 0.12, 0.56, 0.8);
    }
  }

  /** Lays a cell for every beat that has gone by. */
  advance(time: number, level: number, heat: number): void {
    const now = Math.floor((time - this.firstBeat) / this.beatSec);
    if (this.bucket === null || now < this.bucket - 2) {
      this.bucket = now;
      return;
    }
    if (now <= this.bucket) return;
    // After a long gap only the newest cells could still be seen.
    if (now - this.bucket > TRAIL_LENGTH) this.bucket = now - TRAIL_LENGTH;
    const laid: RoadCell[] = [];
    while (this.bucket < now) {
      this.bucket += 1;
      laid.push(this.lay(this.firstBeat + this.bucket * this.beatSec, level, heat, laid));
      this.clearBeat();
    }
    this.cells = [...this.cells, ...laid].slice(-TRAIL_LENGTH);
  }

  private lay(at: number, level: number, heat: number, fresh: readonly RoadCell[]): RoadCell {
    const prev: RoadCell | undefined = fresh[fresh.length - 1] ?? this.cells[this.cells.length - 1];
    const played = this.timed > 0;
    const mix = (from: number, to: number, share: number) => from + (to - from) * share;
    const cut = Math.pow(0.45, this.misses);
    // A rest thins the growth out; playing builds it on top of what was there.
    const side = (before: number, hits: number) => {
      const fed = hits > 0 ? Math.min(1, 0.3 + 0.3 * hits + 0.4 * heat) : this.holding ? before : 0;
      return mix(before, fed, hits > 0 ? 0.5 : 0.28) * cut;
    };

    const energy = this.leftHits + this.rightHits + this.chords * 2;
    const before = prev?.depth ?? 0;
    const depth = Math.min(Math.max(0, Math.min(3, level)), Math.round(before * 0.55 + Math.min(4, energy) * 0.55));

    const order = played
      ? mix(prev?.order ?? 0.5, this.gradeSum / this.timed, 0.5) * cut
      : (prev?.order ?? 0.5) * cut;
    const lean = mix(
      prev?.lean ?? 0,
      played ? Math.max(-1, Math.min(1, this.deltaSum / this.timed / 0.07)) : 0,
      0.45
    );
    const arch = this.holding ? Math.min(1, (prev?.arch ?? 0) + 0.34) : (prev?.arch ?? 0) * 0.55;

    this.bits = stepRule(this.rule, this.bits) ^ (played ? this.lanes : 0);
    // Some rules die out; a played note always brings the row back to life.
    if (this.bits === 0) this.bits = 1 << (this.gen % 8);

    return {
      at,
      left: side(prev?.left ?? 0, this.leftHits),
      right: side(prev?.right ?? 0, this.rightHits),
      depth,
      spread: this.spread,
      curl: this.curl,
      ratio: this.ratio,
      lean,
      arch,
      order,
      bits: this.bits,
      link: level >= 3 && this.misses === 0 && depth >= 2 && before >= 2 && (this.chords > 0 || order > 0.75),
      gen: this.gen,
    };
  }
}
