/**
 * The player's standing: a small chip in the menu header (rating, streak, today's
 * goals) that opens a sheet with the detail.
 */
import { useEffect, useRef } from 'react';
import { Check, Flame, Play, X } from 'lucide-react';
import { Career, REST_EVERY, levelFor, liveStreak, localDay } from '../game/meta/career';
import { rankFor } from '../game/meta/grade';
import { Heading, StatTile, num } from './summaryUi';

export function PlayerChip({ rating, career, onOpen }: { rating: number; career: Career; onOpen: () => void }) {
  const today = localDay();
  const streak = liveStreak(career, today);
  const goals = career.day === today ? career.goals : [];
  const done = goals.filter((g) => g.done).length;
  const playedToday = career.lastDay === today;

  return (
    <button
      type="button"
      data-testid="player-chip"
      aria-label={`Your career: rating ${rating}, ${streak} day streak, ${done} of ${goals.length || 3} daily goals done`}
      onClick={(e) => {
        e.currentTarget.blur();
        onOpen();
      }}
      className="ml-auto flex h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-xl bg-[#14181F]/90 px-2.5 ring-1 ring-[#E5A93C]/35 transition-colors hover:bg-[#1E242E] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
    >
      <span className="flex items-center gap-2 text-xs font-bold leading-none tabular-nums text-[#F4F2ED]">
        <span className="text-[#FFD86B]">★ {num(rating)}</span>
        <span className={`flex items-center gap-0.5 ${playedToday ? 'text-[#FF9A5C]' : 'text-[#F4F2ED]/55'}`}>
          <Flame className="h-3.5 w-3.5" aria-hidden="true" />
          {streak}
        </span>
      </span>
      <span aria-hidden="true" className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className={`h-1 w-3 rounded-full ${i < done ? 'bg-[#63D9C9]' : 'bg-[#F4F2ED]/18'}`} />
        ))}
      </span>
    </button>
  );
}

export function PlayerSheet({
  rating,
  career,
  onPlaySong,
  onClose,
}: {
  rating: number;
  career: Career;
  onPlaySong: (songId: string) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => closeRef.current?.focus(), []);

  const today = localDay();
  const streak = liveStreak(career, today);
  const rank = rankFor(rating);
  const xp = levelFor(career.xp);
  const goals = career.day === today ? career.goals : [];
  const floor = rank.next ? rating / rank.next.at : 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Your career"
      data-testid="player-sheet"
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/65 px-2 py-2 sm:items-center"
      onClick={onClose}
    >
      <div
        className="sheet-in scroll-slim max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-3xl bg-[#13171E] p-4 ring-1 ring-[#F4F2ED]/12"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs text-[#F4F2ED]/55">Player rating</p>
            <p className="text-4xl font-bold leading-tight tabular-nums text-[#FFD86B]">{num(rating)}</p>
            <p className="text-sm font-semibold text-[#F4F2ED]">{rank.name}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close career"
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div>
          <span className="block h-2 overflow-hidden rounded-full bg-[#F4F2ED]/8">
            <span className="block h-full rounded-full bg-[#FFD86B]" style={{ width: `${Math.min(100, floor * 100)}%` }} />
          </span>
          <p className="mt-1.5 text-[11px] leading-snug text-[#F4F2ED]/50">
            {rank.next ? `${num(rank.next.at - rating)} to ${rank.next.name}. ` : 'Top rank. '}
            Comes from your best run on each of your top 20 songs: harder parts and cleaner play are worth more.
          </p>
        </div>

        <section>
          <Heading aside="new goals at midnight">Today's setlist</Heading>
          {goals.length === 0 ? (
            <p className="text-xs text-[#F4F2ED]/55">Loading your songs…</p>
          ) : (
            <ul className="space-y-1.5">
              {goals.map((g) => (
                <li key={g.label} className="flex min-h-[48px] items-center gap-3 rounded-2xl bg-[#F4F2ED]/[0.05] px-3 py-2">
                  <span
                    role="img"
                    aria-label={g.done ? 'Done' : 'Not done'}
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                      g.done ? 'bg-[#63D9C9] text-[#0B0D10]' : 'ring-1 ring-[#F4F2ED]/25'
                    }`}
                  >
                    {g.done && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  </span>
                  <span className={`min-w-0 flex-1 text-[13px] ${g.done ? 'text-[#F4F2ED]/45 line-through' : 'text-[#F4F2ED]/90'}`}>
                    {g.label}
                  </span>
                  {g.kind === 'song' && !g.done && g.songId && (
                    <button
                      type="button"
                      aria-label={g.label}
                      onClick={() => onPlaySong(g.songId!)}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#F4F2ED] text-[#0B0D10] hover:bg-white focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                    >
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="day streak">{streak}</StatTile>
          <StatTile label="longest">{career.bestStreak}</StatTile>
          <StatTile label="rest days">{career.restDays}</StatTile>
        </div>
        <p className="text-[11px] leading-snug text-[#F4F2ED]/50">
          One finished run a day keeps the streak. Every {REST_EVERY} days banks a rest day that covers a missed one.
        </p>

        <section>
          <Heading aside={`${num(career.notes)} notes hit`}>Career level {xp.level}</Heading>
          <span className="block h-2 overflow-hidden rounded-full bg-[#F4F2ED]/8">
            <span className="block h-full rounded-full bg-[#63D9C9]" style={{ width: `${(xp.into / xp.need) * 100}%` }} />
          </span>
          <p className="mt-1.5 text-[11px] tabular-nums text-[#F4F2ED]/50">
            {num(xp.need - xp.into)} XP to level {xp.level + 1}. Every note you hit is 1 XP.
          </p>
        </section>
      </div>
    </div>
  );
}
