/** Plays the decoded stems and backing tracks through the mixer, in sync. */
import { SPATIAL_STEM_ORDER } from '../../game/types';
import type { DecodedTrackData } from './decodeCache';
import type { StemMixer } from './mixer';

/** A little headroom so every source can be started on the same sample. */
const START_DELAY_SEC = 0.015;

export class StemPlayer {
  private track: DecodedTrackData = { stems: {}, backing: [] };
  private sources: AudioBufferSourceNode[] = [];

  setTrack(track: DecodedTrackData): void {
    this.track = track;
  }

  clearTrack(): void {
    this.track = { stems: {}, backing: [] };
  }

  /** The decoded parts of the current song; empty until it has decoded. */
  get decodedStems(): DecodedTrackData['stems'] {
    return this.track.stems;
  }

  hasAudio(): boolean {
    return this.track.backing.length > 0 || Object.keys(this.track.stems).length > 0;
  }

  stop(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Already stopped
      }
      source.disconnect();
    }
    this.sources = [];
  }

  /** (Re)starts every part; returns the context time at which they begin. */
  start(ctx: AudioContext, mixer: StemMixer, fromSongTime: number, rate: number): number {
    this.stop();
    const startAt = ctx.currentTime + START_DELAY_SEC;

    const play = (buffer: AudioBuffer | null | undefined, dest: AudioNode | null) => {
      if (!buffer || !dest || fromSongTime >= buffer.duration) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      source.connect(dest);
      source.start(startAt, Math.max(0, fromSongTime));
      this.sources.push(source);
    };

    for (const stem of SPATIAL_STEM_ORDER) {
      play(this.track.stems[stem], mixer.stemInput(stem));
    }
    for (const buffer of this.track.backing) play(buffer, mixer.backingInput);

    return startAt;
  }
}
