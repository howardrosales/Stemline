/**
 * Carries the highway from one layout to another (menu preview <-> play).
 *
 * The road has the same shape at every size (see geometry.ts), so the old
 * picture and the new one differ only by one uniform scale and a shift. That
 * lets both be moved together with CSS transforms, road on road, while the old
 * backdrop cross-fades into the new one. The canvas is redrawn at its new size
 * once, not on every frame of the animation, which keeps phones smooth.
 */
import type { HighwayGeometry } from './rendering/geometry';

export const GLIDE_MS = 520;
/** Lets the render worker deliver its first frame at the new size. */
const GLIDE_DELAY_MS = 50;
const EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';
/**
 * Fades all four borders of a moving picture into the dark behind it. A picture
 * that is smaller than the screen mid-glide must not show a rectangle.
 */
const FEATHER =
  'linear-gradient(to right, transparent, #000 14%, #000 86%, transparent), linear-gradient(to bottom, transparent, #000 12%, #000 88%, transparent)';
/** Mask size at which the whole feather lies outside the picture. */
const FEATHER_CLEARED = '142% 142%';

export interface GlideBox {
  left: number;
  top: number;
  geom: HighwayGeometry;
}

/** A still copy of what is on screen now. Take it BEFORE the canvas is resized. */
export function snapshotCanvas(source: HTMLCanvasElement, geom: HighwayGeometry): HTMLCanvasElement | null {
  const still = document.createElement('canvas');
  still.width = Math.max(1, Math.floor(geom.w * geom.dpr));
  still.height = Math.max(1, Math.floor(geom.h * geom.dpr));
  const ctx = still.getContext('2d', { alpha: false });
  if (!ctx) return null;
  try {
    ctx.drawImage(source, 0, 0, still.width, still.height);
  } catch {
    return null;
  }
  return still;
}

/**
 * The backdrop's own edge colour, row by row, stretched across the screen. It
 * sits behind both moving pictures so a shrunken one is framed by sky and
 * ground, not by black.
 */
function edgeWash(still: HTMLCanvasElement, from: GlideBox, to: GlideBox, height: number): HTMLCanvasElement | null {
  const wash = document.createElement('canvas');
  wash.width = 1;
  wash.height = Math.max(1, Math.round(height));
  const ctx = wash.getContext('2d');
  if (!ctx) return null;
  const scale = to.geom.judgeHalfW / Math.max(1, from.geom.judgeHalfW);
  const column = Math.floor(still.width * 0.02);
  // Stop above the row where the widening road reaches that column, or its
  // rail would be smeared across the screen.
  const g = from.geom;
  const reach = (g.centerX - column / g.dpr - g.topHalfW) / g.halfWDiff;
  const clearY = Math.min(g.h, g.topY + (reach - 0.06) * g.depthSpan);
  const rows = Math.max(1, Math.min(still.height, Math.floor(clearY * g.dpr)));
  // The old rows, placed where they will line up with the new layout.
  const top = to.top + to.geom.judgeY - g.judgeY * scale;
  const tall = (rows / g.dpr) * scale;
  const row = (sy: number, sh: number, dy: number, dh: number) => {
    if (dh > 0) ctx.drawImage(still, column, sy, 1, sh, 0, dy, 1, dh);
  };
  row(0, 1, 0, top);
  row(0, rows, top, tall);
  row(rows - 1, 1, top + tall, wash.height - top - tall);
  Object.assign(wash.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  });
  wash.setAttribute('aria-hidden', 'true');
  return wash;
}

/**
 * Animates from `from` to `to`. `still` is the old picture, `live` the canvas
 * already laid out at its new place. Returns a function that ends it at once.
 */
export function glide(
  host: HTMLElement,
  live: HTMLCanvasElement,
  still: HTMLCanvasElement,
  from: GlideBox,
  to: GlideBox
): () => void {
  const parent = host.parentElement;
  if (!parent || typeof live.animate !== 'function') return () => {};

  const scale = to.geom.judgeHalfW / Math.max(1, from.geom.judgeHalfW);
  // Where the middle of the judgment line is on screen, before and after.
  const fromX = from.left + from.geom.centerX;
  const fromY = from.top + from.geom.judgeY;
  const toX = to.left + to.geom.centerX;
  const toY = to.top + to.geom.judgeY;

  Object.assign(still.style, {
    position: 'absolute',
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.geom.w}px`,
    height: `${from.geom.h}px`,
    transformOrigin: '0 0',
    pointerEvents: 'none',
  });
  const feather = {
    maskImage: FEATHER,
    maskComposite: 'intersect',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
  };
  Object.assign(still.style, feather);
  Object.assign(live.style, feather);
  still.setAttribute('aria-hidden', 'true');
  // Directly above the highway, below every piece of interface.
  host.after(still);
  const wash = edgeWash(still, from, to, parent.clientHeight);
  if (wash) host.before(wash);
  live.style.transformOrigin = '0 0';

  const timing: KeyframeAnimationOptions = {
    duration: GLIDE_MS,
    delay: GLIDE_DELAY_MS,
    easing: EASING,
    fill: 'both',
  };
  const move = (x: number, y: number, k: number) => `translate(${x}px, ${y}px) scale(${k})`;

  const incoming = live.animate(
    [
      {
        transform: move(
          fromX - to.left - to.geom.centerX / scale,
          fromY - to.top - to.geom.judgeY / scale,
          1 / scale
        ),
      },
      { transform: move(0, 0, 1) },
    ],
    timing
  );
  // The feather holds while the canvas is still short of the screen's edges and
  // only then opens out, so it is gone, without a pop, when the glide ends.
  const unfeather = live.animate(
    [{ maskSize: '100% 100%' }, { maskSize: '100% 100%', offset: 0.65 }, { maskSize: FEATHER_CLEARED }],
    { ...timing, easing: 'linear' }
  );
  const outgoing = still.animate(
    [
      { transform: move(0, 0, 1), opacity: 1 },
      { opacity: 0.55, offset: 0.4 },
      {
        transform: move(
          toX - from.left - from.geom.centerX * scale,
          toY - from.top - from.geom.judgeY * scale,
          scale
        ),
        opacity: 0,
      },
    ],
    timing
  );

  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    incoming.cancel();
    unfeather.cancel();
    outgoing.cancel();
    Object.assign(live.style, {
      transformOrigin: '',
      maskImage: '',
      maskComposite: '',
      maskRepeat: '',
      maskPosition: '',
    });
    still.remove();
    wash?.remove();
  };
  outgoing.onfinish = end;
  return end;
}
