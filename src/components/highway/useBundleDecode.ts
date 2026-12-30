import { useCallback, useRef, useState } from 'react';
import type { StemAudioEngine } from '../../audio/stemSynth';
import type { PlayableSongBundle, RealStemSongBundle } from '../../model/bundle';
import { saveUserPrefs } from '../../audio/trackLibraryStorage';
import type { EngineRefs } from './useEngineRefs';

/**
 * Which song is selected, and the decoding of its audio. Every new selection or
 * Play takes a ticket, so a slow decode for an older choice is ignored.
 */
export function useBundleDecode({ bundleRef }: EngineRefs) {
  // Only the setter is used: it re-renders so `bundleRef.current` is read again.
  const [, setSongId] = useState<string>(bundleRef.current.song.id);
  const [decoding, setDecoding] = useState<{ id: string; title: string } | null>(null);
  /** True while Play is waiting on a decode. */
  const [bundleLoading, setBundleLoading] = useState<boolean>(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const decodeSeqRef = useRef<number>(0);
  const previewDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectBundle = useCallback(
    (bundle: PlayableSongBundle) => {
      bundleRef.current = bundle;
      setSongId(bundle.song.id);
      saveUserPrefs({ lastSongId: bundle.song.id });
      setBundleError(null);
    },
    [bundleRef]
  );

  /** Drops a preview decode that is still waiting out its debounce. */
  const cancelPreviewDecode = useCallback(() => {
    if (previewDebounceTimerRef.current) {
      clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = null;
    }
  }, []);

  /** Supersedes any decode in progress; returns a check for being superseded in turn. */
  const claimDecode = useCallback(() => {
    cancelPreviewDecode();
    const seq = ++decodeSeqRef.current;
    return () => seq !== decodeSeqRef.current;
  }, [cancelPreviewDecode]);

  const clearDecodeStatus = useCallback(() => {
    setDecoding(null);
    setBundleLoading(false);
  }, []);

  /**
   * Decodes `bundle`, showing which song is busy. Resolves false when it failed
   * or another choice has since taken over, and the caller should stop.
   */
  const decode = useCallback(
    async (audio: StemAudioEngine, bundle: RealStemSongBundle, isStale: () => boolean) => {
      setDecoding({ id: bundle.song.id, title: bundle.song.title });
      try {
        await audio.decodeRealStems(bundle);
      } catch {
        if (!isStale()) {
          clearDecodeStatus();
          setBundleError('Loaded track, but audio stems could not be decoded.');
        }
        return false;
      }
      if (isStale()) return false;
      clearDecodeStatus();
      return true;
    },
    [clearDecodeStatus]
  );

  /** Waits out fast browsing before doing the heavy work of a preview. */
  const debouncePreview = useCallback((task: () => void) => {
    previewDebounceTimerRef.current = setTimeout(() => {
      previewDebounceTimerRef.current = null;
      task();
    }, 250);
  }, []);

  return {
    decoding,
    bundleLoading,
    setBundleLoading,
    bundleError,
    setBundleError,
    selectBundle,
    cancelPreviewDecode,
    claimDecode,
    clearDecodeStatus,
    decode,
    debouncePreview,
  };
}

export type BundleDecode = ReturnType<typeof useBundleDecode>;
