/** The painter's own copy of every note's status, kept current from snapshot deltas. */
import type { StemId } from '../../types';
import { NOTE_HOLDING, NOTE_MISSED } from '../protocol';
import type { SongRenderIndex } from '../sceneBuilder';

export const NO_STATUSES = new Uint8Array(0);

function perStem(make: (stem: StemId) => Uint8Array): Record<StemId, Uint8Array> {
  return {
    drums: make('drums'),
    bass: make('bass'),
    guitar: make('guitar'),
    piano: make('piano'),
    other: make('other'),
  };
}

export class NoteStatusStore {
  private statuses = perStem(() => NO_STATUSES);
  /** Sustains let go part-way: their gem is spent and only the grey tail is left. */
  private dropped = perStem(() => NO_STATUSES);

  /** Sizes the arrays for a new song, with every note pending. */
  reset(index: SongRenderIndex): void {
    this.statuses = perStem((stem) => new Uint8Array(index.stems[stem].count));
    this.dropped = perStem((stem) => new Uint8Array(index.stems[stem].count));
  }

  statusFor(stem: StemId): Uint8Array {
    return this.statuses[stem];
  }

  droppedFor(stem: StemId): Uint8Array {
    return this.dropped[stem];
  }

  /**
   * Takes a full status copy when one of the right length is given, otherwise
   * applies [noteIdx, statusCode, ...] pairs.
   */
  apply(stem: StemId, full: Uint8Array | undefined, deltas: number[] | undefined): void {
    const statuses = this.statuses[stem];
    if (full && statuses.length === full.length) {
      statuses.set(full);
      this.dropped[stem].fill(0);
      return;
    }
    if (!deltas) return;
    const dropped = this.dropped[stem];
    for (let i = 0; i < deltas.length; i += 2) {
      const idx = deltas[i];
      if (idx < 0 || idx >= statuses.length) continue;
      const next = deltas[i + 1];
      if (next !== NOTE_MISSED) dropped[idx] = 0;
      else if (statuses[idx] === NOTE_HOLDING) dropped[idx] = 1;
      statuses[idx] = next;
    }
  }
}
