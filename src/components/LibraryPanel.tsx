import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, Loader2, MoreVertical, RefreshCw, Upload } from 'lucide-react';
import { normalizeTrackTitle } from '../audio/bundleImport';
import { downloads, startDownload } from '../background/downloads';
import { clearShareResults, share } from '../background/shareQueue';
import { useStore } from '../background/store';
import {
  fetchLibrary,
  LibraryError,
  LibraryListing,
  LibrarySong,
  removeSong,
  reportSong,
  restoreSong,
} from '../library/api';
import { setLibraryCode, setOwnerKey } from '../storage/preferences';
import { ShareSongSheet } from './ShareSongSheet';
import type { RealStemSongBundle } from '../model/bundle';
import type { ImportOutcome } from '../model/importOutcome';

interface LibraryPanelProps {
  savedTracks: RealStemSongBundle[];
  savedReady: boolean;
  onImport: (file: File) => Promise<ImportOutcome>;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;
const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;

const field =
  'min-h-[44px] w-full min-w-0 rounded-xl bg-[#0B0D10] px-3 text-base text-[#F4F2ED] ring-1 ring-[#F4F2ED]/12 placeholder:text-[#F4F2ED]/35 focus:outline-2 focus:outline-[#E5A93C] sm:text-sm';
const quietButton =
  'flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#1D222B] px-3 text-xs font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E5A93C]';

export function LibraryPanel({ savedTracks, savedReady, onImport }: LibraryPanelProps) {
  const [listing, setListing] = useState<LibraryListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [ownerForm, setOwnerForm] = useState(false);
  const [ownerInput, setOwnerInput] = useState('');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const transfers = useStore(downloads);
  const [sharing, setSharing] = useState(false);
  const { finished, lastShared } = useStore(share);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setListing(await fetchLibrary());
      setError(null);
      setNeedsCode(false);
    } catch (err) {
      const failure = err as LibraryError;
      if (failure.ownerKeyRejected) setOwnerKey('');
      setNeedsCode(Boolean(failure.codeRequired));
      setError(failure.message);
      setListing(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A batch of uploads can finish long after the sheet that started it closed.
  const seenBatch = useRef(finished);
  useEffect(() => {
    if (finished === seenBatch.current) return;
    seenBatch.current = finished;
    if (!lastShared) return;
    setNotice(`${lastShared} ${lastShared === 1 ? 'song is' : 'songs are'} now in the shared library.`);
    void refresh();
  }, [finished, lastShared, refresh]);

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    setLibraryCode(codeInput);
    void refresh();
  };

  const submitOwner = (event: FormEvent) => {
    event.preventDefault();
    setOwnerKey(ownerInput);
    setOwnerInput('');
    setOwnerForm(false);
    void refresh();
  };

  const get = (song: LibrarySong, destination: 'game' | 'file') => {
    setNotice(null);
    startDownload(song, destination, onImport);
  };

  const act = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      setNotice(done);
      setOpenId(null);
      await refresh();
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  const savedTitles = new Set(savedTracks.map((t) => normalizeTrackTitle(t.song.title)));
  const songs = listing?.songs.filter((s) => s.title.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const usedShare = listing ? Math.min(100, (listing.usedBytes / listing.capBytes) * 100) : 0;

  return (
    <div role="tabpanel" className="mt-3 flex min-h-0 flex-1 flex-col">
      {needsCode ? (
        <form onSubmit={submitCode} className="scroll-slim flex min-h-0 flex-1 flex-col justify-center gap-2 overflow-y-auto">
          <p className="text-center text-sm text-[#F4F2ED]/75">
            This library is for friends. Enter the code the owner gave you.
          </p>
          <input
            type="password"
            aria-label="Library code"
            placeholder="Library code"
            autoComplete="off"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            className={field}
          />
          <button type="submit" disabled={!codeInput.trim() || loading} className={quietButton}>
            Unlock library
          </button>
          {error && <p role="alert" className="text-center text-xs text-[#E05A47]">{error}</p>}
        </form>
      ) : (
        <>
          <div className="flex shrink-0 gap-2">
            <input
              type="search"
              aria-label="Search shared songs"
              placeholder="Search songs"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={field}
            />
            <button
              type="button"
              disabled={!listing || !savedReady}
              onClick={() => setSharing(true)}
              className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#E5A93C] px-3.5 text-sm font-semibold text-[#0B0D10] hover:bg-[#F0B84D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Share
            </button>
          </div>

          {listing && (
            <div className="mt-2 flex shrink-0 items-center gap-2 px-1 font-mono text-[11px] tabular-nums text-[#F4F2ED]/50">
              <span>
                {listing.songs.length} {listing.songs.length === 1 ? 'song' : 'songs'}
              </span>
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-[#1C222B]" aria-hidden="true">
                <span className="block h-full rounded-full bg-[#E5A93C]/70" style={{ width: `${usedShare}%` }} />
              </span>
              <span>
                {megabytes(listing.usedBytes)} / {megabytes(listing.capBytes)}
              </span>
              <button
                type="button"
                aria-label="Refresh library"
                onClick={() => void refresh()}
                className="-my-2 flex h-9 w-9 items-center justify-center rounded-lg hover:text-[#F4F2ED]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
            </div>
          )}

          {notice && (
            <p role="status" className="mt-2 shrink-0 font-mono text-xs text-[#38B2AC]">
              {notice}
            </p>
          )}

          <div className="scroll-slim -mr-2 mt-2 min-h-0 flex-1 overflow-y-auto pr-2">
            {loading && !listing && (
              <p className="flex items-center justify-center gap-2 py-8 text-sm text-[#F4F2ED]/55">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Opening the library…
              </p>
            )}
            {error && !loading && (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <p role="alert" className="text-sm text-[#F4F2ED]/65">{error}</p>
                <button type="button" onClick={() => void refresh()} className={quietButton}>
                  Try again
                </button>
              </div>
            )}
            {listing && songs.length === 0 && (
              <p className="py-8 text-center text-sm text-[#F4F2ED]/55">
                {query ? 'No song matches that search.' : 'No shared songs yet. Be the first!'}
              </p>
            )}

            {songs.length > 0 && (
              <ul className="divide-y divide-[#F4F2ED]/6 overflow-hidden rounded-xl bg-[#0B0D10]/70">
                {songs.map((song) => {
                  const saved = savedTitles.has(normalizeTrackTitle(song.title));
                  const transfer = transfers[song.id];
                  const open = openId === song.id;
                  return (
                    <li key={song.id} className="pl-3 pr-1">
                      <div className="flex min-h-[64px] items-center gap-1">
                        <div className="min-w-0 flex-1 py-2">
                          <div className="truncate text-sm font-semibold text-[#F4F2ED]">{song.title}</div>
                          <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#F4F2ED]/55">
                            {clock(song.duration)} · {Math.round(song.bpm)} bpm · {megabytes(song.sizeBytes)}
                          </div>
                          {song.hidden && (
                            <div className="text-[11px] text-[#E05A47]">Hidden after {song.reports} reports</div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={saved || !savedReady || transfer !== undefined}
                          onClick={() => get(song, 'game')}
                          aria-label={saved ? `${song.title} is in My songs` : `Add ${song.title} to My songs`}
                          className={`${quietButton} min-w-[76px] shrink-0`}
                        >
                          {saved ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[#38B2AC]" aria-hidden="true" /> Added
                            </>
                          ) : transfer ? (
                            <span className="font-mono tabular-nums text-[#E5A93C]">
                              {transfer.phase === 'downloading'
                                ? `${Math.round(transfer.fraction * 100)}%`
                                : transfer.phase === 'adding'
                                  ? 'Adding…'
                                  : 'Queued'}
                            </span>
                          ) : (
                            <>
                              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Get
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={`More options for ${song.title}`}
                          aria-expanded={open}
                          onClick={() => {
                            setOpenId(open ? null : song.id);
                            setConfirmRemove(null);
                          }}
                          className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-[#F4F2ED]/55 hover:bg-[#232A36] hover:text-[#F4F2ED]"
                        >
                          <MoreVertical className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                      {open && (
                        <div className="flex flex-wrap justify-end gap-1.5 pb-2.5 pr-2">
                          <button
                            type="button"
                            disabled={transfer !== undefined}
                            onClick={() => get(song, 'file')}
                            className={quietButton}
                          >
                            Save .zip file
                          </button>
                          <button
                            type="button"
                            onClick={() => void act(() => reportSong(song.id), 'Thanks. The report was recorded.')}
                            className={quietButton}
                          >
                            Report
                          </button>
                          {listing?.isOwner && (song.reports ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => void act(() => restoreSong(song.id), 'Reports cleared.')}
                              className={quietButton}
                            >
                              Clear reports
                            </button>
                          )}
                          {listing?.isOwner && (
                            <button
                              type="button"
                              onClick={() => {
                                if (confirmRemove !== song.id) return setConfirmRemove(song.id);
                                // Its "shared" tick in the share sheet no longer holds.
                                clearShareResults();
                                void act(() => removeSong(song.id), `Removed “${song.title}” from the library.`);
                              }}
                              className={`${quietButton} text-[#E05A47]`}
                            >
                              {confirmRemove === song.id ? 'Tap again to remove' : 'Remove'}
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {listing &&
              (ownerForm ? (
                <form onSubmit={submitOwner} className="mt-3 flex gap-2">
                  <input
                    type="password"
                    aria-label="Owner key"
                    placeholder="Owner key"
                    autoComplete="off"
                    value={ownerInput}
                    onChange={(e) => setOwnerInput(e.target.value)}
                    className={field}
                  />
                  <button type="submit" disabled={!ownerInput.trim()} className={`${quietButton} shrink-0`}>
                    Sign in
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (!listing.isOwner) return setOwnerForm(true);
                    setOwnerKey('');
                    void refresh();
                  }}
                  className="mx-auto mt-2 block min-h-[36px] px-3 text-[11px] text-[#F4F2ED]/40 underline-offset-2 hover:underline"
                >
                  {listing.isOwner ? 'Leave owner mode' : 'Owner tools'}
                </button>
              ))}
          </div>
        </>
      )}

      {sharing && listing && (
        <ShareSongSheet
          tracks={savedTracks}
          sharedTitles={new Set(listing.songs.map((s) => normalizeTrackTitle(s.title)))}
          maxSongBytes={listing.maxSongBytes}
          isOwner={listing.isOwner}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}
