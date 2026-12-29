/** Small pieces shared by the end-of-song summary and the song card. */
import { KeyboardEvent, ReactNode, useEffect, useState } from 'react';

export const num = (n: number) => n.toLocaleString('en-US');
export const percent = (v: number) => `${Math.floor(v * 100)}%`;

export function Heading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <h3 className="mb-2 flex items-baseline justify-between gap-2 text-sm font-semibold text-[#F4F2ED]">
      <span>{children}</span>
      {aside && <span className="font-mono text-[11px] font-normal text-[#F4F2ED]/45">{aside}</span>}
    </h3>
  );
}

export function StatTile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl bg-[#F4F2ED]/[0.05] px-2 py-2.5 text-center compact:py-1.5">
      <div className="text-xl font-bold leading-tight tabular-nums text-[#F4F2ED] compact:text-lg">{children}</div>
      <div className="mt-0.5 text-[11px] leading-tight text-[#F4F2ED]/55">{label}</div>
    </div>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** Marks a tab that has something worth a look. */
  dot?: boolean;
}

export function Tabs<T extends string>({
  name,
  items,
  active,
  onChange,
}: {
  name: string;
  items: ReadonlyArray<TabItem<NoInfer<T>>>;
  active: T;
  onChange: (id: T) => void;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = items.findIndex((i) => i.id === active);
    const next = items[(at + step + items.length) % items.length];
    onChange(next.id);
    document.getElementById(`${name}-tab-${next.id}`)?.focus();
  };
  return (
    <div role="tablist" onKeyDown={onKeyDown} className="flex gap-1 rounded-full bg-[#0B0D10]/80 p-1">
      {items.map((item) => (
        <button
          key={item.id}
          id={`${name}-tab-${item.id}`}
          type="button"
          role="tab"
          aria-selected={active === item.id}
          aria-controls={`${name}-panel-${item.id}`}
          tabIndex={active === item.id ? 0 : -1}
          onClick={() => onChange(item.id)}
          className={`relative min-h-[38px] flex-auto rounded-full px-1 text-[13px] max-[389px]:text-xs sm:flex-1 sm:px-2 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
            active === item.id ? 'bg-[#F4F2ED] text-[#0B0D10]' : 'text-[#F4F2ED]/65 hover:text-[#F4F2ED]'
          }`}
        >
          {item.label}
          {item.dot && active !== item.id && (
            <span aria-hidden="true" className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-[#E5A93C]" />
          )}
        </button>
      ))}
    </div>
  );
}

export function TabPanel<T extends string>({
  name,
  id,
  active,
  children,
}: {
  name: string;
  id: T;
  active: T;
  children: ReactNode;
}) {
  return (
    <div
      id={`${name}-panel-${id}`}
      role="tabpanel"
      aria-labelledby={`${name}-tab-${id}`}
      hidden={active !== id}
      className="panel-in space-y-4"
    >
      {children}
    </div>
  );
}

/** A number that rolls up to its value once, for the big score. */
export function useCountUp(target: number, ms = 1100): number {
  const still =
    typeof window === 'undefined' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const [value, setValue] = useState(still ? target : 0);
  useEffect(() => {
    if (still) {
      setValue(target);
      return;
    }
    let raf = 0;
    let from: number | null = null;
    const tick = (now: number) => {
      from ??= now;
      const p = Math.min(1, (now - from) / ms);
      setValue(Math.round(target * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // A background tab pauses frames; the number must still arrive.
    const settle = window.setTimeout(() => setValue(target), ms + 100);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
    };
  }, [target, ms, still]);
  return value;
}

export interface RingSlice {
  name: string;
  value: number;
  color: string;
}

/** Accuracy in the middle, how each note landed around it. */
export function AccuracyRing({ accuracy, slices }: { accuracy: number; slices: readonly RingSlice[] }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  const R = 52;
  const C = 2 * Math.PI * R;
  let before = 0;
  return (
    <div className="relative h-[120px] w-[120px] shrink-0 compact:h-24 compact:w-24">
      <svg
        viewBox="0 0 120 120"
        className="h-full w-full -rotate-90"
        role="img"
        aria-label={slices.map((s) => `${s.value} ${s.name}`).join(', ')}
      >
        <mask id="ring-draw">
          <circle
            cx="60"
            cy="60"
            r={R}
            fill="none"
            stroke="#fff"
            strokeWidth="14"
            strokeDasharray={C}
            className="ring-draw"
          />
        </mask>
        <circle cx="60" cy="60" r={R} fill="none" stroke="rgba(244,242,237,0.08)" strokeWidth="11" />
        <g mask="url(#ring-draw)">
          {total > 0 &&
            slices.map((s) => {
              const length = (s.value / total) * C;
              const offset = -before;
              before += length;
              if (s.value === 0) return null;
              return (
                <circle
                  key={s.name}
                  cx="60"
                  cy="60"
                  r={R}
                  fill="none"
                  stroke={s.color}
                  strokeWidth="11"
                  strokeDasharray={`${length} ${C - length}`}
                  strokeDashoffset={offset}
                />
              );
            })}
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-bold leading-none tabular-nums text-[#F4F2ED] compact:text-2xl">{percent(accuracy)}</span>
        <span className="mt-1 text-[11px] text-[#F4F2ED]/55">accuracy</span>
      </div>
    </div>
  );
}

export function RecentScores({ scores }: { scores: readonly number[] }) {
  const top = Math.max(1, ...scores);
  return (
    <div className="flex h-12 items-end gap-1" role="img" aria-label={scores.map(num).join(', ')}>
      {scores.map((v, i) => (
        <span
          key={i}
          title={num(v)}
          className={`flex-1 rounded-t-md ${i === scores.length - 1 ? 'bg-[#E5A93C]' : 'bg-[#F4F2ED]/20'}`}
          style={{ height: `${Math.max(6, (v / top) * 100)}%` }}
        />
      ))}
    </div>
  );
}
