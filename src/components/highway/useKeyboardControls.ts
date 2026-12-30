import { RefObject, useEffect } from 'react';
import type { PlayableSongBundle } from '../../model/bundle';
import { SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import type { GameSession } from '../../session/gameSession';

const KEY_MAP_4: Record<string, number> = {
  KeyD: 0,
  KeyF: 1,
  KeyJ: 2,
  KeyK: 3,
};
const KEY_MAP_5: Record<string, number> = {
  KeyD: 0,
  KeyF: 1,
  Space: 2,
  KeyJ: 3,
  KeyK: 4,
};

interface KeyboardControls {
  session: GameSession;
  bundleRef: RefObject<PlayableSongBundle>;
  showBackendFilesRef: RefObject<boolean>;
  playerOpenRef: RefObject<boolean>;
  statsOpenRef: RefObject<boolean>;
  setShowBackendFiles: (open: boolean) => void;
  setPlayerOpen: (open: boolean) => void;
  setStatsSongId: (id: string | null) => void;
  closeSettings: () => void;
  goToMenu: () => void;
  handleSwitchStem: (stem: StemId) => void;
  handleToggleMute: () => void;
  playBundle: (bundle: PlayableSongBundle) => Promise<void>;
  restartGame: () => void;
  togglePauseResume: () => void;
}

/**
 * Keyboard bindings: osu!mania 4K (D F J K) & 5K (D F Space J K), 1-5 stem switch,
 * Esc/P/Space(4K) pause toggle, M mute, R restart.
 */
export function useKeyboardControls({
  session,
  bundleRef,
  showBackendFilesRef,
  playerOpenRef,
  statsOpenRef,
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
}: KeyboardControls) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      // Ctrl/Cmd/Alt shortcuts belong to the browser (Ctrl+R must not also restart).
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (session.view.settingsOpen) {
        if (e.code === 'Escape') {
          e.preventDefault();
          closeSettings();
        }
        return;
      }

      if (showBackendFilesRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setShowBackendFiles(false);
        }
        return;
      }

      if (playerOpenRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setPlayerOpen(false);
        }
        return;
      }

      // A finished drill waits for a button.
      if (session.view.drill?.done) {
        if (e.code === 'Escape') {
          e.preventDefault();
          goToMenu();
        }
        return;
      }

      // The song card is a dialog: keys must not start or steer a song behind it.
      if (statsOpenRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setStatsSongId(null);
        }
        return;
      }

      const s = session.state;

      // A keyboard-focused button keeps its own action (another row's Play, "Song menu"...).
      if ((s.phase === 'title' || s.phase === 'ended') && (e.code === 'Enter' || e.code === 'Space')) {
        const control = (e.target as HTMLElement | null)?.closest?.('button, input, summary, a');
        if (control && control.getAttribute('data-select-song') !== bundleRef.current.song.id) return;
      }

      if (s.phase === 'title') {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          void playBundle(bundleRef.current);
        }
        return;
      }

      if (s.phase === 'ended') {
        // During the wrap-up a key only moves on to the summary.
        if (session.view.finale) {
          if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') {
            e.preventDefault();
            session.endFinale();
          }
          return;
        }
        if (e.code === 'Enter' || e.code === 'Space' || e.code === 'KeyR') {
          e.preventDefault();
          restartGame();
        } else if (e.code === 'Escape') {
          e.preventDefault();
          goToMenu();
        }
        return;
      }

      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        togglePauseResume();
        return;
      }

      if (e.code === 'Space' && (s.phase === 'paused' || (s.phase === 'playing' && s.laneCount === 4))) {
        e.preventDefault();
        togglePauseResume();
        return;
      }

      if (e.code === 'KeyM') {
        handleToggleMute();
        return;
      }

      if (e.code === 'KeyR' && (s.phase === 'playing' || s.phase === 'paused')) {
        restartGame();
        return;
      }

      session.unlockAudio();

      if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.replace('Digit', '')) - 1;
        if (idx >= 0 && idx < SPATIAL_STEM_ORDER.length) {
          handleSwitchStem(SPATIAL_STEM_ORDER[idx]);
          return;
        }
      }

      const laneMap = s.laneCount === 4 ? KEY_MAP_4 : KEY_MAP_5;
      const lane = laneMap[e.code];
      if (lane !== undefined && lane < s.laneCount && s.phase === 'playing') {
        e.preventDefault();
        session.laneDown(lane, e.timeStamp);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const laneMap = session.state.laneCount === 4 ? KEY_MAP_4 : KEY_MAP_5;
      const lane = laneMap[e.code];
      if (lane !== undefined) session.keyUp(lane, e.timeStamp);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    session,
    bundleRef,
    showBackendFilesRef,
    playerOpenRef,
    statsOpenRef,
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
  ]);
}
