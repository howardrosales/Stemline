import type { RefObject } from 'react';
import { X } from 'lucide-react';
import { ScrollPrefs, forgetSongSpeed } from '../../game/meta/scrollSpeed';
import type { EngineState, GamePhase, LaneCount } from '../../game/types';

interface SettingsModalProps {
  phase: GamePhase;
  song: EngineState['song'];
  songDefaultSpeed: number;
  scrollSpeed: number;
  scrollPrefs: ScrollPrefs;
  scrollPrefsRef: RefObject<ScrollPrefs>;
  laneCount: LaneCount;
  inputOffsetMs: number;
  latencySync: boolean;
  latencyMs: number | undefined;
  venueMotion: boolean;
  sectionFlow: boolean;
  commitScrollPrefs: (next: ScrollPrefs) => void;
  onScrollSpeed: (speed: number) => void;
  onLaneCount: (count: LaneCount) => void;
  onInputOffset: (ms: number) => void;
  onToggleLatencySync: () => void;
  onToggleVenueMotion: () => void;
  onToggleSectionFlow: () => void;
  onOpenScripts: () => void;
  onSongMenu: () => void;
  onClose: () => void;
}

/** Settings dialog, shared by the song menu and gameplay. */
export function SettingsModal({
  phase,
  song,
  songDefaultSpeed,
  scrollSpeed,
  scrollPrefs,
  scrollPrefsRef,
  laneCount,
  inputOffsetMs,
  latencySync,
  latencyMs,
  venueMotion,
  sectionFlow,
  commitScrollPrefs,
  onScrollSpeed,
  onLaneCount,
  onInputOffset,
  onToggleLatencySync,
  onToggleVenueMotion,
  onToggleSectionFlow,
  onOpenScripts,
  onSongMenu,
  onClose,
}: SettingsModalProps) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 px-5"
      onClick={onClose}
    >
      <div
        className="scroll-slim max-h-[92dvh] w-full max-w-sm overflow-y-auto rounded-xl bg-[#13171E] p-6 ring-1 ring-[#F4F2ED]/12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight text-[#F4F2ED]">Settings</h2>
          <button
            type="button"
            aria-label="Close settings"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <label htmlFor="scroll-speed-input" className="font-medium text-[#F4F2ED]/85">
                Scroll speed
              </label>
              <span className="font-mono tabular-nums text-[#E5A93C]">
                {scrollSpeed.toFixed(1)}×
              </span>
            </div>
            <input
              id="scroll-speed-input"
              type="range"
              min="0.6"
              max="2.2"
              step="0.1"
              value={scrollSpeed}
              onChange={(e) => onScrollSpeed(parseFloat(e.target.value))}
              className="console-slider"
            />
            <div data-testid="scroll-speed-info" className="text-[11px] leading-snug text-[#F4F2ED]/45">
              <p>
                {scrollPrefs.all !== null
                  ? 'Same speed for every song.'
                  : scrollPrefs.bySong[song.id] !== undefined
                    ? `Your speed for “${song.title}”, saved.`
                    : `Default for “${song.title}”.`}{' '}
                Song default: {songDefaultSpeed.toFixed(1)}× (from {Math.round(song.bpm)} bpm).
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {scrollPrefs.all === null && scrollPrefs.bySong[song.id] !== undefined && (
                  <button
                    type="button"
                    onClick={() => commitScrollPrefs(forgetSongSpeed(scrollPrefsRef.current, song.id))}
                    className="min-h-[32px] rounded-md bg-[#1D222B] px-2.5 font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37]"
                  >
                    Reset to default
                  </button>
                )}
                <button
                  type="button"
                  aria-pressed={scrollPrefs.all !== null}
                  onClick={() =>
                    commitScrollPrefs({
                      ...scrollPrefsRef.current,
                      all: scrollPrefsRef.current.all === null ? scrollSpeed : null,
                    })
                  }
                  className="min-h-[32px] rounded-md bg-[#1D222B] px-2.5 font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37]"
                >
                  {scrollPrefs.all === null
                    ? `Use ${scrollSpeed.toFixed(1)}× for every song`
                    : 'Go back to per-song speeds'}
                </button>
              </div>
            </div>
          </div>

          <div>
            <div className="mb-2 text-xs font-medium text-[#F4F2ED]/85">Lanes</div>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0C0F14] p-1">
              {([4, 5] as const).map((count) => {
                const selected = laneCount === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => onLaneCount(count)}
                    className={`min-h-[40px] rounded-md text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                      selected
                        ? 'bg-[#232934] text-[#F4F2ED]'
                        : 'text-[#F4F2ED]/55 hover:text-[#F4F2ED]'
                    }`}
                  >
                    {count} lanes
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <label htmlFor="input-offset-input" className="font-medium text-[#F4F2ED]/85">
                Timing offset
              </label>
              <span className="font-mono tabular-nums text-[#E5A93C]">{inputOffsetMs} ms</span>
            </div>
            <input
              id="input-offset-input"
              type="range"
              min="-150"
              max="150"
              step="5"
              value={inputOffsetMs}
              onChange={(e) => onInputOffset(parseInt(e.target.value, 10))}
              className="console-slider"
            />
            <p className="text-[11px] text-[#F4F2ED]/45">
              Raise it if you keep reading LATE (common with Bluetooth audio).
            </p>
          </div>

          <div>
            <button
              type="button"
              role="switch"
              aria-checked={latencySync}
              onClick={onToggleLatencySync}
              className="flex w-full items-center justify-between text-xs font-medium text-[#F4F2ED]/85"
            >
              Audio latency sync
              <span
                className={`rounded-md px-3 py-1.5 font-semibold tabular-nums ${latencySync ? 'bg-[#232934] text-[#F4F2ED]' : 'bg-[#0C0F14] text-[#F4F2ED]/55'}`}
              >
                {latencySync
                  ? latencyMs
                    ? `Auto · ${latencyMs} ms`
                    : 'Auto'
                  : 'Off'}
              </span>
            </button>
            <p className="mt-1 text-[11px] text-[#F4F2ED]/45">
              Lines notes up with what you hear. Set Timing offset for anything left over.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={venueMotion}
            onClick={onToggleVenueMotion}
            className="flex w-full items-center justify-between text-xs font-medium text-[#F4F2ED]/85"
          >
            Highway animation
            <span
              className={`rounded-md px-3 py-1.5 font-semibold ${venueMotion ? 'bg-[#232934] text-[#F4F2ED]' : 'bg-[#0C0F14] text-[#F4F2ED]/55'}`}
            >
              {venueMotion ? 'On' : 'Off'}
            </span>
          </button>

          <div>
            <button
              type="button"
              role="switch"
              aria-checked={sectionFlow}
              onClick={onToggleSectionFlow}
              className="flex w-full items-center justify-between text-xs font-medium text-[#F4F2ED]/85"
            >
              Section speed-up
              <span
                className={`rounded-md px-3 py-1.5 font-semibold ${sectionFlow ? 'bg-[#232934] text-[#F4F2ED]' : 'bg-[#0C0F14] text-[#F4F2ED]/55'}`}
              >
                {sectionFlow ? 'On' : 'Off'}
              </span>
            </button>
            <p className="mt-1 text-[11px] text-[#F4F2ED]/45">
              The highway moves a little faster in a chorus and eases in a bridge. Timing is unchanged.
            </p>
          </div>

          <details className="text-[11px] leading-relaxed text-[#F4F2ED]/60">
            <summary className="cursor-pointer text-xs font-medium text-[#F4F2ED]/85">
              How scoring works
            </summary>
            <p className="mt-1.5">
              Pocket (±35 ms) 100 · Tight (±65 ms) 80 · Early or Late 50. Chords pay extra.
              Sustains keep paying while you hold: let go early and you keep what you
              earned.
            </p>
            <p className="mt-1">Streaks of 10, 25 and 50 raise the multiplier to ×4.</p>
            <p className="mt-1">
              Clean hits fill a stem&apos;s meter and lock it for a while: +1× per locked stem,
              and +2× more for the full band. A miss drops that stem&apos;s lock.
            </p>
            <p className="mt-1">
              Clean play builds the road over the length of the song: kerbs, guard rails,
              roadside, then Overdrive. What grows beside it comes from how you play. Misses
              wear it back down.
            </p>
          </details>
        </div>

        <div className="mt-6 flex flex-col gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#F4F2ED] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            Done
          </button>
          {phase === 'title' && (
            <button
              type="button"
              onClick={onOpenScripts}
              className="flex min-h-[42px] w-full items-center justify-center rounded-lg bg-[#1D222B] px-3 py-2 text-xs font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              Stem separator scripts
            </button>
          )}
          {phase !== 'title' && (
            <button
              type="button"
              onClick={onSongMenu}
              className="flex min-h-[42px] w-full items-center justify-center rounded-lg bg-[#1D222B] px-3 py-2 text-xs font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              Song menu
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
