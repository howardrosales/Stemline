import type { RecordsMap } from '../../game/meta/records';
import { recordFor, recordKey } from '../../game/meta/records';
import { CHARTER_VERSION, CHART_REVISION } from '../../game/charter/charterVersion';
import { ScrollPrefs, scrollSpeedFor } from '../../game/meta/scrollSpeed';
import type { PlayableSongBundle } from '../../model/bundle';
import type { DrillSpot } from '../../game/meta/practice';
import { SongStatsModal } from '../SongStatsModal';

interface SongCardProps {
  bundle: PlayableSongBundle;
  records: RecordsMap;
  bestMissesMap: Record<string, number>;
  scrollPrefs: ScrollPrefs;
  playDisabled: boolean;
  rechartingId: string | null;
  onPlay: (bundle: PlayableSongBundle, drill?: DrillSpot) => void;
  onRechart: (songId: string) => void;
  onClose: () => void;
}

/** A song's bests and achievements, readable without playing. */
export function SongCard({
  bundle,
  records,
  bestMissesMap,
  scrollPrefs,
  playDisabled,
  rechartingId,
  onPlay,
  onRechart,
  onClose,
}: SongCardProps) {
  const { song } = bundle;
  const canRechart =
    'analysis' in bundle &&
    bundle.analysis &&
    bundle.song.charterVersion === CHARTER_VERSION &&
    (bundle.song.chartRevision ?? 0) < CHART_REVISION;

  return (
    <SongStatsModal
      song={song}
      record={recordFor(records, song)}
      fewestMisses={bestMissesMap[recordKey(song)]}
      scrollSpeed={scrollSpeedFor(scrollPrefs, bundle.song)}
      playDisabled={playDisabled}
      onPlay={() => {
        onClose();
        onPlay(bundle);
      }}
      onClose={onClose}
      rechart={
        canRechart
          ? {
              busy: rechartingId === bundle.song.id,
              run: () => onRechart(bundle.song.id),
            }
          : undefined
      }
      onDrill={(spot) => {
        onClose();
        onPlay(bundle, spot);
      }}
    />
  );
}
