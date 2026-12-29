# Audio-driven charting (charter v2)

Imported songs are now charted from the **stem audio**. The transcription in
`analysis.json` supplies pitch and drum class. `game/charting.ts` is still used
as the fallback when a stem has no audio or cannot be decoded.

## Files
| File | Role |
|---|---|
| `src/game/charter/index.ts` | Shared beat grid, silent-stem detection, engine dispatch |
| `src/game/charter/pitched.ts` | Guitar, bass, piano, other (one pipeline, one profile each) |
| `src/game/charter/drums.ts` | Drums: kick / snare / hat / tom / crash |
| `src/game/charter/dsp.ts`, `common.ts` | FFT, onset features, beat tracking, helpers |
| `src/game/charter/worker.ts` | Runs charting off the main thread |
| `src/audio/audioCharting.ts` | Decode stems, run the worker, fall back safely |

Saved library tracks are re-charted automatically on first load (their best
scores are cleared, since the notes change). The saved records do not contain the
transcription, so delete and re-import a song for the best chart.
Built-in demo songs keep their hand-written charts.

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

Tuning constants are at the top of `src/audio/stemSynth.ts`.

## What has been validated
- Guitar: note-for-note identical to the improved guitar charter on
  "I Love Rock N Roll" (382/382 strikes, same time and lanes, 5 lanes).
- Bass, piano, other, drums: tested on **synthesized** stems with known notes only.
  Tune them against real separated stems.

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
