/** Saved weak spots as drill buttons, shared by the song menu and the song card. */
import { Check, Play } from 'lucide-react';
import type { DrillSpot, ShownSpot } from '../game/meta/practice';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { STEM_LABELS } from '../game/types';

const describe = (spot: ShownSpot) =>
  `Drill ${STEM_LABELS[spot.stem]} ${spot.section.label}, missed ${spot.misses} of ${spot.total}` +
  (spot.drilled ? ', cleared in a drill' : '');

/**
 * Up to three spots side by side, so they are never taller than one button.
 * A single spot gets the whole width.
 */
export function WeakSpots({
  spots,
  disabled,
  onDrill,
}: {
  spots: readonly ShownSpot[];
  disabled: boolean;
  onDrill: (spot: DrillSpot) => void;
}) {
  const single = spots.length === 1;
  return (
    <ul className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${spots.length}, minmax(0, 1fr))` }}>
      {spots.map((spot) => (
        <li key={`${spot.stem}-${spot.section.index}`} className="min-w-0">
          <button
            type="button"
            data-drill-spot={`${spot.stem}-${spot.section.index}`}
            aria-label={describe(spot)}
            disabled={disabled}
            onClick={() => onDrill({ section: spot.section, stem: spot.stem })}
            className={`flex h-full min-h-[52px] w-full rounded-xl bg-[#F4F2ED]/[0.06] px-2.5 py-1.5 text-left leading-tight ring-1 ring-inset ring-[#F4F2ED]/10 transition-colors hover:bg-[#F4F2ED]/[0.12] active:bg-[#F4F2ED]/[0.16] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
              single ? 'items-center justify-between gap-3' : 'flex-col items-start justify-center'
            }`}
          >
            <span className={`flex min-w-0 max-w-full ${single ? 'items-baseline gap-2' : 'flex-col'}`}>
              <span className="truncate text-xs font-bold" style={{ color: STEM_THEMES[spot.stem].accent }}>
                {STEM_LABELS[spot.stem]}
              </span>
              <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-[#F4F2ED]/85">
                {spot.section.label}
              </span>
            </span>
            <span
              className={`flex items-center gap-1 whitespace-nowrap text-[11px] tabular-nums ${
                spot.drilled ? 'text-[#63D9C9]' : 'text-[#F4F2ED]/55'
              }`}
            >
              {spot.drilled ? (
                <>
                  <Check className="h-3 w-3" aria-hidden="true" />
                  Drilled
                </>
              ) : (
                `${spot.misses}/${spot.total} missed`
              )}
              {single && (
                <span className="ml-1.5 flex h-7 items-center gap-1 rounded-full bg-[#F4F2ED] px-2.5 text-xs font-bold text-[#0B0D10]">
                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                  Drill
                </span>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
