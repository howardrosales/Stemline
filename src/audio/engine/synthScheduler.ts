/** Feeds a demo song's notes to the synth a little ahead of the clock. */
import type { SynthEvent } from '../../model/bundle';
import type { StemMixer } from './mixer';
import { playSynthEvent } from './synthVoices';

const LOOKAHEAD_SEC = 0.14;
/** Notes later than this are dropped rather than played late. */
const MAX_LATE_SEC = 0.04;

interface ScheduleWindow {
  ctx: AudioContext;
  mixer: StemMixer;
  noise: AudioBuffer | null;
  songTime: number;
  rate: number;
  /** Context time at which song time was 0. */
  anchorCtxTime: number;
}

export class SynthScheduler {
  private events: SynthEvent[] = [];
  private nextIndex = 0;
  /** Sources scheduled or still ringing. */
  private voices = new Set<AudioScheduledSourceNode>();

  load(events: SynthEvent[]): void {
    this.events = [...events].sort((a, b) => a.time - b.time);
    this.rewind();
  }

  rewind(): void {
    this.nextIndex = 0;
  }

  /** The next note to schedule is the first at or after `songTime`. */
  seek(songTime: number): void {
    const index = this.events.findIndex((e) => e.time >= songTime);
    this.nextIndex = index === -1 ? this.events.length : index;
  }

  scheduleAhead({ ctx, mixer, noise, songTime, rate, anchorCtxTime }: ScheduleWindow): void {
    const horizon = songTime + LOOKAHEAD_SEC * rate;
    while (this.nextIndex < this.events.length && this.events[this.nextIndex].time <= horizon) {
      const ev = this.events[this.nextIndex];
      this.nextIndex += 1;

      const when = anchorCtxTime + ev.time / rate;
      const dest = ev.stem === 'backing' ? mixer.backingInput : mixer.stemInput(ev.stem);
      if (when < ctx.currentTime - MAX_LATE_SEC || !dest) continue;

      const scaled = rate === 1 ? ev : { ...ev, duration: ev.duration / rate };
      const startAt = Math.max(ctx.currentTime, when);
      for (const source of playSynthEvent(ctx, dest, noise, scaled, startAt)) {
        this.voices.add(source);
        source.onended = () => this.voices.delete(source);
      }
    }
  }

  /** Cuts every ringing note and cancels the ones still waiting to start. */
  silence(): void {
    for (const source of this.voices) {
      try {
        source.stop();
      } catch {
        // Already stopped
      }
    }
    this.voices.clear();
  }
}
