import { RefObject, useEffect } from 'react';
import type { StemAudioEngine } from '../../audio/stemSynth';
import type { PlayableSongBundle } from '../../model/bundle';
import { handleLanePress, handleLaneRelease, setLanePressed } from '../../game/engine';
import { EngineFeedbackEvent, EngineState, SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import type { Drill } from './helpers';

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
  stateRef: RefObject<EngineState>;
  bundleRef: RefObject<PlayableSongBundle>;
  audioRef: RefObject<StemAudioEngine | null>;
  drillRef: RefObject<Drill | null>;
  countdownRef: RefObject<number>;
  finaleRef: RefObject<boolean>;
  settingsOpenRef: RefObject<boolean>;
  showBackendFilesRef: RefObject<boolean>;
  playerOpenRef: RefObject<boolean>;
  statsOpenRef: RefObject<boolean>;
  setShowBackendFiles: (open: boolean) => void;
  setPlayerOpen: (open: boolean) => void;
  setStatsSongId: (id: string | null) => void;
  setFinale: (finale: boolean) => void;
  applyFeedbackEffects: (events: EngineFeedbackEvent[], flushNow?: boolean) => void;
  closeSettings: () => void;
  goToMenu: () => void;
  handleSwitchStem: (stem: StemId) => void;
  handleToggleMute: () => void;
  liveSongTime: (s: EngineState, eventMs: number) => number;
  playBundle: (bundle: PlayableSongBundle) => Promise<void>;
  restartGame: () => void;
  togglePauseResume: () => void;
}

/**
 * Keyboard bindings: osu!mania 4K (D F J K) & 5K (D F Space J K), 1-5 stem switch,
 * Esc/P/Space(4K) pause toggle, M mute, R restart.
 */
export function useKeyboardControls({
  stateRef,
  bundleRef,
  audioRef,
  drillRef,
  countdownRef,
  finaleRef,
  settingsOpenRef,
  showBackendFilesRef,
  playerOpenRef,
  statsOpenRef,
  setShowBackendFiles,
  setPlayerOpen,
  setStatsSongId,
  setFinale,
  applyFeedbackEffects,
  closeSettings,
  goToMenu,
  handleSwitchStem,
  handleToggleMute,
  liveSongTime,
  playBundle,
  restartGame,
  togglePauseResume,
}: KeyboardControls) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;

      if (settingsOpenRef.current) {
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
      if (drillRef.current?.view.done) {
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

      const s = stateRef.current;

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
        if (finaleRef.current) {
          if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') {
            e.preventDefault();
            setFinale(false);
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

      audioRef.current?.unlockFromGesture();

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
        // Counting back in: note the finger (to pick a sustain up again), judge nothing.
        if (countdownRef.current > 0) {
          stateRef.current = setLanePressed(s, lane, true);
          return;
        }
        const { state: next, events } = handleLanePress(s, lane, liveSongTime(s, e.timeStamp));
        stateRef.current = next;
        applyFeedbackEffects(events, true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const s = stateRef.current;
      const laneMap = s.laneCount === 4 ? KEY_MAP_4 : KEY_MAP_5;
      const lane = laneMap[e.code];
      // Only release what was actually pressed: the Space that resumes a paused
      // 5-lane run must not drop the sustain waiting in the middle lane.
      if (lane !== undefined && lane < s.laneCount && s.pressedLanes[lane]) {
        const { state: next, events } = handleLaneRelease(s, lane, liveSongTime(s, e.timeStamp));
        stateRef.current = next;
        applyFeedbackEffects(events, true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    stateRef,
    bundleRef,
    audioRef,
    drillRef,
    countdownRef,
    finaleRef,
    settingsOpenRef,
    showBackendFilesRef,
    playerOpenRef,
    statsOpenRef,
    setShowBackendFiles,
    setPlayerOpen,
    setStatsSongId,
    setFinale,
    applyFeedbackEffects,
    closeSettings,
    goToMenu,
    handleSwitchStem,
    handleToggleMute,
    liveSongTime,
    playBundle,
    restartGame,
    togglePauseResume,
  ]);
}
