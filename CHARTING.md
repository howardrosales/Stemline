# Audio-driven charting (charter v2)

Imported songs are now charted from the **stem audio**. The transcription in
`analysis.json` supplies pitch and drum class. The analysis-only engine
(`game/charter/analysis/`, imported through `game/charting.ts`) is still used as the
fallback when a stem has no audio or cannot be decoded.

## Files
| File | Role |
|---|---|
| `src/game/charter/index.ts` | Shared beat grid, silent-stem detection, engine dispatch |
| `src/game/charter/modelGrid.ts` | Beat This output to beat grid and bar lines |
| `src/game/charter/pitched.ts` | Guitar, bass, piano, other (one pipeline, one profile each) |
| `src/game/charter/guitar.ts` | Guitar voicing and legato rules |
| `src/game/charter/piano.ts` | Piano chords, dynamics and lane shapes |
| `src/game/charter/other.ts` | Synth / string / pad lead-line rules |
| `src/game/charter/drums.ts` | Drums: kick / snare / hat / tom / crash |
| `src/game/charter/drumTranscription.ts` | Puts the adt-str transcription on the grid |
| `src/game/charter/drumBars.ts` | Bar lines from the model's downbeats |
| `src/game/charter/drumPlayability.ts` | Two-thumb speed limits for Standard drums |
| `src/game/charter/dsp.ts`, `common.ts` | FFT, onset features, beat tracking, helpers |
| `src/game/charter/worker.ts` | Runs charting off the main thread |
| `src/audio/audioCharting.ts` | Decode stems, run the worker, fall back safely |

## Beat grid and bar lines (`charter/modelGrid.ts`)
The tempo map comes first, as in a hand-made chart. Beat This's `beats` are tidied:
fitted over neighbours (they arrive on a 20 ms frame grid), double and half-time
stretches put back on the main pulse, missed beats filled, tempo folded into 70-170 BPM,
and the pulse run out to both ends of the song.

What the model tends to get wrong, and how it is handled:

- **Real tempo changes** are followed once 12 beats agree on a new pulse, like a new tempo
  marker in a hand-made chart. An exact 3:2 or 2:3 jump is treated as a triplet misreading.
- **Half time for part of the song:** when at least 40% of the gaps are whole stretches at
  twice the usual speed, the faster pulse is used for all of it.
- **Downbeats every half bar:** if the song also shows two or more whole bars in a row, those
  set the bar lines (`songBar`, also used for drums). A song that is really in two keeps 2/4.
- **Above 170 BPM** the pulse is halved, keeping the half that holds the downbeats, and moving
  over (one longer beat) after an odd bar.

`tempoStable` and `beatsPerBar` from the script are not read: the game derives both from
`beats` and `downbeats`. `stemEnergy` is only used by the analysis-only fallback.

The audio tracker (`dsp.ts`) is used instead when the model has fewer than 16 beats,
covers under half the song, has under 75% of the grid from real detections, or its
16th lines explain clearly fewer of the attacks than the tracker's (`FIT_MARGIN`).
If Beat This failed (no beats, 120 BPM) the tracker searches all of 70-170.

**Bar lines** follow the model's `downbeats` when at least 60% of the gaps agree on a
bar length (3/4 and other metres included); otherwise the harmony vote picks a 4/4
phase. An odd bar is kept when the next downbeat confirms it. These bars are what
"repeated bars look identical" compares, and they are the chart's saved `downbeats`
(practice sections, lane re-layout, "On the one").

Not covered: triplet grids (6/8 and 12/8 parts are still placed on 16ths, then moved
onto the attack).

## Analysis-only fallback (`charter/analysis/`)
Each stem runs through these in order (`stem.ts`):

| File | Step |
|---|---|
| `index.ts` | `buildChartFromAnalysis`: sanitize, build the shared context, chart each stem |
| `grid.ts` | 4-spot snap grid and bar position |
| `events.ts` | Dedupe, prune overtones, monophonic bass |
| `candidates.ts` | Events to notes: snap, gate, map lane, size sustain |
| `holds.ts` | One hold per spot, no overlapping holds |
| `patterns.ts` | Riff phrases and repeated grooves |
| `density.ts` | Stray 16ths, pacing, per-beat and per-bar caps |
| `collisions.ts` | Lane collisions, keeping pitch order |
| `touchBudget.ts` | Two thumbs across held notes (after `enforceMobileGroupLimit`) |

`config.ts`, `types.ts`, `lanes.ts`, `sections.ts` and `priority.ts` hold the tuning
values, shapes, lane mapping, density signals and the "which note wins" rule.

Saved library tracks are re-charted automatically when `CHARTER_VERSION` changes
(their best scores are cleared, since the notes change). For smaller revisions, use
"Update chart" on the song card.
Built-in demo songs keep their hand-written charts.

## Note timing (`charter/timing.ts`)
The 16th-note grid decides which notes exist. The audio decides when: each strike moves
onto the attack next to its grid line (at most 45 ms), falling back to the transcribed
onset, then to the grid. Soft parts ("other") ask the transcription first. Beat lines
follow the notes on them.

## Bass, piano and other: the transcription as second witness
Guitar finds its notes in the audio; how the transcription shapes them is under
**Guitar rules**.
Bass, piano and other (`eventAssist` in `charter/pitched.ts`) also use it to:

- keep a transcribed note in a quiet passage (half the usual loudness gate);
- keep a new pitch played over a level that never drops (otherwise read as ringing);
  bass adds the rules in the next section;
- hold a long written note that is heard ringing, even when a rest follows
  (at least 1.2 beats);
- stop repeated bars from adding a note this bar shows no sign of.

What "other" adds on top is under **Other rules**.

Without a transcription these parts chart from the audio, as before.

## Piano rules (`charter/piano.ts`, the `keys` profile)
The rules a hand charter follows for keys, for two thumbs on 4 or 5 lanes. They read
Transkun's notes (`events.piano`: onset, key release, pitch, velocity). The pip
checkpoint does not extend offsets by the sustain pedal.

- **The struck keys are the notes** (`pianoStrikes`). Each transcribed onset belongs to its
  nearest 16th line (within 70 ms or half a 16th, after removing a constant grid offset of up
  to 50 ms). A line with a key is a note when the stem is audible there, however soft or
  pedalled the attack. A peak with no key (drum bleed, pedal noise) is not a note. A ghost
  stroke also needs an audio peak and never lands on an off-16th. The ringing filter used by
  other parts is not applied. With no transcription, piano charts from the audio alone.
- **Chords are struck together** (keys on one grid line within 50 ms of the loudest, so a
  rolled chord counts): a triad, or two notes a fifth or more apart. Keys that are only still
  ringing never make one.
- **Chords are an event.** Where the hands merely coincide (two different notes), it is a
  two-thumb hit only on the bar line, the half bar, or an accented beat; otherwise the
  top note alone. No chord sits inside or opens a 16th run, and an off-beat chord within
  0.3 s of another chord becomes a single (measured in whole 16ths, so every bar thins the
  same way).
- **Melody on top:** the highest key names the lane; an octave doubling or ghost on top
  is ignored.
- **Dynamics:** as bass (quiet notes leave the off-16ths, accents outlast neighbours),
  judged per stroke so a soft inner voice does not mark its chord.
- **Speed limits** (`PIANO_LIMITS`): the same as bass. Above about 136 BPM, 16ths are too
  close and are left out of Standard. Virtuoso (0.12 s minimum gap) can add 16ths back
  only up to 125 BPM.
- **Lanes:** single notes are hand positions (see bass). Chords put one thumb on each
  side of the highway, also when a 5-lane chart is viewed on 4 lanes, and sit further
  right the higher they are. The same bar always gets the same lanes.
- **What a bar struck survives repeats:** its notes are never voted away, one key is never
  turned into a chord, and a struck chord stays one. The vote only repairs a chord that lost
  a key in one repeat (two different notes left).
- **Harder tiers** keep hand positions: an added note takes the lane its pitch already
  has in that bar, or is left out.
- **Not measured yet:** checked on synthesized piano, not on real Transkun output.

## Other rules (`charter/other.ts`, the `lead` profile)
Synths, strings, pads, winds and anything the separator could not name, charted as one
lead line. It reads the Harmonica notes of the separator's own `other` stem; the audio
is the exported residual (mix minus the five named stems), so it also holds bleed.

- **Only transcribed notes** are charted. With no transcription at all the part is charted
  by ear. If the transcriber ran and found nothing, or judged the stem silent
  (`engines.other` in `analysis.json`, no events), it gets no highway: what is left is bleed.
  A failed transcription has no `engines` entry and is charted by ear.
- **Clean-up:** the same pitch reported twice is one note (keeping the louder velocity and
  the later end); a note under 40% of the loudest velocity struck with it is a ghost or
  bleed and is dropped, so it cannot steer the lane from on top; an octave, twelfth or
  double octave struck together with a lower note is its overtone. One note always remains,
  so clean-up never removes a moment from the chart.
- **Constant lag:** soft attacks can leave the whole transcription 30-100 ms behind (or
  ahead of) the grid. When the notes near the 8th lines agree on one offset (at least 8 of
  them, 60% within 25 ms) it is removed before notes are placed. Swing does not agree and
  is left alone. Note timing still asks for the onsets as heard.
- **Re-strikes:** a written note with a clear attack of its own is kept even when the level
  never drops (a synth pulse over a pad). A held note that the transcriber merely splits has
  no attack and stays one note.
- **Dynamics:** as piano, per stroke: ghost notes are left off the off-16ths and accents
  outlast their neighbours when a line is thinned.
- **Density follows seconds:** 16ths are kept where one lasts 0.17 s or more (88 BPM and
  slower), otherwise notes are at least an 8th apart. Where two notes are too close, the
  bar line wins, then the beat, then the 8th, so a pickup never removes a downbeat.
  Standard also obeys `BASS_LIMITS`.
- **Fills survive repeats:** a transcribed note a bar really plays is never voted away
  and keeps its own pitch (only an octave slip is corrected).
- **Lanes:** hand positions, as piano (`pianoLanes`): within a bar the same note is the
  same lane and a higher note is further right; repeated bars get identical lanes.
- **Chord stabs:** three or more different notes with 0.3 s clear on both sides, struck on
  a bar line or accented on a beat, are one hit for each thumb. Every other stroke is a
  single note (its top). Repeated bars agree on which strokes are accents.
- **Sustains** end at most half a beat after the transcribed note does (pieces of one long
  note are joined), however long the stem keeps sounding. A note written shorter than
  three quarters of a beat is a tap, whatever the reverb does.
- **Harder tiers** keep hand positions, as piano does.
- **Not measured yet:** checked on synthesized tones, not on real separated `other` stems
  or real Harmonica output.
- **Velocity** is relative only. The `x-large` checkpoint the script uses has a velocity
  head; a checkpoint without one writes the same value everywhere, which marks nothing.

## Bass rules (`charter/bass.ts`, the `mono` profile)
Bass only; the other parts have their own rules.

- **One note at a time:** overlapping transcribed notes are cleaned first (loudest wins,
  the lower pitch on a tie), and the nearest onset names the pitch.
- **Hammer-ons and slides:** a transcribed move to a new pitch on an audible stem is a
  note, even with no audio peak. An octave over a ringing note is treated as an overtone.
- **Fills and chord changes survive repeats:** a transcribed note a bar really plays is
  never voted away, and keeps its own pitch (only an octave slip is corrected).
- **Ghost notes** (transcribed velocity under 45% of the loud notes both before and after,
  3 s each way) are left off the off-16ths, and a repeated bar cannot vote them back.
  A change of section level marks nothing; equal velocities mark nothing.
- **Accents** (velocity 1.2x the loud notes on both sides) outlast their neighbours when
  a fast line is thinned. An accented off-beat never outranks a beat.
- **Speed limits** (`BASS_LIMITS`, Standard): notes 110 ms apart, 7 in any second, 5.75 per
  second over 4 s, runs of at most 5 under 170 ms apart, and at most 2 of one note in a
  run. Downbeats and beats go last. A repeated bar loses the same notes every time.
  Straight 8ths are never thinned up to 170 BPM. Above about 136 BPM, 16ths are too close
  and are left out. Harder tiers can add notes back within their own limits.
- **Hand positions:** within a bar, the same note is the same lane and a higher note is
  further right. The same set of notes gets the same lanes all song. A bar with one or two
  notes too many lets notes a whole step or less apart share a lane (so the root does not
  move, mostly on 4 lanes); otherwise it is split.
- **Harder tiers** (`game/tiers.ts`) read the same cleaned events, without overtones. An
  added single note takes the lane its pitch already has in that bar, or is left out; no
  fast run on one lane is longer than in Standard. Two-thumb accents still use a second lane.
- **Not measured yet:** the velocity thresholds are tuned on synthesized bass, not on real
  Harmonica output.

## Guitar rules (`charter/guitar.ts`, the `fretted` profile)
The rules a hand charter follows, for two thumbs on 4 or 5 lanes. Standard guitar only;
the other parts are not affected.

- **Chord or single note** comes from what Harmonica heard in that one stroke (onsets
  within 35 ms). A chord is two or more pitches that are not just octaves. Each root's
  strokes are judged together, so a dropped or invented string does not flip a chord.
  With no transcription, the old "low, spaced stroke = power chord" guess is used.
- **No chords inside 16th runs,** and none opening one. Chords are voiced after the speed
  limits, so a pickup that was thinned away does not turn the stab after it into a single
  note. The same repeated stroke is voiced the same way.
- **Fills and turnarounds survive repeats:** a transcribed note a bar really plays is never
  voted away and keeps its own pitch. Only a slip is corrected to the usual one (an octave,
  a twelfth above, or a chord that lost its lowest string).
- **Picked arpeggios:** where the level never drops, a transcribed move to a new note is
  still a note, not ringing.
- **Hammer-ons and pull-offs:** one note flowing out of one other note, 1-5 semitones
  away, on a beat or 8th, is kept even with no audio peak.
- **Speed limits** (`GUITAR_LIMITS`): as bass (110 ms apart, 7 in any second, 5.75 per
  second over 4 s, runs of at most 5), but up to 3 fast notes on one pitch so a gallop
  survives. The bar line, beats and accents (Harmonica velocity) go last. Straight 8ths
  are never thinned up to 170 BPM; above about 136 BPM, 16ths are left out.
- **Hand positions:** within a bar the same note is the same lane and a higher note is
  further right; repeated bars get identical lanes. Chords keep fixed shapes, and a single
  note on a chord's root sits on that shape's lower lane.
- **No hidden jacks:** where two hand positions would put a fourth fast note on one lane,
  it steps aside the way its pitch went.
- **Harder tiers** keep hand positions too: an added note takes the lane its pitch already
  has in that bar, or is left out.
- **Let-ring:** a written note that is heard ringing is held even when a rest follows.
- **Not measured yet:** checked on synthesized guitar with known notes and noisy
  transcriptions, not on real separated stems or real Harmonica output.

## Drum classes (`game/drumClasses.ts`)
adt-str writes its own class numbers, not General MIDI (50 = tambourine, 46 = crash).
They are converted once, when `analysis.json` is read, and marked `drumMap: "gm"`.
Ride charts like a hat; hand percussion has no lane; crashes are only guessed from
audio when there is no transcription.

## Drum charting (`charter/drums.ts`)
**With a transcription** it decides which piece was hit on which 16th line. Each event
goes to one line only. The stem must be audibly playing there, and the audio still
decides the exact time.

- **Bar lines** come from the beat model's downbeats (`charter/drumBars.ts`), so "on the
  beat" is right even where the grid is the audio tracker's and sits a 16th off. Without
  usable downbeats the song's shared bar phase is used.
- **Ghost notes** (kick, snare or tom under 45% of the loud hits of that piece *nearby*, two
  bars before or after) are left out. A quiet verse is judged by its own level.
- **Hi-hat** plays only where no kick, snare, tom or crash does: on 8ths up to 160 BPM,
  quarters above.
- **Fills stay as played:** groove unification never adds a kick or snare onto a tom the
  model heard, or a snare onto a crash.
- **Shuffles:** when most off-beat hi-hats sit two thirds through the beat, the swung note
  takes the straight 8th's place. Strokes well off the 16th grid are timed from their onset.
- A bar the model missed (no events, or it explains under 40% of the attacks) is read from
  the audio as before. If that is true of the whole song, the transcription only adds pieces.
- Repeated grooves are still unified, but a transcribed fill or variation is never erased.

**Without a transcription** the three-band audio detector is used.

**Two thumbs** (`drumThumbs`): kick and snare are the left thumb; hi-hat, tom and crash
the right; a two-pad hit takes both. The same split applies to 4 and 5 lanes (the middle
pad of five counts as right), so a chart still plays when shown at the other lane count.

**Long rolls** (`easeRolls`): more than 5 strikes on one pad, each under 200 ms after the
last, become steady 8ths.

**Speed limits** (`DRUM_LIMITS`, both cases): strikes 110 ms apart (140 ms for the same
thumb), 7 in any second, 5.5 per second over 4 s, runs of at most 5 strikes under 170 ms
apart. One thumb: at most 3 in such a run and 5 in any second. Too-fast passages lose
their weakest strikes: the bar line, beats, crashes and backbeat go last. A repeated
groove loses the same notes every time; only in fills does loudness decide.

**Harder tiers** add a drum accent only where the transcription has a second piece, and
no added drum note may ask one thumb for two strikes under 140 ms apart.

These are tuned on synthesized drums with known notes, not on real separated stems.

## Updating saved tracks
`CHARTER_VERSION` re-charts every saved track and clears its bests. Smaller engine
changes bump `CHART_REVISION` instead: the song card offers "Update chart" per song.

## Miss and recovery feel (Guitar Hero style)
- Missed note or dropped sustain: the part you are playing is cut completely.
  No filter, no added sound. Backing and other stems carry on.
- Bad strum (tap with no note): a short clank, and the part is cut.
  Not counted as a miss. Ignored during the countdown, while holding a sustain,
  and for an extra finger on a note or chord just hit.
- One successful hit restores full volume at once.
- Switching stems: the part you leave rejoins the mix. Notes that went by before
  you switched never cut the audio.
- A hit adds no sound of its own (as in Guitar Hero): hearing your part is the feedback.

Tuning constants are at the top of `src/audio/engine/mixer.ts`.

## What has been validated
- Guitar: the earlier "382/382 identical on I Love Rock N Roll" check no longer applies.
  The guitar rules above intentionally change chords, lanes and density (revision 9).
- Bass, piano, other, drums: measured on 14 Slakh2100 multitrack songs
  (sample-library renders with exact MIDI), with exact, degraded and no
  transcription. Not yet tuned against real separated stems or real Harmonica
  output, so judge them by ear on your own songs.
- Drum charts are unchanged by the bass / piano / other rules above.
- The bass rules were checked on synthesized bass lines with known notes (speed limits,
  lane consistency, legato, ghost notes), not yet on real separated stems.

## Stem separation issue (not fixed here)
In the supplied "I Love Rock N Roll" bundle `bass.mp3` is silent and `drums.mp3`
is nearly silent, so bass gets no highway and drums only a handful of notes.
No charter can fix that; check the separation step in `kaggle/stemline_kaggle.py`.


## Two-thumb pass (`src/game/twoThumbs.ts`)

Runs on every finished chart, including saved library tracks as they load. It never adds,
removes, moves or re-lanes a note.

- 1-2 notes on a beat line have no chord bar; 3+ are barred into two touch groups.
- A sustain that would need a third thumb, or blocks the next note's lane, is shortened to
  release 70 ms earlier (under 0.2 s left, it becomes a tap).
- Notes that share a lane on screen are hit by one tap.

## Lane layouts (`src/game/laneLayout.ts`)

A chart is made for 4 or 5 lanes. Playing it at the other count re-lays it out like a
hand-made reduction instead of merging lane numbers. Times, ids and note count never change.

- 5 to 4: each bar picks which neighbouring pair shares a lane, so that as few melodic
  moves as possible go flat. A bar that uses four frets or fewer keeps every move.
- 4 to 5: each bar spreads out so the middle lane is used, keeping the contour.
- Chords keep a fixed shape: `[0,2] [1,3] [2,4]` on 5 lanes is `[0,1] [1,2] [2,3]` on 4.
- Drums keep a fixed lane per piece (crash joins tom on 4 lanes).
- Repeated bars always look identical.

A shared song's chart is now used at either lane count, so everyone plays the sharer's notes.

## Where the song starts and ends (`src/game/songBounds.ts`)

Lead-in noise (hiss, room tone, rain) and silent tails are measured on the mix of all stems, vocals included, with SongFormer's `silence` sections as a second witness.

- **Music counts** when it is loud, has drum-like hits, or is clearly pitched. Steady, shapeless noise does not. A quiet piano or pad intro is pitched, so it stays.
- Inside a SongFormer `silence` section the audio needs to be much stronger to count.
- Notes before the start or after the end are removed. If that would remove more than a quarter of the chart, the result is ignored.
- A run closes about 2.5 s after the last sound (never sooner than 2 s after the last note), but only when that saves at least 4 s.
- Saved tracks are measured once in the background. Their records are kept.
- Changing the rules? Bump `BOUNDS_VERSION` so saved tracks are measured again. A version bump only re-measures; it cannot bring back notes already removed.
