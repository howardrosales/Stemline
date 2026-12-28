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

Chords pay up to 2x. Sustains pay 60 per second when carried to the end.

## Multiplier
- Streak 10 / 25 / 50: 2x / 3x / 4x.
- Each stem has a meter (4 to 8 clean hits, fewer for sparse parts). Filling it locks
  the stem for about 8 bars (12 to 24 s): +1x per locked stem.
- Every stem locked at once (3 stems or more): +2x.
- A miss or early release drops that stem's lock. A bad strum breaks the streak and
  meter only. Leaving mid-sustain breaks the streak but keeps your locks.

## Fairness rules
- Notes that passed before you could react to a switch (under 0.25 s) are never
  misses, never cut the audio. You can still hit them if they are in the window.
- Taps are judged against the live audio clock.
- Timing offset (Settings) shifts judging only, never the chart or visuals.
- Venues are drawn behind beat lines, receptors and notes. Note colours never change.

## Records
Saved on completed runs in `localStorage` (`stemline-records-v1`): best score, pace
curve for the live "vs best" readout, recent scores and mastered stems (half the
stem's notes at 90% accuracy). A re-charted or deleted song starts fresh.

## Files
`game/scoring/` (scorer, report) · `audio/runRecords.ts` ·
`game/rendering/atmosphere.ts` (venues) · `components/RunHud.tsx`,
`ResultsScreen.tsx`, `SongRecordLine.tsx`

Tests: `npx tsx --test src/game/*.test.ts src/audio/*.test.ts src/game/rendering/*.test.ts src/game/scoring/*.test.ts`
