/**
 * How long after the audio clock a sound is actually heard.
 *
 * AudioContext.currentTime runs ahead of the speaker by the output latency: a
 * few tens of milliseconds on wired desktop audio, often far more on phones and
 * Bluetooth. Drawing and judging on the raw clock makes notes reach the line
 * before they are heard.
 *
 * Browsers report the figure noisily, so it is smoothed (median) and only
 * changes when it has really moved, to keep the highway from twitching.
 */

/** Larger reports are treated as faulty. */
export const MAX_OUTPUT_LATENCY_SEC = 0.3;
const SAMPLE_EVERY_MS = 100;
const WINDOW = 15;
/** Smaller changes than this are noise. */
const CHANGE_SEC = 0.012;

interface LatencySource {
  outputLatency?: number;
  baseLatency?: number;
}

export function reportedLatencySec(ctx: LatencySource): number {
  const usable = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const v = usable(ctx.outputLatency) ? ctx.outputLatency : usable(ctx.baseLatency) ? ctx.baseLatency : 0;
  return Math.min(MAX_OUTPUT_LATENCY_SEC, v);
}

export class OutputLatencyTracker {
  private samples: number[] = [];
  private current = 0;
  private lastAt = -Infinity;

  read(ctx: LatencySource, nowMs: number): number {
    if (nowMs - this.lastAt >= SAMPLE_EVERY_MS) {
      this.lastAt = nowMs;
      const v = reportedLatencySec(ctx);
      if (v > 0) {
        this.samples.push(v);
        if (this.samples.length > WINDOW) this.samples.shift();
        const sorted = [...this.samples].sort((a, b) => a - b);
        const median = sorted[sorted.length >> 1];
        if (this.current === 0 || Math.abs(median - this.current) > CHANGE_SEC) this.current = median;
      }
    }
    return this.current;
  }
}

/**
 * Song position as heard. Never steps back because of the correction (the clock
 * simply holds for a moment after a start), but follows a real rewind.
 */
export function heardSongTime(previous: number, raw: number, lagSongSec: number): number {
  if (lagSongSec <= 0) return raw;
  return Math.max(raw - lagSongSec, Math.min(previous, raw));
}
