# Project charter

## Problem
Music listening is passive, and rhythm games only play their own fixed libraries of hand-made charts — an arbitrary song you love has no way in.

## Goal
Any uploaded song becomes a playable Guitar-Hero-style mobile highway: auto-generated chart, zero upfront config, browser-first UI, backend compute. The song plays, the player taps along, the highway shows it.

## Philosophy
Vibe over score.

## Rules
- Accuracy is the primary invariant — every optimization ships with a regression check.
- Any audio, any genre — no style-specific tuning.
- Difficulty comes from the audio: scroll speed is the only lever, no player-facing difficulty menu.
