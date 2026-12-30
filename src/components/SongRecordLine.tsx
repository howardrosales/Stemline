/** One-line record shown under a track in the song menu. */
import { RecordsMap, recordFor } from '../game/meta/records';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { HighwaySong, SPATIAL_STEM_ORDER, STEM_LABELS } from '../game/types';
import { GradeBadge } from './GradeBadge';

export function SongRecordLine({
  song,
  records,
  bestMissed,
}: {
  song: HighwaySong;
  records: RecordsMap;
  bestMissed: number | undefined;
}) {
  // By tier: Encore and Virtuoso keep their own records.
  const rec = recordFor(records, song);
  if (!rec && bestMissed === undefined) return null;
  const stems = SPATIAL_STEM_ORDER.filter((s) => song.stems[s].length > 0);

  return (
    <div
      data-record={song.id}
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums leading-tight"
    >
      {rec && (
        <>
          {rec.grade && <GradeBadge grade={rec.grade} lamp={rec.lamp} />}
          <span className="font-semibold text-[#E5A93C]">
            {rec.bestScore.toLocaleString('en-US')}
          </span>
          <span
            className="flex items-center gap-1"
            role="img"
            aria-label={`${rec.mastered.length} of ${stems.length} stems mastered`}
          >
            {stems.map((s) => (
              <span
                key={s}
                title={`${STEM_LABELS[s]}${rec.mastered.includes(s) ? ' mastered' : ''}`}
                className="h-2 w-2 rounded-full"
                style={{
                  border: `1.5px solid ${STEM_THEMES[s].accent}`,
                  background: rec.mastered.includes(s) ? STEM_THEMES[s].accent : 'transparent',
                }}
              />
            ))}
          </span>
        </>
      )}
      {bestMissed !== undefined && (
        <span className="text-[#38B2AC]">
          {/* Misses only: a Full combo also needs no bad strums, and the badge shows that. */}
          {bestMissed === 0 ? 'No misses' : `Best ${bestMissed} missed`}
        </span>
      )}
      {rec && (
        <span className="text-[#F4F2ED]/40 max-sm:hidden">
          {rec.plays} {rec.plays === 1 ? 'play' : 'plays'}
        </span>
      )}
    </div>
  );
}
