/** Everything running behind the game, as rows the menu can show. */
import { createStore } from './store';

export interface Activity {
  id: string;
  kind: 'import' | 'download' | 'share';
  title: string;
  detail: string;
  state: 'waiting' | 'running' | 'done' | 'error';
  /** 0..1, or null when the length of the job is unknown. */
  progress: number | null;
  action?: { label: string; run: () => void };
}

export const activities = createStore<readonly Activity[]>([]);

export const isPending = (a: Activity) => a.state === 'waiting' || a.state === 'running';

let seq = 0;

export function addActivity(activity: Omit<Activity, 'id'>): string {
  const id = `task-${++seq}`;
  activities.set((list) => [...list, { ...activity, id }]);
  return id;
}

export function updateActivity(id: string, patch: Partial<Omit<Activity, 'id'>>): void {
  activities.set((list) => {
    const current = list.find((a) => a.id === id);
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    // Progress arrives far more often than it visibly changes.
    if (!current || keys.every((key) => current[key] === patch[key])) return list;
    return list.map((a) => (a === current ? { ...a, ...patch } : a));
  });
}

export function removeActivity(id: string): void {
  activities.set((list) => (list.some((a) => a.id === id) ? list.filter((a) => a.id !== id) : list));
}

// Closing the tab would lose unfinished work, so desktop browsers get to ask first.
if (typeof window !== 'undefined') {
  const warn = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = '';
  };
  let warning = false;
  activities.subscribe(() => {
    const needed = activities.get().some(isPending);
    if (needed === warning) return;
    warning = needed;
    if (needed) window.addEventListener('beforeunload', warn);
    else window.removeEventListener('beforeunload', warn);
  });
}
