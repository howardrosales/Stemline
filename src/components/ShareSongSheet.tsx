import { FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';
import { normalizeTrackTitle } from '../audio/bundleImport';
import type { RealStemSongBundle } from '../audio/stemSynth';
import { clearShareResults, share, shareTracks, stopSharing } from '../background/shareQueue';
import { useStore } from '../background/store';
import { shareTitle } from '../library/shareBundle';

interface ShareSongSheetProps {
  tracks: RealStemSongBundle[];
  /** Normalized titles already in the shared library. */
  sharedTitles: Set<string>;
  maxSongBytes: number;
  isOwner: boolean;
  onClose: () => void;
}

/** The server accepts this many uploads per hour from anyone but the owner. */
const HOURLY_LIMIT = 10;

const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
const plural = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

export function ShareSongSheet({ tracks, sharedTitles, maxSongBytes, isOwner, onClose }: ShareSongSheetProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rights, setRights] = useState(false);
  // The uploads themselves live outside the sheet and carry on without it.
  const { statuses, batch, summary } = useStore(share);
  const sending = batch !== null;

  const close = () => {
    clearShareResults();
    onClose();
  };

  useEffect(() => {
    // Capture phase: the game's own keyboard shortcuts must not fire behind this dialog.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const isShared = (track: RealStemSongBundle) =>
    sharedTitles.has(normalizeTrackTitle(shareTitle(track.song.title)));
  const isQueued = (track: RealStemSongBundle) => {
    const state = statuses[track.song.id]?.state;
    return state === 'waiting' || state === 'uploading';
  };
  const isInLibrary = (track: RealStemSongBundle) => {
    const state = statuses[track.song.id]?.state;
    return state === 'done' || state === 'exists' || isShared(track);
  };
  const available = tracks.filter((t) => !isInLibrary(t) && !isQueued(t));
  const queue = available.filter((t) => selected.has(t.song.id));
  const allPicked = available.length > 0 && queue.length === available.length;

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (queue.length === 0 || !rights) return;
    setSelected(new Set());
    shareTracks(queue, maxSongBytes);
  };

  const finished = summary !== null && queue.length === 0 && !sending;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Share saved songs"
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:px-5"
    >
      <form
        onSubmit={submit}
        className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-2xl bg-[#13171E] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] ring-1 ring-[#F4F2ED]/12 sm:rounded-2xl sm:p-5"
      >
        <div className="flex shrink-0 items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight text-[#F4F2ED]">Share your songs</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {tracks.length === 0 ? (
          <p className="py-8 text-center text-sm text-[#F4F2ED]/60">
            You have no saved songs yet. Add one in My songs and it will show up here.
          </p>
        ) : (
          <>
            <div className="mt-2 flex shrink-0 items-center justify-between gap-3 px-1">
              <span className="font-mono text-[11px] tabular-nums text-[#F4F2ED]/55">
                {batch && !queue.length
                  ? `Sending ${batch.position} of ${batch.total}`
                  : available.length === 0
                    ? 'All your saved songs are in the library'
                    : `${queue.length} of ${available.length} selected`}
              </span>
              <button
                type="button"
                disabled={available.length === 0}
                onClick={() => {
                  setSelected(new Set(allPicked ? [] : available.map((t) => t.song.id)));
                }}
                className="min-h-[36px] px-2 text-xs font-semibold text-[#E5A93C] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                {allPicked ? 'Clear selection' : 'Select all'}
              </button>
            </div>

            <ul className="scroll-slim min-h-[9rem] flex-1 divide-y divide-[#F4F2ED]/6 overflow-y-auto rounded-xl bg-[#0B0D10]/70">
              {tracks.map((track) => {
                const { id, title, bpm } = track.song;
                const status = statuses[id];
                const inLibrary = isShared(track) || status?.state === 'done';
                const locked = isInLibrary(track) || isQueued(track);
                const checked = isQueued(track) || (!locked && selected.has(id));
                return (
                  <li key={id}>
                    <label
                      className={`flex min-h-[56px] items-center gap-3 px-3 py-2 ${
                        locked ? 'cursor-default' : 'cursor-pointer hover:bg-[#1A1F28]'
                      } ${checked ? 'bg-[#E5A93C]/8' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={locked}
                        onChange={() => toggle(id)}
                        className="h-5 w-5 shrink-0 accent-[#E5A93C] disabled:opacity-25"
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-sm font-semibold ${inLibrary ? 'text-[#F4F2ED]/45' : 'text-[#F4F2ED]'}`}
                        >
                          {title}
                        </span>
                        {status?.state === 'failed' || status?.state === 'exists' ? (
                          <span className="block text-[11px] leading-snug text-[#E05A47]">{status.message}</span>
                        ) : (
                          <span className="block font-mono text-[11px] tabular-nums text-[#F4F2ED]/45">
                            {duration(track.song.duration)} · {Math.round(bpm)} bpm
                          </span>
                        )}
                        {status?.state === 'uploading' && (
                          <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-[#1C222B]">
                            <span
                              className="block h-full rounded-full bg-[#E5A93C] transition-[width]"
                              style={{ width: `${Math.round(status.progress * 100)}%` }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-[11px] text-[#F4F2ED]/55">
                        {inLibrary ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#38B2AC]" aria-hidden="true" /> In library
                          </>
                        ) : status?.state === 'uploading' ? (
                          <Loader2 className="h-4 w-4 animate-spin text-[#E5A93C]" aria-label="Uploading" />
                        ) : status?.state === 'failed' || status?.state === 'exists' ? (
                          <AlertCircle className="h-4 w-4 text-[#E05A47]" aria-hidden="true" />
                        ) : isQueued(track) ? (
                          'Waiting'
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            <div className="mt-3 shrink-0 space-y-3">
              {!isOwner && queue.length + (batch?.total ?? 0) > HOURLY_LIMIT && (
                <p className="text-xs text-[#E5A93C]">
                  The library takes {HOURLY_LIMIT} songs per hour. Share the rest later.
                </p>
              )}
              {summary && (
                <p role="status" className="text-xs text-[#38B2AC]">
                  {summary}
                </p>
              )}
              {!finished && (
                <label className="flex items-start gap-3 text-xs leading-relaxed text-[#F4F2ED]/75">
                  <input
                    type="checkbox"
                    checked={rights}
                    onChange={(e) => setRights(e.target.checked)}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-[#E5A93C]"
                  />
                  I made these, or I have permission to share them. Others with access to this game can download
                  them.
                </label>
              )}
              {/* While sending, it only appears to add more songs. */}
              {(!sending || queue.length > 0) && (
                <button
                  type={finished ? 'button' : 'submit'}
                  // Keyed so that the click which finishes a batch can never double as a submit.
                  key={finished ? 'done' : 'share'}
                  onClick={finished ? close : undefined}
                  disabled={!finished && (queue.length === 0 || !rights)}
                  className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#F4F2ED] text-sm font-semibold text-[#0B0D10] hover:bg-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
                >
                  {finished
                    ? 'Done'
                    : queue.length
                      ? sending
                        ? `Add ${plural(queue.length)} to the queue`
                        : `Share ${plural(queue.length)}`
                      : 'Select songs to share'}
                </button>
              )}
              {sending && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={stopSharing}
                    className="min-h-[44px] rounded-xl bg-[#1D222B] px-4 text-sm font-semibold text-[#E05A47] hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    Stop
                  </button>
                  <button
                    type="button"
                    onClick={close}
                    className="min-h-[44px] flex-1 rounded-xl bg-[#E5A93C] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-[#F0B84D] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    Keep sharing in background
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </form>
    </div>,
    document.body
  );
}
