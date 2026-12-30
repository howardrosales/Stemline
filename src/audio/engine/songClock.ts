/**
 * Where we are in the song. The Web Audio clock drives it while the context is
 * running; performance.now() stands in while the context is suspended.
 * Anchors are the clock reading at which song time was 0.
 */
export const perfSeconds = () => performance.now() / 1000;

export class SongClock {
  /** Song seconds per real second. Below 1 only in practice drills. */
  rate = 1;
  usingCtxClock = false;
  /** Position while stopped; while running, the position at the last tick. */
  pausedSongTime = 0;
  anchorCtxTime = 0;
  anchorPerfTime = 0;

  anchorToCtx(ctxTime: number, songTime: number): void {
    this.anchorCtxTime = ctxTime - songTime / this.rate;
  }

  anchorToPerf(songTime: number): void {
    this.anchorPerfTime = perfSeconds() - songTime / this.rate;
  }

  /** Back to 0:00, not yet tied to the audio clock. */
  rewind(ctx: AudioContext | null): void {
    this.pausedSongTime = 0;
    this.anchorPerfTime = perfSeconds();
    if (ctx) this.anchorCtxTime = ctx.currentTime;
  }

  /** Live position of a running song, with no side effects. */
  read(ctx: AudioContext | null): number {
    const real =
      this.usingCtxClock && ctx
        ? ctx.currentTime - this.anchorCtxTime
        : perfSeconds() - this.anchorPerfTime;
    return real * this.rate;
  }
}
