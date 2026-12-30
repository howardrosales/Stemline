/** The painter's own song clock, which smooths over the gaps between snapshots. */
import type { RenderFrameSnapshot } from '../protocol';
import { SongRenderIndex, lowerBound } from '../sceneBuilder';

export class VisualClock {
  /** Drives the menu preview, which has no song clock of its own. */
  private ambientOffset = 0;
  private timeSinceSnap = 0;
  private visualSongTime = 0;
  private synced = false;

  /** The next snapshot or frame takes the authoritative time as it is. */
  desync(): void {
    this.synced = false;
  }

  /** A snapshot has just arrived: what it says is zero seconds old. */
  markSnapshot(): void {
    this.timeSinceSnap = 0;
  }

  /** Snaps to the new time after a phase change, rate change or seek. */
  follow(next: RenderFrameSnapshot, prev: RenderFrameSnapshot): void {
    this.markSnapshot();
    if (
      !this.synced ||
      next.phase !== prev.phase ||
      (next.clockRate ?? 0) !== (prev.clockRate ?? 0) ||
      Math.abs(next.songTime - prev.songTime) > 0.12
    ) {
      this.visualSongTime = next.songTime;
      this.synced = true;
    }
  }

  /** Moves the preview offset and the snapshot age on by one frame. */
  tick(dt: number, snap: RenderFrameSnapshot): void {
    if (snap.phase === 'title') {
      this.ambientOffset += dt * 0.65;
    } else if (snap.phase === 'playing' && (snap.clockRate ?? 0) > 0) {
      this.timeSinceSnap += dt;
    }
  }

  private previewTime(song: SongRenderIndex): number {
    return this.ambientOffset % Math.max(0.5, song.duration);
  }

  /** The song time to draw this frame at. Call once per frame, after `tick`. */
  displayTime(dt: number, snap: RenderFrameSnapshot, song: SongRenderIndex | null): number {
    if (!song) {
      this.synced = false;
      return 0;
    }
    if (snap.phase === 'title') return this.previewTime(song);

    const clockRate = snap.phase === 'playing' ? (snap.clockRate ?? 0) : 0;
    if (clockRate <= 0 || !this.synced) {
      this.visualSongTime = snap.songTime;
      this.synced = true;
      return this.visualSongTime;
    }

    // Phase-locked monotonic visual clock: advances cleanly by display VSync dt
    // and gently pulls toward authoritative audio time to remove AudioContext
    // quantum staircase jitter and backward worker-phase snaps.
    const target = snap.songTime + Math.min(0.032, this.timeSinceSnap * clockRate);
    const predicted = this.visualSongTime + dt * clockRate;
    const err = target - predicted;
    if (Math.abs(err) > 0.065) {
      this.visualSongTime = snap.songTime;
    } else {
      const corrected = predicted + err * Math.min(1, dt * 10);
      // Clamp out tiny backward steps caused by asynchronous message arrival jitter
      this.visualSongTime =
        corrected < this.visualSongTime && err > -0.015 ? this.visualSongTime : corrected;
    }
    return this.visualSongTime;
  }

  /** 0..1 flash that peaks on each beat (brighter on downbeats) and dies away. */
  beatPulse(song: SongRenderIndex, snap: RenderFrameSnapshot): number {
    const time =
      snap.phase === 'title' ? this.previewTime(song) : snap.songTime + this.timeSinceSnap;
    const i = lowerBound(song.beats, time, song.beatCount) - 1;
    if (i < 0) return 0;
    const strength = song.beatIsDownbeat[i] === 1 ? 1 : 0.62;
    return strength * Math.exp(-(time - song.beats[i]) * 6.5);
  }
}
