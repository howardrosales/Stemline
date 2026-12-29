/** Controls for a practice drill, shown where the live score normally sits. */
import { Minus, Play, Plus, X } from 'lucide-react';
import { DRILL_PASS, DRILL_RATES, PassResult } from '../game/meta/practice';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { STEM_LABELS, StemId } from '../game/types';

export interface DrillView {
  /** The one part being practised. */
  stem: StemId;
  label: string;
  rate: number;
  pass: number;
  last: PassResult | null;
  /** Cleared at full speed: the loop waits for a choice. */
  done: boolean;
}

const button =
  'flex h-10 min-w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/85 hover:bg-[#1E242E] disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#E5A93C]';

const percent = (v: number) => `${Math.round(v * 100)}%`;

export function PracticeHud({
  view,
  onSpeed,
  onExit,
}: {
  view: DrillView;
  onSpeed: (step: 1 | -1) => void;
  onExit: () => void;
}) {
  const i = DRILL_RATES.indexOf(view.rate);
  return (
    <div
      data-testid="drill-hud"
      className="pointer-events-auto mx-auto flex w-full max-w-md flex-col items-center gap-1"
      style={{ textShadow: '0 1px 6px rgba(0,0,0,0.9)' }}
    >
      <p data-testid="drill-part" className="max-w-full truncate text-xs tabular-nums text-[#F4F2ED]/75">
        Drill ·{' '}
        <span className="font-bold" style={{ color: STEM_THEMES[view.stem].accent }}>
          {STEM_LABELS[view.stem]}
        </span>{' '}
        <span className="font-mono text-[11px]">{view.label}</span>
      </p>
      <div className="flex w-full items-center justify-center gap-1.5">
        <button type="button" tabIndex={-1} aria-label="Slower" disabled={i <= 0} onClick={() => onSpeed(-1)} className={button}>
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="w-11 text-center text-sm font-bold tabular-nums text-[#FFD86B]">{percent(view.rate)}</span>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Faster"
          disabled={i >= DRILL_RATES.length - 1}
          onClick={() => onSpeed(1)}
          className={button}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" tabIndex={-1} aria-label="Leave drill" onClick={onExit} className={button}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <p role="status" className="font-mono text-[11px] text-[#F4F2ED]/70">
        {view.last?.share == null
          ? `Hit ${percent(DRILL_PASS)} of a pass to speed up`
          : `Pass ${view.pass - 1}: ${percent(view.last.share)} ${view.last.strays > 0 ? `clean, ${view.last.strays} stray ${view.last.strays === 1 ? 'tap' : 'taps'}` : 'hit'}`}
        {view.rate < 1 && ' · tape speed'}
      </p>
    </div>
  );
}

/** Shown once the section is clean at full speed. */
export function DrillCleared({
  label,
  onPlaySong,
  onAgain,
  onExit,
}: {
  label: string;
  onPlaySong: () => void;
  onAgain: () => void;
  onExit: () => void;
}) {
  const quiet =
    'flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-[#1D222B] px-3 text-sm font-semibold text-[#F4F2ED] hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]';
  return (
    <div
      role="dialog"
      aria-label="Section cleared"
      data-testid="drill-cleared"
      className="fixed inset-0 z-[25] flex items-center justify-center bg-black/60 px-5"
    >
      <div className="sheet-in w-full max-w-sm space-y-3 rounded-3xl bg-[#13171E] p-5 text-center ring-1 ring-[#63D9C9]/40">
        <p className="text-2xl font-bold text-[#63D9C9]">Section cleared!</p>
        <p className="text-sm text-[#F4F2ED]/70">{label} is clean at full speed. Take it into the whole song.</p>
        <button
          type="button"
          onClick={onPlaySong}
          className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#F4F2ED] text-sm font-semibold text-[#0B0D10] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
        >
          <Play className="h-4 w-4 fill-current" aria-hidden="true" />
          Play the full song
        </button>
        <div className="flex gap-2">
          <button type="button" onClick={onAgain} className={quiet}>
            Loop again
          </button>
          <button type="button" onClick={onExit} className={quiet}>
            Song menu
          </button>
        </div>
      </div>
    </div>
  );
}
