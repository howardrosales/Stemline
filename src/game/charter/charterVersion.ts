/** Bump when the engines change so saved library tracks get re-charted. */
export const CHARTER_VERSION = 2;

/**
 * Smaller improvements to the engines (timing, drum pieces, note detection). Saved tracks are
 * NOT re-charted for these, so their best scores stay; the song card offers it.
 */
export const CHART_REVISION = 34;
/**
 * First revision with the two-thumb drum habits (`drumHands.ts`). Harder tiers
 * follow them only on charts made with them, so older tracks and their tier
 * bests do not change until the player updates the chart.
 */
export const HAND_DRUMS_REVISION = 18;
/**
 * First revision with the bass hand rules (`bass.ts`: real octaves kept, two
 * thumbs, no hidden jacks). The other-lane-count view and the harder tiers
 * follow them only on charts made with them, for the same reason as above.
 */
export const BASS_HANDS_REVISION = 19;
/**
 * First revision where Standard bass keeps every played note, so a gallop or a
 * 16th run is a real repeat on one lane. The other-lane-count view leaves those
 * repeats alone on charts made with it.
 */
export const BASS_EVERY_NOTE_REVISION = 32;
/**
 * First revision with two-thumb guitar chord shapes (`guitar.ts`). The
 * other-lane-count view keeps them, and guards against merged-lane jacks, only
 * on charts made with them, for the same reason as above.
 */
export const GUITAR_CHORDS_REVISION = 20;
/** First revision with the guitar chord ladder (`CHORD_SHAPES`). Older charts keep their shapes. */
export const GUITAR_LADDER_REVISION = 33;
/**
 * First revision where a piano chord voicing with its root doubled on top is
 * read by that top key, and sustains follow the key release. The harder tiers
 * read the keys the new way only on charts made with it.
 */
export const PIANO_KEYS_REVISION = 21;
/**
 * First revision that reads the drum kit like `drumKit.ts` (ride not crash,
 * percussion when there is no kit). The harder tiers follow only on charts made
 * with it, for the same reason as above.
 */
export const DRUM_KIT_REVISION = 25;
/**
 * First revision where drums are charted as played: song-led speed limits,
 * 16th hi-hats, the ride on its own pad and fills left whole. The harder tiers
 * follow only on charts made with it, for the same reason as above.
 */
export const DRUM_FEEL_REVISION = 31;
