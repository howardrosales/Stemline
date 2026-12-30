/** Song card opened from the menu: bests, achievements and goals, without playing first. */
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Check, Lock, Play, X } from 'lucide-react';
import type { SongRecord } from '../model/records';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { featStatus, stemGoals, suggestedGoals } from '../game/scoring/achievements';
import { MASTERY_ACCURACY } from '../game/scoring/report';
import { stemLevels } from '../game/meta/grade';
import { DrillSpot, drillRange, savedSpots, sectionsFor } from '../game/meta/practice';
import { WeakSpots } from './WeakSpots';
import { GradeBadge } from './GradeBadge';
import {
  JUDGEMENT_POINTS,
  POCKET_SEC,
  STREAK_STEPS,
  TIGHT_SEC,
  lockSeconds,
} from '../game/scoring/scorer';
import {
  HIT_WINDOW_EARLY,
  HighwaySong,
  SPATIAL_STEM_ORDER,
  STEM_LABELS,
  StemId as HighwayStem,
} from '../game/types';
import { Heading, RecentScores, StatTile, TabPanel, Tabs, num, percent } from './summaryUi';

const ms = (sec: number) => Math.round(sec * 1000);

type Tab = 'best' | 'drill' | 'mastery' | 'feats' | 'history';

export function SongStatsModal({
  song,
  record,
  fewestMisses,
  scrollSpeed,
  playDisabled,
  onPlay,
  onClose,
  onDrill,
  rechart,
  tierPicker,
}: {
  song: HighwaySong;
  record: SongRecord | null;
  fewestMisses: number | undefined;
  scrollSpeed: number;
  playDisabled: boolean;
  onPlay: () => void;
  onClose: () => void;
  onDrill: (spot: DrillSpot) => void;
  /** Offered for saved songs charted before the latest engines. */
  rechart?: { busy: boolean; run: () => void };
  /** Chart tier choice; everything on this card describes the picked tier. */
  tierPicker?: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => closeRef.current?.focus(), []);

  const stems = stemGoals(song, record);
  const feats = featStatus(song, record);
  const possible = feats.filter((f) => !f.blocked).length + stems.length;
  const done = feats.filter((f) => f.earned).length + stems.filter((s) => s.mastered).length;
  const last = record?.last;
  const [tab, setTab] = useState<Tab>('best');
  const [goal, ...moreGoals] = suggestedGoals(song, record, fewestMisses);

  const spots = savedSpots(song, record?.weak);
  const sections = sectionsFor(song);
  const parts = SPATIAL_STEM_ORDER.filter((s) => song.stems[s].length > 0);
  const [pickedPart, setPickedPart] = useState<HighwayStem | null>(null);
  // Until the player picks: the weakest part, else the one with the most to play.
  const part =
    pickedPart && parts.includes(pickedPart)
      ? pickedPart
      : (spots[0]?.stem ?? parts.reduce((a, s) => (song.stems[s].length > song.stems[a].length ? s : a), parts[0]));
  const partSections = sections.filter((section) =>
    song.stems[part]?.some((n) => n.spotTime >= section.start && n.spotTime < section.end)
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Stats for ${song.title}`}
      data-testid="song-stats"
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/65 px-2 py-2 sm:items-center"
      onClick={onClose}
    >
      <div
        className="sheet-in flex h-[36rem] max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl bg-[#13171E] ring-1 ring-[#F4F2ED]/12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pb-3 pt-4 short:pt-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-bold text-[#F4F2ED]">{song.title}</h2>
              <p className="text-xs tabular-nums text-[#F4F2ED]/50">
                {Math.round(song.bpm)} bpm · scroll {scrollSpeed.toFixed(1)}×
                {record && ` · ${record.plays} ${record.plays === 1 ? 'play' : 'plays'}`}
              </p>
            </div>
            <button
              ref={closeRef}
              type="button"
              aria-label="Close song stats"
              onClick={onClose}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {tierPicker}
          <div className="mt-2 flex items-center gap-3 short:mt-1">
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-[#F4F2ED]/8">
              <span
                className="block h-full rounded-full bg-[#E5A93C]"
                style={{ width: `${(done / Math.max(1, possible)) * 100}%` }}
              />
            </span>
            <span className="text-xs tabular-nums text-[#F4F2ED]/65">
              {done}/{possible} achieved
            </span>
          </div>
        </div>

        <div className="px-4 pb-2">
          <Tabs
            name="song"
            active={tab}
            onChange={setTab}
            items={[
              { id: 'best', label: 'Best' },
              { id: 'drill', label: 'Drill', dot: spots.some((s) => !s.drilled) },
              { id: 'mastery', label: 'Mastery' },
              { id: 'feats', label: 'Feats' },
              { id: 'history', label: 'History' },
            ]}
          />
        </div>

        <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-2">
          <TabPanel name="song" id="best" active={tab}>
            <div className="text-center">
              <div className="text-4xl font-bold leading-none tabular-nums text-[#F4F2ED]">
                {record ? num(record.bestScore) : '–'}
              </div>
              <div className="mt-1 text-xs text-[#F4F2ED]/55">
                {record ? 'your best score' : 'No score yet. Press play to set one.'}
              </div>
              {record?.grade && (
                <div className="mt-2 flex justify-center">
                  <GradeBadge grade={record.grade} lamp={record.lamp} large />
                </div>
              )}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <StatTile label="accuracy">
                {record && record.bestAccuracy > 0 ? percent(record.bestAccuracy) : '–'}
              </StatTile>
              <StatTile label="streak">{record ? record.bestStreak : '–'}</StatTile>
              <StatTile label="locks">{record ? `${record.bestLayers}/${stems.length}` : '–'}</StatTile>
              <StatTile label="fewest miss">{fewestMisses ?? '–'}</StatTile>
            </div>
            <section>
              <Heading>Try next</Heading>
              <p className="rounded-2xl bg-[#E5A93C]/10 px-3 py-3 text-[13px] leading-snug text-[#F4F2ED]/90">
                {goal}
              </p>
              {moreGoals.length > 0 && (
                <ul className="mt-2 space-y-1.5 px-1 text-xs leading-snug text-[#F4F2ED]/55">
                  {moreGoals.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              )}
            </section>
          </TabPanel>

          <TabPanel name="song" id="drill" active={tab}>
            <p className="text-xs text-[#F4F2ED]/55">
              Loop one part of one section, slowed down. It speeds up as you clear it. Drills are not scored.
            </p>

            <section data-testid="song-weak-spots">
              <Heading>Your weak spots</Heading>
              {spots.length > 0 ? (
                <WeakSpots spots={spots} disabled={playDisabled} onDrill={onDrill} />
              ) : (
                <p className="rounded-2xl bg-[#F4F2ED]/[0.04] px-3 py-2.5 text-xs leading-snug text-[#F4F2ED]/65">
                  {record?.weak
                    ? 'No weak spots in your finished runs. Nice.'
                    : 'Finish this song once and the places you miss most are saved here.'}
                </p>
              )}
            </section>

            <section>
              <Heading>Any section</Heading>
              <div role="group" aria-label="Part to drill" className="mb-2 flex gap-1">
                {parts.map((s) => (
                  <button
                    key={s}
                    type="button"
                    data-drill-part={s}
                    aria-pressed={s === part}
                    onClick={() => setPickedPart(s)}
                    className={`min-h-[40px] min-w-0 flex-auto rounded-lg px-1 text-xs font-semibold ring-1 ring-inset focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                      s === part
                        ? 'bg-[#F4F2ED]/10 ring-current'
                        : 'text-[#F4F2ED]/55 ring-[#F4F2ED]/10 hover:text-[#F4F2ED]'
                    }`}
                    style={s === part ? { color: STEM_THEMES[s].accent } : undefined}
                  >
                    {STEM_LABELS[s]}
                  </button>
                ))}
              </div>
              <ul className="space-y-1.5">
                {partSections.map((section) => {
                  const weak = spots.find((s) => s.stem === part && s.section.index === section.index);
                  return (
                    <li key={section.index}>
                      <button
                        type="button"
                        data-drill-section={section.index}
                        disabled={playDisabled}
                        onClick={() => onDrill({ section, stem: part })}
                        className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-2xl bg-[#F4F2ED]/[0.05] px-3 py-2 text-left hover:bg-[#F4F2ED]/10 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                      >
                        <span className="text-sm font-semibold tabular-nums text-[#F4F2ED]">
                          Section {section.index + 1}
                          <span className="ml-2 font-mono text-[11px] font-normal text-[#F4F2ED]/50">
                            {drillRange(song, section, part).label}
                          </span>
                        </span>
                        {weak && (
                          <span
                            className={`shrink-0 text-[11px] font-semibold tabular-nums ${
                              weak.drilled ? 'text-[#63D9C9]' : 'text-[#E5A93C]'
                            }`}
                          >
                            {weak.drilled ? '✓ Drilled' : `${weak.misses} missed`}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </TabPanel>

          <TabPanel name="song" id="mastery" active={tab}>
            <p className="text-xs text-[#F4F2ED]/55">
              Master a part by playing at least half its notes at {percent(MASTERY_ACCURACY)} accuracy.
            </p>
            <ul className="space-y-1.5">
              {stems.map((s) => {
                const accent = STEM_THEMES[s.stem].accent;
                return (
                  <li key={s.stem} data-stats-stem={s.stem} className="rounded-2xl bg-[#F4F2ED]/[0.04] px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-[#F4F2ED]">{STEM_LABELS[s.stem]}</span>
                      <span className="text-xs font-semibold tabular-nums" style={{ color: accent }}>
                        {s.mastered
                          ? '★ Mastered'
                          : s.bestAccuracy === null
                            ? 'Not tried yet'
                            : `Best ${percent(s.bestAccuracy)}`}
                      </span>
                    </div>
                    <div className="relative mt-1.5 h-1.5 rounded-full bg-[#F4F2ED]/8">
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${(s.mastered ? 1 : (s.bestAccuracy ?? 0)) * 100}%`, background: accent }}
                      />
                      <span
                        aria-hidden="true"
                        className="absolute -inset-y-0.5 w-0.5 bg-[#F4F2ED]/45"
                        style={{ left: `${MASTERY_ACCURACY * 100}%` }}
                      />
                    </div>
                    <p className="mt-1.5 text-[11px] tabular-nums text-[#F4F2ED]/45">
                      Lv {stemLevels(song)[s.stem]} · Hit {s.masteryNotes} of {s.notes} notes · lock with {s.lockHits} clean hits
                    </p>
                  </li>
                );
              })}
            </ul>
          </TabPanel>

          <TabPanel name="song" id="feats" active={tab}>
            <ul className="grid grid-cols-2 gap-1.5">
              {feats.map((f) => (
                <li
                  key={f.name}
                  data-feat={f.name}
                  data-earned={f.earned}
                  className={`rounded-2xl p-3 ${
                    f.earned ? 'bg-[#E5A93C]/14 ring-1 ring-[#E5A93C]/40' : 'bg-[#F4F2ED]/[0.04]'
                  } ${f.blocked ? 'opacity-50' : ''}`}
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full ${
                      f.earned ? 'bg-[#E5A93C] text-[#0B0D10]' : 'text-[#F4F2ED]/35 ring-1 ring-[#F4F2ED]/20'
                    }`}
                    role="img"
                    aria-label={f.earned ? 'Earned' : f.blocked ? 'Not possible on this song' : 'Not earned yet'}
                  >
                    {f.blocked ? (
                      <Lock className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className={`mt-2 block text-[13px] font-semibold ${f.earned ? 'text-[#FFD86B]' : 'text-[#F4F2ED]/85'}`}>
                    {f.name}
                  </span>
                  <span className="block text-[11px] leading-snug text-[#F4F2ED]/50">{f.blocked ?? f.how}</span>
                </li>
              ))}
            </ul>
          </TabPanel>

          <TabPanel name="song" id="history" active={tab}>
            {record && record.recent.length > 1 && (
              <section>
                <Heading>Recent scores</Heading>
                <RecentScores scores={record.recent} />
              </section>
            )}

            {last ? (
              <section>
                <Heading aside={new Date(last.at).toLocaleDateString()}>Last run</Heading>
                <div className="rounded-2xl bg-[#F4F2ED]/[0.04] p-3">
                  <p className="flex justify-between gap-2 text-sm">
                    <span className="font-bold tabular-nums text-[#F4F2ED]">{num(last.score)}</span>
                    <span className="text-[#FFD86B]">{last.style}</span>
                  </p>
                  <p className="mt-1 text-xs tabular-nums text-[#F4F2ED]/60">
                    {percent(last.accuracy)} accuracy · streak {last.bestStreak} · missed {last.missed}
                    {last.avgOffsetMs !== null &&
                      ` · ${Math.abs(Math.round(last.avgOffsetMs))} ms ${last.avgOffsetMs > 0 ? 'late' : 'early'}`}
                  </p>
                  <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
                    {last.stems
                      .filter((s) => s.accuracy !== null)
                      .map((s) => (
                        <span key={s.stem} style={{ color: STEM_THEMES[s.stem].accent }}>
                          {STEM_LABELS[s.stem]} {percent(s.accuracy ?? 0)}
                        </span>
                      ))}
                  </p>
                </div>
              </section>
            ) : (
              <p className="text-xs text-[#F4F2ED]/55">Your runs will show up here after you finish this song.</p>
            )}

            <details className="rounded-2xl bg-[#F4F2ED]/[0.04] px-3">
              <summary className="cursor-pointer py-3 text-[13px] font-semibold text-[#F4F2ED]/85">
                How scoring works
              </summary>
              <ul className="space-y-1.5 pb-3 text-xs leading-snug text-[#F4F2ED]/55">
                <li>
                  Pocket (±{ms(POCKET_SEC)} ms) {JUDGEMENT_POINTS.pocket} · Tight (±{ms(TIGHT_SEC)} ms){' '}
                  {JUDGEMENT_POINTS.tight} · Early/Late (±{ms(HIT_WINDOW_EARLY)} ms) {JUDGEMENT_POINTS.early}
                </li>
                <li>Streak {STREAK_STEPS.join(' / ')} gives 2× / 3× / 4×.</li>
                <li>
                  Each locked stem adds 1× for {Math.round(lockSeconds(song.bpm))} s on this song. All stems locked (3
                  or more) adds 2× more.
                </li>
                <li>Records are saved only when you finish the song.</li>
              </ul>
            </details>
          </TabPanel>
        </div>

        <div className="border-t border-[#F4F2ED]/8 p-3">
          {rechart && (
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-[11px] leading-snug text-[#F4F2ED]/55">
                Newer charting: better bass, piano and other parts. Resets this song&apos;s bests.
              </p>
              <button
                type="button"
                disabled={rechart.busy}
                onClick={rechart.run}
                className="min-h-[36px] shrink-0 rounded-xl bg-[#232934] px-3 text-xs font-semibold text-[#F4F2ED] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
              >
                {rechart.busy ? 'Updating…' : 'Update chart'}
              </button>
            </div>
          )}
          <button
            type="button"
            disabled={playDisabled}
            onClick={onPlay}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-[#F4F2ED] px-4 text-sm font-semibold text-[#0B0D10] hover:bg-white disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            Play
          </button>
        </div>
      </div>
    </div>
  );
}
