/**
 * Hands out the motion tracks for a song. Demo songs are ready at once. Real
 * stems are read in short slices after they decode, so nothing waits on this and
 * the game never stutters for it; each part appears as soon as it is done.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import type { SynthEvent } from '../../model/bundle';
import type { StemMotionSet } from '../../model/stemMotion';
import { ANALYSIS_HZ, meanSquares, trackFromEnvelope, trackFromEvents } from './analyse';

/** Longest stretch of work before giving the thread back. */
const SLICE_MS = 4;
/** One second of audio between looks at the clock. */
const WINDOWS_PER_STEP = ANALYSIS_HZ;

type Buffers = Partial<Record<StemId, AudioBuffer>>;

const fromEvents = new WeakMap<readonly SynthEvent[], StemMotionSet>();
/** Keyed by the decoded buffers, so a track evicted from the cache takes this with it. */
const fromBuffers = new WeakMap<Buffers, { set: StemMotionSet }>();

export function motionForEvents(events: readonly SynthEvent[]): StemMotionSet {
  let set = fromEvents.get(events);
  if (!set) {
    set = {};
    for (const stem of SPATIAL_STEM_ORDER) set[stem] = trackFromEvents(events, stem);
    fromEvents.set(events, set);
  }
  return set;
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 8));

async function listen(buffers: Buffers, entry: { set: StemMotionSet }): Promise<void> {
  for (const stem of SPATIAL_STEM_ORDER) {
    const buffer = buffers[stem];
    if (!buffer) continue;
    try {
      const channels: Float32Array[] = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
      const squares = new Float32Array(Math.ceil((buffer.length / buffer.sampleRate) * ANALYSIS_HZ));
      await pause();
      let sliceStart = performance.now();
      for (let w = 0; w < squares.length; w += WINDOWS_PER_STEP) {
        meanSquares(channels, buffer.sampleRate, squares, w, w + WINDOWS_PER_STEP);
        if (performance.now() - sliceStart > SLICE_MS) {
          await pause();
          sliceStart = performance.now();
        }
      }
      for (let i = 0; i < squares.length; i++) squares[i] = Math.sqrt(squares[i]);
      // A new object each time, so the renderer notices.
      entry.set = { ...entry.set, [stem]: trackFromEnvelope(squares, stem) };
    } catch {
      // The stage then follows the chart for this part.
    }
  }
}

/** What has been heard so far; the first call starts the listening. */
export function motionForBuffers(buffers: Buffers): StemMotionSet {
  let entry = fromBuffers.get(buffers);
  if (!entry) {
    entry = { set: {} };
    fromBuffers.set(buffers, entry);
    void listen(buffers, entry);
  }
  return entry.set;
}
