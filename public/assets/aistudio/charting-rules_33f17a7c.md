# Charting rules

Translates raw model outputs — beats, downbeats, sections, drum onsets, note events — into playable per-stem lane charts (raw data → lanes).

Notation: **[fixtures]** = mechanism locked, value waits for fixture calibration · **[pending]** = set when writing the implementation together.

---

## 1. Data contract — what each source provides

| Source | Provides | Never does |
|---|---|---|
| BEAT_THIS — beats | snap grid · on/offbeat classification · per-beat density windows | nothing group-level |
| BEAT_THIS — downbeats | group origin (zero) · per-group density windows · position rank · landing points | no timing work, no detection, no similarity judgments |
| SCALE | region gate (silence → no notes) · region shape · policy stability (same label = same behavior) | never places a note; context, never a clock |
| ADT_STR (drums) | onset, class, velocity, 10 ms — **no durations → all taps** | no holds, no pitch |
| Harmonica (pitched) | onset, offset, pitch — **no velocity** | no strength data |

## 2. Semantic layer — what notes mean

1. **Snap resolution = C**: 4 spots per beat — the beat's own start + 3 interior lines, tempo-relative: each beat subdivides its own measured span.
2. **Nearest spot wins** (either direction, by distance) — every note lands on some spot. Classification = reading which spot: beat start = on-beat, interior line = offbeat.
3. **Tolerance**: a note whose distance to its nearest spot exceeds the threshold (measured in milliseconds) is dropped as suspect. Value **[fixtures]**.
4. **Pitch → lane**: one shared global scale across all pitched stems — left = low, right = high. Each stem's notes fall wherever their pitches land, so the number of lanes a stem uses is decided by what the song plays, never hardcoded per stem. **Drums = class map** — same principle: low classes left, high classes right.
5. **Frame = 5 lanes** (provisional — the touch prototype has the final vote). Capacity: a stem never requires more simultaneous inputs than its lanes allow; chords are at most 5 wide.
6. **Holds**: below a minimum duration a note renders as a tap, above it a hold. Value **[fixtures]**. Hold length capped **[pending]**. Drums never hold.
7. **Velocity** (drums only): soft hits are sacrificed first when trimming.
8. **Duplicates**: same pitch + onset within X ms → drop one, keeping the first in list order. X **[fixtures]**. Same onset + *different* pitch = a chord — never deduped.
9. **Pickup region** (notes before the first downbeat): weakest priority tier — sacrificed first under trimming; fallback ordering within the region (velocity/time). First downbeat = the first landing.

## 3. Decision layer — what rules do

1. **Presence rule**: a highway exists iff its stem produces meaningful events; no stem is special-cased or hardcoded out.
2. **Spawn = busiest stem within the first section that has events**.
3. **Density** = counting events inside data-provided windows (beats / downbeats), then our caps: **per-beat cap** = physical limit · **per-group cap** = pacing budget. Values **[fixtures]**.
4. **Trim order**: beat cap first (hard/physical) → group cap second (soft/budget). Removals only — never additions.
5. **Trim priority**: position rank (strong survives) — group position first, then within-beat spot (beat start → middle line → outer lines) — then velocity (drums), then pickup weakest.
6. **Lane collisions** (two notes in one lane, simultaneous or too close): nudge order-preserving — lower pitch left, higher pitch right — into a free adjacent lane; no free lane → drop the weaker. Collision-only: normal flow = exact bands.
7. **Structure = reducer only**: `silence` → 0 · `intro`, `bridge`, `outro` → reduced caps · all other labels → neutral · `chorus` never raises. Multiplier values **[pending]**.
8. **Chords, simultaneous multi-tap, multiple holds = legal**.
9. **Playability over completeness**: when caps force selection, the chart serves the player, not the detector.

## 4. Highway set — charting's output structure

- **One highway per stem** (separated), **one uniform highway form** for all of them — no bespoke per-stem interfaces.
- **Output** = five complete note lists, one per stem — each note: spot-time, lane, tap/hold (+ length). Nothing else crosses.

