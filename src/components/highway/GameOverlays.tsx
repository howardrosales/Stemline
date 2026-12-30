import { Play } from 'lucide-react';
import { STEM_LABELS, StemId } from '../../game/types';
import { TaskPill } from '../TaskTray';

/** Countdown overlay: start and resume, only when notes are already on the highway.
 * No card behind it: the notes stay readable through the numeral. */
export function CountdownOverlay({ count, drillStem }: { count: number; drillStem?: StemId }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="start-countdown"
      className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center pb-16 [text-shadow:0_1px_3px_rgba(0,0,0,0.95),0_0_18px_rgba(0,0,0,0.7)]"
    >
      <div className="flex flex-col items-center gap-1">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.22em] text-[#E5A93C]">
          Get ready
        </span>
        <span className="font-display text-6xl font-bold leading-none tabular-nums text-[#F4F2ED]/70 sm:text-7xl">
          {count}
        </span>
        <span className="mt-1 max-w-[15rem] text-center text-xs text-[#F4F2ED]/70">
          {drillStem
            ? `${STEM_LABELS[drillStem]} only. Drills are never scored.`
            : 'Fill a stem’s meter to lock it. Every lock adds 1×.'}
        </span>
      </div>
    </div>
  );
}

/** Paused cue: a frame at the screen edge plus a small glass pill under the judgment
 * line, so the highway and upcoming notes stay completely uncovered. */
export function PausedOverlay({ onResume }: { onResume: () => void }) {
  return (
    <div data-testid="paused-banner" className="pointer-events-none fixed inset-0 z-10">
      <div
        aria-hidden="true"
        className="absolute inset-0 border-2 border-[#F4F2ED]/35 shadow-[inset_0_0_36px_rgba(244,242,237,0.09)]"
      />
      <div className="absolute inset-x-0 bottom-[max(0.5rem,env(safe-area-inset-bottom))] flex flex-col-reverse items-center gap-1.5 sm:bottom-[max(1rem,env(safe-area-inset-bottom))] [@media(max-height:500px)]:items-start [@media(max-height:500px)]:pl-[max(0.75rem,env(safe-area-inset-left))]">
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            onResume();
          }}
          className="pointer-events-auto flex min-h-[44px] items-center gap-2.5 rounded-full bg-[#0B0D10]/65 py-1 pl-1.5 pr-4 text-[#F4F2ED] ring-1 ring-[#F4F2ED]/30 transition-[transform,background-color] duration-150 hover:bg-[#0B0D10]/85 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F4F2ED]/90 text-[#0B0D10]">
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          </span>
          <span className="text-xs font-bold uppercase tracking-[0.2em]">Paused</span>
          <span className="border-l border-[#F4F2ED]/25 pl-2.5 font-mono text-[11px] text-[#F4F2ED]/75 [@media(max-height:500px)]:hidden">
            <span className="pointer-fine:hidden">Tap to resume</span>
            <span className="hidden pointer-fine:inline">Esc to resume</span>
          </span>
        </button>
        <TaskPill />
      </div>
    </div>
  );
}
