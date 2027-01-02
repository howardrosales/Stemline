import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse, fft, HOP } from './dsp';

/** The textbook loop the charts were first made with, kept as the reference. */
function referenceFft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

function noise(n: number, seed: number): Float32Array {
  return Float32Array.from({ length: n }, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  });
}

test('fft gives bit-identical results to the reference at every size', () => {
  for (let n = 1; n <= 8192; n *= 2) {
    // Twice, so a cached plan is checked as well as a new one.
    for (const seed of [1, 99]) {
      const re = noise(n, seed);
      const im = noise(n, seed + 7);
      const wantRe = re.slice();
      const wantIm = im.slice();
      fft(re, im);
      referenceFft(wantRe, wantIm);
      assert.deepEqual(re, wantRe, `re, n=${n}`);
      assert.deepEqual(im, wantIm, `im, n=${n}`);
    }
  }
});

test('analyse hears nothing in digital silence and recovers after it', () => {
  const silent = analyse(new Float32Array(HOP * 40));
  assert.ok(silent.flux.every((v) => v === 0) && silent.rms.every((v) => v === 0));

  const pcm = new Float32Array(HOP * 80);
  pcm.set(noise(HOP * 20, 3), HOP * 40);
  const { flux, rms } = analyse(pcm);
  assert.ok(rms.slice(0, 37).every((v) => v === 0));
  assert.ok(flux.slice(0, 37).every((v) => v === 0));
  assert.ok(flux.slice(38, 44).some((v) => v > 0), 'the burst is an onset');
});
