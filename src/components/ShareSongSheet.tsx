import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileArchive, Loader2, X } from 'lucide-react';
import { ZipBatchSongEntry } from '../audio/zipLoader';
import { uploadSong } from '../library/api';
import { buildShareZip, readShareableSongs } from '../library/shareBundle';

interface ShareSongSheetProps {
  maxSongBytes: number;
  onClose: () => void;
  onShared: (title: string) => void;
}

type Step = 'pick' | 'reading' | 'form' | 'uploading';

export function ShareSongSheet({ maxSongBytes, onClose, onShared }: ShareSongSheetProps) {
  const [step, setStep] = useState<Step>('pick');
  const [songs, setSongs] = useState<ZipBatchSongEntry[]>([]);
  const [picked, setPicked] = useState(0);
  const [title, setTitle] = useState('');
  const [rights, setRights] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const close = () => {
    abortRef.current?.abort();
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

  useEffect(() => () => abortRef.current?.abort(), []);

  const chooseFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setStep('reading');
    try {
      const found = await readShareableSongs(file);
      setSongs(found);
      setPicked(0);
      setTitle(found[0].title.slice(0, 80));
      setStep('form');
    } catch (err) {
      setError((err as Error).message);
      setStep('pick');
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = title.trim();
    if (!name || !rights) return;
    setError(null);
    setProgress(0);
    setStep('uploading');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const bundle = await buildShareZip(songs[picked], name);
      if (bundle.size > maxSongBytes) {
        throw new Error(
          `This song is ${Math.round(bundle.size / 1048576)} MB; the limit is ${Math.round(maxSongBytes / 1048576)} MB. Use MP3 stems.`
        );
      }
      await uploadSong(name, bundle, setProgress, controller.signal);
      onShared(name);
      onClose();
    } catch (err) {
      if (controller.signal.aborted) return;
      setError((err as Error).message);
      setStep('form');
    }
  };

  const field =
    'min-h-[44px] w-full rounded-xl bg-[#0B0D10] px-3 text-base text-[#F4F2ED] ring-1 ring-[#F4F2ED]/12 focus:outline-2 focus:outline-[#E5A93C] sm:text-sm';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Share a song"
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:px-5"
    >
      <div className="scroll-slim max-h-[92dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl bg-[#13171E] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] ring-1 ring-[#F4F2ED]/12 sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight text-[#F4F2ED]">Share a song</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {(step === 'pick' || step === 'reading') && (
          <label className="flex min-h-[110px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#F4F2ED]/20 bg-[#171C25] px-4 text-center hover:bg-[#1E242E] focus-within:outline-2 focus-within:outline-[#E5A93C]">
            {step === 'reading' ? (
              <Loader2 className="h-6 w-6 animate-spin text-[#E5A93C]" aria-hidden="true" />
            ) : (
              <FileArchive className="h-6 w-6 text-[#E5A93C]" aria-hidden="true" />
            )}
            <span className="text-sm font-semibold text-[#F4F2ED]">
              {step === 'reading' ? 'Reading…' : 'Choose a Stemline .zip'}
            </span>
            <span className="text-xs text-[#F4F2ED]/55">The bundle from the Kaggle or HF Space separator</span>
            <input
              type="file"
              accept=".zip,application/zip"
              disabled={step === 'reading'}
              onChange={chooseFile}
              className="sr-only"
            />
          </label>
        )}

        {(step === 'form' || step === 'uploading') && (
          <form onSubmit={submit} className="space-y-4">
            {songs.length > 1 && (
              <label className="block text-xs font-medium text-[#F4F2ED]/85">
                Which song from this batch?
                <select
                  value={picked}
                  disabled={step === 'uploading'}
                  onChange={(e) => {
                    const index = Number(e.target.value);
                    setPicked(index);
                    setTitle(songs[index].title.slice(0, 80));
                  }}
                  className={`${field} mt-1.5`}
                >
                  {songs.map((song, index) => (
                    <option key={`${song.slug}-${index}`} value={index}>
                      {song.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-xs font-medium text-[#F4F2ED]/85">
              Song name
              <input
                value={title}
                maxLength={80}
                required
                disabled={step === 'uploading'}
                placeholder="Artist - Title"
                onChange={(e) => setTitle(e.target.value)}
                className={`${field} mt-1.5`}
              />
            </label>
            <label className="flex items-start gap-3 text-xs leading-relaxed text-[#F4F2ED]/75">
              <input
                type="checkbox"
                checked={rights}
                disabled={step === 'uploading'}
                onChange={(e) => setRights(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-[#E5A93C]"
              />
              I made this, or I have permission to share it. Others with access to this game can download it.
            </label>

            {step === 'uploading' ? (
              <div role="status">
                <div className="h-2 overflow-hidden rounded-full bg-[#0B0D10]">
                  <div
                    className="h-full rounded-full bg-[#E5A93C] transition-[width]"
                    style={{ width: `${Math.round(progress * 100)}%` }}
                  />
                </div>
                <p className="mt-1.5 text-center font-mono text-xs text-[#F4F2ED]/65">
                  {progress >= 1 ? 'Checking the bundle…' : `Uploading ${Math.round(progress * 100)}%. Keep this open.`}
                </p>
              </div>
            ) : (
              <button
                type="submit"
                disabled={!title.trim() || !rights}
                className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#F4F2ED] text-sm font-semibold text-[#0B0D10] hover:bg-white disabled:opacity-40"
              >
                Upload to shared library
              </button>
            )}
          </form>
        )}

        {error && (
          <p role="alert" className="mt-3 text-xs text-[#E05A47]">
            {error}
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}
