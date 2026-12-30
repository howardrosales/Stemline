/** Bad-strum "clank": a short, choked string scrape. */
const OVERSTRUM_LEVEL = 0.22; // volume of the bad-strum clank (0 = silent)

export function playClank(
  ctx: AudioContext,
  dest: AudioNode,
  noise: AudioBuffer,
  now: number
): void {
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(OVERSTRUM_LEVEL, now + 0.003);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
  env.connect(dest);

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 900;
  filter.Q.value = 0.9;
  filter.connect(env);

  const scrape = ctx.createBufferSource();
  scrape.buffer = noise;
  scrape.connect(filter);

  // Two clashing low notes give the sour, muted-string character.
  const sources: AudioScheduledSourceNode[] = [scrape];
  for (const hz of [98, 139]) {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(hz, now);
    osc.frequency.exponentialRampToValueAtTime(hz * 0.85, now + 0.1);
    osc.connect(filter);
    sources.push(osc);
  }
  for (const source of sources) {
    source.start(now);
    source.stop(now + 0.12);
  }
}
