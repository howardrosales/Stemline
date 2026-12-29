import { ReactNode, useEffect, useRef, useState } from 'react';
import {
  FolderUp,
  Loader2,
  Play,
  Settings,
  Target,
  Trash2,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { RecordsMap, recordFor, recordKey } from '../audio/runRecords';
import { DrillSpot, savedSpots } from '../game/meta/practice';
import { WeakSpots } from './WeakSpots';
import { TierPrefs, playTier, unlockedTier } from '../audio/tierPrefs';
import { HighwaySong } from '../game/types';
import { bundleArrangements } from '../game/tierEvents';
import { TIER_COLORS, TIER_NAMES, Tier } from '../game/tiers';
import { TierPicker } from './TierPicker';
import { PlayableSongBundle, RealStemSongBundle } from '../audio/stemSynth';
import { DEMO_SONGS } from '../game/demoSongs';
import { levelRangeLabel } from '../game/meta/grade';
import { SPATIAL_STEM_ORDER } from '../game/types';
import { LibraryPanel } from './LibraryPanel';
import { SongRecordLine } from './SongRecordLine';
import { TaskTray } from './TaskTray';

export type MenuTab = 'mine' | 'library';

export interface ImportOutcome {
  ok: boolean;
  message: string;
}

interface SongMenuProps {
  tab: MenuTab;
  onTabChange: (tab: MenuTab) => void;
  importedBundles: RealStemSongBundle[];
  libraryReady: boolean;
  currentBundle: PlayableSongBundle;
  decodingId: string | null;
  decodingTitle: string | null;
  previewPaused: boolean;
  muted: boolean;
  bundleLoading: boolean;
  bundleError: string | null;
  records: RecordsMap;
  bestMissesMap: Record<string, number>;
  onUnlockAudio: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
  onImportClick: () => void;
  onImportFiles: (files: FileList | File[]) => Promise<ImportOutcome>;
  onPreview: (e: React.MouseEvent, bundle: PlayableSongBundle) => void;
  onSelect: (bundle: PlayableSongBundle) => void;
  onStats: (songId: string) => void;
  onPlay: (bundle: PlayableSongBundle) => void;
  /** Starts a drill on one of a song's saved weak spots. */
  onDrill: (bundle: PlayableSongBundle, spot: DrillSpot) => void;
  onDelete: (e: React.MouseEvent, songId: string) => void;
  /** The song has started: play the exit and take no more input. */
  leaving: boolean;
  /** Rating, streak and daily goals, shown in the header. */
  playerChip: ReactNode;
  tierPrefs: TierPrefs;
  /** The chart of a bundle at its picked tier. */
  arranged: (bundle: PlayableSongBundle) => HighwaySong;
  onChooseTier: (bundle: PlayableSongBundle, tier: Tier) => void;
}

function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  return `${Math.floor(clamped / 60)}:${(clamped % 60).toString().padStart(2, '0')}`;
}

const iconButton =
  'flex h-11 w-10 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#E5A93C] sm:w-11';
const headerButton =
  'flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl bg-[#14181F]/90 text-xs font-medium text-[#F4F2ED]/85 ring-1 ring-[#F4F2ED]/10 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]';

export function SongMenu(props: SongMenuProps) {
  const {
    tab,
    onTabChange,
    importedBundles,
    currentBundle,
    decodingId,
    bundleLoading,
    bundleError,
    muted,
  } = props;
  const [dragActive, setDragActive] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  // The picked song grows its weak-spot buttons: bring them into view, without
  // pushing the top of its row off the list.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector('[data-weak-spots]')?.parentElement;
    if (!list || !row) return;
    const box = list.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const down = rect.bottom - box.bottom;
    // A row taller than the list shows its foot: the buttons are the point.
    if (down > 0) list.scrollTop += rect.height > box.height ? down : Math.min(down, rect.top - box.top);
  }, [currentBundle.song.id, tab, props.libraryReady]);
  // Deleting takes two taps: the bin sits right where thumbs scroll.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => clearTimeout(timer);
  }, [confirmDeleteId]);

  const renderRow = (bundle: PlayableSongBundle, removable: boolean) => {
    const { song } = bundle;
    const stemCount = SPATIAL_STEM_ORDER.filter((stem) => song.stems[stem].length > 0).length;
    const isCurrent = currentBundle.song.id === song.id;
    const isDecodingThis = decodingId === song.id;
    const isPreviewInactive = isCurrent && (props.previewPaused || muted);
    const confirming = confirmDeleteId === song.id;
    // Level and bests describe the tier that Play will start.
    const chart = props.arranged(bundle);
    // The picked song shows its spots as buttons; the others just say they have some.
    const spots = savedSpots(chart, recordFor(props.records, chart)?.weak);
    const open = spots.filter((spot) => !spot.drilled);

    return (
      <li
        key={song.id}
        className={`transition-colors ${
          isCurrent ? 'bg-[#1B222D] ring-1 ring-inset ring-[#E5A93C]/45' : 'hover:bg-[#161B23]'
        }`}
      >
        <div className="flex min-h-[64px] items-center gap-0.5 pl-2 pr-1">
          <button
            type="button"
            disabled={bundleLoading}
            data-preview-toggle={song.id}
            aria-label={
              isCurrent
                ? isPreviewInactive
                  ? `Restart preview of ${song.title}`
                  : `Pause preview of ${song.title}`
                : `Preview ${song.title}`
            }
            aria-pressed={isCurrent && !isPreviewInactive}
            onClick={(e) => props.onPreview(e, bundle)}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
              isCurrent
                ? isPreviewInactive
                  ? 'bg-[#E5A93C]/20 text-[#E5A93C] ring-1 ring-[#E5A93C]/45'
                  : 'bg-[#E5A93C] text-[#0B0D10]'
                : 'bg-[#1B212B] text-[#F4F2ED]/65 hover:text-[#F4F2ED]'
            }`}
          >
            {isDecodingThis ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : isPreviewInactive ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            disabled={bundleLoading}
            data-select-song={song.id}
            aria-pressed={isCurrent}
            onClick={() => props.onSelect(bundle)}
            className="min-w-0 flex-1 self-stretch px-2 py-2 text-left disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <div className="truncate text-sm font-semibold text-[#F4F2ED]">{song.title}</div>
            <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums leading-tight text-[#F4F2ED]/55">
              <span className="text-[#F4F2ED]/80">{levelRangeLabel(chart)}</span>
              {chart.tier && (
                <span className="font-semibold" style={{ color: TIER_COLORS[chart.tier] }}>
                  {' '}
                  {TIER_NAMES[chart.tier]}
                </span>
              )}{' '}
              · {stemCount} stems ·{' '}
              {Math.round(song.bpm)} bpm · {formatClock(song.duration)}
            </div>
            <SongRecordLine song={chart} records={props.records} bestMissed={props.bestMissesMap[recordKey(chart)]} />
            {!isCurrent && open.length > 0 && (
              <div
                data-weak-hint={song.id}
                className="mt-1 flex items-center gap-1 text-[11px] leading-tight text-[#F4F2ED]/60"
              >
                <Target className="h-3 w-3 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                <span className="truncate">
                  {open.length === 1 ? '1 weak spot' : `${open.length} weak spots`} to practise
                </span>
              </div>
            )}
          </button>

          <button
            type="button"
            aria-label={`Stats and achievements for ${song.title}`}
            title="Stats and achievements"
            data-stats-song={song.id}
            onClick={(e) => {
              e.currentTarget.blur();
              props.onStats(song.id);
            }}
            className={`${iconButton} text-[#E5A93C]/80 hover:bg-[#232A36] hover:text-[#E5A93C]`}
          >
            <Trophy className="h-4 w-4" aria-hidden="true" />
          </button>

          {/* On phones the big Play button below covers this, so titles get the room. */}
          <button
            type="button"
            aria-label={`Play ${song.title}`}
            data-play-song={song.id}
            disabled={bundleLoading}
            onClick={() => props.onPlay(bundle)}
            className={`${iconButton} max-sm:hidden side:max-lg:hidden text-[#F4F2ED]/75 hover:bg-[#232A36] hover:text-[#F4F2ED]`}
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
          </button>

          {removable && (
            <button
              type="button"
              aria-label={confirming ? `Confirm delete ${song.title}` : `Delete ${song.title}`}
              data-delete-song={song.id}
              disabled={bundleLoading}
              onClick={(e) => {
                if (!confirming) {
                  setConfirmDeleteId(song.id);
                  return;
                }
                setConfirmDeleteId(null);
                props.onDelete(e, song.id);
              }}
              className={`${iconButton} ${
                confirming
                  ? 'bg-[#E05A47] text-[11px] font-bold text-[#0B0D10]'
                  : 'text-[#F4F2ED]/45 hover:bg-[#2C1A19] hover:text-[#E05A47]'
              }`}
            >
              {confirming ? 'Sure?' : <Trash2 className="h-4 w-4" aria-hidden="true" />}
            </button>
          )}
        </div>

        {isCurrent && spots.length > 0 && (
          <div data-weak-spots={song.id} className="px-2 pb-2">
            {/* Short screens keep the height for the buttons; their labels say what they are. */}
            <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium leading-tight text-[#F4F2ED]/55 compact:hidden">
              <Target className="h-3 w-3 shrink-0 text-[#E5A93C]" aria-hidden="true" />
              {spots.length === 1 ? 'Weak spot' : 'Weak spots'} · tap to practise
            </p>
            <WeakSpots spots={spots} disabled={bundleLoading} onDrill={(spot) => props.onDrill(bundle, spot)} />
          </div>
        )}
      </li>
    );
  };

  const currentTiers = bundleArrangements(currentBundle).available;

  const sectionTitle =
    'flex items-center justify-between px-1 pb-1.5 text-xs font-medium text-[#F4F2ED]/50 short:side:hidden';
  const listClass = 'divide-y divide-[#F4F2ED]/6 overflow-hidden rounded-xl bg-[#0B0D10]/70';

  return (
    // Covers the whole screen so a file can be dropped anywhere; where there is
    // room, its contents keep to one side or the bottom and the highway shows.
    <div
      inert={props.leaving}
      data-menu-state={props.leaving ? 'leaving' : 'open'}
      className={`song-menu fixed inset-0 z-20 flex flex-col bg-[#0B0D10]/80 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] side:items-start side:bg-transparent sheet:justify-between sheet:bg-transparent ${
        props.leaving ? 'pointer-events-none' : ''
      }`}
      onPointerDown={props.onUnlockAudio}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) {
          onTabChange('mine');
          void props.onImportFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Side layout: a solid column that melts into the highway beside it. */}
      <div
        aria-hidden="true"
        className="menu-rail pointer-events-none absolute inset-y-0 left-0 -z-10 hidden w-[calc(var(--menu-side)+env(safe-area-inset-left))] bg-[#0B0D10] side:block"
      >
        <div className="absolute inset-y-0 left-full w-7 bg-gradient-to-r from-[#0B0D10] to-transparent" />
      </div>

      <header className="menu-header mx-auto flex w-full max-w-2xl side:mx-0 side:w-[var(--menu-side)] side:!px-3 side:!pt-[max(0.75rem,env(safe-area-inset-top))] short:side:!pt-2 shrink-0 items-center justify-between gap-2 px-3 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6 sm:pt-6 sheet:bg-gradient-to-b sheet:from-[#0B0D10]/90 sheet:to-transparent">
        <svg
          width="132"
          height="32"
          viewBox="0 0 148 36"
          role="img"
          aria-label="Stemline"
          className="shrink-0 max-[389px]:h-6 max-[389px]:w-[99px] side:h-6 side:w-[99px]"
        >
          <line x1="2" y1="31" x2="146" y2="31" stroke="#F4F2ED" strokeOpacity="0.2" strokeWidth="1.5" />
          <line x1="2" y1="31" x2="54" y2="31" stroke="#E5A93C" strokeWidth="2.5" strokeLinecap="round" />
          <text
            x="2"
            y="23"
            fill="#F4F2ED"
            fontFamily="Archivo, system-ui, sans-serif"
            fontWeight="700"
            fontSize="24"
            letterSpacing="-0.03em"
          >
            Stemline
          </text>
        </svg>

        {props.playerChip}

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label={muted ? 'Unmute preview audio' : 'Mute preview audio'}
            onClick={props.onToggleMute}
            className={headerButton}
          >
            {muted ? (
              <VolumeX className="h-[18px] w-[18px] text-[#E05A47]" aria-hidden="true" />
            ) : (
              <Volume2 className="h-[18px] w-[18px]" aria-hidden="true" />
            )}
          </button>
          <button type="button" aria-label="Settings" onClick={props.onOpenSettings} className={`${headerButton} sm:px-3`}>
            <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
            <span className="hidden sm:inline side:hidden">Settings</span>
          </button>
        </div>
      </header>

      {/* Grows to full height while typing, so the on-screen keyboard cannot bury the search.
          It shrinks back late, so a tap that ends the typing still lands on its button. */}
      <main className="menu-body mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col justify-center sm:px-6 sm:py-3 side:mx-0 side:w-[var(--menu-side)] side:!px-3 side:!pb-3 side:!pt-0 short:side:!pb-2 sheet:max-w-none sheet:!p-0 sheet:grow-0 sheet:basis-[var(--menu-sheet)] sheet:transition-[flex-basis] sheet:delay-300 sheet:duration-150 sheet:has-[input:focus]:basis-full sheet:has-[input:focus]:delay-0">
        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-2xl bg-[#11151C]/95 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ring-1 transition-colors sm:max-h-[760px] sm:rounded-2xl sm:p-5 side:max-h-none side:!rounded-2xl side:!p-3 short:side:!p-2 sheet:max-h-none sheet:!rounded-b-none sheet:sm:!px-[max(1.25rem,calc(50%-21rem))] ${
            dragActive ? 'ring-[#E5A93C]' : 'ring-[#F4F2ED]/10'
          }`}
        >
          <div role="tablist" aria-label="Song source" className="grid shrink-0 grid-cols-2 gap-1 rounded-xl bg-[#0B0D10] p-1">
            {(
              [
                ['mine', 'My songs'],
                ['library', 'Shared library'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => onTabChange(id)}
                className={`min-h-[40px] short:side:min-h-[32px] rounded-lg text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                  tab === id ? 'bg-[#232934] text-[#F4F2ED]' : 'text-[#F4F2ED]/55 hover:text-[#F4F2ED]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'mine' ? (
            <div role="tabpanel" className="mt-3 flex min-h-0 flex-1 flex-col short:side:mt-2">
              <button
                type="button"
                onClick={props.onImportClick}
                className="flex min-h-[52px] w-full shrink-0 items-center gap-3 rounded-xl border border-dashed sheet:min-h-[44px] sheet:py-1 short:side:mt-0 short:side:min-h-[38px] short:side:py-1 border-[#F4F2ED]/20 bg-[#171C25] px-4 py-2 text-left transition-colors hover:bg-[#1E242E] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <FolderUp className="h-4 w-4 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-[#F4F2ED]">Add .zip from this device</span>
                  <span className="block truncate text-xs text-[#F4F2ED]/55 short:side:hidden">
                    {dragActive ? 'Drop files to add them' : 'Stays private on this device'}
                  </span>
                </span>
              </button>

              <div ref={listRef} className="scroll-slim -mr-2 mt-3 short:side:mt-2 min-h-0 flex-1 overflow-y-auto pr-2">
                {importedBundles.length > 0 && (
                  <section aria-label="Saved tracks" className="mb-4">
                    <div className={sectionTitle}>
                      <span>Saved tracks</span>
                      <span className="font-mono tabular-nums">{importedBundles.length}</span>
                    </div>
                    <ul className={listClass}>{importedBundles.map((b) => renderRow(b, true))}</ul>
                  </section>
                )}
                <section aria-label="Built-in tracks">
                  <div className={sectionTitle}>
                    <span>{importedBundles.length > 0 ? 'Built-in tracks' : 'Tracks'}</span>
                    {!props.libraryReady && <span className="font-mono text-[11px]">Loading saved songs…</span>}
                  </div>
                  <ul className={listClass}>{DEMO_SONGS.map((b) => renderRow(b, false))}</ul>
                </section>
              </div>
            </div>
          ) : (
            <LibraryPanel
              savedTracks={importedBundles}
              savedReady={props.libraryReady}
              onImport={(file) => props.onImportFiles([file])}
            />
          )}

          {/* Under both tabs, so work in the background is never out of sight. */}
          <TaskTray />

          {bundleError && (
            <p role="alert" className="mt-2 shrink-0 text-xs text-[#E05A47]">
              {bundleError}
            </p>
          )}

          <TierPicker
            key={currentBundle.song.id}
            className="mt-3 shrink-0 short:side:mt-2"
            available={currentTiers}
            unlocked={unlockedTier(props.tierPrefs, currentBundle.song.id)}
            selected={playTier(props.tierPrefs, currentBundle.song.id, currentTiers)}
            disabled={bundleLoading}
            onChoose={(tier) => props.onChooseTier(currentBundle, tier)}
          />

          <button
            type="button"
            data-start="true"
            data-testid="start-game"
            disabled={bundleLoading}
            onClick={() => props.onPlay(currentBundle)}
            className="mt-3 flex min-h-[52px] short:side:mt-2 short:side:min-h-[42px] short:side:py-2 w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-[#F4F2ED] px-4 py-3 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-white disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            {decodingId && bundleLoading ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
            )}
            <span className="truncate">
              {props.decodingTitle ? `Preparing ${props.decodingTitle}…` : `Play · ${currentBundle.song.title}`}
            </span>
          </button>
        </div>
      </main>
    </div>
  );
}
