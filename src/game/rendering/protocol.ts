import type { FlowKeys } from '../flow';
import { GamePhase, StemId } from '../types';
import type { RoadImpact, RoadSignals } from './roadProgress';
import type { RoadSong } from './roadStyle';
import type { StemMotionSet } from '../../model/stemMotion';

export const NOTE_PENDING = 0;
export const NOTE_HOLDING = 1;
export const NOTE_HIT = 2;
export const NOTE_MISSED = 3;

export function statusStringToCode(status: string | undefined): number {
  if (status === 'holding') return NOTE_HOLDING;
  if (status === 'hit') return NOTE_HIT;
  if (status === 'missed') return NOTE_MISSED;
  return NOTE_PENDING;
}

export interface SerializableSongPayload {
  id: string;
  duration: number;
  beats: number[];
  downbeats: number[];
  stems: Record<
    StemId,
    Array<{
      id: string;
      spotTime: number;
      lane: number;
      type: 'tap' | 'hold';
      length: number;
    }>
  >;
}

export interface RenderFrameSnapshot {
  phase: GamePhase;
  activeStem: StemId;
  scrollSpeed: number;
  songTime: number;
  ducked: boolean;
  pressedMask: number; // bit i = lane i pressed
  /** How far the current run has built the road. Sent only when it changes. */
  road?: RoadSignals;
  /** false = hold the stage still. */
  motion?: boolean;
  /** false = the stage does not move with the music. */
  reactive?: boolean;
  /** 1 when songTime is actively advancing, 0 when frozen (pause, countdown hold, ended, title). */
  clockRate?: number;
  /** How old `songTime` already was when this was sent, in milliseconds. */
  ageMs?: number;
  /**
   * When `songTime` was read, on the painting thread's own performance.now().
   * The worker sets it on arrival, so the two threads never compare clocks.
   */
  sampledAt?: number;
  /** Compact delta pairs [noteIdx, statusCode, ...] for activeStem only (empty on steady frames). */
  statusDeltas?: number[];
  /** Optional full status snapshot sent on stem switch / reset / restart. */
  fullStatus?: Uint8Array;
}

export type WorkerInMessage =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      dpr: number;
    }
  | { type: 'resize'; width: number; height: number; dpr: number }
  | { type: 'setSong'; song: SerializableSongPayload }
  | { type: 'flow'; flow: FlowKeys | null }
  | { type: 'frame'; snapshot: RenderFrameSnapshot }
  | { type: 'burst'; lane: number }
  | { type: 'timing'; deltaSec: number; isMiss: boolean }
  | { type: 'flare'; stem?: StemId }
  | { type: 'stemMotion'; motion: StemMotionSet | null }
  | { type: 'roadSong'; song: RoadSong | null }
  | { type: 'impact'; impact: RoadImpact }
  | { type: 'dispose' };

/** The worker reports back once, so a silent failure can fall back to this thread. */
export type WorkerOutMessage = { type: 'ready' } | { type: 'failed' };
