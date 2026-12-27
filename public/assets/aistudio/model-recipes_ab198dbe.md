# Model Recipes — Data Generation Pipeline

Perception layer: user song → raw data (instrument events, time grid, structure). Outputs feed the charting layer (out of scope here).

## Pipeline

```
USER SONG (full mix)
  ├─► [1] BS-RoFormer ─► 6 stems
  │       ├─ drums ─────────────► [2] ADT_STR ────────┐
  │       ├─ bass / guitar / ─► [3] Harmonica (×4) ───┤ → instrument events
  │       │   piano / other                           │   (onset, class/pitch,
  │       └─ vocals ─► excluded (gameplay later)      │    velocity, offset)
  │                                                   │
  ├─► [4] BEAT_THIS (full mix) ──────────────────────┤ → time grid
  │                                                   │   (beats, downbeats)
  └─► [5] SCALE (full mix) ───────────────────────────┘ → structure
                                                        (section labels)
              ↓
     charting layer (separate doc)
```

---

## 1. BS-RoFormer-SW-Fixed — Stem Separator

| | |
|---|---|
| **Variant** | 6-stem · ONNX fp16, 336 MB |
| **Input** | full mix · 44.1 kHz stereo · 4 s chunks (176,400 samples) · 25% overlap-add |
| **Output** | 6 stems, fixed order: `bass, drums, other, vocals, guitar, piano` · 44.1 kHz stereo |
| **Graph notes** | STFT/iSTFT run outside the graph: n_fft 2048, hop 512, Hann, center=true |
| **Web status** | proven in-browser · ORT-Web WASM multithread · requires COOP/COEP headers |
| **Export** | HF `Acapellas/bs-roformer-sw-6stem-FP16-FP32-onnx` · demo `github.com/elicwhite/bs-roformer-web` |
| **Feeds** | drums → [2] · bass/guitar/piano/other → [3] · vocals → out of charting |

## 2. ADT_STR — Drum Transcription

| | |
|---|---|
| **Variant** | checkpoint `setting-tau-0.8` (best of tau-0.4/0.6/0.8 on ENST + MDB) · original F32 weights |
| **Input** | drums stem · 24 kHz mono · non-overlapping 2.56 s windows (61,440 samples) |
| **Output** | `(onset_s, class, velocity)` · 26 drum classes · 10 ms time resolution |
| **Token format** | time 4–299 · class 300–399 · velocity 400–527 · greedy decode, stuck-hit stop after 8 repeats |
| **Web status** | proven in-browser (CPU/WASM) |
| **Source** | `github.com/pier-maker92/ADT_STR` · arXiv 2601.09520 |

## 3. Harmonica AMT — Pitched Transcription

| | |
|---|---|
| **Variant** | **x-large** (14.7M params) · per-checkpoint onset/frame thresholds (dev-set sweep) |
| **Input** | one pitched stem each: bass, guitar, piano, other · 16 kHz · CQT 3 bins/semitone · 32 ms frames |
| **Output** | note events `(onset, offset, pitch)` — **offsets = hold notes** |
| **Web status** | ⚠️ no ONNX export exists — **export to build** (conv + LSTM heads, ONNX-friendly) |
| **Source** | `github.com/z-huang/harmonica` · arXiv 2609.04640 |

## 4. BEAT_THIS — Beat / Downbeat Tracking

| | |
|---|---|
| **Variant** | **main (`final0`, ~20M)** |
| **Input** | full mix · mono 22.05 kHz · log-mel 128 bins (FFT 1024, hop 441) · 30 s windows · 50 fps |
| **Output** | beat times + downbeat times @ 50 fps → quantization grid, bar lines |
| **Web status** | ONNX exists, verified vs PyTorch: `final0` fp32 82 MB (HF `aaatmy/beat-this-onnx`, ships frontend.json + browser inference code) |
| **Source** | `github.com/CPJKU/beat_this` · arXiv 2407.21658 · MIT |

## 5. SCALE — Music Structure Segmentation

| | |
|---|---|
| **Variant** | official release `best.ckpt` (1.70 GiB) · **audio-only** (`--use-lyrics no`) · decode: probability threshold 0.35 · min peak spacing 2 s |
| **Input** | full mix · feature extraction internal (MuQ 25 Hz → 8.333 Hz grid) |
| **Output** | segments `(start, end, label)`: `intro / verse / pre-chorus / chorus / bridge / inst / silence / outro` · times in seconds |
| **Deployment** | backend (GPU) · Python 3.11 · PyTorch 2.4 · Longformer-base-4096 + MuQ-large-msd-iter · CUDA builds: mamba-ssm, causal-conv1d |
| **Source** | `github.com/Multimodal-Music-Research-Lab/SCALE` · arXiv 2610.26253 · CC BY 4.0 |

---

## Build queue

- [ ] Harmonica x-large → ONNX export (only missing export)
