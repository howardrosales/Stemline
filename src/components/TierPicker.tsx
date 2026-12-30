/**
 * Standard / Encore / Virtuoso for one song. Hidden when the song has no harder
 * chart. A locked tier can be tapped to see how to open it.
 */
import { useState } from 'react';
import { Lock } from 'lucide-react';
import { UNLOCK_ACCURACY } from '../game/meta/tierPrefs';
import { FULL_PARTICIPATION } from '../game/meta/grade';
import { TIERS, TIER_BLURBS, TIER_COLORS, TIER_NAMES, Tier } from '../game/tiers';

export const unlockRule = (tier: Tier) =>
  `Finish ${TIER_NAMES[(tier - 1) as Tier]} at ${Math.round(UNLOCK_ACCURACY * 100)}% or better (grade A), ` +
  `playing at least ${Math.round(FULL_PARTICIPATION * 100)}% of a full part.`;

export function TierPicker({
  available,
  unlocked,
  selected,
  disabled,
  onChoose,
  className = '',
}: {
  available: readonly Tier[];
  unlocked: Tier;
  selected: Tier;
  disabled?: boolean;
  onChoose: (tier: Tier) => void;
  className?: string;
}) {
  const [asked, setAsked] = useState<Tier | null>(null);
  if (available.length < 2) return null;
  const hint = asked !== null && asked > unlocked ? unlockRule((unlocked + 1) as Tier) : null;

  return (
    <div className={className} data-testid="tier-picker">
      <div
        role="radiogroup"
        aria-label="Chart tier"
        className="grid gap-1 rounded-xl bg-[#0B0D10]/80 p-1 ring-1 ring-[#F4F2ED]/10"
        style={{ gridTemplateColumns: `repeat(${available.length}, minmax(0, 1fr))` }}
      >
        {TIERS.filter((t) => available.includes(t)).map((tier) => {
          const locked = tier > unlocked;
          const on = tier === selected;
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={locked ? `${TIER_NAMES[tier]}, locked` : TIER_NAMES[tier]}
              title={TIER_BLURBS[tier]}
              data-tier={tier}
              disabled={disabled}
              onClick={(e) => {
                e.currentTarget.blur();
                if (locked) {
                  setAsked(tier);
                  return;
                }
                setAsked(null);
                onChoose(tier);
              }}
              className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-semibold transition-colors disabled:opacity-60 short:min-h-[32px] focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                on ? 'bg-[#232934]' : 'hover:bg-[#161B23]'
              }`}
              style={{ color: locked ? 'rgba(244,242,237,0.38)' : TIER_COLORS[tier], opacity: on || locked ? 1 : 0.7 }}
            >
              {locked && <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />}
              <span className="truncate">{TIER_NAMES[tier]}</span>
            </button>
          );
        })}
      </div>
      {hint && (
        <p role="status" className="mt-1 px-1 text-[11px] leading-snug text-[#F4F2ED]/65">
          {hint}
        </p>
      )}
    </div>
  );
}
