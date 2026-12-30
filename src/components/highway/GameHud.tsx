import type { RefObject } from 'react';
import { ArrowLeft, Pause, Play, RotateCcw, Settings, Volume2, VolumeX } from 'lucide-react';
import type { RunScorer } from '../../game/scoring/scorer';
import { TIER_COLORS, TIER_NAMES } from '../../game/tiers';
import { EngineState, GamePhase, SPATIAL_STEM_ORDER, STEM_LABELS, StemId } from '../../game/types';
import { PracticeHud } from '../PracticeHud';
import type { DrillView, GameSession } from '../../session/gameSession';
import { RunHud, RunHudHandle, paintStemMeter } from '../RunHud';

interface GameHudProps {
  title: string;
  tier: EngineState['song']['tier'];
  scrollSpeed: number;
  phase: GamePhase;
  muted: boolean;
  drillView: DrillView | null;
  availableStems: StemId[];
  activeStem: StemId;
  duckedMap: Record<StemId, boolean>;
  timeDisplayRef: RefObject<HTMLSpanElement | null>;
  meterRefs: RefObject<Partial<Record<StemId, HTMLSpanElement | null>>>;
  hudRef: RefObject<RunHudHandle | null>;
  scorerRef: RefObject<RunScorer | null>;
  bestPaceRef: RefObject<number[] | null>;
  session: Pick<GameSession, 'state'>;
  onExit: () => void;
  onRestart: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
  onSwitchStem: (stem: StemId) => void;
  onDrillSpeed: (step: 1 | -1) => void;
}

/** Compact top strip for gameplay, leaving the whole highway unobstructed. */
export function GameHud({
  title,
  tier,
  scrollSpeed,
  phase,
  muted,
  drillView,
  availableStems,
  activeStem,
  duckedMap,
  timeDisplayRef,
  meterRefs,
  hudRef,
  scorerRef,
  bestPaceRef,
  session,
  onExit,
  onRestart,
  onTogglePause,
  onToggleMute,
  onOpenSettings,
  onSwitchStem,
  onDrillSpeed,
}: GameHudProps) {
  return (
    <div className="hud-enter pointer-events-none fixed inset-x-0 top-0 z-20 flex flex-col gap-2 px-3 pt-2.5 sm:px-5 sm:pt-3">
      {/* Row 1: Back to songs + quiet track info + top-right controls (Restart, Pause/Resume toggle, Mute, Settings) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Back to songs"
            data-testid="hud-back"
            onClick={(e) => {
              e.currentTarget.blur();
              onExit();
            }}
            className="pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <div className="flex min-w-0 items-center gap-2 text-xs text-[#F4F2ED]/75 max-sm:flex-col max-sm:items-start max-sm:gap-0">
            <span className="max-w-full truncate font-semibold text-[#F4F2ED]">{title}</span>
            <span aria-hidden="true" className="text-[#F4F2ED]/30 max-sm:hidden">·</span>
            {tier && (
              <span
                data-testid="hud-tier"
                className="font-semibold"
                style={{ color: TIER_COLORS[tier] }}
              >
                {TIER_NAMES[tier]}
              </span>
            )}
            <span ref={timeDisplayRef} className="font-mono tabular-nums text-[#F4F2ED]/65">
              0:00
            </span>
            <span aria-hidden="true" className="hidden text-[#F4F2ED]/30 sm:inline">·</span>
            <span className="hidden font-mono tabular-nums text-[#F4F2ED]/50 sm:inline">
              {scrollSpeed.toFixed(1)}×
            </span>
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Restart"
            data-testid="hud-restart"
            onClick={(e) => {
              e.currentTarget.blur();
              onRestart();
            }}
            className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            tabIndex={-1}
            disabled={phase === 'ended'}
            aria-label={phase === 'paused' ? 'Resume' : 'Pause'}
            aria-pressed={phase === 'paused'}
            data-testid="hud-pause-toggle"
            onClick={(e) => {
              e.currentTarget.blur();
              onTogglePause();
            }}
            className={`flex h-10 w-10 items-center justify-center rounded-md transition-colors disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
              phase === 'paused'
                ? 'bg-[#F4F2ED] text-[#0B0D10] hover:bg-white'
                : 'bg-[#14181F]/90 text-[#F4F2ED]/80 hover:bg-[#1E242E] hover:text-[#F4F2ED]'
            }`}
          >
            {phase === 'paused' ? (
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            ) : (
              <Pause className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMute();
            }}
            className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            {muted ? (
              <VolumeX className="h-4 w-4 text-[#E05A47]" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Settings"
            data-testid="hud-settings"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenSettings();
            }}
            className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Row 2: Spatial Stem-Switcher Chips. A drill is on one part, so it has none. */}
      {!drillView && (
        <div
          role="tablist"
          aria-label="Switch instrument stem"
          className="pointer-events-auto mx-auto grid w-full max-w-md grid-cols-5 gap-1.5"
        >
          {SPATIAL_STEM_ORDER.map((stem, idx) => {
            const exists = availableStems.includes(stem);
            if (!exists) {
              return <div key={stem} className="min-h-[40px]" aria-hidden="true" />;
            }
            const isSelected = activeStem === stem;
            const isStemDucked = duckedMap[stem];
            return (
              <button
                key={stem}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={isSelected}
                aria-label={`${STEM_LABELS[stem]}${isStemDucked ? ' (ducked)' : ''}`}
                data-stem-chip={stem}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSwitchStem(stem);
                }}
                className={`flex min-h-[40px] flex-col items-center justify-center rounded-md px-1 text-center transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                  isSelected
                    ? isStemDucked
                      ? 'bg-[#2C1A19] text-[#F4F2ED] ring-1 ring-[#E05A47]/80'
                      : 'bg-[#F4F2ED] text-[#0B0D10]'
                    : isStemDucked
                      ? 'bg-[#171920]/90 text-[#E05A47]/80 ring-1 ring-[#E05A47]/35 hover:text-[#E05A47]'
                      : 'bg-[#14181F]/90 text-[#F4F2ED]/70 hover:bg-[#1E242E] hover:text-[#F4F2ED]'
                }`}
              >
                <span
                  className={`whitespace-nowrap text-[11px] font-semibold leading-tight ${
                    isStemDucked && !isSelected ? 'line-through' : ''
                  }`}
                >
                  {STEM_LABELS[stem]}
                </span>
                <span
                  className={`hidden font-mono text-[9px] leading-tight sm:block ${
                    isSelected && !isStemDucked ? 'text-[#0B0D10]/55' : 'text-[#F4F2ED]/35'
                  }`}
                >
                  {idx + 1}
                </span>
                <span className="mt-0.5 block h-[3px] w-4/5 rounded-full bg-[#808890]/35">
                  <span
                    ref={(el) => {
                      meterRefs.current[stem] = el;
                      paintStemMeter(el, scorerRef.current, stem, Math.max(0, session.state.songTime));
                    }}
                    className="block h-full w-0 rounded-full"
                  />
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Row 3: live score (hidden behind the results card once the song ends) */}
      {drillView && <PracticeHud view={drillView} onSpeed={onDrillSpeed} onExit={onExit} />}
      <div className={phase === 'ended' || drillView ? 'hidden' : 'contents'}>
        <RunHud
          ref={(handle) => {
            hudRef.current = handle;
            if (handle && scorerRef.current) {
              handle.update(scorerRef.current, Math.max(0, session.state.songTime), bestPaceRef.current);
            }
          }}
        />
      </div>
    </div>
  );
}
