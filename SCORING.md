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
- A sustain still held when the song ends counts as carried and pays in full. One that was
  let go and not picked up again by then is a drop.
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
- Taps are judged against the live audio clock, at the time the finger or key moved.
- Notes in a lane are taken oldest first. The newer one wins only if it is within 35 ms
  and the older one is already more than 65 ms late.
- Audio latency sync (Settings) draws and judges against what is heard: the audio clock
  minus the output latency the browser reports (capped at 300 ms). It starts on, except
  for players who had already set a timing offset.
- Timing offset (Settings) covers what is left over: it shifts judging only, never the chart or visuals.
- Venues are drawn behind beat lines, receptors and notes. Note colours never change.

## The road (visual only)
The road is built by how the run is going. Nothing here touches scoring.

**Momentum** (`roadProgress.ts`) is measured in seconds of the song played
cleanly. Each note is worth the stretch of music it covers (silences over 2 s
earn nothing), so a dense chart does not build faster than a sparse one.
Pocket earns all of it, Tight 80%, Early or Late 50%; the first 12 notes of a
streak earn a little less. A finished hold adds a small bonus. A miss removes
10% plus 4% of the goal; an overstrum removes 2%. Letting a sustain go costs
nothing.

**The goal** (Overdrive) is a share of the song's playable audio: 80% for songs of
30 s or less, easing to 64% at 4 minutes.

| Level | Share of goal | What appears |
|---|---|---|
| 0 Open road | start | Rails only |
| 1 Kerbs | 9% | Rumble strips; the first growth |
| 2 Guard rails | 25% | Barriers; each locked stem adds its colour stripe |
| 3 Roadside | 55% | Venue landmarks on every beat; canopies can form |
| 4 Overdrive | 100% | Blazing lamps, arms, sky change, speed streaks |

A level is lost only after momentum falls 20% under its threshold.

**Growth** (`roadGrowth.ts`, `roadWild.ts`): from level 1, each beat lays one
stalk per side, worked out from the one before it and from what you just did.
It appears on the horizon and travels to you.

| What you do | What it changes |
|---|---|
| Hit left or right lanes | That side grows taller |
| Chords, busy beats | More forks (up to the road level) |
| Early or late | It leans |
| Clean timing | Even forks; loose timing drops limbs |
| Sustains | It bends over toward the road |
| Misses | Cut back, then regrows |
| Locked stems | Buds take their colour |

A small cellular automaton, fed with the lanes you play, picks the branches that
carry on and the tips that bud. There is no last stage: each further stretch of
clean play flips one bit of its rule and nudges the shape, ever more slowly.
Each run starts from a different seed. Landmarks stand taller or shorter with
the growth beside them.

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

## Mastery tiers (`game/tiers.ts`)
Each song can have up to three charts: **Standard** (as made), **Encore** and **Virtuoso**.

**Unlocking.** Finish a tier at grade A or better (86%), judging at least 80% of a typical
part and 20+ hits, and the next tier of that song opens. Nothing is switched for the
player: they pick a tier above the Play button, on the song card, or from the results
screen. Songs already at grade A before tiers existed start with Encore open. Unlocks
are kept when a song is re-charted; deleting the song clears them.

**What gets added.** Only real onsets of that instrument (from `analysis.json`), on the
song's 16th grid, where the part is already playing. Every note of the tier below stays
where it was (in the chart's own lane count; the 4/5-lane conversion may shift a lane).
Bars grow in proportion, most in a chorus. Accents are a second note for the other thumb.

| Limit | Encore | Virtuoso |
|---|---|---|
| Notes compared with Standard | up to +30% | up to +62% |
| Closest two onsets | 190 ms | 120 ms |
| Onsets per second (over 4 s / over 1 s) | 3.8 / 5 | 5.5 / 7 |
| Longest fast run (under 170 ms apart) | 2 | 4 |
| Barred three-note chords | no | chorus downbeats |
| Taps while the other thumb holds | no | yes |

A Standard chart that is already past a limit is left as it is there. A tier that would add
under about 7% is not offered, so simple or already-dense songs (including the built-in
demos) may only have Standard.

Each tier has its own best score, pace, grade and mastery. The player rating counts a
song once, using its best tier. Tiers are worked out on the device from the saved chart
and transcription: nothing new is stored in the library or sent when sharing.

## Section speed-up (`game/flow.ts`, visual only)
The scroll speed below stays the baseline; the song's sections multiply it. A chorus adds
10% (Standard), 13% (Encore) or 16% (Virtuoso), the final chorus a fifth more; instrumental
and pre-chorus add less; intro, bridge and outro ease off. A rise is eased in over the bar
before the section and announced on the HUD. Without usable sections it follows how busy
the chart is. Judging, scores and records are unaffected. Settings -> Section speed-up
turns it off (off by default when the device asks for reduced motion).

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
`game/scoring/` (scorer, report) · `game/meta/records.ts`, `storage/records.ts` ·
`game/rendering/atmosphere.ts` (venues), `road*.ts` (the road) · `components/RunHud.tsx`,
`ResultsScreen.tsx`, `SongRecordLine.tsx`, `SongStatsModal.tsx` ·
`game/scoring/achievements.ts` · `game/meta/scrollSpeed.ts`

Tests: `npx tsx --test src/game/*.test.ts src/game/meta/*.test.ts src/library/*.test.ts src/audio/*.test.ts src/game/rendering/*.test.ts src/game/scoring/*.test.ts src/storage/*.test.ts`

## Grades and rating (`game/meta/grade.ts`)
Grade from accuracy: C 62%, B 76%, A 86%, S 94%, SS 98%. A run that judged less
than 80% of a typical (median) part is capped at A, and below 40% at C.
Full combo: no misses or bad strums, 20+ hits, 80%+ of a typical part. All
Pocket: a full combo with every hit in Pocket. Dropped sustains do not break it.

Each stem has a level (1-15) from its note density. A run is worth the level of
the parts played x an accuracy curve x participation x a short-song factor. The
player rating sums your best 20 songs, each counting 8% less than the one above.
Records from before grades show none until that song is finished again.

## Daily setlist and streak (`game/meta/career.ts`)
A run with 16+ hits counts. Every 5th streak day banks a rest day (max 2) that
covers a missed one. 1 XP per note hit, 50 per goal, 100 for all three. Stored in
`localStorage` (`stemline-career-v1`).

## Practice drill (`game/meta/practice.ts`)
Loops **one part** of an 8-bar section at 60-100% speed, from that part's first
note there (the stem switcher is hidden). 90% clean moves up a step, under 60%
moves down, 90% at full speed clears it. Clean means hits / (hits + misses +
stray taps), so drumming on every lane does not pass; taps before the first note
are free. Real stems drop in pitch when slowed. Drills are never scored: no
score, record, XP or streak.

### Weak spots
A finished run with at least one hit (the same rule as records) saves where it
went wrong, in the song's record (`weak`, per tier):

- A spot is one part of one section with 2 or more misses. Spots are ranked by
  miss rate, `missed / (judged + 4)`; the worst 8 are kept and 3 are shown.
- A later run re-judges a spot only if it played at least 60% of that part's
  notes there (a worse short visit can still update it). Parts you did not play
  keep what was known.
- Clearing a drill at full speed marks the spot **Drilled**. The next finished
  run that plays it decides again.
- They show under the picked song in the menu and on the song card's Drill tab.
  Re-charting or deleting a song removes them with its record.

Records made before spots were kept have none until the song is finished again.
