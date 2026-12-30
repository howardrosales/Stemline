/** Reads and writes the career. How it grows is decided in game/meta/career.ts. */
import { Career, emptyCareer } from '../game/meta/career';
import { STORAGE_KEYS } from './keys';

export function loadCareer(): Career {
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(STORAGE_KEYS.career) ?? 'null'
    ) as Partial<Career> | null;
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
    window.localStorage.setItem(STORAGE_KEYS.career, JSON.stringify(career));
  } catch {
    // Storage unavailable: progress just does not persist.
  }
}
