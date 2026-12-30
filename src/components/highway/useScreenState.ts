import { useRef, useState } from 'react';
import type { BestMissesResult } from '../../game/meta/records';
import type { RunResult } from '../../game/meta/runResult';
import type { GamePhase } from '../../game/types';
import type { DrillView } from '../PracticeHud';
import type { MenuTab } from '../SongMenu';

/**
 * Which screen and dialogs are showing. Discrete React state, never updated
 * inside the 60Hz loop. The refs mirror values that event handlers and the loop
 * need to read without being rebuilt.
 */
export function useScreenState() {
  const [phase, setPhase] = useState<GamePhase>('title');
  const [menuTab, setMenuTab] = useState<MenuTab>('mine');
  const [muted, setMuted] = useState<boolean>(false);
  const [countdownDisplay, setCountdownDisplay] = useState<number | null>(null);
  const [drillView, setDrillView] = useState<DrillView | null>(null);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [summaryBest, setSummaryBest] = useState<BestMissesResult | null>(null);

  const [previewPaused, setPreviewPaused] = useState<boolean>(false);
  const previewPausedRef = useRef<boolean>(false);
  previewPausedRef.current = previewPaused;

  /** True for the short "song complete" beat before the summary. */
  const [finale, setFinale] = useState<boolean>(false);
  const finaleRef = useRef<boolean>(false);
  finaleRef.current = finale;

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const settingsOpenRef = useRef<boolean>(false);
  settingsOpenRef.current = settingsOpen;

  const [showBackendFiles, setShowBackendFiles] = useState<boolean>(false);
  const showBackendFilesRef = useRef<boolean>(false);
  showBackendFilesRef.current = showBackendFiles;

  const [playerOpen, setPlayerOpen] = useState<boolean>(false);
  const playerOpenRef = useRef<boolean>(false);
  playerOpenRef.current = playerOpen;

  /** The song whose card is open. */
  const [statsSongId, setStatsSongId] = useState<string | null>(null);
  const statsOpenRef = useRef<boolean>(false);
  statsOpenRef.current = statsSongId !== null;

  return {
    phase,
    setPhase,
    menuTab,
    setMenuTab,
    muted,
    setMuted,
    countdownDisplay,
    setCountdownDisplay,
    drillView,
    setDrillView,
    runResult,
    setRunResult,
    summaryBest,
    setSummaryBest,
    previewPaused,
    setPreviewPaused,
    previewPausedRef,
    finale,
    setFinale,
    finaleRef,
    settingsOpen,
    setSettingsOpen,
    settingsOpenRef,
    showBackendFiles,
    setShowBackendFiles,
    showBackendFilesRef,
    playerOpen,
    setPlayerOpen,
    playerOpenRef,
    statsSongId,
    setStatsSongId,
    statsOpenRef,
  };
}

export type ScreenState = ReturnType<typeof useScreenState>;
