---
title: Stemline Backend
emoji: "🎚️"
colorFrom: gray
colorTo: yellow
sdk: gradio
sdk_version: "5.23.0"
python_version: "3.11"
app_file: app.py
suggested_hardware: zero-a10g
---

# Stemline Backend (Hugging Face Spaces · ZeroGPU)

Perception pipeline API for **Stemline**: takes any uploaded song and returns:
- 5 separated audio stems (`drums`, `bass`, `guitar`, `piano`, `other`) via **BS-RoFormer-SW-Fixed** (`Acapellas/bs-roformer-sw-6stem-FP16-FP32-onnx`)
- Beat and downbeat grid (`beats`, `downbeats`, `bpm`) via **BEAT_THIS** (`aaatmy/beat-this-onnx`)
- `analysis.json` structured for the Stemline charting layer (`ADT_STR`, `Harmonica`, and `SCALE` plug into the empty slots in Phase 2)

## Setup on Hugging Face Spaces

1. Go to **huggingface.co/new-space**.
2. Set **SDK** to **Gradio**, **Space Hardware** to **ZeroGPU** (free tier gives 5 min/day), and visibility to **Private** (or Public).
3. Upload these three files to the Space root:
   - `README.md`
   - `requirements.txt`
   - `app.py`
4. Wait for the first build to complete. The first request will also download `bs_roformer_sw_6stem_fp16.onnx` (~336 MB) and `beat-this-final0.onnx` (~82 MB) from Hugging Face Hub and cache them.
5. Copy your Space URL (e.g. `https://<username>-stemline-backend.hf.space`) and create a **Read** access token under **Settings → Access Tokens** (`HF_TOKEN`) so the Stemline Express server proxy can call `/analyze_song` without exposing credentials in the browser.

## API Endpoint

- Gradio API name: `analyze_song` (`POST /gradio_api/call/analyze_song`)
- Input: 1 audio file (`.mp3`, `.wav`, `.flac`, `.m4a`, `.ogg`)
- Outputs: `(drums.wav, bass.wav, guitar.wav, piano.wav, other.wav, analysis.json)`

## Phase 2 Notes (Adding Remaining Models)

- **ADT_STR** (drums) and **Harmonica x-large** (pitched stems, after ONNX export) hook straight into `events["drums"]` and `events[stem]` inside `app.py`.
- **SCALE** (`mamba-ssm`, `causal-conv1d`) has **no CUDA GPU during ZeroGPU image builds**: either install pre-compiled `.whl` binaries matching your Space's Python/PyTorch/CUDA versions or set `MAMBA_SKIP_CUDA_BUILD=1`, and keep all CUDA imports strictly inside `@spaces.GPU`.
