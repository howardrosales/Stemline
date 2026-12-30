import { useRef, useState, useSyncExternalStore } from 'react';
import type { GameSession } from '../../session/gameSession';
import type { MenuTab } from '../SongMenu';

/**
 * Which screen and dialogs are showing. Everything about the run comes from the
 * session; only the menu's own dialogs are React state here. The refs mirror
 * values that event handlers need to read without being rebuilt.
 */
export function useScreenState(session: GameSession) {
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const [menuTab, setMenuTab] = useState<MenuTab>('mine');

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
    /** The run, as the session last published it. */
    ...view,
    menuTab,
    setMenuTab,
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
