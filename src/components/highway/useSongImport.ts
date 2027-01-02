import { ChangeEvent, useCallback, useMemo, useRef } from 'react';
import { importStemlineBatch } from '../../audio/bundleImport';
import { saveStoredTracks } from '../../storage/tracks';
import { addActivity, removeActivity, updateActivity } from '../../background/activity';
import { beforeHeavyStep, createLock } from '../../background/pacing';
import { keepScreenAwake } from '../../background/screenAwake';
import type { RealStemSongBundle } from '../../model/bundle';
import type { ImportOutcome } from '../../model/importOutcome';
import type { BundleDecode } from './useBundleDecode';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import type { ScreenState } from './useScreenState';
import type { SongSelection } from './useSongSelection';

interface SongImportOptions {
  refs: EngineRefs;
  screen: ScreenState;
  library: LibraryStore;
  bundles: BundleDecode;
  selection: SongSelection;
}

const countDuplicates = (n: number) => `${n} ${n === 1 ? 'duplicate' : 'duplicates'}`;

/** Adds the player's own bundles to the library. */
export function useSongImport({ refs, screen, library, bundles, selection }: SongImportOptions) {
  const { session } = refs;
  const { statsOpenRef, playerOpenRef, setMenuTab } = screen;
  const { importedRef, setImportedBundles, selectionTickRef } = library;
  const { setBundleError } = bundles;
  const { selectAndPreviewBundle } = selection;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Imports run one after another, behind whatever the player is doing.
  const importLock = useMemo(() => createLock(), []);
  /** Resolves once saved tracks are known; duplicates are judged against them. */
  const savedLoaded = useMemo(() => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
      // Storage that never answers must not block imports for good.
      setTimeout(done, 5000);
    });
    return { promise, resolve };
  }, []);

  const handleTriggerImport = useCallback(() => {
    setBundleError(null);
    fileInputRef.current?.click();
  }, [setBundleError]);

  /**
   * Adds songs in the background. Nothing here blocks the menu or a run; the
   * new track is only previewed if the player is still idle on the menu.
   */
  const processImportedFiles = useCallback(
    (fileList: FileList | File[]): Promise<ImportOutcome> => {
      // Copied now: the picker's list empties when the input is reset.
      const files = Array.from(fileList);
      if (files.length === 0) return Promise.resolve({ ok: false, message: 'No file selected.' });

      const tick = selectionTickRef.current;
      let cancelled = false;
      const task = addActivity({
        kind: 'import',
        title: files.length === 1 ? files[0].name : `${files.length} files`,
        detail: 'Waiting to be added',
        state: 'waiting',
        progress: null,
        action: {
          label: 'Cancel',
          run: () => {
            cancelled = true;
            removeActivity(task);
          },
        },
      });

      return importLock(async (): Promise<ImportOutcome> => {
        await savedLoaded.promise;
        if (cancelled) return { ok: false, message: 'Cancelled.' };
        updateActivity(task, { state: 'running', detail: 'Reading…', action: undefined });

        // Each song is saved and listed as soon as it is charted: a batch cut
        // short keeps those, and picking the same ZIP again adds only the rest.
        const batchPosition = Date.now() * 1000;
        const batchIds = new Set<string>();
        let unsaved = 0;
        const keepSong = async (bundle: RealStemSongBundle) => {
          updateActivity(task, { detail: 'Saving…' });
          await beforeHeavyStep();
          try {
            await saveStoredTracks([bundle], batchPosition - batchIds.size);
          } catch {
            unsaved += 1;
          }
          // New tracks go on top, in the batch's own order.
          const list = importedRef.current;
          const at = list.reduce((end, b, i) => (batchIds.has(b.song.id) ? i + 1 : end), 0);
          batchIds.add(bundle.song.id);
          const next = [...list.slice(0, at), bundle, ...list.slice(at)];
          importedRef.current = next;
          setImportedBundles(next);
        };

        const releaseScreen = keepScreenAwake();
        try {
          const {
            bundles: added,
            failed,
            duplicates,
          } = await importStemlineBatch(
            files,
            ({ phase: step, current, total, currentTitle }) => {
              if (step === 'done') return;
              const verb = step === 'reading' ? 'Reading' : 'Charting';
              updateActivity(task, {
                title: currentTitle,
                detail: total > 1 ? `${verb} ${current} of ${total}` : `${verb}…`,
                progress: total > 1 && step === 'charting' ? (current - 1) / total : null,
              });
            },
            { existingTitles: importedRef.current.map((b) => b.song.title), onSong: keepSong }
          );

          const skipped = duplicates.length > 0 ? countDuplicates(duplicates.length) : '';

          if (added.length === 0) {
            const parts: string[] = [];
            if (skipped) parts.push(`Skipped ${skipped}`);
            if (failed.length > 0) parts.push(`${failed.length} failed`);
            const message = parts.join(' · ') || 'No new tracks to add';
            updateActivity(task, {
              state: failed.length ? 'error' : 'done',
              detail: message,
              progress: null,
            });
            return { ok: false, message };
          }

          const saved = added.length - unsaved;
          const parts = [`Saved ${saved} ${saved === 1 ? 'track' : 'tracks'}`];
          if (unsaved > 0) parts.push(`${unsaved} for this session only (storage full or blocked)`);
          if (skipped) parts.push(`${skipped} skipped`);
          if (failed.length > 0) parts.push(`${failed.length} failed`);
          const message = parts.join(' · ');

          // Select the newly uploaded track and preview it in the menu background,
          // unless the player has moved on to something else meanwhile.
          const idle =
            selectionTickRef.current === tick &&
            session.state.phase === 'title' &&
            !session.view.settingsOpen &&
            !statsOpenRef.current &&
            !playerOpenRef.current &&
            !document.hidden;
          // One added early in the batch may have been deleted since.
          const first = added.find((a) => importedRef.current.some((b) => b.song.id === a.song.id));
          updateActivity(task, {
            title: added.length === 1 ? added[0].song.title : `${added.length} tracks`,
            detail: saved === 0 ? 'Ready for this session, but browser storage is full or blocked.' : message,
            state: unsaved > 0 ? 'error' : 'done',
            progress: null,
            action: idle || !first
              ? undefined
              : {
                  label: 'Preview',
                  run: () => {
                    const current = importedRef.current.find((b) => b.song.id === first.song.id);
                    removeActivity(task);
                    if (!current) return;
                    selectionTickRef.current += 1;
                    setMenuTab('mine');
                    void selectAndPreviewBundle(current, true);
                  },
                },
          });
          if (idle && first) await selectAndPreviewBundle(first, true);
          return { ok: true, message };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not read bundle.';
          updateActivity(task, { state: 'error', detail: msg, progress: null });
          return { ok: false, message: msg };
        } finally {
          releaseScreen();
        }
      });
    },
    [
      importLock,
      importedRef,
      playerOpenRef,
      savedLoaded,
      selectAndPreviewBundle,
      selectionTickRef,
      setImportedBundles,
      setMenuTab,
      statsOpenRef,
      session,
    ]
  );

  const handleFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      void processImportedFiles(files);
      // Ready for the next pick while this one is still being added.
      e.target.value = '';
    },
    [processImportedFiles]
  );

  return { fileInputRef, savedLoaded, handleTriggerImport, processImportedFiles, handleFileChange };
}
