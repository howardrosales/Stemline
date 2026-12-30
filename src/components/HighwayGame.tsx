import { useEffect, useRef } from 'react';
import { defaultScrollSpeed } from '../game/meta/scrollSpeed';
import { setGameplayActive } from '../background/pacing';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { BackendFilesModal } from './BackendFilesModal';
import { Finale } from './Finale';
import { PlayerChip, PlayerSheet } from './PlayerCard';
import { DrillCleared } from './PracticeHud';
import { ResultsScreen } from './ResultsScreen';
import { SongMenu } from './SongMenu';
import { CountdownOverlay, PausedOverlay } from './highway/GameOverlays';
import { GameHud } from './highway/GameHud';
import { SettingsModal } from './highway/SettingsModal';
import { SongCard } from './highway/SongCard';
import { ratingOf } from '../game/meta/records';
import { useBundleDecode } from './highway/useBundleDecode';
import { useEngineRefs } from './highway/useEngineRefs';
import { useFeedback } from './highway/useFeedback';
import { useGameLoop } from './highway/useGameLoop';
import { useKeyboardControls } from './highway/useKeyboardControls';
import { useLibraryStore } from './highway/useLibraryStore';
import { useMenuTransition } from './highway/useMenuTransition';
import { usePlayerSettings } from './highway/usePlayerSettings';
import { usePointerLanes } from './highway/usePointerLanes';
import { useProgress } from './highway/useProgress';
import { useRunScoring } from './highway/useRunScoring';
import { useSavedLibrary } from './highway/useSavedLibrary';
import { useScreenState } from './highway/useScreenState';
import { useSessionHost } from './highway/useSessionHost';
import { useSongImport } from './highway/useSongImport';
import { useSongSelection } from './highway/useSongSelection';
import { useStemUi } from './highway/useStemUi';
import { useTransport } from './highway/useTransport';

/**
 * The game screen. State and behaviour live in the hooks under ./highway; this
 * wires them together and decides what is on screen.
 *
 * The run itself (engine, countdown, held pointers, audio) is owned by the
 * session in ../session, which these hooks connect to the UI.
 *
 * Effects run in hook order: useSessionHost must come before the hooks whose
 * effects start a transition (useSavedLibrary, useGameLoop).
 */
export function HighwayGame() {
  const refs = useEngineRefs();
  const { session, bundleRef, mountRef } = refs;
  const screen = useScreenState(session);
  const library = useLibraryStore();
  const progress = useProgress(refs, library, screen.phase);
  const settings = usePlayerSettings(refs);
  const stemUi = useStemUi(refs);
  const scoring = useRunScoring(refs);
  const feedback = useFeedback(refs, scoring);
  useSessionHost({ refs, library, progress, settings, scoring, feedback, stemUi });
  const bundles = useBundleDecode(refs);
  const selection = useSongSelection({ refs, library, settings, bundles });
  const transport = useTransport({ refs, library, bundles });
  const songImport = useSongImport({ refs, screen, library, bundles, selection });
  const savedLibrary = useSavedLibrary({
    refs,
    library,
    progress,
    settings,
    bundles,
    selection,
    savedLoaded: songImport.savedLoaded,
  });

  const { phase } = screen;
  // Background work keeps out of the way while a run is moving.
  useEffect(() => setGameplayActive(phase === 'playing'), [phase]);

  const timeDisplayRef = useRef<HTMLSpanElement | null>(null);
  useGameLoop({
    refs,
    settings,
    scoring,
    stemUi,
    cancelPreviewDecode: bundles.cancelPreviewDecode,
    timeDisplayRef,
  });

  const inMenu = phase === 'title';
  const menuLingering = useMenuTransition(inMenu, refs.rendererRef, settings.venueMotionRef);

  const {
    menuTab,
    setMenuTab,
    muted,
    countdown: countdownDisplay,
    drill: drillView,
    runResult,
    summaryBest,
    previewPaused,
    finale,
    settingsOpen,
    showBackendFiles,
    setShowBackendFiles,
    playerOpen,
    setPlayerOpen,
    statsSongId,
    setStatsSongId,
  } = screen;
  const { importedBundles, libraryReady, allBundles } = library;
  const { records, bestMissesMap, career, refreshSetlist } = progress;
  const {
    tierPrefs,
    arranged,
    scrollPrefs,
    scrollPrefsRef,
    scrollSpeed,
    commitScrollPrefs,
    changeScrollSpeed,
    laneCount,
    changeLaneCount,
    inputOffsetMs,
    changeInputOffset,
    latencySync,
    toggleLatencySync,
    venueMotion,
    toggleVenueMotion,
    sectionFlow,
    toggleSectionFlow,
  } = settings;
  const { activeStem, availableStems, duckedMap } = stemUi;
  const { scorerRef, bestPaceRef, hudRef, meterRefs } = scoring;
  const { decoding, bundleLoading, bundleError } = bundles;
  const { handlePreviewIconClick, handleRowSelectClick, handleChooseTier } = selection;
  const {
    togglePauseResume,
    resumeGame,
    restartGame,
    goToMenu,
    playBundle,
    openSettings,
    closeSettings,
    handleSwitchStem,
    handleToggleMute,
    changeDrillSpeed,
  } = transport;
  const { fileInputRef, handleTriggerImport, processImportedFiles, handleFileChange } = songImport;
  const { rechartingId, handleRechart, handleDeleteTrack } = savedLibrary;

  useKeyboardControls({
    session,
    bundleRef,
    showBackendFilesRef: screen.showBackendFilesRef,
    playerOpenRef: screen.playerOpenRef,
    statsOpenRef: screen.statsOpenRef,
    setShowBackendFiles,
    setPlayerOpen,
    setStatsSongId,
    closeSettings,
    goToMenu,
    handleSwitchStem,
    handleToggleMute,
    playBundle,
    restartGame,
    togglePauseResume,
  });

  const { handlePointerDown, handlePointerUpOrCancel } = usePointerLanes(refs);

  const openCareer = () => {
    refreshSetlist();
    setPlayerOpen(true);
  };

  const rating = ratingOf(records);
  const currentSong = bundleRef.current.song;
  const songDefaultSpeed = defaultScrollSpeed(currentSong.bpm);
  const statsBundle = statsSongId ? allBundles.find((b) => b.song.id === statsSongId) : undefined;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0B0D10]">
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,.json,.mp3,.flac,.ogg,.m4a,.wav,application/zip,application/json,audio/*"
        multiple
        onChange={handleFileChange}
        className="hidden"
        aria-label="Import Stemline bundle"
      />

      {/* Isolated Canvas2D highway host — full-bleed whole-column touch surface */}
      {/* On upright phones the menu preview sits above the song sheet (it tucks 1rem under its corners). */}
      <div
        ref={mountRef}
        className={`highway-surface absolute inset-0 ${
          inMenu
            ? 'side:left-[calc(var(--menu-side)-1rem)] sheet:bottom-[calc(var(--menu-sheet)-1rem)]'
            : ''
        }`}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
      />

      {/* PAGE 1: SONG MENU (my songs + shared library, with background preview) */}
      {(inMenu || menuLingering) && (
        <SongMenu
          leaving={!inMenu}
          tab={menuTab}
          onTabChange={setMenuTab}
          importedBundles={importedBundles}
          libraryReady={libraryReady}
          currentBundle={bundleRef.current}
          decodingId={decoding?.id ?? null}
          decodingTitle={decoding?.title ?? null}
          previewPaused={previewPaused}
          muted={muted}
          bundleLoading={bundleLoading}
          bundleError={bundleError}
          records={records}
          bestMissesMap={bestMissesMap}
          onUnlockAudio={() => session.unlockAudio()}
          onToggleMute={handleToggleMute}
          onOpenSettings={openSettings}
          onImportClick={handleTriggerImport}
          onImportFiles={processImportedFiles}
          onPreview={handlePreviewIconClick}
          onSelect={handleRowSelectClick}
          onStats={setStatsSongId}
          onPlay={(bundle) => void playBundle(bundle)}
          onDrill={(bundle, spot) => void playBundle(bundle, spot)}
          onDelete={(e, id) => void handleDeleteTrack(e, id)}
          playerChip={<PlayerChip rating={rating} career={career} onOpen={openCareer} />}
          tierPrefs={tierPrefs}
          arranged={arranged}
          onChooseTier={handleChooseTier}
        />
      )}

      {/* PAGE 2: GAMEPLAY LOOP HUD */}
      {phase !== 'title' && (
        <GameHud
          title={currentSong.title}
          tier={session.state.song.tier}
          scrollSpeed={scrollSpeed}
          phase={phase}
          muted={muted}
          drillView={drillView}
          availableStems={availableStems}
          activeStem={activeStem}
          duckedMap={duckedMap}
          timeDisplayRef={timeDisplayRef}
          meterRefs={meterRefs}
          hudRef={hudRef}
          scorerRef={scorerRef}
          bestPaceRef={bestPaceRef}
          session={session}
          onExit={goToMenu}
          onRestart={restartGame}
          onTogglePause={togglePauseResume}
          onToggleMute={handleToggleMute}
          onOpenSettings={openSettings}
          onSwitchStem={handleSwitchStem}
          onDrillSpeed={changeDrillSpeed}
        />
      )}

      {phase === 'playing' && countdownDisplay !== null && (
        <CountdownOverlay count={countdownDisplay} drillStem={drillView?.stem} />
      )}

      {phase === 'paused' && !settingsOpen && !drillView?.done && (
        <PausedOverlay onResume={resumeGame} />
      )}

      {/* END-OF-SONG RESULTS */}
      {phase === 'ended' && runResult && !settingsOpen && finale && (
        <Finale
          title={currentSong.title}
          fullCombo={runResult.meta?.run.lamp === 'fc' || runResult.meta?.run.lamp === 'ap'}
          accent={STEM_THEMES[activeStem].accent}
          onDone={() => session.endFinale()}
        />
      )}
      {phase === 'ended' && runResult && !settingsOpen && !finale && (
        <ResultsScreen
          title={currentSong.title}
          result={runResult}
          bestMissed={summaryBest}
          inputOffsetMs={inputOffsetMs}
          onApplyOffset={changeInputOffset}
          onMenu={goToMenu}
          onReplay={restartGame}
          onDrill={(spot) => void playBundle(bundleRef.current, spot)}
          onPlayTier={(tier) => {
            handleChooseTier(bundleRef.current, tier);
            void playBundle(bundleRef.current);
          }}
        />
      )}

      {drillView?.done && !settingsOpen && (
        <DrillCleared
          label={drillView.label}
          onPlaySong={() => void playBundle(session.drill?.full ?? bundleRef.current)}
          onAgain={restartGame}
          onExit={goToMenu}
        />
      )}

      {phase === 'title' && playerOpen && (
        <PlayerSheet
          rating={rating}
          career={career}
          onPlaySong={(id) => {
            const bundle = allBundles.find((b) => b.song.id === id);
            if (!bundle || bundleLoading) return;
            setPlayerOpen(false);
            void playBundle(bundle);
          }}
          onClose={() => setPlayerOpen(false)}
        />
      )}

      {/* SONG CARD — bests and achievements, readable without playing */}
      {phase === 'title' && statsBundle && (
        <SongCard
          bundle={statsBundle}
          arranged={arranged}
          records={records}
          bestMissesMap={bestMissesMap}
          tierPrefs={tierPrefs}
          scrollPrefs={scrollPrefs}
          playDisabled={bundleLoading}
          rechartingId={rechartingId}
          onChooseTier={handleChooseTier}
          onPlay={(bundle, spot) => void playBundle(bundle, spot)}
          onRechart={(id) => void handleRechart(id)}
          onClose={() => setStatsSongId(null)}
        />
      )}

      {/* SETTINGS MODAL */}
      {settingsOpen && (
        <SettingsModal
          phase={phase}
          song={currentSong}
          songDefaultSpeed={songDefaultSpeed}
          scrollSpeed={scrollSpeed}
          scrollPrefs={scrollPrefs}
          scrollPrefsRef={scrollPrefsRef}
          laneCount={laneCount}
          inputOffsetMs={inputOffsetMs}
          latencySync={latencySync}
          latencyMs={latencySync ? session.outputLatencyMs() : undefined}
          venueMotion={venueMotion}
          sectionFlow={sectionFlow}
          commitScrollPrefs={commitScrollPrefs}
          onScrollSpeed={changeScrollSpeed}
          onLaneCount={changeLaneCount}
          onInputOffset={changeInputOffset}
          onToggleLatencySync={toggleLatencySync}
          onToggleVenueMotion={toggleVenueMotion}
          onToggleSectionFlow={toggleSectionFlow}
          onOpenScripts={() => {
            session.dismissSettings();
            setShowBackendFiles(true);
          }}
          onSongMenu={goToMenu}
          onClose={closeSettings}
        />
      )}

      {showBackendFiles && <BackendFilesModal onClose={() => setShowBackendFiles(false)} />}
    </div>
  );
}
