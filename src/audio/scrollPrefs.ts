/**
 * Which scroll speed a song plays at, kept in localStorage.
 *
 *   one speed for every song  >  the player's speed for this song  >  default from BPM
 *
 * Scroll speed is visual only: judging, scores and records are unaffected.
 */
import { loadUserPrefs } from './trackLibraryStorage';

const KEY = 'stemline-scroll-v1';

/** The old fixed default, still used for a mid-tempo song. */
const BASE_SPEED = 0.8;
const BASE_BPM = 110;
const MIN_DEFAULT = 0.7;
const MAX_DEFAULT = 1.1;

export interface ScrollPrefs {
  /** Set when the player wants the same speed everywhere. */
  all: number | null;
  bySong: Record<string, number>;
}

interface SongLike {
  id: string;
  bpm: number;
}

const tidy = (v: number) => Math.min(2.2, Math.max(0.6, Math.round(v * 10) / 10));
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A gentle curve (square root), so fast songs get a little more room between notes
 * without the highway ever becoming a surprise. 70 BPM -> 0.7, 110 -> 0.8,
 * 130 -> 0.9, 165 -> 1.0.
 */
export function defaultScrollSpeed(bpm: number): number {
  let tempo = valid(bpm) && bpm > 0 ? bpm : BASE_BPM;
  // Beat trackers often report half or double time.
  while (tempo > 180) tempo /= 2;
  while (tempo < 70) tempo *= 2;
  const speed = BASE_SPEED * Math.sqrt(tempo / BASE_BPM);
  return tidy(Math.min(MAX_DEFAULT, Math.max(MIN_DEFAULT, speed)));
}

export function scrollSpeedFor(prefs: ScrollPrefs, song: SongLike): number {
  return prefs.all ?? prefs.bySong[song.id] ?? defaultScrollSpeed(song.bpm);
}

/** The player moved the slider while `song` was selected. */
export function chooseSpeed(prefs: ScrollPrefs, song: SongLike, speed: number): ScrollPrefs {
  if (prefs.all !== null) return { ...prefs, all: tidy(speed) };
  const bySong = { ...prefs.bySong };
  if (tidy(speed) === defaultScrollSpeed(song.bpm)) delete bySong[song.id];
  else bySong[song.id] = tidy(speed);
  return { ...prefs, bySong };
}

export function forgetSongSpeed(prefs: ScrollPrefs, songId: string): ScrollPrefs {
  const bySong = { ...prefs.bySong };
  delete bySong[songId];
  return { ...prefs, bySong };
}

export function loadScrollPrefs(): ScrollPrefs {
  const empty: ScrollPrefs = { all: null, bySong: {} };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) {
      // Before per-song speeds there was one slider. Anything other than the old
      // default was chosen on purpose, so keep it for every song.
      const old = loadUserPrefs().scrollSpeed;
      return old === BASE_SPEED ? empty : { all: tidy(old), bySong: {} };
    }
    const parsed = JSON.parse(raw) as Partial<ScrollPrefs> | null;
    const bySong: Record<string, number> = {};
    for (const [id, v] of Object.entries(parsed?.bySong ?? {})) {
      if (valid(v)) bySong[id] = tidy(v);
    }
    return { all: valid(parsed?.all) ? tidy(parsed.all) : null, bySong };
  } catch {
    return empty;
  }
}

export function saveScrollPrefs(prefs: ScrollPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable (private mode / quota): the choice lasts for this session.
  }
}
