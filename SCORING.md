# Scoring, records and venues

Charting is unaffected. Scoring only listens to engine feedback events.

## Judgement
The hit window is unchanged (±101 ms). Inside it:

| Call | Offset | Points | Accuracy weight |
|---|---|---|---|
| Pocket | ≤ 35 ms | 100 | 1.00 |
| Tight | ≤ 65 ms | 80 | 0.85 |
| Early / Late | ≤ 101 ms | 50 | 0.60 |
| Miss | – | 0 | 0 |

Chords pay up to 2x.

## Sustains (Guitar Hero style)
- Points tick up while the note is held: 60 per second x the current multiplier.
- Lifting within 120 ms of the tail end counts as carried and pays in full (never more
  than 40% of a short sustain). Holding past the end costs nothing.
- Lifting earlier keeps what you earned. The part is cut until the next hit, but the
  streak, meter, lock and road are untouched, and it is not a miss in your accuracy.
  It does forfeit the *Clean take* and *Iron grip* feats.
- Leaving mid-sustain by switching stems follows the same rule.
- After a pause or lost focus a running sustain needs a finger again. You can hold the
  lane during the countdown, or press within 0.6 s of it ending; otherwise it drops.
- On a chord bar, a finger already on another chord lane takes the sustain over.

## Multiplier
- Streak 10 / 25 / 50: 2x / 3x / 4x.
- Each stem has a meter (4 to 8 clean hits, fewer for sparse parts). Filling it locks
  the stem for about 8 bars (12 to 24 s): +1x per locked stem.
- Every stem locked at once (3 stems or more): +2x.
- A miss drops that stem's lock. A bad strum breaks the streak and meter only.
  Letting a sustain go breaks nothing.

## Fairness rules
- Notes that passed before you could react to a switch (under 0.25 s) are never
  misses, never cut the audio. You can still hit them if they are in the window.
- Taps are judged against the live audio clock.
- Timing offset (Settings) shifts judging only, never the chart or visuals.
- Venues are drawn behind beat lines, receptors and notes. Note colours never change.

## The road (visual only)
The road is built by how the run is going. Nothing here touches scoring.

**Momentum** (`roadProgress.ts`): each hit banks 0.5 to 1 point by timing, up to
1.5x more on a long streak, plus a little for chords; a finished hold adds 1.5.
A miss removes about 12% plus a slice of the top goal; an
overstrum removes 1.5. Letting a sustain go costs nothing.
The goal scales with the chart (60 to 420 points).

| Level | Share of goal (minimum) | What appears |
|---|---|---|
| 0 Open road | start | Rails only |
| 1 Kerbs | 6% (6) | Rumble strips |
| 2 Guard rails | 20% (16) | Barriers; each locked stem adds its colour stripe |
| 3 Roadside | 45% (30) | Venue landmarks on every beat |
| 4 Overdrive | 75% (48) | Blazing lamps, arms, sky change, speed streaks |

A level is lost only after momentum falls 20% under its threshold.

**Impacts:** a new level, streaks of 25, 50, 100 and up, and Full Band rumble the
scenery and play a set piece from a shuffled deck (overpass, skyburst, light run).
Locks and re-won levels only rumble. Notes and the judgment line never move.
"Highway animation: Off" removes rumbles, set pieces and build animation.

**Variation:** the song and stem choose the landmark variant and the set piece
order (which moves on with each play). Mastered stems get gold reflectors.

## Song card (menu)
The trophy button on each song shows bests, stem mastery, feats, goals and the last
run without playing. Feats that a chart cannot award (for example Long ride on a
chart with fewer than 100 hits) are shown as locked, with the reason.

## Scroll speed (visual only)
Default per song is `0.8 × sqrt(bpm / 110)`, kept between 0.7 and 1.1 (half/double
time folded into 70-180 bpm). Moving the slider saves a speed for that song; "for
every song" applies one speed everywhere. A speed other than 0.8 chosen before this
change is kept for every song. Stored in `localStorage` (`stemline-scroll-v1`).

## Records
Saved on completed runs in `localStorage` (`stemline-records-v1`): best score, pace
curve for the live "vs best" readout, recent scores and mastered stems (half the
stem's notes at 90% accuracy). A re-charted or deleted song starts fresh.
Earned feats and a summary of the last run are kept too (from this version on).

## Files
`game/scoring/` (scorer, report) · `audio/runRecords.ts` ·
`game/rendering/atmosphere.ts` (venues), `road*.ts` (the road) · `components/RunHud.tsx`,
`ResultsScreen.tsx`, `SongRecordLine.tsx`, `SongStatsModal.tsx` ·
`game/scoring/achievements.ts` · `audio/scrollPrefs.ts`

Tests: `npx tsx --test src/game/*.test.ts src/audio/*.test.ts src/game/rendering/*.test.ts src/game/scoring/*.test.ts`
