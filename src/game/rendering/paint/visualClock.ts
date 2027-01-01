/** The painter's own song clock, which smooths over the gaps between snapshots. */
import type { RenderFrameSnapshot } from '../protocol';
import { SongRenderIndex, lowerBound } from '../sceneBuilder';

/** How far past the last reading the highway runs on while no new one arrives. */
const MAX_COAST_SEC = 0.25;
/** A reading this far ahead of the highway is a real jump, not jitter. */
const SEEK_AHEAD_SEC = 0.12;
/** Song time only goes back on a real rewind: a restart or a drill loop. */
const REWIND_SEC = 0.05;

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

  /** Takes the new time as it is after a phase change, rewind or jump ahead. */
  follow(next: RenderFrameSnapshot, prev: RenderFrameSnapshot): void {
    this.markSnapshot();
    if (
      !this.synced ||
      next.phase !== prev.phase ||
      next.songTime < prev.songTime - REWIND_SEC ||
      // A late reading that the highway has already run on to is not a jump.
      (next.songTime - prev.songTime > SEEK_AHEAD_SEC &&
        next.songTime - this.visualSongTime > SEEK_AHEAD_SEC)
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

  /** Real seconds since the reading in `snap` was taken. */
  private readingAge(snap: RenderFrameSnapshot, frameAt?: number): number {
    if (frameAt !== undefined && snap.sampledAt !== undefined) {
      const age = (frameAt - snap.sampledAt) / 1000;
      // Anything else is not a usable timestamp.
      if (age > -0.05 && age < 5) return age;
    }
    return Math.min(0.032, this.timeSinceSnap);
  }

  /**
   * The song time to draw this frame at. Call once per frame, after `tick`.
   * `dt` is the real time since the last frame and `frameAt` this frame's time,
   * in the same milliseconds as `snapshot.sampledAt`.
   */
  displayTime(
    dt: number,
    snap: RenderFrameSnapshot,
    song: SongRenderIndex | null,
    frameAt?: number
  ): number {
    if (!song) {
      this.synced = false;
      return 0;
    }
    if (snap.phase === 'title') return this.previewTime(song);

    const clockRate = snap.phase === 'playing' ? (snap.clockRate ?? 0) : 0;
    if (clockRate <= 0 || !this.synced) {
      // A clock held for a moment mid-song must not pull the highway back.
      const ahead = this.visualSongTime - snap.songTime;
      const hold = this.synced && snap.phase === 'playing' && ahead > 0 && ahead < 0.1;
      if (!hold) this.visualSongTime = snap.songTime;
      this.synced = true;
      return this.visualSongTime;
    }

    // Where the song is now: the last reading, run on by its age. The audio keeps
    // playing while the main thread is busy, so the highway keeps moving too.
    const age = this.readingAge(snap, frameAt);
    const target = snap.songTime + Math.min(MAX_COAST_SEC, age) * clockRate;
    const predicted = this.visualSongTime + dt * clockRate;
    const err = target - predicted;
    if (err > SEEK_AHEAD_SEC) {
      this.visualSongTime = target;
    } else {
      // Ease toward it. When ahead, slow down rather than ever step back; stop
      // only if nothing has been heard from the main thread for a long while.
      const slowest = age > MAX_COAST_SEC ? 0 : dt * clockRate * 0.5;
      this.visualSongTime = Math.max(
        this.visualSongTime + slowest,
        predicted + err * Math.min(1, dt * 10)
      );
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
