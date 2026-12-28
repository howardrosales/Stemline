/**
 * Live score panel. Written to imperatively from the game loop so scoring never
 * causes a React re-render during play.
 */
import { Ref, useImperativeHandle, useRef } from 'react';
import { paceAt } from '../audio/runRecords';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { RunScorer, streakStep } from '../game/scoring/scorer';
import { StemId } from '../game/types';

export interface RunHudHandle {
  update(scorer: RunScorer, time: number, bestPace: readonly number[] | null): void;
  callout(text: string, color: string): void;
}

const format = (n: number) => n.toLocaleString('en-US');

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

/** The thin bar on a stem chip: lock meter while charging, countdown once locked. */
export function paintStemMeter(
  el: HTMLElement | null | undefined,
  scorer: RunScorer | null,
  stem: StemId,
  time: number
): void {
  if (!el) return;
  let fill = 0;
  let locked = false;
  if (scorer) {
    locked = scorer.isLocked(stem, time);
    fill = locked
      ? (scorer.lockedUntil[stem] - time) / scorer.lockSec
      : scorer.charge[stem] / scorer.need[stem];
  }
  const width = `${Math.round(Math.max(0, Math.min(1, fill)) * 100)}%`;
  if (el.style.width !== width) el.style.width = width;
  const state = locked ? 'locked' : 'charging';
  if (el.dataset.meter !== state) {
    el.dataset.meter = state;
    el.style.background = STEM_THEMES[stem].accent;
    el.style.opacity = locked ? '1' : '0.5';
    if (el.parentElement) {
      el.parentElement.style.boxShadow = locked ? `0 0 8px ${STEM_THEMES[stem].accent}` : 'none';
    }
  }
}

export function RunHud({ ref }: { ref: Ref<RunHudHandle> }) {
  const scoreRef = useRef<HTMLDivElement>(null);
  const multRef = useRef<HTMLSpanElement>(null);
  const streakRef = useRef<HTMLSpanElement>(null);
  const paceRef = useRef<HTMLDivElement>(null);
  const calloutRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(
    ref,
    () => ({
      update(scorer, time, bestPace) {
        const t = Math.max(0, time);
        const mult = scorer.multiplier(t);
        setText(scoreRef.current, format(scorer.score));
        setText(multRef.current, `×${mult}`);
        if (multRef.current) {
          const hot = mult > streakStep(scorer.streak);
          multRef.current.style.color = scorer.isFullBand(t) ? '#FFD86B' : hot ? '#63D9C9' : '#F4F2ED';
        }
        setText(
          streakRef.current,
          scorer.isFullBand(t) ? 'FULL BAND' : `${scorer.streak} streak`
        );

        const pace = paceRef.current;
        if (pace) {
          const best = bestPace ? paceAt(bestPace, t) : null;
          if (best === null) {
            setText(pace, '');
          } else {
            const diff = scorer.score - best;
            setText(pace, `${diff >= 0 ? '▲ +' : '▼ −'}${format(Math.abs(diff))} vs best`);
            pace.style.color = diff >= 0 ? '#63D9C9' : '#FF8A7C';
          }
        }
      },
      callout(text, color) {
        const el = calloutRef.current;
        if (!el) return;
        el.textContent = text;
        el.style.color = color;
        el.getAnimations?.().forEach((a) => a.cancel());
        el.animate?.(
          [
            { opacity: 0, transform: 'translateY(6px) scale(0.92)' },
            { opacity: 1, transform: 'translateY(0) scale(1)', offset: 0.12 },
            { opacity: 1, offset: 0.75 },
            { opacity: 0, transform: 'translateY(-6px)' },
          ],
          { duration: 1500, easing: 'ease-out' }
        );
      },
    }),
    []
  );

  return (
    <div
      data-testid="run-hud"
      className="mx-auto flex w-full max-w-md flex-col items-center gap-1 lg:absolute lg:left-5 lg:top-32 lg:mx-0 lg:w-56 lg:items-start"
      style={{ textShadow: '0 1px 6px rgba(0,0,0,0.9)' }}
    >
      <div className="flex w-full items-baseline justify-center gap-3 lg:flex-col lg:items-start lg:gap-1">
        <div
          ref={scoreRef}
          data-testid="hud-score"
          className="text-2xl font-bold leading-none tabular-nums text-[#F4F2ED] lg:text-4xl"
        >
          0
        </div>
        <div className="flex items-baseline gap-2 font-mono text-xs">
          <span ref={multRef} data-testid="hud-multiplier" className="text-base font-semibold tabular-nums">
            ×1
          </span>
          <span ref={streakRef} className="tabular-nums text-[#F4F2ED]/65">
            0 streak
          </span>
        </div>
        <div ref={paceRef} className="font-mono text-[11px] tabular-nums" />
      </div>
      <div
        ref={calloutRef}
        role="status"
        className="h-5 whitespace-nowrap font-mono text-xs font-semibold uppercase tracking-[0.14em] opacity-0"
      />
    </div>
  );
}
