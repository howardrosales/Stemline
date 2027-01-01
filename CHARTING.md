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
| `src/game/charter/feel.ts` | Straight or swung off-beats, and the tempo of each passage |
| `src/game/charter/handRules.ts` | Calm sections, second opinion, chord streams |
| `src/game/charter/pitched.ts` | Guitar, bass, piano (one pipeline, one profile each) |
| `src/game/charter/bass.ts`, `bassSustains.ts` | Bass cleanup and limits; bass sustains |
| `src/game/charter/bassPositions.ts` | Bass lanes: hand positions planned over the whole song |
| `src/game/charter/bassWitness.ts` | Bass evidence: slides, unwritten thumps, unwritten pitches |
| `src/game/charter/guitar.ts` | Guitar voicing, chord ladder, legato and sustain rules |
| `src/game/charter/guitarBends.ts` | Guitar bends, slides and vibrato folded into one note |
| `src/game/charter/piano.ts` | Piano notes, chords, sustains and limits |
| `src/game/charter/pianoLanes.ts` | Piano lanes, planned bar by bar |
| `src/game/charter/drums.ts` | Drums: kick / snare / hat / tom / crash |
| `src/game/charter/drumTranscription.ts` | Puts the adt-str transcription on the grid |
| `src/game/charter/drumBars.ts` | Bar lines from the model's downbeats |
| `src/game/charter/drumHands.ts` | Two-thumb drum habits: pads, toms, ridden crash, chord streams, fills |
| `src/game/charter/drumKit.ts` | Drum classification: ride read as crash, percussion with no kit |
| `src/game/charter/drumPlayability.ts` | Two-thumb speed limits for Standard drums |
| `src/game/charter/dsp.ts`, `common.ts` | FFT, onset features, beat tracking, helpers |
| `src/game/charter/worker.ts` | Runs charting off the main thread |
| `src/audio/audioCharting.ts` | Decode stems, run the worker, fall back safely |

## Beat grid and bar lines (`charter/modelGrid.ts`)
The tempo map comes first, as in a hand-made chart. Beat This's `beats` are tidied:
fitted over neighbours (they arrive on a 20 ms frame grid), double and half-time
stretches put back on the main pulse, missed beats filled, tempo folded into 70-170 BPM,
and the pulse run out to both ends of the song. (The 70 BPM floor has 1% of slack, so quantised beat times
cannot turn a 70 BPM song into a 140 one.)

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

Not covered: 16th-note swing (half-time shuffle), a feel that changes partway through a
song, and light swing under 0.6.

## Feel and passage tempo (`charter/feel.ts`)
**What the chart uses from the Kaggle output:** `bpm` (the audio tracker's starting hint),
`beats` and `downbeats` (grid and bar lines), `events` (notes, with `velocity` and `agree`)
and `sections` (with `downbeatStart`; see **Hand-charter rules**, and where the song starts
and ends), and `candidates.bass` (bass pitch witness, see **Bass rules**). Not used:
`stemEnergy` (the audio charter measures the stems itself), the other `candidates`,
`beatCheck`, `sectionsByModel`, `presence` and each section's `agree`.

**Feel.** Every stem's clear attacks are measured against the beats. The song is swung when
at least 40% of the off-beat attacks sit 0.60-0.73 through the beat, 75% sit there or at
the triplet middle (0.27-0.40), and there are enough of them (16, and one per five beats).
The four lines of each beat then move to `0, s/2, s, (1+s)/2`, where `s` is the measured
position (about 0.67 for a shuffle). Line numbers keep their meaning, so the swung note is
the "and" (line 2) for detection, thinning, hi-hats and chords, and speed limits see its
real distance to the next beat. A straight song keeps exact 16ths. Encore and Virtuoso
read the same feel back from the Standard notes.

**Passage tempo.** Drum speed limits and hi-hat density, sustain lengths, and the "identical
repeats get identical cuts" rules use the tempo around each note, not the song's usual one.
Within 8% of the usual tempo it counts as the usual one, so tracker jitter changes nothing.

## Hand-charter rules (`charter/handRules.ts`)
Three habits of human charters, for Standard only. All of them only take notes or thumbs
away; none adds, moves or invents a note. Guitar chords, drums, bass and piano keep every
other rule below.

**1. Calm sections breathe** (no Standard part uses this now: not drums since revision 31, guitar since 29, bass since 32, piano since 34). In an intro, verse, bridge or outro, at most 3 notes in a row
closer than 170 ms (elsewhere 5): a five-note 16th run becomes three 16ths and an 8th.
- Chorus, instrumental/solo and pre-chorus keep the full allowance.
- So does the last bar of a calm section that leads into another: the fill stays.
- Only when the song has both a calm section and a chorus or instrumental. No sections, or
  one label all through, changes nothing.
- Each repeat of a bar loses the same notes. The same riff in a chorus keeps them.
- It matters between about 88 and 136 BPM: below that 16ths are 170 ms or more apart,
  above it Standard has no 16ths.

**2. A doubtful note is left out.** The Kaggle script marks each note `agree: 2` (both
models) or `1` (one). Used only when at least 40% of a stem's notes are `2`, because `1`
also means "no second model ran".
- Bass and guitar: a `1` on an off-16th with no clear attack in the audio is dropped. A
  riff that repeats can still vote it back.
- Drums: the same for a kick or crash with no attack at all. Toms and snare rolls are left alone.
- Piano: nothing is dropped (Transkun is the specialist).
- Every part: when a fast line is thinned, a note both models heard outlasts an equal one.

**3. Fast chord streams are chugged (drums; piano only for 16ths).** Guitar did this too until
revision 33; see **Guitar rules**.

Not measured yet on real Kaggle output: check calm sections and `agree` by ear.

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
| `touchBudget.ts` | Two thumbs across held notes; keeps a sustain and gives the free thumb one note |

`config.ts`, `types.ts`, `lanes.ts`, `sections.ts` and `priority.ts` hold the tuning
values, shapes, lane mapping, density signals and the "which note wins" rule.

Saved library tracks are re-charted automatically when `CHARTER_VERSION` changes
(their best scores are cleared, since the notes change). For smaller revisions, use
"Update chart" on the song card.
Built-in demo songs keep their hand-written charts.

## Note timing (`charter/timing.ts`)
The 16th-note grid decides which notes exist. The audio decides when: each strike moves
onto the attack next to its grid line (at most 45 ms), falling back to the transcribed
onset, then to the grid. Piano is searched around its key time instead (see **Piano rules**). Beat lines follow the notes on them.

## Bass and piano: the transcription as second witness
Guitar finds its notes in the audio; how the transcription shapes them is under
**Guitar rules**.
Bass and piano (`eventAssist` in `charter/pitched.ts`) also use it to:

- keep a transcribed note in a quiet passage (half the usual loudness gate);
- keep a new pitch played over a level that never drops (otherwise read as ringing);
  bass adds the rules in the next section;
- hold a long written note that is heard ringing, even when a rest follows
  (at least 1.2 beats; bass has its own rules under **Bass rules**);
- stop repeated bars from adding a note this bar shows no sign of.

Without a transcription these parts chart from the audio, as before.

## Piano rules (`charter/piano.ts` and `pianoLanes.ts`, the `keys` profile)
The rules a hand charter follows for keys, for two thumbs on 4 lanes (5 also works). They
read Transkun's notes (`events.piano`: onset, key release, pitch, velocity). The pip
checkpoint does not extend offsets by the sustain pedal.

- **The struck keys are the notes** (`pianoStrikes`). Each transcribed onset belongs to its
  nearest 16th line, however loosely it was played (after removing a constant grid offset of
  up to 50 ms). A line with a key is a note when the stem is audible there, however soft or
  pedalled the attack. A peak with no key (drum bleed, pedal noise) is not a note. A ghost
  stroke also needs an audio peak and never lands on an off-16th. The ringing filter used by
  other parts is not applied. With no transcription, piano charts from the audio alone.
  When keys share a line, the loudest speaks for it; among nearly equal ones (85%), the
  nearest. A key more than 70 ms off its line and under 110 ms from its neighbour is left out.
- **A note is timed to its key** (revision 28), not to the grid. The audio attack within
  30 ms of the transcribed onset wins, else the onset itself. It stays within 70 ms of its
  grid line (the slack bar lines and harder tiers read with), and loose notes are not
  squeezed closer than 110 ms.
- **Chords are struck together** (keys within 50 ms of the loudest, or rolled): a triad, two
  notes a fifth or more apart, or the same note in both hands (17 semitones or more apart).
  Keys that are only still ringing never make one.
- **Rolled chords** (`pianoRolls`, revision 28): keys that follow each other within 45 ms,
  at most 120 ms from first to last, and are still all down 50 ms after the last one, are
  one chord at the time of the first. A run lets its keys go and stays separate notes.
- **Which chords stay two-thumb hits** (revision 34). A triad or bigger stays a chord, 8th
  and triplet comping included. A two-note chord only on the bar line, the half bar or an
  accented beat, unless both hands hit it hard. Inside a fast run (or opening one) only
  both hands landing on a beat; a run may land on a chord. Off-beat chords closer than
  0.2 s to another chord are singles (16th chugs). All of this is measured in time, not
  grid lines, so triplets and swung 8ths are not mistaken for 16ths, and a single 16th
  pickup no longer costs the downbeat its chord.
- **Melody on top:** the highest key names the lane. A bare octave on top (nothing struck
  between the two) is a doubling or ghost and is ignored; with keys between them it is the
  top of a voicing (`A C E A`) and counts.
- **Sustains are held keys.** A note is held only when its key stays down at least 1.2 beats
  (the melody key; for a chord, the bottom key too) and the stem is still heard (down to
  3% of the attack level: a whole note has faded a lot by its end). You let go 1/4 beat
  before the next note, 1/2 beat after a chord. The sustain ends on a 16th line. A ringing
  pedal or another hand never makes one, so quarter-note playing is all taps. A sustain
  that would be under 0.9 beat is a tap. If the transcription has no release times, or
  there is no transcription, the audio's ring decides.
- **One hand holds, one plays** (`holdUnder`). A key held 2 beats or more (top or bottom of
  the stroke) stays held while the other thumb taps what follows, when every note struck
  meanwhile is at least a fourth away on the same side (all above, or all below), the taps
  are at least 0.15 s apart, and at least 1.75 beats of sustain remain. The sustain stops
  at the bar line (up to 4 beats over it only when the bar is nearly over), and short of
  the first note that breaks a rule. When both hands strike and one lets go at once, the
  held one is a sustain and the other a tap, even if nothing follows (revision 34).
  - The held key takes the outer lane on its side (bass left, melody right). Taps use the
    two lanes furthest from it: the first is placed by height, then every change of key
    changes lane. The thumbs stay on their own halves in the 4- and the 5-lane view.
  - A two-hand stroke with the held key is one hold and one tap, so the other hand's note
    is never lost. A chord struck while holding is tapped as one note. Never more than two
    thumbs, never two sustains from this rule.
- **Repeats are sustained alike.** Bars with the same positions and lanes hold the same
  notes, at the usual length, when at least half the copies hold them. A key under
  0.9 beat stays a tap, and no copy is held more than a 16th past its own key (revision 28).
- **Both models agree:** a stroke with an `agree: 2` key outlasts an unsure one when a fast
  line is thinned, soft attacks included.
- **Dynamics:** quiet notes leave the off-16ths, judged per stroke so a soft inner voice
  does not mark its chord. Accents keep a chord that would otherwise be a single note.
- **Every played note** (revision 34, `PIANO_LIMITS`): as bass and guitar, the difficulty
  is the song's. 16th runs and arpeggios are charted whole, calm sections included. The
  limits left (70 ms apart, 14 in a second, 12 a second over four) only catch what two
  thumbs cannot do.
- **Lanes** (revision 34, `pianoLanes.ts`), planned a bar at a time:
  - up goes right, down goes left, the same key stays; a leap looks wider than a step;
  - two different keys do not share a lane while there is another; a run wraps at the edge;
  - a key that returns after one other note returns to its lane (Alberti bass, trills);
  - a chord is part of the line: its right lane is where its top note sits;
  - chords put one thumb on each side, higher ones further right, and the same chord keeps
    its shape;
  - a **full two-hand hit** (5+ keys, or 4 spread over two octaves) takes the widest shape,
    `[0,3]` on 4 lanes;
  - a bar that comes back is copied. When every chord would get the same shape (chords
    under a high melody), they are ranked against each other.
- **What a bar struck survives repeats:** its notes are never voted away, one key is never
  turned into a chord, and a struck chord stays one. The vote only repairs a chord that lost
  a key in one repeat (two different notes left). A struck key also keeps its own pitch
  (revision 28): an octave up in a repeat is played further right, not corrected as a slip.
- **Harder tiers** keep hand positions: an added note takes the lane its pitch already
  has in that bar, or is left out.
- **Kaggle data used:** `events.piano` (onset, offset, pitch, velocity, `agree`), `beats`,
  `downbeats`, `bpm` and `sections`. Not used: `candidates`, `stemEnergy`, `beatCheck`,
  `presence`.
- **Saved charts** get these rules only through "Update chart" (`CHART_REVISION` 34), so
  their scores stay until then. Charts older than `PIANO_KEYS_REVISION` also keep the
  older top-key reading in their harder tiers.
- **Harder tiers:** with every note already in Standard, piano songs will rarely have
  anything left to add for Encore or Virtuoso.
- **Not measured yet:** checked on synthesized piano, not on real Transkun output.
- **Not covered:** triplets are timed to their keys but still counted on the 16th grid, so
  speed limits judge them by the nearest line. A pedalled note whose key was released early
  is still a tap.

## Backing audio (never charted)
`vocals.*` and `other.*` (synths, strings and whatever else the separator could not name)
play behind the highway at the backing level. They have no notes, no chip and no venue.
They still count as music when finding where a song starts and ends, and `other` still
sets the loudness scale used to tell a real stem from separation bleed. Neither is part
of the beat grid. Older `analysis.json` files that list `events.other` are read without it.

## Bass rules (`charter/bass.ts`, the `mono` profile)
Bass only; the other parts have their own rules.

- **One note at a time:** overlapping transcribed notes are cleaned first (a note both
  models heard wins, then the loudest, then the lower pitch), and the nearest onset names
  the pitch.
- **Hammer-ons and slides:** a transcribed move to a new pitch on an audible stem is a
  note, even with no audio peak. An octave over a ringing note is treated as an overtone.
- **Fills and chord changes survive repeats:** a transcribed note a bar really plays is
  never voted away, and keeps its own pitch. Only an octave slip is corrected, and an
  octave both models heard is not a slip: it is played up the neck, to the right.
- **Ghost notes** (transcribed velocity under 45% of the loud notes both before and after,
  3 s each way) are left off the off-16ths, and a repeated bar cannot vote them back.
  A change of section level marks nothing; equal velocities mark nothing.
- **Accents** (velocity 1.2x the loud notes on both sides) outlast their neighbours when
  two readings compete for a place. An accented off-beat never outranks a beat.
- **Every played note** (revision 32, `BASS_CHART_LIMITS`): the difficulty is the song's,
  as in a hand-made expert chart. Gallops, 16th pumping, 16th runs and dense verses are
  charted whole, calm sections included. Doubtful notes still go, but on evidence (ghost,
  second opinion, no ring), never because the line is fast. The limits left (60 ms apart,
  16 in a second) only stop a double detection. The older two-thumb ceilings
  (`BASS_LIMITS`) still serve the harder tiers.
- **Hand positions** (revision 32, `bassPositions.ts`): a position gives each pitch of a
  bar a lane, in pitch order. More pitches than lanes: the bar is cut into half bars, then
  beats. All positions are chosen together over the whole song:
  - motion inside a bar counts for more than at the seam between bars: where 4 lanes force a
    repeat, it falls on the bar line;
  - the same note over a bar line stays on its lane;
  - a line going up goes right (down, left) over bar lines too, and wraps only when it
    runs out of lanes;
  - a note both neighbouring bars play (the root) stays put;
  - two different notes take two lanes. A step or less may share one to keep the root
    still; a wider pair shares only when there are more pitches than lanes;
  - the same notes get the same lanes all song, and a riff moved to another root keeps
    its shape;
  - low notes sit left, high notes right (the whole hand is placed by register; a shape is
    never squashed against an edge). After a long rest the hand is freer to move.
- **Repeats stay on one lane.** Standard no longer nudges a third fast strike sideways:
  a repeated pitch is a real repeat. The 5-lane view leaves those alone from revision 32.
- **Sustains** (revision 24, `bassSustains.ts`). A hold needs the next note at least 1.4
  beats away (slow songs: see below).
  - *Slow songs* (revision 32). Below about 85 BPM a note written at least 0.85 beat long is held
    even when the next note is only one beat away (a dotted 8th of tail).
  - *Two witnesses.* A written note of 1.2 beats or more is held while the stem is still
    heard, down to 10% of its attack, so a fading whole note is not cut off early. A ring
    that fills the gap also makes a hold. A written offset alone never does.
  - *No transcription for the note:* it is held when the ring stays over 25% of its attack
    for 1.2 beats.
  - *One string.* The hold ends where the next written note starts, including one Standard
    leaves out (a ghost or a thinned 16th). A long note reported in joined same-pitch
    pieces with no new pluck counts as one; an overlapping note with no audible attack is
    ignored.
  - *Muted plucks* (written under half a beat) stay taps, whatever rings behind them.
  - *Time to let go, no stubs, grid, repeats:* as guitar, but with a slightly lower
    minimum. A 16th and at least 0.12 s before the next note (0.18 s when the same lane
    is next); at least 0.4 s and 0.65 beat; the end sits on a 16th line; identical bars hold alike.
- **Saved charts** get these sustains only through "Update chart" (`CHART_REVISION` 24).
- **Saved charts** made before revision 19 keep their other-lane-count view and harder
  tiers until "Update chart" is used (`BASS_HANDS_REVISION`).
- **Quiet passages** (revision 26): a written note is kept down to -20 dB under the song's
  loud bass (`QUIET_GATE`, as guitar), when the audio also has a peak there. Before, the
  floor was about -15 dB and a soft verse under a loud chorus lost all its bass.
- **Slides** (revision 26): two or more pieces of at most 105 ms, each joined to the one
  before, one or two semitones further the same way and with no attack, are one slide and
  belong to the note they leave. A plucked chromatic run, a single hammer-on and 16ths
  Standard could show are not touched.
- **Thumps** (revision 26): a note neither model wrote that has died to 30% within 120 ms
  (drum bleed, a click) is left out. Only where the transcription is plainly following the
  part: of the ringing notes within 4 s it wrote at least three in four (and four or more).
  With no transcription nothing is dropped. Longer bleed still gets through.
- **Unwritten pitch** (revision 26): a note the first transcriber missed takes the second
  model's pitch (`candidates.bass`), else the pitch heard in the audio, kept within an
  octave of the note before. Before, a missed passage sat on one lane.
- **Kaggle data used:** `events.bass` (onset, offset, pitch, velocity, `agree`),
  `candidates.bass` (pitch and "somebody heard this" only; never a note by itself), `beats`,
  `downbeats`, `bpm` and `sections`. Not used on purpose: `stemEnergy` (the stem is
  measured directly), `beatCheck`, `presence` and `sectionsByModel`. A transcribed offset
  alone never makes a sustain: the ring must also be heard.
- **Songs saved before revision 26** did not keep `candidates`; "Update chart" uses the
  audio for those pitches. Import the bundle again to use the second model.
- **Harder tiers** (`game/tiers.ts`) read the same cleaned events, without overtones (slide
  pieces are not folded there: that needs the audio). An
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
- **A heard single note stays single** (revision 33). The "low, spaced stroke" guess is only
  for strokes the transcription cannot read (nothing written, or only an octave).
- **Strummed streams stay chords** (revision 33). 8th-note chords are no longer chugged into
  alternating chord and single.
- **Bends, slides and vibrato are one note** (revision 33, `foldGuitarBends`). Written pieces
  are folded into the picked note when each join is at most 2 semitones, has no hard pick
  attack, and the stem is heard gliding between the two pitches. A hammer-on, pull-off or
  trill jumps, so it keeps every note. Inside a fold only written notes can be struck:
  a shaken string pulses and would otherwise read as re-picking. Both transcribers' notes
  are folded. The result is held like any written long note.
- **Runs keep moving** (revision 33). Two different pitches played back to back in a fast run
  never share a lane; the bar takes a new hand position instead.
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
- **Written strokes are not lost to a weak attack** (revision 29, `isStruck`). A re-picked
  string over a ringing, distorted one often shows almost nothing in the audio. A written
  onset on an audible stem counts when any of these holds: the audio has a weak attack
  (25% of the usual), both models heard it, the pitch moved (not an overtone), or that
  pitch had stopped sounding before it. Left out: a joined piece of the same pitch with no
  attack (one ringing note reported twice), ghost notes, and an off-16th only one of two
  models heard with no attack at all.
- **Speed limits** (`GUITAR_LIMITS`, revision 29): the song sets how hard Standard plays.
  Notes 85 ms apart (16ths to about 175 BPM), 11 in any second, 10 per second over 4 s,
  no cap on run length, and up to 4 in a row of one pitch closer than 130 ms. Calm sections
  are not thinned further. The bar line, beats and accents go last.
- **Runs do not outvote chords** (revision 29): single notes inside a 16th run no longer count
  when deciding whether a stab on the same root is a chord.
- **Two notes at most:** a chord is charted as two notes, however many pitches are heard.
- **Held under** (revision 29, widened in 30): a note written ringing at least a beat past
  the next one (1.5 beats and 0.8 s or more, still heard) stays held while the other thumb
  plays the notes over it. It ends before a single note in its lane, a re-strike of its
  pitch, or notes under 170 ms apart. A single held note may move to a free lane.
  - Of a chord over it, one note is kept, clear of the held lane.
  - A **chord** whose lowest note rings on is struck as a chord with that note held and
    the rest tapped; when every voice is written ringing, whichever lane lasts longest.
- **Hand positions:** within a bar the same note is the same lane and a higher note is
  further right; repeated bars get identical lanes.
- **Two thumbs** (revision 27): as bass, two different notes played less than 170 ms apart
  straddle the middle of the highway where the pitch order allows. A trill (the pair
  switched 3 times or more in a bar) weighs far more, and may give its bar a position of
  its own. A bar with too many notes for that keeps its contour: higher stays right.
- **Missed notes** (revision 27): where Harmonica wrote nothing, the second model's note
  (`candidates.guitar`) names the pitch, says chord or single, and supplies the written
  length of a sustain (the ring must still be heard). It never adds a note. A note neither
  model wrote takes the pitch heard in the audio, within an octave of the note before,
  and is never made a chord. Before, a missed passage sat on one lane.
- **Chord ladder** (`CHORD_SHAPES`, revision 33): every rung sits further right than the one
  below, so a rising progression climbs the highway. Two of the shapes use neighbouring lanes
  on one half of the screen.

  | Rung, low to high | 4 lanes | 5 lanes |
  |---|---|---|
  | 1 | 1 + 2 | 1 + 2 |
  | 2 | 1 + 3 | 1 + 3 |
  | 3 | 2 + 3 | 2 + 4 |
  | 4 | 2 + 4 | 3 + 5 |
  | 5 | 3 + 4 | 4 + 5 |

  A chord (by pitch class) keeps one shape all song, placed by the pitch actually played (so
  a drop-D chord is leftmost). Songs with fewer than five chords spread them over the ladder.
  With more, neighbours in pitch share a rung, preferably a pair never played next to each
  other. Charts made before revision 33 keep their old shapes on the other lane count.
- A single note on a chord's root (a chug) aims for that shape's lower lane. The bar's
  pitch order can move it.
- **No hidden jacks:** where two hand positions would put a fourth fast note on one lane,
  it steps aside the way its pitch went. This also holds when a chart is viewed on the
  other lane count.
- **Other lane count:** a chord moves shape for shape (the same column of the table).
- **Saved charts** made before revision 20 keep their shapes and their old other-lane-count
  view until "Update chart" is used (`GUITAR_CHORDS_REVISION`).
- **Kaggle data used:** `events.guitar` (onset, offset, pitch, velocity, `agree`),
  `candidates.guitar` (see **Missed notes**), `beats`, `downbeats`, `bpm` and `sections`.
  Not used on purpose: `stemEnergy` (the stem is measured directly), `beatCheck`,
  `presence` and `sectionsByModel`.
- **Songs saved before revision 27** did not keep `candidates.guitar`; "Update chart" reads
  those pitches from the audio. Import the bundle again to use the second model.
- **Harder tiers** keep hand positions too: an added note takes the lane its pitch already
  has in that bar, or is left out.
- **Quiet passages** (revision 23): a note the transcription wrote is kept down to
  -20 dB under the song's loud guitar (`QUIET_GATE`), when the audio also has a peak
  there. A clean verse is no longer lost under a distorted chorus. Without a
  transcription the usual loudness gate applies.
- **Downbeat chords after a pickup** (revision 23): a chord on a beat keeps both notes
  when the pickup before it is at least 0.16 s earlier.
- **Sustains** (revision 23, `guitarSustains`):
  - *Two witnesses.* The stem is heard ringing into the next note, or a written note of
    0.9 beat or more is still audible (down to 10% of its attack), so a fading whole note
    is held and not cut off halfway.
  - *The ring must be the note's own* (revision 30). A note written shorter than a sustain,
    while an earlier note is written still ringing under it, is a tap: what the stem holds
    is the older note.
  - *No stubs.* At least 0.44 s and 0.65 beat: from about 100 BPM up a quarter note is a tap.
  - *Time to let go.* A 16th and at least 0.12 s before the next note; 0.18 s when both
    thumbs are on a chord or the same lane is struck next.
  - *Grid.* A sustain ends on a 16th line.
  - *Repeats.* Identical bars hold the same notes at the same length when at least half
    of them do. A copy heard far shorter (a palm-muted verse of an open riff) stays taps.
- **Kaggle offsets** are what decide written length, from the second model only where the
  first wrote nothing.
- **Bend folding (revision 33) is tuned on synthesized strings** (clean and overdriven). Check
  on real separated stems that bends hold and fast legato keeps its notes.
- **Not measured yet:** checked on synthesized guitar with known notes and noisy
  transcriptions, not on real separated stems or real Harmonica output.

## Drum classes (`game/drumClasses.ts`)
adt-str writes its own class numbers, not General MIDI (50 = tambourine, 46 = crash).
They are converted once, when `analysis.json` is read, and marked `drumMap: "gm"`.
Ride charts like a hat; hand percussion has no lane (unless there is no kit at all, below);
crashes are only guessed from audio when there is no transcription.

**Two readings before charting** (`charter/drumKit.ts`, revision 25). They rename hits and
never add or remove one.

| Heard | Read as | Only when |
|---|---|---|
| Crash that one model heard (`49`, `agree: 1`) | Ride | A second model ran, 2+ ride strokes within 4 beats either side, and it is not on a bar line |
| Hand drums (congas, bongos, timbales) | Tom pad | No kit: under 8 kit hits (or under a tenth of the percussion) and 16+ percussion strokes |
| Shakers, tambourine, cowbell, claves, blocks, triangle | Hi-hat pad | As above |

The first exists because the script takes cymbals from ADTOF, whose single cymbal class
covers ride and crash, so a ride stroke ADT-STR missed arrives as a crash.

## Drum charting (`charter/drums.ts`)
**With a transcription** it decides which piece was hit on which 16th line. Each event
goes to one line only. The stem must be audibly playing there, and the audio still
decides the exact time.

- **Bar lines** come from the beat model's downbeats (`charter/drumBars.ts`), so "on the
  beat" is right even where the grid is the audio tracker's and sits a 16th off. Without
  usable downbeats the song's shared bar phase is used.
- **Ghost notes** (kick, snare or tom under 45% of the loud hits of that piece *nearby*, two
  bars before or after) are left out. A quiet verse is judged by its own level.
- **Hi-hat** plays only where no kick, snare, tom or crash does, at the subdivision the
  drummer plays (revision 31): 8ths up to 200 BPM (quarters above), and 16ths in a bar with
  3 or more strokes between the 8ths, up to about 142 BPM.
- **Ride** (revision 31): in a bar where the ride keeps time it uses the cymbal-side pad
  (lane 4 of 4, the tom pad), so a move from hi-hat to ride is visible. Only in a song with
  8 or more hi-hat strokes; a ride-only song stays on the hi-hat pad.
- **Build-ups** (revision 31): 6 or more snare or tom strokes an 8th apart or closer that
  get 1.4 times louder are all charted; their soft start is not read as ghost notes.
- **Fills stay as played:** groove unification adds nothing (hi-hat included) to a beat
  where the model heard a tom, and no snare onto a crash.
- **Shuffles:** the grid itself swings (see *Feel*). Where only the hi-hats swing and the
  grid stays straight, the swung hat still takes the straight 8th's place. Strokes well off the 16th grid are timed from their onset.
- A bar the model missed (no events, or it explains under 40% of the attacks) is read from
  the audio as before. If that is true of the whole song, the transcription only adds pieces.
- Repeated grooves are still unified, but a transcribed fill or variation is never erased.

**Without a transcription** the three-band audio detector is used.

**Hand-charter drum habits** (`charter/drumHands.ts`, revision 18)

| Habit | Rule |
|---|---|
| One pad per thumb | A two-pad hit is kick or snare (left) plus crash, tom or hi-hat (right). Kick + snare together is one snare; tom + crash is one crash |
| Toms step across lanes | When the song uses two or more tom heights (4+ hits for the lowest), the higher ones take the hi-hat's lane and the lowest stays on the tom lane. The same on 4 and 5 lanes |
| Fills are single notes | A tom chord with another strike under 170 ms away becomes the tom alone. A crash keeps its chord |
| Fill rolls stay even | A long run down the toms is eased to steady 8ths like a roll on one pad |
| A ridden crash keeps time | 4+ crashes a beat or less apart, with kick and snare under them: a chord on the bar line only. Elsewhere kick and snare win and the crash fills the gaps, placed like a hi-hat |

**Fast chord streams** (revision 25). A two-pad hit less than 0.25 s after the last one
(8ths above 120 BPM) takes both thumbs only on a beat, counted from the bar line. Off the beat
it keeps one pad: the crash, else the snare, else the tom. A lone off-beat stab, and 8ths at
120 BPM or slower, keep both. Guitar and piano already had this rule.

Not changed by these: the analysis-only fallback and the built-in demo songs.

**Two thumbs** (`drumThumbs`): kick and snare are the left thumb; hi-hat, tom and crash
the right; a two-pad hit takes both. The same split applies to 4 and 5 lanes (the middle
pad of five counts as right), so a chart still plays when shown at the other lane count.

**Speed limits** (`DRUM_LIMITS`, revision 31). As for guitar, the song sets how hard
Standard plays; the limits are only a physical ceiling. Strikes 65 ms apart (85 ms for the
same thumb: 16ths to about 175 BPM), 13 in any second, 11 per second over 4 s, 11 per
second for one thumb. No run-length cap, and calm sections are not thinned. Past the ceiling
the weakest strikes go: the bar line, beats, crashes and backbeat go last. A repeated groove
loses the same notes every time.

**Long rolls** (`easeRolls`): more than 4 strikes on one pad, each under 95 ms after the
last (16ths above about 157 BPM), become steady 8ths.

**Harder tiers** add a drum accent only where the transcription has a second piece, and
no added drum note may ask one thumb for two strikes under 85 ms apart (140 ms on charts
older than revision 31, `DRUM_FEEL_REVISION`, which also keep the ride on the hi-hat pad). On charts of
revision 18 or later (`HAND_DRUMS_REVISION`) the accent must be for the other thumb, and
high toms use the same lane as in Standard. Older saved charts keep their old
arrangements until "Update chart" is pressed. The harder tiers likewise use the revision 25
readings only on charts of revision 25 or later (`DRUM_KIT_REVISION`).

These are tuned on synthesized drums with known notes, not on real separated stems.

## Updating saved tracks
`CHARTER_VERSION` re-charts every saved track and clears its bests. Smaller engine
changes bump `CHART_REVISION` instead: the song card offers "Update chart" per song.

## Miss and recovery feel (Guitar Hero style)
- Missed note or dropped sustain: the part you are playing is cut completely.
  No filter, no added sound. Backing and the remaining stems carry on.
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
- Bass, piano, drums: measured on 14 Slakh2100 multitrack songs
  (sample-library renders with exact MIDI), with exact, degraded and no
  transcription. Not yet tuned against real separated stems or real Harmonica
  output, so judge them by ear on your own songs.
- Drum charts are unchanged by the bass / piano rules above.
- The bass rules were checked on synthesized bass lines with known notes (speed limits,
  lane consistency, legato, ghost notes), not yet on real separated stems.

## Stem separation issue (not fixed here)
In the supplied "I Love Rock N Roll" bundle `bass.mp3` is silent and `drums.mp3`
is nearly silent, so bass gets no highway and drums only a handful of notes.
No charter can fix that; check the separation step in `kaggle/stemline_kaggle.ipynb`.


## Two-thumb pass (`src/game/twoThumbs.ts`)

Runs on every finished chart, including saved library tracks as they load. It never adds,
moves or re-lanes a note; it drops the notes two thumbs cannot reach. Lanes are judged as
charted; the other lane count is re-laid out first (`laneLayout.ts`) and then passes
through here itself.

Every note is one press of its own lane. Notes struck together need a press each.

- A beat line keeps at most two notes. Of a bigger chord: sustains first, then the widest
  pair of lanes, then the higher one.
- While one thumb holds a sustain, a later line keeps one note, clear of the held lane (a
  sustain first, else the farthest from it). The sustain keeps its length.
- A sustain is shortened (release 70 ms earlier; under 0.2 s left it becomes a tap) only
  when a third thumb would be needed, or every note of the next line is on its lane.
- Notes that share a lane on screen are hit by one tap.

`twoThumbsPlay.test.ts` plays random 1-5 note mixes with two fingers through the real
rules engine at both lane counts.

## Lane layouts (`src/game/laneLayout.ts`)

A chart is made for 4 or 5 lanes. Playing it at the other count re-lays it out like a
hand-made reduction instead of merging lane numbers. Times, ids and note count never change.

- 5 to 4: each bar picks which neighbouring pair shares a lane, so that as few melodic
  moves as possible go flat. A bar that uses four frets or fewer keeps every move.
- 4 to 5: each bar spreads out so the middle lane is used, keeping the contour.
- Bass and guitar: a fast run that only exists because two lanes merged is broken up.
- Guitar chords (charts from revision 20) move shape for shape: see **Chord shapes** under
  **Guitar rules**. They stay one note per thumb at both lane counts.
- Other two-note lines, and older guitar charts, keep a fixed shape: `[0,2] [1,3] [2,4]` on
  5 lanes is `[0,1] [1,2] [2,3]` on 4.
- Drums keep a fixed lane per piece (crash joins the low tom on 4 lanes; high toms share the hi-hat's lane).
- Repeated bars always look identical.

A shared song's chart is now used at either lane count, so everyone plays the sharer's notes.

## Where the song starts and ends (`src/game/songBounds.ts`)

Lead-in noise (hiss, room tone, rain) and silent tails are measured on the mix of all stems, vocals included, with SongFormer's `silence` sections as a second witness.

- **Music counts** when it is loud, has drum-like hits, or is clearly pitched. Steady, shapeless noise does not. A quiet piano or pad intro is pitched, so it stays.
- Inside a SongFormer `silence` section the audio needs to be much stronger to count.
- Notes before the start or after the end are removed. If that would remove more than a quarter of the chart, that cut is ignored (the per-stem check below still applies). A sustain is cut short at the end of the music.
- SongFormer's `silence` is also read from `sectionsByModel`, because fusing it with SCALE can lose it.
- A run closes about 2.5 s after the last sound (never sooner than 2 s after the last note), but only when that saves at least 4 s.
- Saved tracks are measured once in the background. Their records are kept.
- Changing the rules? Bump `BOUNDS_VERSION` so saved tracks are measured again. A version bump only re-measures; it cannot bring back notes already removed.

### Intros and outros: per-stem proof (`src/game/edgeGate.ts`)

The check above judges the whole mix, so loud talking, applause or crowd noise count as the song. In the intro and outro (the `intro` / `outro` / `silence` sections, at least the first 8 s and last 12 s, never past 35% in or before 60%) a note stays only if **its own stem** is playing there:

- at least -28 dB of that stem's loud level;
- at least -20 dB of the whole mix (quieter is separation bleed);
- shaped like playing: drum attacks (or a wash as loud as the real drumming); attacks or pitched sound for the rest.

It only takes notes away, never in the body of the song, and Encore and Virtuoso obey it too. If it would take more than 60% of the chart it is ignored.

Limits: pitched sound that the separator puts loudly into an instrument stem looks the same as that instrument and stays. Stems without audio are not checked.
