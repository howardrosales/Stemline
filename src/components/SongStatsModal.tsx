/** Song card opened from the menu: bests, achievements and goals, without playing first. */
import { ReactNode, useEffect, useRef } from 'react';
import { Check, Lock, Play, X } from 'lucide-react';
import { SongRecord } from '../audio/runRecords';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { featStatus, stemGoals, suggestedGoals } from '../game/scoring/achievements';
import { MASTERY_ACCURACY } from '../game/scoring/report';
import {
  JUDGEMENT_POINTS,
  POCKET_SEC,
  STREAK_STEPS,
  TIGHT_SEC,
  lockSeconds,
} from '../game/scoring/scorer';
import { HIT_WINDOW_EARLY, HighwaySong, STEM_LABELS } from '../game/types';

const num = (n: number) => n.toLocaleString('en-US');
const percent = (v: number) => `${Math.floor(v * 100)}%`;
const ms = (sec: number) => Math.round(sec * 1000);

function Section({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="mb-2 flex justify-between gap-2 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-[#F4F2ED]/45">
        <span>{title}</span>
        {aside && <span>{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-[#0B0D10]/70 px-2 py-2 text-center">
      <div className="text-base font-bold leading-tight tabular-nums text-[#F4F2ED]">{value}</div>
      <div className="font-mono text-[10px] text-[#F4F2ED]/45">{label}</div>
    </div>
  );
}

export function SongStatsModal({
  song,
  record,
  fewestMisses,
  scrollSpeed,
  playDisabled,
  onPlay,
  onClose,
}: {
  song: HighwaySong;
  record: SongRecord | null;
  fewestMisses: number | undefined;
  scrollSpeed: number;
  playDisabled: boolean;
  onPlay: () => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => closeRef.current?.focus(), []);

  const stems = stemGoals(song, record);
  const feats = featStatus(song, record);
  const possible = feats.filter((f) => !f.blocked).length + stems.length;
  const done = feats.filter((f) => f.earned).length + stems.filter((s) => s.mastered).length;
  const last = record?.last;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Stats for ${song.title}`}
      data-testid="song-stats"
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 px-3 py-3"
      onClick={onClose}
    >
      <div
        className="flex max-h-full w-full max-w-md flex-col rounded-2xl bg-[#13171E] ring-1 ring-[#F4F2ED]/12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#F4F2ED]/8 p-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold tracking-tight text-[#F4F2ED]">{song.title}</h2>
            <p className="font-mono text-[11px] tabular-nums text-[#F4F2ED]/50">
              {Math.round(song.bpm)} bpm · scroll {scrollSpeed.toFixed(1)}× · {done}/{possible} achieved
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close song stats"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <Section
            title="Your bests"
            aside={record ? `${record.plays} ${record.plays === 1 ? 'play' : 'plays'}` : undefined}
          >
            <div className="grid grid-cols-3 gap-1.5">
              <Figure label="score" value={record ? num(record.bestScore) : '–'} />
              <Figure
                label="accuracy"
                value={record && record.bestAccuracy > 0 ? percent(record.bestAccuracy) : '–'}
              />
              <Figure label="streak" value={record ? String(record.bestStreak) : '–'} />
              <Figure label="max locks" value={record ? `${record.bestLayers}/${stems.length}` : '–'} />
              <Figure label="fewest misses" value={fewestMisses === undefined ? '–' : String(fewestMisses)} />
              <Figure
                label="mastered"
                value={`${stems.filter((s) => s.mastered).length}/${stems.length}`}
              />
            </div>
          </Section>

          <Section title="Try next">
            <ul className="space-y-1.5">
              {suggestedGoals(song, record, fewestMisses).map((g) => (
                <li key={g} className="rounded-lg bg-[#0B0D10]/50 px-3 py-2 text-xs text-[#F4F2ED]/80">
                  {g}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Stem mastery" aside={`${percent(MASTERY_ACCURACY)} accuracy`}>
            <ul className="space-y-1">
              {stems.map((s) => {
                const accent = STEM_THEMES[s.stem].accent;
                return (
                  <li
                    key={s.stem}
                    data-stats-stem={s.stem}
                    className="rounded-lg bg-[#0B0D10]/70 px-3 py-2"
                    style={{ borderLeft: `2px solid ${accent}` }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-[#F4F2ED]">{STEM_LABELS[s.stem]}</span>
                      <span className="font-mono text-[11px] tabular-nums" style={{ color: accent }}>
                        {s.mastered
                          ? '● mastered'
                          : s.bestAccuracy === null
                            ? 'no best yet'
                            : `best ${percent(s.bestAccuracy)}`}
                      </span>
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-[#F4F2ED]/45">
                      Master: hit {s.masteryNotes}+ of {s.notes} notes · Lock: {s.lockHits} clean hits
                    </div>
                  </li>
                );
              })}
            </ul>
          </Section>

          <Section title="Feats">
            <ul className="space-y-1">
              {feats.map((f) => (
                <li
                  key={f.name}
                  data-feat={f.name}
                  data-earned={f.earned}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 ${
                    f.earned ? 'bg-[#E5A93C]/14 ring-1 ring-[#E5A93C]/40' : 'bg-[#0B0D10]/70'
                  } ${f.blocked ? 'opacity-50' : ''}`}
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                      f.earned ? 'bg-[#E5A93C] text-[#0B0D10]' : 'ring-1 ring-[#F4F2ED]/20 text-[#F4F2ED]/40'
                    }`}
                    role="img"
                    aria-label={f.earned ? 'Earned' : f.blocked ? 'Not possible on this song' : 'Not earned yet'}
                  >
                    {f.earned ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : f.blocked ? (
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="min-w-0">
                    <span className={`block text-xs font-semibold ${f.earned ? 'text-[#FFD86B]' : 'text-[#F4F2ED]/85'}`}>
                      {f.name}
                    </span>
                    <span className="block text-[11px] leading-snug text-[#F4F2ED]/50">{f.blocked ?? f.how}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Section>

          {last && (
            <Section title="Last run" aside={new Date(last.at).toLocaleDateString()}>
              <div className="rounded-lg bg-[#0B0D10]/70 p-3 font-mono text-[11px] tabular-nums text-[#F4F2ED]/65">
                <div className="flex justify-between gap-2 text-[#F4F2ED]">
                  <span className="font-semibold">{num(last.score)}</span>
                  <span>{last.style}</span>
                </div>
                <div className="mt-1">
                  {percent(last.accuracy)} accuracy · streak {last.bestStreak} · locks {last.maxLayers}/
                  {last.stems.length}
                </div>
                <div>
                  Pocket {last.pocket} · Tight {last.tight} · Early {last.early} · Late {last.late} · Missed{' '}
                  {last.missed}
                </div>
                {(last.avgOffsetMs !== null || last.overstrums > 0) && (
                  <div>
                    {last.avgOffsetMs !== null &&
                      `Average ${Math.abs(Math.round(last.avgOffsetMs))} ms ${last.avgOffsetMs > 0 ? 'late' : 'early'}`}
                    {last.overstrums > 0 && ` · ${last.overstrums} bad strums`}
                  </div>
                )}
                <div className="mt-1.5 flex flex-wrap gap-x-3">
                  {last.stems
                    .filter((s) => s.accuracy !== null)
                    .map((s) => (
                      <span key={s.stem} style={{ color: STEM_THEMES[s.stem].accent }}>
                        {STEM_LABELS[s.stem]} {percent(s.accuracy ?? 0)} ({s.notesHit}/{s.chartNotes})
                      </span>
                    ))}
                </div>
              </div>
            </Section>
          )}

          {record && record.recent.length > 1 && (
            <Section title="Recent scores">
              <div className="flex h-10 items-end gap-1" role="img" aria-label={record.recent.map(num).join(', ')}>
                {record.recent.map((v, i) => (
                  <span
                    key={i}
                    title={num(v)}
                    className={`flex-1 rounded-t-sm ${i === record.recent.length - 1 ? 'bg-[#E5A93C]' : 'bg-[#F4F2ED]/22'}`}
                    style={{ height: `${Math.max(6, (v / Math.max(1, ...record.recent)) * 100)}%` }}
                  />
                ))}
              </div>
            </Section>
          )}

          <Section title="How scoring works">
            <ul className="space-y-1 text-[11px] leading-snug text-[#F4F2ED]/55">
              <li>
                Pocket (±{ms(POCKET_SEC)} ms) {JUDGEMENT_POINTS.pocket} · Tight (±{ms(TIGHT_SEC)} ms){' '}
                {JUDGEMENT_POINTS.tight} · Early/Late (±{ms(HIT_WINDOW_EARLY)} ms) {JUDGEMENT_POINTS.early}
              </li>
              <li>Streak {STREAK_STEPS.join(' / ')} gives 2× / 3× / 4×.</li>
              <li>
                Each locked stem adds 1× for {Math.round(lockSeconds(song.bpm))} s on this song. All stems locked
                (3 or more) adds 2× more.
              </li>
              <li>Records are saved only when you finish the song.</li>
            </ul>
          </Section>
        </div>

        <div className="border-t border-[#F4F2ED]/8 p-3">
          <button
            type="button"
            disabled={playDisabled}
            onClick={onPlay}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#F4F2ED] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-white disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            Play
          </button>
        </div>
      </div>
    </div>
  );
}
