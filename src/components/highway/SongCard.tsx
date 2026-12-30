import type { RecordsMap } from '../../game/meta/records';
import { recordFor, recordKey } from '../../game/meta/records';
import { CHARTER_VERSION, CHART_REVISION } from '../../game/charter/charterVersion';
import { ScrollPrefs, scrollSpeedFor } from '../../game/meta/scrollSpeed';
import type { PlayableSongBundle } from '../../model/bundle';
import { TierPrefs, unlockedTier } from '../../game/meta/tierPrefs';
import type { DrillSpot } from '../../game/meta/practice';
import { bundleArrangements } from '../../game/tierEvents';
import type { Tier } from '../../game/tiers';
import type { EngineState } from '../../game/types';
import { SongStatsModal } from '../SongStatsModal';
import { TierPicker } from '../TierPicker';

interface SongCardProps {
  bundle: PlayableSongBundle;
  arranged: (bundle: PlayableSongBundle) => EngineState['song'];
  records: RecordsMap;
  bestMissesMap: Record<string, number>;
  tierPrefs: TierPrefs;
  scrollPrefs: ScrollPrefs;
  playDisabled: boolean;
  rechartingId: string | null;
  onChooseTier: (bundle: PlayableSongBundle, tier: Tier) => void;
  onPlay: (bundle: PlayableSongBundle, drill?: DrillSpot) => void;
  onRechart: (songId: string) => void;
  onClose: () => void;
}

/** A song's bests and achievements, readable without playing. */
export function SongCard({
  bundle,
  arranged,
  records,
  bestMissesMap,
  tierPrefs,
  scrollPrefs,
  playDisabled,
  rechartingId,
  onChooseTier,
  onPlay,
  onRechart,
  onClose,
}: SongCardProps) {
  const song = arranged(bundle);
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
      tierPicker={
        <TierPicker
          key={bundle.song.id}
          className="mt-2 short:mt-1"
          available={bundleArrangements(bundle).available}
          unlocked={unlockedTier(tierPrefs, bundle.song.id)}
          selected={song.tier ?? 1}
          onChoose={(tier) => onChooseTier(bundle, tier)}
        />
      }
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
