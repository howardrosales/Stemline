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

## Living highway (visual only)
There are no streak stages. Three layers combine, and none of them touches scoring.

| Layer | From | Decides |
|---|---|---|
| Genome (`highwayDna.ts`) | Song id, tempo, chords, sustains, off-beats, lane use | Which genes exist, their shape, second colour and rail style |
| History | Feats, mastery, 3+ plays, best streak 50+ on this song | How many genes are awake (3 to 8); each feat also bends one |
| Run (`vitals.ts`) | Streak, timing quality and lean, sustains, chords, locks, misses, hits so far | How strongly each gene shows right now |

Genes: braid, beads, rungs, veil, echo, shard, motes, seam. Each listens to one
signal and is bent by a second. Hits send a wave up the edges, locked stems lend
their colour, misses fray the lines for a few seconds, and choruses swell them.
Everything stays outside the lanes and under beat lines and notes. "Highway
animation: Off" in Settings stops the motion.

To add a gene: add its name to `GENE_KINDS`, give it an affinity in
`buildHighwayDna`, and add a `case` in `EdgeAura.drawGene`.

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
`game/rendering/atmosphere.ts` (venues) · `components/RunHud.tsx`,
`ResultsScreen.tsx`, `SongRecordLine.tsx`, `SongStatsModal.tsx` ·
`game/scoring/achievements.ts` · `audio/scrollPrefs.ts`

Tests: `npx tsx --test src/game/*.test.ts src/audio/*.test.ts src/game/rendering/*.test.ts src/game/scoring/*.test.ts`
