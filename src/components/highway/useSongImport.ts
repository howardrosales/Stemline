import { ChangeEvent, useCallback, useMemo, useRef } from 'react';
import { importStemlineBatch } from '../../audio/bundleImport';
import { saveStoredTracks } from '../../audio/trackLibraryStorage';
import { addActivity, removeActivity, updateActivity } from '../../background/activity';
import { beforeHeavyStep, createLock } from '../../background/pacing';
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
  const { stateRef } = refs;
  const { settingsOpenRef, statsOpenRef, playerOpenRef, setMenuTab } = screen;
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

        try {
          const {
            bundles: added,
            failed,
            duplicates,
          } = await importStemlineBatch(
            files,
            stateRef.current.laneCount,
            ({ phase: step, current, total, currentTitle }) => {
              if (step === 'done') return;
              const verb = step === 'reading' ? 'Reading' : 'Charting';
              updateActivity(task, {
                title: currentTitle,
                detail: total > 1 ? `${verb} ${current} of ${total}` : `${verb}…`,
                progress: total > 1 && step === 'charting' ? (current - 1) / total : null,
              });
            },
            { existingTitles: importedRef.current.map((b) => b.song.title) }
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

          updateActivity(task, { detail: 'Saving…', progress: null });
          await beforeHeavyStep();
          let storageFull = false;
          try {
            await saveStoredTracks(added);
          } catch {
            storageFull = true;
          }

          const nextImported = [...added, ...importedRef.current];
          importedRef.current = nextImported;
          setImportedBundles(nextImported);

          const parts = [`Saved ${added.length} ${added.length === 1 ? 'track' : 'tracks'}`];
          if (skipped) parts.push(`${skipped} skipped`);
          if (failed.length > 0) parts.push(`${failed.length} skipped`);
          const message = parts.join(' · ');

          // Select the newly uploaded track and preview it in the menu background,
          // unless the player has moved on to something else meanwhile.
          const idle =
            selectionTickRef.current === tick &&
            stateRef.current.phase === 'title' &&
            !settingsOpenRef.current &&
            !statsOpenRef.current &&
            !playerOpenRef.current &&
            !document.hidden;
          const first = added[0];
          updateActivity(task, {
            title: added.length === 1 ? first.song.title : `${added.length} tracks`,
            detail: storageFull ? 'Ready for this session, but browser storage is full.' : message,
            state: storageFull ? 'error' : 'done',
            progress: null,
            action: idle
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
          if (idle) await selectAndPreviewBundle(first, true);
          return { ok: true, message };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not read bundle.';
          updateActivity(task, { state: 'error', detail: msg, progress: null });
          return { ok: false, message: msg };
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
      settingsOpenRef,
      statsOpenRef,
      stateRef,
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
