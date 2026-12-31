import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';

const KAGGLE_NOTEBOOK = {
  name: 'stemline_kaggle.ipynb',
  url: '/kaggle/stemline_kaggle.ipynb',
  note: 'v6.2.3 · 2 cells · 4 playable stems + backing',
};

type CopyTarget = 'cell1' | 'cell2';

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

function cellSource(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw.join('');
  return '';
}

/** Direct download and cell copy controls for the 2-cell Kaggle notebook. */
export function KaggleNotebookSection() {
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleCopyCell = async (target: CopyTarget) => {
    setStatusMsg(null);
    try {
      const res = await fetch(KAGGLE_NOTEBOOK.url);
      if (!res.ok) throw new Error('Could not load notebook');
      const nb = (await res.json()) as { cells?: Array<{ source?: unknown }> };
      const idx = target === 'cell1' ? 0 : 1;
      const text = cellSource(nb.cells?.[idx]?.source);
      if (!text) throw new Error('Missing cell content');
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          if (!copyWithFallback(text)) throw new Error('Clipboard blocked');
        }
      } else if (!copyWithFallback(text)) {
        throw new Error('Clipboard blocked');
      }
      setCopied(target);
      window.setTimeout(() => {
        setCopied((prev) => (prev === target ? null : prev));
      }, 1800);
    } catch {
      setStatusMsg(`Could not copy cell ${target === 'cell1' ? '1' : '2'}.`);
    }
  };

  const handleDownload = async () => {
    setStatusMsg(null);
    setDownloading(true);
    try {
      const res = await fetch(KAGGLE_NOTEBOOK.url);
      if (!res.ok) throw new Error('Could not load notebook');
      const buf = await res.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/octet-stream' });
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = KAGGLE_NOTEBOOK.name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    } catch {
      setStatusMsg(`Download blocked for ${KAGGLE_NOTEBOOK.name}. Use Copy cell 1 / 2 instead.`);
    } finally {
      window.setTimeout(() => setDownloading(false), 600);
    }
  };

  return (
    <div className="mt-2 space-y-2 border-t border-[#F4F2ED]/8 pt-4">
      <div className="text-[11px] font-medium text-[#F4F2ED]/55">
        Kaggle v6.2.3 · 2-cell notebook · Dual T4
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg bg-[#0C0F14] px-3 py-2.5 ring-1 ring-[#F4F2ED]/6">
        <div className="min-w-0">
          <div className="truncate font-mono text-xs font-medium text-[#F4F2ED]">
            {KAGGLE_NOTEBOOK.name}
          </div>
          <div className="truncate text-[11px] text-[#F4F2ED]/48">{KAGGLE_NOTEBOOK.note}</div>
        </div>

        <button
          type="button"
          aria-label={`Download ${KAGGLE_NOTEBOOK.name}`}
          onClick={handleDownload}
          disabled={downloading}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-[#1D222B] px-2.5 text-[11px] font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] hover:text-[#F4F2ED] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Download</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {(['cell1', 'cell2'] as const).map((target) => {
          const isCopied = copied === target;
          const label = target === 'cell1' ? 'Copy cell 1' : 'Copy cell 2';
          return (
            <button
              key={target}
              type="button"
              onClick={() => handleCopyCell(target)}
              className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-md bg-[#1D222B] px-3 text-[11px] font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              {isCopied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#5FD08F]" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </>
              )}
            </button>
          );
        })}
      </div>

      <p className="text-[11px] leading-relaxed text-[#F4F2ED]/48">
        Import the .ipynb in Kaggle, or paste cell 1 then cell 2 (GPU T4 x2, Internet ON, HF_TOKEN secret).
      </p>

      {statusMsg && (
        <p className="text-center text-xs text-[#E05A47]">{statusMsg}</p>
      )}
    </div>
  );
}
