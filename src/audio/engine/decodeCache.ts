/**
 * Decodes real stems and keeps the PCM around. Shared by every engine instance:
 * one song decodes at a time, and a superseded one is abandoned.
 */
import { holdForForeground } from '../../background/pacing';
import { SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import { AudioSourceData, BACKING_IDS, RealStemSongBundle } from '../../model/bundle';

export interface DecodedTrackData {
  stems: Partial<Record<StemId, AudioBuffer>>;
  backing: AudioBuffer[];
}

// Decoded PCM is huge (~20 MB per stem-minute), so the cache is capped by size.
const LOW_MEMORY =
  typeof navigator !== 'undefined' &&
  (((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent ?? ''));
const MAX_CACHE_BYTES = (LOW_MEMORY ? 350 : 800) * 1024 * 1024;
/** Stems decoded at once; a superseded song stops at the next batch. */
const DECODE_BATCH = 2;

class DecodeSuperseded extends Error {}

const trackCache = new Map<string, DecodedTrackData>();
const pendingDecodes = new Map<string, Promise<DecodedTrackData>>();

/** The only song worth decoding right now: the latest one selected. */
let wantedId = '';
/** Decodes run one song at a time, so fast clicking never stacks them up. */
let decodeQueue: Promise<unknown> = Promise.resolve();

// Eviction counters, so a decode that was in flight cannot put a removed track back.
const evictions = new Map<string, number>();
let cacheEpoch = 0;
const cacheStamp = (songId: string) => `${cacheEpoch}:${evictions.get(songId) ?? 0}`;

export function setWantedSong(songId: string): void {
  wantedId = songId;
}

export function evictTrack(songId: string): void {
  evictions.set(songId, (evictions.get(songId) ?? 0) + 1);
  trackCache.delete(songId);
  pendingDecodes.delete(songId);
}

export function clearCache(): void {
  cacheEpoch += 1;
  trackCache.clear();
  pendingDecodes.clear();
}

export function hasTrack(songId: string): boolean {
  return trackCache.has(songId);
}

export function getCachedTrack(songId: string): DecodedTrackData | undefined {
  const data = trackCache.get(songId);
  if (data) {
    // Re-insert so eviction drops the least recently used track first.
    trackCache.delete(songId);
    trackCache.set(songId, data);
  }
  return data;
}

function decodedBytes(data: DecodedTrackData): number {
  let total = 0;
  for (const buf of [...Object.values(data.stems), ...data.backing]) {
    if (buf) total += buf.length * buf.numberOfChannels * 4;
  }
  return total;
}

function putCached(songId: string, data: DecodedTrackData): void {
  trackCache.set(songId, data);
  let total = 0;
  for (const entry of trackCache.values()) total += decodedBytes(entry);
  for (const [key, entry] of trackCache) {
    if (total <= MAX_CACHE_BYTES || key === songId) break;
    trackCache.delete(key);
    total -= decodedBytes(entry);
  }
}

/** decodeAudioData detaches its input, so always hand it a fresh copy. */
async function readAudioSourceBytes(src: AudioSourceData): Promise<ArrayBuffer> {
  return src instanceof ArrayBuffer ? src.slice(0) : src.arrayBuffer();
}

async function decodeTrack(
  ctx: AudioContext,
  bundle: RealStemSongBundle,
  stamp: string
): Promise<DecodedTrackData> {
  const songId = bundle.song.id;
  const jobs: Array<{ stem: StemId | null; buf: AudioSourceData }> = [];
  for (const stem of SPATIAL_STEM_ORDER) {
    const buf = bundle.audioBuffers[stem];
    if (buf) jobs.push({ stem, buf });
  }
  for (const id of BACKING_IDS) {
    const buf = bundle.backingTracks?.[id];
    if (buf) jobs.push({ stem: null, buf });
  }

  const data: DecodedTrackData = { stems: {}, backing: [] };
  for (let i = 0; i < jobs.length; i += DECODE_BATCH) {
    if (wantedId !== songId) throw new DecodeSuperseded();
    await Promise.all(
      jobs.slice(i, i + DECODE_BATCH).map(async ({ stem, buf }) => {
        const audio = await ctx.decodeAudioData(await readAudioSourceBytes(buf));
        if (stem) data.stems[stem] = audio;
        else data.backing.push(audio);
      })
    );
  }
  if (cacheStamp(songId) === stamp) putCached(songId, data);
  return data;
}

/** Joins the in-flight decode for this song, or queues a new one. */
function requestDecode(ctx: AudioContext, bundle: RealStemSongBundle): Promise<DecodedTrackData> {
  const songId = bundle.song.id;
  let pending = pendingDecodes.get(songId);
  if (!pending) {
    const stamp = cacheStamp(songId);
    pending = decodeQueue.then(() => decodeTrack(ctx, bundle, stamp));
    const settle = () => {
      if (pendingDecodes.get(songId) === pending) pendingDecodes.delete(songId);
    };
    decodeQueue = pending.then(settle, settle);
    pendingDecodes.set(songId, pending);
  }
  return pending;
}

/**
 * Resolves with the decoded track, or null if another song was picked first.
 * Rejects if the audio itself cannot be decoded.
 */
export async function loadDecodedTrack(
  ctx: AudioContext,
  bundle: RealStemSongBundle
): Promise<DecodedTrackData | null> {
  const songId = bundle.song.id;
  wantedId = songId;
  let result = getCachedTrack(songId);
  // The player is waiting for this one: background imports hold their next step.
  const release = holdForForeground();
  try {
    while (!result) {
      try {
        result = await requestDecode(ctx, bundle);
      } catch (err) {
        if (!(err instanceof DecodeSuperseded)) throw err;
        // Another song was picked. Retry only if this one was picked again meanwhile.
        if (wantedId !== songId) return null;
      }
    }
  } finally {
    release();
  }
  return result;
}
