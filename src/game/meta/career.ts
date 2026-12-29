/**
 * The reasons to come back: a day streak, three daily goals and a career level.
 * Stored on this device only (localStorage).
 */
import type { RunReport } from '../scoring/report';
import { GRADE_ORDER, Grade } from './grade';

const KEY = 'stemline-career-v1';

/** A run has to be a real attempt to count for streaks and goals. */
export const MIN_RUN_HITS = 16;
export const MAX_REST_DAYS = 2;
/** A rest day is banked every this many streak days. */
export const REST_EVERY = 5;
const GOAL_XP = 50;
const SETLIST_XP = 100;

export type GoalKind = 'song' | 'grade' | 'streak' | 'layers' | 'stems' | 'clean';

export interface DailyGoal {
  kind: GoalKind;
  label: string;
  songId?: string;
  grade?: Grade;
  done: boolean;
}

export interface Career {
  xp: number;
  runs: number;
  notes: number;
  streak: number;
  bestStreak: number;
  restDays: number;
  /** Local date of the last counted run, YYYY-MM-DD. */
  lastDay: string | null;
  /** The day the goals below belong to. */
  day: string | null;
  goals: DailyGoal[];
}

export interface SetlistSong {
  id: string;
  title: string;
  stemCount: number;
}

export function emptyCareer(): Career {
  return { xp: 0, runs: 0, notes: 0, streak: 0, bestStreak: 0, restDays: 0, lastDay: null, day: null, goals: [] };
}

export function localDay(date = new Date()): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Whole calendar days from `from` to `to`; unaffected by daylight saving. */
export function daysBetween(from: string, to: string): number {
  const at = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/** The streak as it stands today (0 once it can no longer be continued). */
export function liveStreak(career: Career, today: string): number {
  if (!career.lastDay) return 0;
  return daysBetween(career.lastDay, today) <= 1 + career.restDays ? career.streak : 0;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Today's three goals. Chosen from the date, and kept for the whole day, except
 * that a goal naming a deleted song is swapped for one that can still be done.
 */
export function withSetlist(
  career: Career,
  today: string,
  songs: readonly SetlistSong[],
  rating: number
): Career {
  if (songs.length === 0) return career;
  const sorted = [...songs].sort((a, b) => (a.id < b.id ? -1 : 1));
  const pick = sorted[hash(`${today}:song`) % sorted.length];
  const songGoal: DailyGoal = { kind: 'song', songId: pick.id, label: `Finish “${pick.title}”`, done: false };

  if (career.day === today && career.goals.length > 0) {
    const lost = career.goals.some(
      (g) => g.kind === 'song' && !g.done && !songs.some((s) => s.id === g.songId)
    );
    if (!lost) return career;
    return { ...career, goals: career.goals.map((g) => (g.kind === 'song' && !g.done ? songGoal : g)) };
  }

  const grade: Grade = rating < 60 ? 'C' : rating < 300 ? 'B' : 'A';
  const extras: DailyGoal[] = [
    { kind: 'streak', label: 'Reach a 30 note streak', done: false },
    { kind: 'clean', label: 'Finish a run with 5 misses or fewer', done: false },
  ];
  if (songs.some((s) => s.stemCount >= 2)) {
    extras.push({ kind: 'layers', label: 'Lock 2 stems at once', done: false });
  }
  if (songs.some((s) => s.stemCount >= 3)) {
    extras.push({ kind: 'stems', label: 'Play 3 different parts in one run', done: false });
  }

  return {
    ...career,
    day: today,
    goals: [
      songGoal,
      { kind: 'grade', grade, label: `Get a ${grade} or better on any song`, done: false },
      extras[hash(`${today}:extra`) % extras.length],
    ],
  };
}

function meets(goal: DailyGoal, report: RunReport, grade: Grade, songId: string): boolean {
  switch (goal.kind) {
    case 'song':
      return goal.songId === songId;
    case 'grade':
      return GRADE_ORDER.indexOf(grade) >= GRADE_ORDER.indexOf(goal.grade ?? 'B');
    case 'streak':
      return report.bestStreak >= 30;
    case 'layers':
      return report.maxLayers >= 2;
    case 'stems':
      return report.stems.filter((s) => s.tally.hits >= 4).length >= 3;
    case 'clean':
      return report.totalMissed <= 5 && report.totalHits >= 30;
  }
}

export function xpForLevel(level: number): number {
  return (100 * (level - 1) * (level + 2)) / 2;
}

export function levelFor(xp: number): { level: number; into: number; need: number } {
  let level = 1;
  while (xp >= xpForLevel(level + 1)) level += 1;
  return { level, into: xp - xpForLevel(level), need: xpForLevel(level + 1) - xpForLevel(level) };
}

export interface CareerGain {
  career: Career;
  xp: number;
  completed: string[];
  setlistCleared: boolean;
  /** Set on the first counted run of a day. */
  streakDay: number | null;
  levelUp: number | null;
}

/** Folds a finished run into the career. Call `withSetlist` first. */
export function applyRun(
  career: Career,
  today: string,
  report: RunReport,
  grade: Grade,
  songId: string
): CareerGain {
  const none: CareerGain = {
    career,
    xp: 0,
    completed: [],
    setlistCleared: false,
    streakDay: null,
    levelUp: null,
  };
  if (report.totalHits < MIN_RUN_HITS) return none;

  let { streak, restDays } = career;
  let streakDay: number | null = null;
  const gap = career.lastDay ? daysBetween(career.lastDay, today) : null;
  // A negative gap means the clock moved back: leave the streak alone.
  if (gap === null || gap > 0) {
    if (gap !== null && gap <= 1 + restDays) {
      restDays -= gap - 1;
      streak += 1;
    } else {
      streak = 1;
    }
    if (streak % REST_EVERY === 0) restDays = Math.min(MAX_REST_DAYS, restDays + 1);
    streakDay = streak;
  }

  const completed: string[] = [];
  const goals = career.goals.map((g) => {
    if (career.day !== today || g.done || !meets(g, report, grade, songId)) return g;
    completed.push(g.label);
    return { ...g, done: true };
  });
  const setlistCleared = completed.length > 0 && goals.every((g) => g.done);

  const xp = report.totalHits + completed.length * GOAL_XP + (setlistCleared ? SETLIST_XP : 0);
  const next: Career = {
    ...career,
    xp: career.xp + xp,
    runs: career.runs + 1,
    notes: career.notes + report.totalHits,
    streak,
    bestStreak: Math.max(career.bestStreak, streak),
    restDays,
    lastDay: gap !== null && gap < 0 ? career.lastDay : today,
    goals,
  };
  const level = levelFor(next.xp).level;
  return {
    career: next,
    xp,
    completed,
    setlistCleared,
    streakDay,
    levelUp: level > levelFor(career.xp).level ? level : null,
  };
}

export function loadCareer(): Career {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<Career> | null;
    if (!raw || typeof raw !== 'object') return emptyCareer();
    const base = emptyCareer();
    return {
      ...base,
      ...raw,
      goals: Array.isArray(raw.goals) ? raw.goals : [],
    };
  } catch {
    return emptyCareer();
  }
}

export function saveCareer(career: Career): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(career));
  } catch {
    // Storage unavailable: progress just does not persist.
  }
}
