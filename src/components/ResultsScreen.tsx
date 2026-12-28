/** End-of-song breakdown: score, timing, route through the stems, and what to try next. */
import { ReactNode, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { SongRecord } from '../audio/runRecords';
import { BestMissesResult } from '../audio/trackLibraryStorage';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import {
  MASTERY_ACCURACY,
  MASTERY_COVERAGE,
  RunReport,
  StemReport,
} from '../game/scoring/report';
import { STEM_LABELS } from '../game/types';

export interface RunResult {
  report: RunReport;
  previous: SongRecord | null;
  record: SongRecord | null;
  duration: number;
}

const num = (n: number) => n.toLocaleString('en-US');
const percent = (v: number) => `${Math.floor(v * 100)}%`;

function offsetText(ms: number): string {
  const v = Math.round(ms);
  if (Math.abs(v) < 5) return 'dead on';
  return `${Math.abs(v)} ms ${v > 0 ? 'late' : 'early'}`;
}

function nextGoals({ report, previous, record }: RunResult): string[] {
  const goals: string[] = [];
  if (previous && report.score < previous.bestScore) {
    goals.push(`${num(previous.bestScore - report.score)} points short of your best. One cleaner route does it.`);
  }
  const unplayed = report.stems.find((s) => s.tally.airtimeSec < 3);
  if (unplayed) {
    goals.push(
      `Visit ${STEM_THEMES[unplayed.stem].venue}: you have not really played the ${STEM_LABELS[unplayed.stem]} part yet.`
    );
  }
  if (report.stems.length > 1 && report.maxLayers < report.stems.length) {
    goals.push(
      report.maxLayers === 0
        ? 'Lock a stem by filling its meter. Each lock adds ×1 to everything.'
        : `Keep ${report.maxLayers + 1} stems locked at once (this run: ${report.maxLayers}).`
    );
  }
  const closest = report.stems
    .filter((s) => !record?.mastered.includes(s.stem) && s.accuracy !== null && s.tally.airtimeSec >= 3)
    .sort((a, b) => (b.accuracy ?? 0) * Math.min(1, b.coverage * 2) - (a.accuracy ?? 0) * Math.min(1, a.coverage * 2))[0];
  if (closest) {
    goals.push(
      `Master ${STEM_LABELS[closest.stem]}: play ${percent(MASTERY_COVERAGE)} of its notes at ${percent(MASTERY_ACCURACY)} accuracy (now ${percent(closest.coverage)} at ${percent(closest.accuracy ?? 0)}).`
    );
  }
  if (report.overstrums >= 3) {
    goals.push(`${report.overstrums} bad strums broke your streak. Tap only when a note arrives.`);
  }
  if (goals.length === 0) goals.push('Try a different route through the stems and see if it scores higher.');
  return goals.slice(0, 3);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="mb-2 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-[#F4F2ED]/45">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-[#0B0D10]/70 px-2 py-2 text-center">
      <div className="text-lg font-bold leading-tight tabular-nums text-[#F4F2ED]">{children}</div>
      <div className="font-mono text-[10px] text-[#F4F2ED]/45">{label}</div>
    </div>
  );
}

function RouteRibbon({ report, duration }: { report: RunReport; duration: number }) {
  const x = (t: number) => `${Math.max(0, Math.min(100, (t / Math.max(1, duration)) * 100))}%`;
  return (
    <div>
      <div className="space-y-1" role="img" aria-label="Which stem you played across the song">
        {report.stems.map(({ stem }) => (
          <div key={stem} className="flex items-center gap-2">
            <span className="w-12 shrink-0 font-mono text-[10px] text-[#F4F2ED]/55">
              {STEM_LABELS[stem]}
            </span>
            <div className="relative h-3 flex-1 overflow-hidden rounded-sm bg-[#0B0D10]/80">
              {report.route
                .filter((r) => r.stem === stem)
                .map((r, i) => (
                  <span
                    key={i}
                    className="absolute inset-y-0"
                    style={{
                      left: x(r.start),
                      width: x(r.end - r.start),
                      background: STEM_THEMES[stem].accent,
                      opacity: 0.45,
                    }}
                  />
                ))}
              {report.marks
                .filter((m) => m.stem === stem)
                .map((m, i) => (
                  <span
                    key={i}
                    className="absolute inset-y-0"
                    style={{
                      left: x(m.time),
                      width: m.kind === 'miss' ? 1.5 : 3,
                      background: m.kind === 'miss' ? '#FF5A4C' : '#FFF3C4',
                    }}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-1.5 font-mono text-[10px] text-[#F4F2ED]/40">
        Colour = where you played · bright = lock · red = miss · {report.switches} switches
      </p>
    </div>
  );
}

function StemCard({ s, record }: { s: StemReport; record: SongRecord | null }) {
  const theme = STEM_THEMES[s.stem];
  const t = s.tally;
  const peak = Math.max(1, ...s.timingBins);
  const missed = t.misses + t.drops;
  const mastered = record?.mastered.includes(s.stem);
  const played = s.accuracy !== null;

  return (
    <div
      data-summary-stem={s.stem}
      className="rounded-lg bg-[#0B0D10]/70 p-3"
      style={{ borderTop: `2px solid ${theme.accent}` }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-[#F4F2ED]">
          {STEM_LABELS[s.stem]}
          {mastered && (
            <span className="ml-1.5 font-mono text-[9px] uppercase" style={{ color: theme.accent }}>
              ● mastered
            </span>
          )}
        </span>
        <span className="text-lg font-bold tabular-nums" style={{ color: theme.accent }}>
          {played ? percent(s.accuracy ?? 0) : '–'}
        </span>
      </div>
      {!played ? (
        <p className="mt-1 text-xs text-[#F4F2ED]/45">Not played this run. {theme.venue} is waiting.</p>
      ) : (
        <>
          <div className="mt-1 flex justify-between gap-2 font-mono text-[11px] tabular-nums text-[#F4F2ED]/65">
            <span>{s.signature.label}</span>
            <span className="font-semibold text-[#F4F2ED]">{s.signature.value}</span>
          </div>
          <div className="mt-2 flex h-7 items-end gap-px" role="img" aria-label="Timing spread, early to late">
            {s.timingBins.map((v, i) => (
              <span
                key={i}
                className="flex-1 rounded-t-[1px]"
                style={{
                  height: `${Math.max(6, (v / peak) * 100)}%`,
                  background: theme.accent,
                  opacity: i === 4 ? 1 : 0.55,
                }}
              />
            ))}
          </div>
          <div className="flex justify-between font-mono text-[9px] text-[#F4F2ED]/35">
            <span>early</span>
            <span>{s.avgOffsetMs === null ? '' : offsetText(s.avgOffsetMs)}</span>
            <span>late</span>
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px] tabular-nums text-[#F4F2ED]/55">
            {[
              ['Hit', `${t.notesHit}/${t.chartNotes}`],
              ['Missed', String(missed)],
              ['Streak', String(t.bestStreak)],
              ['Locks', String(t.locks)],
              ['On stage', `${Math.round(t.airtimeSec)}s`],
              ['Points', num(t.points)],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between">
                <dt>{k}</dt>
                <dd className={k === 'Missed' && missed > 0 ? 'text-[#FF8A7C]' : 'text-[#F4F2ED]/85'}>{v}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}

export function ResultsScreen({
  title,
  result,
  bestMissed,
  inputOffsetMs,
  onApplyOffset,
  onMenu,
  onReplay,
}: {
  title: string;
  result: RunResult;
  bestMissed: BestMissesResult | null;
  inputOffsetMs: number;
  onApplyOffset: (ms: number) => void;
  onMenu: () => void;
  onReplay: () => void;
}) {
  const { report, previous, record } = result;
  const [appliedOffset, setAppliedOffset] = useState<number | null>(null);
  const newBest = report.totalHits > 0 && previous !== null && report.score > previous.bestScore;
  const judged = [
    ['Pocket', report.pocket, '#FFD86B'],
    ['Tight', report.tight, '#63D9C9'],
    ['Early', report.early, '#7BA7FF'],
    ['Late', report.late, '#E89A6A'],
    ['Missed', report.totalMissed, '#FF6A5C'],
  ] as const;
  const judgedTotal = Math.max(1, judged.reduce((a, j) => a + j[1], 0));
  // Only suggest calibration from a steady sample, so it is signal and not noise.
  const offsetAdvice =
    report.avgOffsetMs !== null &&
    report.totalHits >= 24 &&
    Math.abs(report.avgOffsetMs) >= 18 &&
    (report.jitterMs ?? 99) < 40
      ? Math.round((inputOffsetMs + report.avgOffsetMs) / 5) * 5
      : null;

  return (
    <div
      role="dialog"
      aria-label="Run results"
      data-testid="results"
      className="fixed inset-0 z-20 flex items-center justify-center bg-black/55 px-3 pb-3 pt-16"
    >
      <div className="flex max-h-full w-full max-w-xl flex-col rounded-2xl bg-[#13171E]/97 ring-1 ring-[#F4F2ED]/12">
        <div className="scroll-slim min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="text-center">
            <div className="truncate font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-[#E5A93C]">
              {title}
            </div>
            <div data-testid="results-score" className="mt-1 text-5xl font-bold leading-none tabular-nums text-[#F4F2ED]">
              {num(report.score)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-[#F4F2ED]/55">
              {newBest ? (
                <span className="font-semibold text-[#FFD86B]">
                  New record · +{num(report.score - previous.bestScore)}
                </span>
              ) : previous ? (
                `Record ${num(previous.bestScore)}`
              ) : (
                'First run on the board'
              )}
            </div>
            <h2 className="mt-3 text-lg font-semibold text-[#F4F2ED]">{report.identity.title}</h2>
            <p className="text-xs text-[#F4F2ED]/55">{report.identity.line}</p>
          </div>

          <div className="mt-4 grid grid-cols-4 gap-1.5">
            <Figure label="accuracy">{percent(report.accuracy)}</Figure>
            <Figure label="best streak">{report.bestStreak}</Figure>
            <Figure label="max locks">
              {report.maxLayers}/{report.stems.length}
            </Figure>
            <Figure label="missed">
              <span
                data-testid="summary-total-missed"
                className={report.totalMissed === 0 ? 'text-[#38B2AC]' : undefined}
              >
                {report.totalMissed}
              </span>
            </Figure>
          </div>
          {bestMissed && (
            <p data-testid="summary-best" className="mt-1.5 text-center font-mono text-[11px] text-[#F4F2ED]/45">
              {bestMissed.isNewBest
                ? `Fewest misses yet${bestMissed.previousBest !== null ? ` (was ${bestMissed.previousBest})` : ''}`
                : `Fewest misses: ${bestMissed.best}`}
            </p>
          )}

          <Section title="Timing">
            <div className="flex h-2 overflow-hidden rounded-full bg-[#0B0D10]">
              {judged.map(([name, n, color]) => (
                <span key={name} style={{ width: `${(n / judgedTotal) * 100}%`, background: color }} />
              ))}
            </div>
            <div className="mt-1.5 grid grid-cols-5 text-center font-mono text-[10px]">
              {judged.map(([name, n, color]) => (
                <div key={name}>
                  <div className="text-sm font-semibold tabular-nums" style={{ color }}>
                    {n}
                  </div>
                  <div className="text-[#F4F2ED]/45">{name}</div>
                </div>
              ))}
            </div>
            {report.avgOffsetMs !== null && (
              <p className="mt-2 text-center font-mono text-[11px] text-[#F4F2ED]/55">
                Average {offsetText(report.avgOffsetMs)}
                {report.jitterMs !== null && ` · spread ±${Math.round(report.jitterMs)} ms`}
                {report.overstrums > 0 && ` · ${report.overstrums} bad strums`}
              </p>
            )}
            {appliedOffset !== null ? (
              <p role="status" className="mt-1 text-center text-xs text-[#63D9C9]">
                Timing offset set to {appliedOffset} ms for your next run.
              </p>
            ) : (
              offsetAdvice !== null &&
              offsetAdvice !== inputOffsetMs && (
                <button
                  type="button"
                  onClick={() => {
                    onApplyOffset(offsetAdvice);
                    setAppliedOffset(offsetAdvice);
                  }}
                  className="mx-auto mt-2 block rounded-md bg-[#1D222B] px-3 py-1.5 text-xs font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37]"
                >
                  Always this way? Set timing offset to {offsetAdvice} ms
                </button>
              )
            )}
          </Section>

          {report.feats.length > 0 && (
            <Section title="Feats">
              <div className="flex flex-wrap gap-1.5">
                {report.feats.map((f) => (
                  <span key={f.name} className="rounded-md bg-[#E5A93C]/14 px-2.5 py-1.5 ring-1 ring-[#E5A93C]/40">
                    <span className="block text-xs font-semibold text-[#FFD86B]">{f.name}</span>
                    <span className="block font-mono text-[10px] text-[#F4F2ED]/55">{f.detail}</span>
                  </span>
                ))}
              </div>
            </Section>
          )}

          <Section title="Your route">
            <RouteRibbon report={report} duration={result.duration} />
          </Section>

          <Section title="Stem by stem">
            <div className="grid gap-2 sm:grid-cols-2">
              {report.stems.map((s) => (
                <StemCard key={s.stem} s={s} record={record} />
              ))}
            </div>
          </Section>

          {record && record.recent.length > 1 && (
            <Section title="Recent runs on this track">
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

          <Section title="Next run">
            <ul className="space-y-1.5">
              {nextGoals(result).map((g) => (
                <li key={g} className="rounded-lg bg-[#0B0D10]/50 px-3 py-2 text-xs text-[#F4F2ED]/80">
                  {g}
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <div className="grid grid-cols-2 gap-2.5 border-t border-[#F4F2ED]/8 p-3">
          <button
            type="button"
            onClick={onMenu}
            className="flex min-h-[46px] items-center justify-center rounded-xl bg-[#1D222B] px-4 py-2.5 text-sm font-semibold text-[#F4F2ED]/85 transition-colors hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            Song menu
          </button>
          <button
            type="button"
            data-testid="summary-replay"
            onClick={onReplay}
            className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#F4F2ED] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] transition-transform duration-150 hover:bg-white active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Replay
          </button>
        </div>
      </div>
    </div>
  );
}
