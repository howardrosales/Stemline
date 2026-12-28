import { useState } from 'react';
import { Check, Copy, Download, FileArchive, X } from 'lucide-react';

interface BackendFile {
  name: string;
  url: string;
  note: string;
}

const KAGGLE_SCRIPT: BackendFile = {
  name: 'stemline_kaggle.py',
  url: '/hf-space/stemline_kaggle.py',
  note: 'Single or batch · Dual T4',
};

const KAGGLE_NOTEBOOK: BackendFile = {
  name: 'stemline_kaggle.ipynb',
  url: '/hf-space/stemline_kaggle.ipynb',
  note: 'Kaggle notebook (single/batch)',
};

const BACKEND_FILES: BackendFile[] = [
  { name: 'README.md', url: '/hf-space/README.md', note: 'Gradio ZeroGPU config' },
  { name: 'requirements.txt', url: '/hf-space/requirements.txt', note: 'Python packages' },
  { name: 'app.py', url: '/hf-space/app.py', note: 'BS-RoFormer + BEAT_THIS' },
];

const ZIP_FILE: BackendFile = {
  name: 'stemline-hf-space.zip',
  url: '/hf-space/stemline-hf-space.zip',
  note: 'All 3 HF Space files',
};

function copyWithFallback(text: string): boolean {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

interface BackendFilesModalProps {
  onClose: () => void;
}

export function BackendFilesModal({ onClose }: BackendFilesModalProps) {
  const [copiedName, setCopiedName] = useState<string | null>(null);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleCopy = async (file: BackendFile) => {
    setStatusMsg(null);
    try {
      const res = await fetch(file.url);
      if (!res.ok) throw new Error('Could not load file');
      const text = await res.text();
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          if (!copyWithFallback(text)) throw new Error('Clipboard blocked');
        }
      } else if (!copyWithFallback(text)) {
        throw new Error('Clipboard blocked');
      }
      setCopiedName(file.name);
      window.setTimeout(() => {
        setCopiedName((prev) => (prev === file.name ? null : prev));
      }, 1800);
    } catch {
      setStatusMsg(`Could not copy ${file.name}.`);
    }
  };

  const handleDownload = async (file: BackendFile) => {
    setStatusMsg(null);
    setDownloadingName(file.name);
    try {
      const res = await fetch(file.url);
      if (!res.ok) throw new Error('Could not load file');
      const buf = await res.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/octet-stream' });
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = file.name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    } catch {
      setStatusMsg(`Download blocked for ${file.name}. Use Copy instead.`);
    } finally {
      window.setTimeout(() => {
        setDownloadingName((prev) => (prev === file.name ? null : prev));
      }, 600);
    }
  };

  const isKaggleScriptCopied = copiedName === KAGGLE_SCRIPT.name;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Stem separator scripts"
      className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-black/70 px-5"
      onClick={onClose}
    >
      <div
        className="scroll-slim max-h-[92dvh] w-full max-w-sm overflow-y-auto rounded-xl bg-[#13171E] p-5 ring-1 ring-[#F4F2ED]/12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F4F2ED]">
              Stem separator scripts
            </h2>
            <p className="text-xs text-[#F4F2ED]/55">
              Copy the Kaggle script into one cell, or grab the HF Space files.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mb-4 space-y-2">
          <div className="text-[11px] font-medium text-[#F4F2ED]/55">
            Kaggle (Free · no card)
          </div>
          <button
            type="button"
            onClick={() => handleCopy(KAGGLE_SCRIPT)}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#F4F2ED] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            {isKaggleScriptCopied ? (
              <>
                <Check className="h-4 w-4 text-[#1C7C47]" aria-hidden="true" />
                <span>Copied Kaggle script</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copy Kaggle script</span>
              </>
            )}
          </button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => handleDownload(KAGGLE_SCRIPT)}
              disabled={downloadingName === KAGGLE_SCRIPT.name}
              className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-md bg-[#1D222B] px-2.5 text-[11px] font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save .py</span>
            </button>
            <button
              type="button"
              onClick={() => handleDownload(KAGGLE_NOTEBOOK)}
              disabled={downloadingName === KAGGLE_NOTEBOOK.name}
              className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-md bg-[#1D222B] px-2.5 text-[11px] font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save .ipynb</span>
            </button>
          </div>
        </div>

        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#F4F2ED]/55">
            Hugging Face Space
          </span>
          <button
            type="button"
            onClick={() => handleDownload(ZIP_FILE)}
            disabled={downloadingName === ZIP_FILE.name}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#E5A93C] hover:underline disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <FileArchive className="h-3 w-3" aria-hidden="true" />
            <span>Save .zip</span>
          </button>
        </div>

        <div className="space-y-2">
          {BACKEND_FILES.map((file) => {
            const isCopied = copiedName === file.name;
            return (
              <div
                key={file.name}
                className="flex items-center justify-between gap-2 rounded-lg bg-[#0C0F14] px-3 py-2.5 ring-1 ring-[#F4F2ED]/6"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs font-medium text-[#F4F2ED]">
                    {file.name}
                  </div>
                  <div className="truncate text-[11px] text-[#F4F2ED]/48">{file.note}</div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={`Copy ${file.name}`}
                    onClick={() => handleCopy(file)}
                    className="flex h-9 items-center gap-1 rounded-md bg-[#1D222B] px-2.5 text-[11px] font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    {isCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#5FD08F]" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`Download ${file.name}`}
                    onClick={() => handleDownload(file)}
                    disabled={downloadingName === file.name}
                    className="flex h-9 w-9 items-center justify-center rounded-md bg-[#1D222B] text-[#F4F2ED]/85 hover:bg-[#252C37] hover:text-[#F4F2ED] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {statusMsg && (
          <p className="mt-3 text-center text-xs text-[#E05A47]">{statusMsg}</p>
        )}
      </div>
    </div>
  );
}
