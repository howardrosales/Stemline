/**
 * The breath between the last note and the summary, so a run lands instead of
 * snapping to a card. It also keeps still-tapping thumbs off the buttons.
 */
import { useEffect, useRef } from 'react';

const HOLD_MS = 2200;
/** Taps right after the last note are still gameplay: ignore them. */
const GUARD_MS = 650;

export function Finale({
  title,
  fullCombo,
  accent,
  onDone,
}: {
  title: string;
  fullCombo: boolean;
  accent: string;
  onDone: () => void;
}) {
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const shownAt = useRef(0);

  useEffect(() => {
    shownAt.current = performance.now();
    const timer = window.setTimeout(() => doneRef.current(), HOLD_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <button
      type="button"
      tabIndex={-1}
      data-testid="finale"
      aria-label="Song complete. Show the summary."
      onClick={() => {
        if (performance.now() - shownAt.current > GUARD_MS) doneRef.current();
      }}
      className="finale-veil fixed inset-0 z-[19] flex cursor-pointer flex-col items-center justify-center gap-3 px-6 text-center"
    >
      <span className="finale-line block h-[2px] w-40 rounded-full" style={{ background: accent }} />
      <span role="status" className="finale-rise block text-3xl font-bold text-[#F4F2ED] sm:text-4xl">
        {fullCombo ? 'Full combo!' : "That's a wrap"}
      </span>
      <span className="finale-rise finale-late block max-w-full truncate font-mono text-xs text-[#F4F2ED]/65">
        {title}
      </span>
    </button>
  );
}
