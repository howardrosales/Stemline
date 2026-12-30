/**
 * Which scroll speed a song plays at.
 *
 *   one speed for every song  >  the player's speed for this song  >  default from BPM
 *
 * Scroll speed is visual only: judging, scores and records are unaffected.
 */

/** The old fixed default, still used for a mid-tempo song. */
export const BASE_SPEED = 0.8;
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

/** A speed the slider can actually show: one decimal, within its range. */
export const clampSpeed = (v: number) => Math.min(2.2, Math.max(0.6, Math.round(v * 10) / 10));
export const isSpeed = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A gentle curve (square root), so fast songs get a little more room between notes
 * without the highway ever becoming a surprise. 70 BPM -> 0.7, 110 -> 0.8,
 * 130 -> 0.9, 165 -> 1.0.
 */
export function defaultScrollSpeed(bpm: number): number {
  let tempo = isSpeed(bpm) && bpm > 0 ? bpm : BASE_BPM;
  // Beat trackers often report half or double time.
  while (tempo > 180) tempo /= 2;
  while (tempo < 70) tempo *= 2;
  const speed = BASE_SPEED * Math.sqrt(tempo / BASE_BPM);
  return clampSpeed(Math.min(MAX_DEFAULT, Math.max(MIN_DEFAULT, speed)));
}

export function scrollSpeedFor(prefs: ScrollPrefs, song: SongLike): number {
  return prefs.all ?? prefs.bySong[song.id] ?? defaultScrollSpeed(song.bpm);
}

/** The player moved the slider while `song` was selected. */
export function chooseSpeed(prefs: ScrollPrefs, song: SongLike, speed: number): ScrollPrefs {
  if (prefs.all !== null) return { ...prefs, all: clampSpeed(speed) };
  const bySong = { ...prefs.bySong };
  if (clampSpeed(speed) === defaultScrollSpeed(song.bpm)) delete bySong[song.id];
  else bySong[song.id] = clampSpeed(speed);
  return { ...prefs, bySong };
}

export function forgetSongSpeed(prefs: ScrollPrefs, songId: string): ScrollPrefs {
  const bySong = { ...prefs.bySong };
  delete bySong[songId];
  return { ...prefs, bySong };
}
