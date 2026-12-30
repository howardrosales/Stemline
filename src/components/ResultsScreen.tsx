/**
 * End-of-song summary. The headline answers "how did I do?" at a glance; the
 * detail waits behind three tabs: highlights, timing and the band.
 */
import { useState } from 'react';
import { ChevronDown, RotateCcw, Share2, Target } from 'lucide-react';
import type { SongRecord } from '../model/records';
import { BestMissesResult } from '../audio/trackLibraryStorage';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { CareerGain } from '../game/meta/career';
import { LAMP_LABELS, RunGrade } from '../game/meta/grade';
import { WeakSpot } from '../game/meta/practice';
import { GradeBadge } from './GradeBadge';
import { TIER_BLURBS, TIER_COLORS, TIER_NAMES, Tier } from '../game/tiers';
import { unlockRule } from './TierPicker';
import {
  MASTERY_ACCURACY,
  MASTERY_COVERAGE,
  RunReport,
  StemReport,
} from '../game/scoring/report';
import { STEM_LABELS } from '../game/types';
import {
  AccuracyRing,
  Heading,
  RecentScores,
  StatTile,
  TabPanel,
  Tabs,
  num,
  percent,
  useCountUp,
} from './summaryUi';

export interface RunResult {
  report: RunReport;
  previous: SongRecord | null;
  record: SongRecord | null;
  duration: number;
  meta?: {
    run: RunGrade;
    rating: number;
    ratingGain: number;
    /** The next mark within reach, in words. */
    target: string | null;
    gain: CareerGain;
    weak: WeakSpot | null;
    tier: {
      /** The tier this run was played on. */
      played: Tier;
      /** Just unlocked by this run. */
      opened: Tier | null;
      /** The next tier, when this song has one and it is still closed. */
      locked: Tier | null;
    };
  };
}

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
        Colour: where you played · pale: a lock · red: a miss
      </p>
    </div>
  );
}

type Tab = 'highlights' | 'timing' | 'band';

/** A friendly word for the run, so the numbers do not have to be decoded first. */
function headline({ accuracy, totalHits, totalMissed }: RunReport): string {
  if (totalHits < 8) return 'Warm-up done';
  if (totalMissed === 0 && accuracy >= MASTERY_ACCURACY) return 'Flawless!';
  if (accuracy >= MASTERY_ACCURACY) return 'Brilliant set!';
  if (accuracy >= 0.75) return 'Great set!';
  if (accuracy >= 0.6) return 'Nice playing!';
  if (accuracy >= 0.4) return 'Getting there!';
  return 'Good start!';
}

/** The timing sentence in everyday words. */
function timingStory(avgMs: number | null): string {
  if (avgMs === null) return 'Play a few notes to see your timing.';
  const v = Math.round(avgMs);
  if (Math.abs(v) < 12) return 'Right on the beat.';
  return `You tap about ${Math.abs(v)} ms ${v > 0 ? 'after' : 'before'} the beat.`;
}

function StemRow({ s, record }: { s: StemReport; record: SongRecord | null }) {
  const theme = STEM_THEMES[s.stem];
  const t = s.tally;
  const peak = Math.max(1, ...s.timingBins);
  const mastered = record?.mastered.includes(s.stem);
  const played = s.accuracy !== null;

  const head = (
    <>
      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: theme.accent }} />
      <span className="w-14 shrink-0 text-sm font-semibold text-[#F4F2ED]">{STEM_LABELS[s.stem]}</span>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#F4F2ED]/8">
        <span
          className="block h-full rounded-full"
          style={{ width: `${(s.accuracy ?? 0) * 100}%`, background: theme.accent }}
        />
      </span>
      <span className="w-11 shrink-0 text-right text-sm font-bold tabular-nums text-[#F4F2ED]">
        {played ? percent(s.accuracy ?? 0) : '–'}
      </span>
    </>
  );

  if (!played) {
    return (
      <div data-summary-stem={s.stem} className="flex min-h-[44px] items-center gap-2.5 px-3 opacity-55">
        {head}
        <span className="sr-only">Not played this run. {theme.venue} is waiting.</span>
        <span className="h-4 w-4 shrink-0" />
      </div>
    );
  }

  return (
    <details data-summary-stem={s.stem} className="group rounded-2xl bg-[#F4F2ED]/[0.04]">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2.5 rounded-2xl px-3 focus-visible:outline-2 focus-visible:outline-[#E5A93C] [&::-webkit-details-marker]:hidden">
        {head}
        <ChevronDown
          className="h-4 w-4 shrink-0 text-[#F4F2ED]/45 transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="px-3 pb-3 pt-1">
        <p className="flex justify-between gap-2 text-xs text-[#F4F2ED]/65">
          <span>
            {s.signature.label}{' '}
            <span className="font-semibold tabular-nums text-[#F4F2ED]">{s.signature.value}</span>
          </span>
          {mastered && (
            <span className="font-semibold" style={{ color: theme.accent }}>
              Mastered
            </span>
          )}
        </p>
        <div className="mt-2 flex h-8 items-end gap-px" role="img" aria-label="Timing spread, early to late">
          {s.timingBins.map((v, i) => (
            <span
              key={i}
              className="flex-1 rounded-t-sm"
              style={{
                height: `${Math.max(6, (v / peak) * 100)}%`,
                background: theme.accent,
                opacity: i === 4 ? 1 : 0.5,
              }}
            />
          ))}
        </div>
        <div className="flex justify-between text-[10px] text-[#F4F2ED]/40">
          <span>early</span>
          <span>late</span>
        </div>
        <dl className="mt-2 grid grid-cols-3 gap-y-2 text-center">
          {[
            ['Hit', `${t.notesHit}/${t.chartNotes}`],
            ['Missed', String(t.misses)],
            ['Streak', String(t.bestStreak)],
            ['Locks', String(t.locks)],
            ['Time', `${Math.round(t.airtimeSec)}s`],
            ['Points', num(t.points)],
          ].map(([k, v]) => (
            <div key={k} className="flex flex-col-reverse">
              <dt className="text-[10px] text-[#F4F2ED]/45">{k}</dt>
              <dd className="text-sm font-semibold tabular-nums text-[#F4F2ED]">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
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
  onDrill,
  onPlayTier,
}: {
  title: string;
  result: RunResult;
  bestMissed: BestMissesResult | null;
  inputOffsetMs: number;
  onApplyOffset: (ms: number) => void;
  onMenu: () => void;
  onReplay: () => void;
  onDrill: (spot: WeakSpot) => void;
  onPlayTier: (tier: Tier) => void;
}) {
  const { report, previous, record } = result;
  const [tab, setTab] = useState<Tab>('highlights');
  const [appliedOffset, setAppliedOffset] = useState<number | null>(null);
  const [shared, setShared] = useState<string | null>(null);
  const meta = result.meta;
  const shownScore = useCountUp(report.score);
  const newBest = report.totalHits > 0 && previous !== null && report.score > previous.bestScore;
  const judged = [
    { name: 'Pocket', value: report.pocket, color: '#FFD86B', hint: 'spot on' },
    { name: 'Tight', value: report.tight, color: '#63D9C9', hint: 'very close' },
    { name: 'Early', value: report.early, color: '#7BA7FF', hint: 'a bit soon' },
    { name: 'Late', value: report.late, color: '#E89A6A', hint: 'a bit behind' },
    { name: 'Missed', value: report.totalMissed, color: '#FF6A5C', hint: 'went by' },
  ];
  const most = Math.max(1, ...judged.map((j) => j.value));
  const targets = report.totalHits + report.totalMissed;
  // Only suggest calibration from a steady sample, so it is signal and not noise.
  const offsetAdvice =
    report.avgOffsetMs !== null &&
    report.totalHits >= 24 &&
    Math.abs(report.avgOffsetMs) >= 18 &&
    (report.jitterMs ?? 99) < 40
      ? Math.round((inputOffsetMs + report.avgOffsetMs) / 5) * 5
      : null;
  const canCalibrate = offsetAdvice !== null && offsetAdvice !== inputOffsetMs && appliedOffset === null;
  const star = report.stems
    .filter((s) => s.accuracy !== null && s.tally.hits >= 8)
    .sort((a, b) => (b.accuracy ?? 0) - (a.accuracy ?? 0))[0];
  const [goal, ...moreGoals] = nextGoals(result);

  const share = async () => {
    if (!meta) return;
    const lamp = LAMP_LABELS[meta.run.lamp];
    const text = `Stemline · ${title}: ${meta.run.grade}${lamp ? ` (${lamp})` : ''}, ${num(report.score)} points, ${percent(report.accuracy)}. Can you beat it?`;
    try {
      // The share sheet on phones; the clipboard where there is none.
      if (navigator.share) {
        await navigator.share({ text });
      } else {
        await navigator.clipboard.writeText(text);
        setShared('Copied!');
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') setShared('Could not share');
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Run results"
      data-testid="results"
      className="fixed inset-0 z-20 flex items-end justify-center bg-black/60 px-2 pb-2 pt-14 sm:items-center sm:pb-4 short:pt-2"
    >
      <div className="sheet-in flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl bg-[#13171E]/97 ring-1 ring-[#F4F2ED]/12 wide:h-[34rem] wide:max-w-3xl">
        <div className="scroll-slim min-h-0 flex-1 overflow-y-auto wide:grid wide:grid-cols-[18rem_minmax(0,1fr)] wide:grid-rows-[minmax(0,1fr)] wide:overflow-hidden">
          {/* The whole story at a glance */}
          <div className="scroll-slim px-4 pb-3 pt-4 text-center compact:pb-1 compact:pt-2.5 wide:overflow-y-auto wide:border-r wide:border-[#F4F2ED]/8">
            <p className="truncate text-xs text-[#F4F2ED]/55">
              {title}
              {meta && meta.tier.played > 1 && (
                <span className="font-semibold" style={{ color: TIER_COLORS[meta.tier.played] }}>
                  {' '}
                  · {TIER_NAMES[meta.tier.played]}
                </span>
              )}
            </p>
            <h2 className="mt-0.5 text-2xl font-bold leading-tight text-[#F4F2ED] compact:text-xl">{headline(report)}</h2>

            {meta && report.totalHits > 0 && (
              <div data-testid="results-grade" className="mt-2 flex items-center justify-center gap-2.5 compact:mt-1">
                <GradeBadge grade={meta.run.grade} lamp={meta.run.lamp} large />
                <div className="text-left leading-tight">
                  {meta.run.lamp !== 'none' && (
                    <p className="text-sm font-bold text-[#F4F2ED]">{LAMP_LABELS[meta.run.lamp]}</p>
                  )}
                  <p className="text-xs tabular-nums text-[#F4F2ED]/60">
                    Lv {Math.round(meta.run.level)} · rating {num(meta.rating)}
                    {meta.ratingGain > 0 && <span className="font-bold text-[#63D9C9]"> +{num(meta.ratingGain)}</span>}
                  </p>
                </div>
              </div>
            )}

            {meta?.tier.opened && (
              <div
                data-testid="results-unlock"
                role="status"
                className="mt-3 rounded-2xl bg-[#F4F2ED]/[0.06] px-3 py-2.5 ring-1 compact:mt-2"
                style={{ ['--tw-ring-color' as string]: TIER_COLORS[meta.tier.opened] }}
              >
                <p className="text-sm font-bold" style={{ color: TIER_COLORS[meta.tier.opened] }}>
                  {TIER_NAMES[meta.tier.opened]} unlocked
                </p>
                <p className="text-xs text-[#F4F2ED]/60">{TIER_BLURBS[meta.tier.opened]}</p>
                <button
                  type="button"
                  data-testid="results-play-tier"
                  onClick={() => onPlayTier(meta.tier.opened!)}
                  className="mt-2 min-h-[40px] w-full rounded-xl text-sm font-semibold text-[#0B0D10] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  style={{ background: TIER_COLORS[meta.tier.opened] }}
                >
                  Play {TIER_NAMES[meta.tier.opened]}
                </button>
              </div>
            )}

            <div className="mt-3 flex items-center justify-center gap-4 compact:mt-2 wide:flex-col wide:gap-2 short:flex-row short:gap-3">
              <AccuracyRing accuracy={report.accuracy} slices={judged} />
              <div className="min-w-0 text-left wide:text-center short:text-left">
                <div
                  data-testid="results-score"
                  className="text-4xl font-bold leading-none tabular-nums text-[#F4F2ED] short:text-3xl"
                >
                  {num(shownScore)}
                </div>
                <div className="mt-1.5 text-xs text-[#F4F2ED]/55">
                  {newBest ? (
                    <span className="inline-block rounded-full bg-[#FFD86B] px-2.5 py-1 font-semibold text-[#1A1204]">
                      New best +{num(report.score - previous.bestScore)}
                    </span>
                  ) : previous ? (
                    `Your best: ${num(previous.bestScore)}`
                  ) : (
                    'First score on the board'
                  )}
                </div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-1.5 compact:mt-2">
              <StatTile label="notes hit">
                {report.totalHits}
                <span className="text-xs font-normal text-[#F4F2ED]/45">/{targets}</span>
              </StatTile>
              <StatTile label="best streak">{report.bestStreak}</StatTile>
              <StatTile label="missed">
                <span
                  data-testid="summary-total-missed"
                  className={report.totalMissed === 0 ? 'text-[#63D9C9]' : undefined}
                >
                  {report.totalMissed}
                </span>
              </StatTile>
            </div>
            {bestMissed && (
              <p data-testid="summary-best" className="mt-2 text-[11px] text-[#F4F2ED]/45">
                {bestMissed.isNewBest
                  ? `Fewest misses yet${bestMissed.previousBest !== null ? ` (was ${bestMissed.previousBest})` : ''}`
                  : `Fewest misses: ${bestMissed.best}`}
              </p>
            )}
          </div>

          {/* The detail, one topic at a time */}
          <div className="flex min-w-0 flex-col wide:min-h-0">
            <div className="sticky top-0 z-10 bg-[#13171E] px-4 py-2 wide:static wide:pt-4">
              <Tabs
                name="results"
                active={tab}
                onChange={setTab}
                items={[
                  { id: 'highlights', label: 'Highlights' },
                  { id: 'timing', label: 'Timing', dot: canCalibrate },
                  { id: 'band', label: 'The band' },
                ]}
              />
            </div>
            <div className="scroll-slim px-4 pb-4 pt-2 wide:min-h-0 wide:flex-1 wide:overflow-y-auto">
              <TabPanel name="results" id="highlights" active={tab}>
                {meta?.target && (
                  <p
                    data-testid="results-target"
                    className="flex gap-2.5 rounded-2xl bg-[#63D9C9]/10 px-3 py-3 text-[13px] font-semibold leading-snug text-[#F4F2ED]"
                  >
                    <Target className="mt-0.5 h-4 w-4 shrink-0 text-[#63D9C9]" aria-hidden="true" />
                    {meta.target}
                  </p>
                )}

                {meta?.tier.locked && report.accuracy >= 0.6 && (
                  <p data-testid="results-tier-rule" className="px-1 text-xs leading-snug text-[#F4F2ED]/55">
                    <span className="font-semibold" style={{ color: TIER_COLORS[meta.tier.locked] }}>
                      {TIER_NAMES[meta.tier.locked]} is next.
                    </span>{' '}
                    {unlockRule(meta.tier.locked)} This run: {percent(report.accuracy)} accuracy,{' '}
                    {percent(Math.min(1, meta.run.participation))} of a part.
                  </p>
                )}

                {meta?.weak && (
                  <button
                    type="button"
                    data-testid="results-drill"
                    onClick={() => onDrill(meta.weak!)}
                    className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl bg-[#FF6A5C]/12 px-4 py-2 text-left ring-1 ring-[#FF6A5C]/40 hover:bg-[#FF6A5C]/20 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-[#F4F2ED]">Drill your weak spot</span>
                      <span className="block text-xs text-[#F4F2ED]/65">
                        {STEM_LABELS[meta.weak.stem]} {meta.weak.section.label} · {meta.weak.misses} missed
                      </span>
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-lg text-[#FF8A7C]">
                      →
                    </span>
                  </button>
                )}

                {meta && meta.gain.xp > 0 && (
                  <div data-testid="results-career" className="space-y-1 rounded-2xl bg-[#F4F2ED]/[0.05] px-4 py-3 text-[13px] text-[#F4F2ED]/80">
                    {meta.gain.streakDay !== null && (
                      <p className="font-semibold text-[#FF9A5C]">Day {meta.gain.streakDay} streak</p>
                    )}
                    {meta.gain.completed.map((label) => (
                      <p key={label} className="text-[#63D9C9]">✓ {label}</p>
                    ))}
                    {meta.gain.setlistCleared && <p className="font-bold text-[#FFD86B]">Today's setlist cleared!</p>}
                    {meta.gain.levelUp !== null && <p className="font-bold text-[#FFD86B]">Career level {meta.gain.levelUp}!</p>}
                    <p className="text-xs text-[#F4F2ED]/50">+{num(meta.gain.xp)} XP</p>
                  </div>
                )}

                {meta && report.totalHits > 0 && (
                  <button
                    type="button"
                    onClick={() => void share()}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-[#F4F2ED]/[0.06] text-xs font-semibold text-[#F4F2ED]/80 hover:bg-[#F4F2ED]/10 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                  >
                    <Share2 className="h-4 w-4" aria-hidden="true" />
                    {shared ?? 'Challenge a friend'}
                  </button>
                )}

                <div className="rounded-2xl bg-[#E5A93C]/10 px-4 py-3">
                  <p className="text-xs text-[#F4F2ED]/55">Your style tonight</p>
                  <p className="text-lg font-bold text-[#FFD86B]">{report.identity.title}</p>
                  <p className="text-[13px] leading-snug text-[#F4F2ED]/75">{report.identity.line}</p>
                </div>

                {star && (
                  <p className="flex items-center gap-2.5 px-1 text-[13px] text-[#F4F2ED]/75">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: STEM_THEMES[star.stem].accent }}
                    />
                    <span>
                      Strongest part: <b className="text-[#F4F2ED]">{STEM_LABELS[star.stem]}</b> at{' '}
                      {percent(star.accuracy ?? 0)}
                    </span>
                  </p>
                )}

                {report.feats.length > 0 && (
                  <section>
                    <Heading>Earned this run</Heading>
                    <div className="flex flex-wrap gap-1.5">
                      {report.feats.map((f) => (
                        <span
                          key={f.name}
                          title={f.detail}
                          className="rounded-full bg-[#E5A93C]/14 px-3 py-1.5 text-xs font-semibold text-[#FFD86B] ring-1 ring-[#E5A93C]/40"
                        >
                          ★ {f.name}
                        </span>
                      ))}
                    </div>
                  </section>
                )}

                <section>
                  <Heading>Try next</Heading>
                  <p className="flex gap-2.5 rounded-2xl bg-[#F4F2ED]/[0.05] px-3 py-3 text-[13px] leading-snug text-[#F4F2ED]/85">
                    <Target className="mt-0.5 h-4 w-4 shrink-0 text-[#63D9C9]" aria-hidden="true" />
                    {goal}
                  </p>
                  {moreGoals.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer px-1 py-2 text-xs text-[#F4F2ED]/50 hover:text-[#F4F2ED]">
                        More ideas
                      </summary>
                      <ul className="space-y-1.5 px-1 text-xs leading-snug text-[#F4F2ED]/65">
                        {moreGoals.map((g) => (
                          <li key={g}>{g}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </section>
              </TabPanel>

              <TabPanel name="results" id="timing" active={tab}>
                <section>
                  <Heading>{timingStory(report.avgOffsetMs)}</Heading>
                  {report.jitterMs !== null && (
                    <p className="text-xs text-[#F4F2ED]/55">
                      Your taps stay within about ±{Math.round(report.jitterMs)} ms of each other
                      {report.avgOffsetMs !== null && ` (average ${offsetText(report.avgOffsetMs)})`}.
                    </p>
                  )}
                </section>
                <ul className="space-y-2.5">
                  {judged.map((j) => (
                    <li key={j.name} className="flex items-center gap-2.5">
                      <span className="w-24 shrink-0 leading-tight">
                        <span className="block text-[13px] font-semibold" style={{ color: j.color }}>
                          {j.name}
                        </span>
                        <span className="block text-[10px] text-[#F4F2ED]/40">{j.hint}</span>
                      </span>
                      <span className="h-2 flex-1 overflow-hidden rounded-full bg-[#F4F2ED]/8">
                        <span
                          className="block h-full rounded-full"
                          style={{ width: `${(j.value / most) * 100}%`, background: j.color }}
                        />
                      </span>
                      <span className="w-9 text-right text-sm font-bold tabular-nums text-[#F4F2ED]">{j.value}</span>
                    </li>
                  ))}
                </ul>
                {report.overstrums > 0 && (
                  <p className="text-xs text-[#F4F2ED]/55">
                    {report.overstrums} bad {report.overstrums === 1 ? 'strum' : 'strums'}: taps with no note there.
                  </p>
                )}
                {appliedOffset !== null ? (
                  <p role="status" className="text-xs text-[#63D9C9]">
                    Timing offset set to {appliedOffset} ms for your next run.
                  </p>
                ) : (
                  canCalibrate && (
                    <div className="rounded-2xl bg-[#F4F2ED]/[0.05] p-3">
                      <p className="mb-2 text-xs text-[#F4F2ED]/65">
                        If it feels this way on every song, your device may be adding delay.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onApplyOffset(offsetAdvice);
                          setAppliedOffset(offsetAdvice);
                        }}
                        className="min-h-[40px] w-full rounded-xl bg-[#1D222B] px-3 text-xs font-semibold text-[#F4F2ED] hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                      >
                        Set timing offset to {offsetAdvice} ms
                      </button>
                    </div>
                  )
                )}
              </TabPanel>

              <TabPanel name="results" id="band" active={tab}>
                <section>
                  <Heading
                    aside={`${report.switches} ${report.switches === 1 ? 'switch' : 'switches'} · locks ${report.maxLayers}/${report.stems.length}`}
                  >
                    Your route
                  </Heading>
                  <RouteRibbon report={report} duration={result.duration} />
                </section>
                <section>
                  <Heading aside="tap for detail">Part by part</Heading>
                  <div className="space-y-1.5">
                    {report.stems.map((s) => (
                      <StemRow key={s.stem} s={s} record={record} />
                    ))}
                  </div>
                </section>
                {record && record.recent.length > 1 && (
                  <section>
                    <Heading>Recent runs</Heading>
                    <RecentScores scores={record.recent} />
                  </section>
                )}
              </TabPanel>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-[1fr_1.4fr] gap-2.5 border-t border-[#F4F2ED]/8 p-3">
          <button
            type="button"
            onClick={onMenu}
            className="flex min-h-[46px] items-center justify-center rounded-2xl bg-[#1D222B] px-4 text-sm font-semibold text-[#F4F2ED]/85 transition-colors hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            Song menu
          </button>
          <button
            type="button"
            data-testid="summary-replay"
            onClick={onReplay}
            className="flex min-h-[46px] items-center justify-center gap-2 rounded-2xl bg-[#F4F2ED] px-4 text-sm font-semibold text-[#0B0D10] transition-transform duration-150 hover:bg-white active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Play again
          </button>
        </div>
      </div>
    </div>
  );
}
