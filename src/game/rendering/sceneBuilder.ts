import { HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from '../types';
import { SerializableSongPayload } from './protocol';

export interface StemRenderIndex {
  count: number;
  spotTimes: Float64Array;
  lengths: Float64Array;
  rawLanes: Uint8Array;
  isHold: Uint8Array;
  chordIdx: Int32Array; // -1 when not part of a chord group
  idToIndex: Map<string, number>;
  // Dedicated hold slice (only holds, sorted by spotTime) + running max tail time for O(log H + K) culling
  holdCount: number;
  holdNoteIndices: Int32Array;
  holdSpotTimes: Float64Array;
  holdTailTimes: Float64Array;
  holdMaxTailPrefix: Float64Array;
  // Precomputed chord groups sorted by spotTime
  chordCount: number;
  chordSpotTimes: Float64Array;
  chordMemberOffsets: Int32Array;
  chordMemberCounts: Uint16Array;
  chordMemberNoteIndices: Int32Array;
}

export interface SongRenderIndex {
  id: string;
  duration: number;
  nativeLaneCount: LaneCount;
  beatCount: number;
  beats: Float64Array;
  beatIsDownbeat: Uint8Array;
  stems: Record<StemId, StemRenderIndex>;
}

/**
 * Returns the first index `i` where `arr[i] >= target` (or `arr.length` if all < target).
 */
export function lowerBound(arr: Float64Array, target: number, length = arr.length): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildStemIndex(
  notes: ReadonlyArray<{
    id: string;
    spotTime: number;
    lane: number;
    type: 'tap' | 'hold';
    length: number;
    chordId?: string;
  }>
): StemRenderIndex {
  const sorted = [...notes].sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);
  const count = sorted.length;
  const spotTimes = new Float64Array(count);
  const lengths = new Float64Array(count);
  const rawLanes = new Uint8Array(count);
  const isHold = new Uint8Array(count);
  const chordIdx = new Int32Array(count);
  chordIdx.fill(-1);
  const idToIndex = new Map<string, number>();

  const holdIndicesTmp: number[] = [];
  const chordMembersById = new Map<string, { time: number; members: number[] }>();

  for (let i = 0; i < count; i++) {
    const n = sorted[i];
    spotTimes[i] = n.spotTime;
    lengths[i] = n.type === 'hold' && n.length > 0 ? n.length : 0;
    rawLanes[i] = n.lane;
    const hold = n.type === 'hold' && n.length > 0;
    isHold[i] = hold ? 1 : 0;
    idToIndex.set(n.id, i);

    if (hold) {
      holdIndicesTmp.push(i);
    }
    if (n.chordId) {
      let entry = chordMembersById.get(n.chordId);
      if (!entry) {
        entry = { time: n.spotTime, members: [] };
        chordMembersById.set(n.chordId, entry);
      }
      entry.members.push(i);
    }
  }

  const holdCount = holdIndicesTmp.length;
  const holdNoteIndices = new Int32Array(holdCount);
  const holdSpotTimes = new Float64Array(holdCount);
  const holdTailTimes = new Float64Array(holdCount);
  const holdMaxTailPrefix = new Float64Array(holdCount);
  let runningMaxTail = -Infinity;
  for (let h = 0; h < holdCount; h++) {
    const ni = holdIndicesTmp[h];
    holdNoteIndices[h] = ni;
    holdSpotTimes[h] = spotTimes[ni];
    const tail = spotTimes[ni] + lengths[ni];
    holdTailTimes[h] = tail;
    if (tail > runningMaxTail) runningMaxTail = tail;
    holdMaxTailPrefix[h] = runningMaxTail;
  }

  const chordEntries = Array.from(chordMembersById.values()).sort((a, b) => a.time - b.time);
  const chordCount = chordEntries.length;
  const chordSpotTimes = new Float64Array(chordCount);
  const chordMemberOffsets = new Int32Array(chordCount);
  const chordMemberCounts = new Uint16Array(chordCount);
  let totalMembers = 0;
  for (let c = 0; c < chordCount; c++) totalMembers += chordEntries[c].members.length;
  const chordMemberNoteIndices = new Int32Array(totalMembers);

  let cursor = 0;
  for (let c = 0; c < chordCount; c++) {
    const entry = chordEntries[c];
    chordSpotTimes[c] = entry.time;
    chordMemberOffsets[c] = cursor;
    chordMemberCounts[c] = entry.members.length;
    for (let k = 0; k < entry.members.length; k++) {
      const ni = entry.members[k];
      chordIdx[ni] = c;
      chordMemberNoteIndices[cursor++] = ni;
    }
  }

  return {
    count,
    spotTimes,
    lengths,
    rawLanes,
    isHold,
    chordIdx,
    idToIndex,
    holdCount,
    holdNoteIndices,
    holdSpotTimes,
    holdTailTimes,
    holdMaxTailPrefix,
    chordCount,
    chordSpotTimes,
    chordMemberOffsets,
    chordMemberCounts,
    chordMemberNoteIndices,
  };
}

export function buildSongRenderIndex(
  song: HighwaySong | SerializableSongPayload
): SongRenderIndex {
  const downbeatSet = new Set<number>();
  for (let i = 0; i < song.downbeats.length; i++) {
    downbeatSet.add(Math.round(song.downbeats[i] * 1000));
  }

  const sortedBeats = [...song.beats].sort((a, b) => a - b);
  const beatCount = sortedBeats.length;
  const beats = new Float64Array(beatCount);
  const beatIsDownbeat = new Uint8Array(beatCount);
  for (let i = 0; i < beatCount; i++) {
    const t = sortedBeats[i];
    beats[i] = t;
    beatIsDownbeat[i] = downbeatSet.has(Math.round(t * 1000)) ? 1 : 0;
  }

  const stems = {} as Record<StemId, StemRenderIndex>;
  for (const stem of SPATIAL_STEM_ORDER) {
    stems[stem] = buildStemIndex(song.stems[stem]);
  }

  return {
    id: song.id,
    duration: song.duration,
    nativeLaneCount: song.nativeLaneCount ?? 5,
    beatCount,
    beats,
    beatIsDownbeat,
    stems,
  };
}

export function serializeSongForWorker(song: HighwaySong): SerializableSongPayload {
  const stems = {} as SerializableSongPayload['stems'];
  for (const stem of SPATIAL_STEM_ORDER) {
    stems[stem] = song.stems[stem].map((n) => ({
      id: n.id,
      spotTime: n.spotTime,
      lane: n.lane,
      type: n.type,
      length: n.length,
      chordId: n.chordId,
    }));
  }
  return {
    id: song.id,
    duration: song.duration,
    nativeLaneCount: song.nativeLaneCount ?? 5,
    beats: song.beats,
    downbeats: song.downbeats,
    stems,
  };
}
