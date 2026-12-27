"""
Stemline Backend — Hugging Face Spaces (Gradio + ZeroGPU)

Quota-optimized Phase 1 pipeline:
  - CPU (0 ZeroGPU seconds): model downloads, audio decode, SHA-256 cache,
    mel spectrogram, BEAT_THIS beat/downbeat tracking, peak-picking, WAV export.
  - ZeroGPU (only BS-RoFormer-SW-Fixed ONNX fp16): tight chunk-based dynamic
    duration reservation, HEURISTIC cuDNN search (fast cold start), vocals stem
    skipped during iSTFT/overlap-add (-16.7% work & RAM), per-stage timing logs.

Phase 2 plug-in hooks ready inside `analysis.json`:
  - ADT_STR -> events["drums"]
  - Harmonica x-large -> events["bass" | "guitar" | "piano" | "other"]
  - SCALE -> sections (use pre-compiled wheels or MAMBA_SKIP_CUDA_BUILD=1; lazy imports inside @spaces.GPU)
"""

from __future__ import annotations

import hashlib
import json
import tempfile
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

import gradio as gr
import numpy as np
import soundfile as sf

try:
    import spaces  # Available on Hugging Face ZeroGPU Spaces
except Exception:
    spaces = None  # type: ignore[assignment]


ROFORMER_REPO = "Acapellas/bs-roformer-sw-6stem-FP16-FP32-onnx"
ROFORMER_FILE = "bs_roformer_sw_6stem_fp16.onnx"
# Fixed output order from BS-RoFormer-SW-6stem
ROFORMER_STEM_ORDER = ["bass", "drums", "other", "vocals", "guitar", "piano"]
# Export only the 5 playable stems (skip vocals during iSTFT & overlap-add)
OUTPUT_STEMS: list[tuple[int, str]] = [
    (idx, name) for idx, name in enumerate(ROFORMER_STEM_ORDER) if name != "vocals"
]

BEAT_THIS_REPO = "aaatmy/beat-this-onnx"
BEAT_THIS_CANDIDATES = ("beat-this-final0.onnx", "final0.onnx", "beat_this.onnx")

TARGET_SR = 44100
N_FFT = 2048
HOP_LENGTH = 512
CHUNK_SAMPLES = 4 * TARGET_SR  # 4 s chunks (176,400 samples)
OVERLAP_FRAC = 0.25  # 25% overlap-add
CACHE_MAX_ENTRIES = 3

_sessions: dict[str, Any] = {}
_model_paths: dict[str, Any] = {}
_result_cache: OrderedDict[tuple[str, int], tuple[str, str, str, str, str, str]] = OrderedDict()
_dlls_preloaded = False


def _ensure_cuda_dlls() -> None:
    """Loads pip-installed CUDA 12 / cuDNN 9 libs inside the GPU worker (fork-safe)."""
    global _dlls_preloaded
    if _dlls_preloaded:
        return
    _dlls_preloaded = True
    try:
        import onnxruntime as ort

        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls()
    except Exception as exc:
        print(f"[stemline] ort.preload_dlls() skipped: {exc}", flush=True)


def _download_assets() -> tuple[str, str, dict[str, Any]]:
    """Downloads model weights and frontend config on CPU (0 GPU quota)."""
    if "roformer_path" in _model_paths and "beat_this_path" in _model_paths:
        return (
            _model_paths["roformer_path"],
            _model_paths["beat_this_path"],
            _model_paths["beat_this_frontend"],
        )

    from huggingface_hub import hf_hub_download, list_repo_files

    t0 = time.perf_counter()
    roformer_path = hf_hub_download(repo_id=ROFORMER_REPO, filename=ROFORMER_FILE)

    files = list_repo_files(BEAT_THIS_REPO)
    model_file = next(
        (f for f in BEAT_THIS_CANDIDATES if f in files),
        next((f for f in files if f.endswith(".onnx")), None),
    )
    if not model_file:
        raise FileNotFoundError(f"No .onnx model found in {BEAT_THIS_REPO}")

    beat_this_path = hf_hub_download(repo_id=BEAT_THIS_REPO, filename=model_file)
    frontend_cfg: dict[str, Any] = {}
    if "frontend.json" in files:
        frontend_path = hf_hub_download(repo_id=BEAT_THIS_REPO, filename="frontend.json")
        with open(frontend_path, "r", encoding="utf-8") as fh:
            frontend_cfg = json.load(fh)

    _model_paths["roformer_path"] = roformer_path
    _model_paths["beat_this_path"] = beat_this_path
    _model_paths["beat_this_frontend"] = frontend_cfg
    print(f"[stemline] cpu asset download: {time.perf_counter() - t0:.2f}s", flush=True)
    return roformer_path, beat_this_path, frontend_cfg


def _get_roformer_session(model_path: str):
    """Creates/caches CUDA ONNX session tuned for fast ZeroGPU cold starts."""
    if "roformer" in _sessions:
        return _sessions["roformer"]

    _ensure_cuda_dlls()
    import onnxruntime as ort

    sess_opts = ort.SessionOptions()
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess_opts.enable_mem_pattern = True

    available = ort.get_available_providers()
    providers: list[Any]
    if "CUDAExecutionProvider" in available:
        providers = [
            (
                "CUDAExecutionProvider",
                {
                    # HEURISTIC avoids slow exhaustive cuDNN benchmarking on every ZeroGPU wake-up.
                    "cudnn_conv_algo_search": "HEURISTIC",
                    "arena_extend_strategy": "kSameAsRequested",
                },
            ),
            "CPUExecutionProvider",
        ]
    else:
        providers = ["CPUExecutionProvider"]

    session = ort.InferenceSession(model_path, sess_options=sess_opts, providers=providers)
    print(f"[stemline] roformer active providers: {session.get_providers()}", flush=True)
    _sessions["roformer"] = session
    return session


def _get_beat_this_cpu_session(model_path: str):
    """Runs lightweight 82 MB BEAT_THIS model strictly on CPU (0 GPU quota)."""
    if "beat_this_cpu" in _sessions:
        return _sessions["beat_this_cpu"]

    import onnxruntime as ort

    sess_opts = ort.SessionOptions()
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    session = ort.InferenceSession(
        model_path, sess_options=sess_opts, providers=["CPUExecutionProvider"]
    )
    print(f"[stemline] beat_this active providers: {session.get_providers()}", flush=True)
    _sessions["beat_this_cpu"] = session
    return session


def _file_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _load_stereo_44k(audio_path: str, max_seconds: float = 0.0) -> np.ndarray:
    """Loads audio as float32 stereo [2, N] at 44.1 kHz, optionally trimmed for fast tests."""
    import librosa

    dur = float(max_seconds) if max_seconds and max_seconds > 0 else None
    wav, _sr = librosa.load(audio_path, sr=TARGET_SR, mono=False, duration=dur)
    if wav.ndim == 1:
        wav = np.stack([wav, wav], axis=0)
    elif wav.shape[0] > 2:
        wav = wav[:2]
    elif wav.shape[0] == 1:
        wav = np.repeat(wav, 2, axis=0)
    return wav.astype(np.float32, copy=False)


def _compute_chunk_starts(total_samples: int) -> tuple[list[int], int]:
    step = int(CHUNK_SAMPLES * (1.0 - OVERLAP_FRAC))
    if total_samples <= CHUNK_SAMPLES:
        return [0], step
    starts = list(range(0, max(1, total_samples - CHUNK_SAMPLES + 1), step))
    if starts[-1] + CHUNK_SAMPLES < total_samples:
        starts.append(max(0, total_samples - CHUNK_SAMPLES))
    return starts, step


def _stft_stereo(chunk: np.ndarray, window: np.ndarray, librosa_mod: Any) -> tuple[np.ndarray, np.ndarray]:
    """Computes centered periodic Hann STFT per channel -> real/imag [1, 2, 1025, T]."""
    specs = (
        librosa_mod.stft(chunk[0], n_fft=N_FFT, hop_length=HOP_LENGTH, win_length=N_FFT, window=window, center=True),
        librosa_mod.stft(chunk[1], n_fft=N_FFT, hop_length=HOP_LENGTH, win_length=N_FFT, window=window, center=True),
    )
    stacked = np.stack(specs, axis=0)[np.newaxis, ...]  # [1, 2, 1025, T]
    return np.real(stacked).astype(np.float32), np.imag(stacked).astype(np.float32)


def _istft_stem(real: np.ndarray, imag: np.ndarray, length: int, window: np.ndarray, librosa_mod: Any) -> np.ndarray:
    """Inverse STFT for a single stereo stem [2, 1025, T] -> [2, length]."""
    ch0 = librosa_mod.istft(
        real[0] + 1j * imag[0], hop_length=HOP_LENGTH, win_length=N_FFT, window=window, center=True, length=length
    )
    ch1 = librosa_mod.istft(
        real[1] + 1j * imag[1], hop_length=HOP_LENGTH, win_length=N_FFT, window=window, center=True, length=length
    )
    return np.stack((ch0, ch1), axis=0).astype(np.float32)


def _estimate_gpu_duration(roformer_path: str, wav_stereo: np.ndarray) -> int:
    """Tight reservation based on actual chunk count so short clips don't burn 90 s quota."""
    starts, _ = _compute_chunk_starts(wav_stereo.shape[1])
    return max(25, min(90, int(18 + 1.1 * len(starts))))


def _run_roformer_gpu(roformer_path: str, wav_stereo: np.ndarray) -> dict[str, np.ndarray]:
    """Runs ONLY BS-RoFormer-SW-Fixed inside ZeroGPU (skips vocals iSTFT/blend)."""
    import librosa

    t0 = time.perf_counter()
    session = _get_roformer_session(roformer_path)
    t_init = time.perf_counter()

    input_names = [inp.name for inp in session.get_inputs()]
    output_names = [out.name for out in session.get_outputs()]

    total_samples = wav_stereo.shape[1]
    starts, step = _compute_chunk_starts(total_samples)
    hann = np.hanning(N_FFT + 1)[:-1].astype(np.float32)  # periodic Hann matching PyTorch
    fade_len = CHUNK_SAMPLES - step
    blend = np.ones(CHUNK_SAMPLES, dtype=np.float32)
    if fade_len > 0:
        ramp = np.linspace(0.0, 1.0, fade_len, dtype=np.float32)
        blend[:fade_len] = ramp
        blend[-fade_len:] = ramp[::-1]

    accum = np.zeros((len(OUTPUT_STEMS), 2, total_samples), dtype=np.float32)
    weight = np.zeros(total_samples, dtype=np.float32)

    for idx, start in enumerate(starts):
        end = min(total_samples, start + CHUNK_SAMPLES)
        chunk = wav_stereo[:, start:end]
        pad = CHUNK_SAMPLES - chunk.shape[1]
        if pad > 0:
            chunk = np.pad(chunk, ((0, 0), (0, pad)), mode="constant")

        spec_real, spec_imag = _stft_stereo(chunk, hann, librosa)
        out_real, out_imag = session.run(
            output_names[:2],
            {input_names[0]: spec_real, input_names[1]: spec_imag},
        )
        # Expected shape: [1, 6, 2, 1025, T]
        out_real = out_real[0]
        out_imag = out_imag[0]

        win_w = blend
        if (idx == 0 or idx == len(starts) - 1) and fade_len > 0:
            win_w = blend.copy()
            if idx == 0:
                win_w[:fade_len] = 1.0
            if idx == len(starts) - 1:
                win_w[-fade_len:] = 1.0

        valid_len = end - start
        w_slice = win_w[:valid_len]
        for out_idx, (stem_idx, _name) in enumerate(OUTPUT_STEMS):
            stem_chunk = _istft_stem(out_real[stem_idx], out_imag[stem_idx], CHUNK_SAMPLES, hann, librosa)
            accum[out_idx, :, start:end] += stem_chunk[:, :valid_len] * w_slice
        weight[start:end] += w_slice

    weight = np.maximum(weight, 1e-6)
    stems: dict[str, np.ndarray] = {}
    for out_idx, (_stem_idx, stem_name) in enumerate(OUTPUT_STEMS):
        stems[stem_name] = accum[out_idx] / weight[np.newaxis, :]

    t_end = time.perf_counter()
    reserved = _estimate_gpu_duration(roformer_path, wav_stereo)
    print(
        f"[stemline] roformer gpu: init={t_init - t0:.2f}s infer={t_end - t_init:.2f}s "
        f"total={t_end - t0:.2f}s chunks={len(starts)} reserved={reserved}s",
        flush=True,
    )
    return stems


if spaces is not None:
    _run_roformer_gpu = spaces.GPU(duration=_estimate_gpu_duration)(_run_roformer_gpu)


def _peak_pick_times(logits: np.ndarray, fps: float, threshold: float = 0.0, min_gap_s: float = 0.12) -> list[float]:
    """Local-maxima peak picking over sigmoid-activated frame logits."""
    from scipy.signal import find_peaks

    probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
    min_prob = 1.0 / (1.0 + np.exp(-threshold))
    distance = max(1, int(round(min_gap_s * fps)))
    peaks, _ = find_peaks(probs, height=min_prob, distance=distance)
    return [round(float(p / fps), 4) for p in peaks]


def _track_beats_cpu(
    audio_path: str,
    model_path: str,
    frontend_cfg: dict[str, Any],
    max_seconds: float = 0.0,
) -> tuple[list[float], list[float], float]:
    """Runs BEAT_THIS entirely on CPU (0 ZeroGPU quota)."""
    import librosa

    t0 = time.perf_counter()
    sr = int(frontend_cfg.get("sample_rate", 22050))
    n_fft = int(frontend_cfg.get("n_fft", 1024))
    hop = int(frontend_cfg.get("hop_length", 441))
    n_mels = int(frontend_cfg.get("n_mels", 128))
    fps = sr / hop  # 50.0 fps

    dur = float(max_seconds) if max_seconds and max_seconds > 0 else None
    mono, _ = librosa.load(audio_path, sr=sr, mono=True, duration=dur)
    try:
        import torch
        import torchaudio

        tf = torchaudio.transforms.MelSpectrogram(
            sample_rate=sr,
            n_fft=n_fft,
            hop_length=hop,
            f_min=30.0,
            f_max=11000.0,
            n_mels=n_mels,
            mel_scale="slaney",
            normalized="frame_length",
            power=1.0,
        )
        with torch.no_grad():
            mel_t = tf(torch.from_numpy(mono).unsqueeze(0)).squeeze(0)
            log_mel = torch.log1p(mel_t.clamp_min(0.0) * 1000.0).T.numpy().astype(np.float32)
    except Exception:
        mel = librosa.feature.melspectrogram(
            y=mono, sr=sr, n_fft=n_fft, hop_length=hop, n_mels=n_mels, fmin=30.0, fmax=11000.0, power=1.0, norm="slaney"
        )
        log_mel = np.log1p(1000.0 * np.maximum(mel, 0.0)).T.astype(np.float32)  # [T, 128]

    session = _get_beat_this_cpu_session(model_path)
    win_frames = int(30.0 * fps)  # 1500 frames
    total_frames = log_mel.shape[0]
    beat_logits = np.full(total_frames, -10.0, dtype=np.float32)
    downbeat_logits = np.full(total_frames, -10.0, dtype=np.float32)

    input_name = session.get_inputs()[0].name
    output_names = [o.name for o in session.get_outputs()]

    for start in range(0, total_frames, win_frames):
        end = min(total_frames, start + win_frames)
        inp = log_mel[start:end][np.newaxis, :, :]  # [1, T, 128]
        outputs = session.run(output_names, {input_name: inp})
        if len(outputs) >= 2:
            b_out = np.squeeze(outputs[0])
            d_out = np.squeeze(outputs[1])
        else:
            stacked = np.squeeze(outputs[0])
            b_out = stacked[..., 0]
            d_out = stacked[..., 1] if stacked.shape[-1] > 1 else np.full_like(b_out, -10.0)
        beat_logits[start:end] = b_out[: end - start]
        downbeat_logits[start:end] = d_out[: end - start]

    beats = _peak_pick_times(beat_logits, fps=fps, threshold=0.0, min_gap_s=0.18)
    downbeats = _peak_pick_times(downbeat_logits, fps=fps, threshold=0.0, min_gap_s=0.45)

    bpm = 120.0
    if len(beats) >= 2:
        intervals = np.diff(beats)
        intervals = intervals[(intervals > 0.25) & (intervals < 1.5)]
        if len(intervals) > 0:
            bpm = round(float(60.0 / np.median(intervals)), 2)

    print(f"[stemline] beat_this cpu: {time.perf_counter() - t0:.2f}s (beats={len(beats)} bpm={bpm})", flush=True)
    return beats, downbeats, bpm


def _normalize_and_write_wav(path: Path, stereo: np.ndarray) -> str:
    peak = float(np.max(np.abs(stereo)))
    if peak > 0.99:
        stereo = stereo * (0.99 / peak)
    sf.write(str(path), stereo.T, TARGET_SR, subtype="PCM_16")
    return str(path)


def analyze_song(audio_path: str | None, max_seconds: float = 0.0):
    if not audio_path:
        raise gr.Error("Please upload an audio file first.")

    trim_s = int(max(0, round(float(max_seconds or 0))))
    cache_key = (_file_sha256(audio_path), trim_s)
    cached = _result_cache.get(cache_key)
    if cached and all(Path(p).exists() for p in cached):
        _result_cache.move_to_end(cache_key)
        print("[stemline] cache hit — 0s GPU used", flush=True)
        return cached

    t_prep = time.perf_counter()
    out_dir = Path(tempfile.mkdtemp(prefix="stemline_"))

    # 1) CPU preparation & BEAT_THIS (0 ZeroGPU quota)
    roformer_path, beat_this_path, frontend_cfg = _download_assets()
    wav_stereo = _load_stereo_44k(audio_path, max_seconds=trim_s)
    duration = round(float(wav_stereo.shape[1] / TARGET_SR), 3)
    starts, _ = _compute_chunk_starts(wav_stereo.shape[1])
    print(f"[stemline] cpu prep: {time.perf_counter() - t_prep:.2f}s (dur={duration}s chunks={len(starts)})", flush=True)

    beats, downbeats, bpm = _track_beats_cpu(audio_path, beat_this_path, frontend_cfg, max_seconds=trim_s)

    # 2) ZeroGPU strictly for BS-RoFormer-SW-Fixed
    stems = _run_roformer_gpu(roformer_path, wav_stereo)

    # 3) CPU normalize & WAV export (0 ZeroGPU quota)
    drums_path = _normalize_and_write_wav(out_dir / "drums.wav", stems["drums"])
    bass_path = _normalize_and_write_wav(out_dir / "bass.wav", stems["bass"])
    guitar_path = _normalize_and_write_wav(out_dir / "guitar.wav", stems["guitar"])
    piano_path = _normalize_and_write_wav(out_dir / "piano.wav", stems["piano"])
    other_path = _normalize_and_write_wav(out_dir / "other.wav", stems["other"])

    analysis = {
        "version": 1,
        "duration": duration,
        "bpm": bpm,
        "beats": beats,
        "downbeats": downbeats,
        "sections": [],  # Phase 2: SCALE structure labels
        "events": {
            "drums": [],   # Phase 2: ADT_STR (onset_s, class, velocity)
            "bass": [],    # Phase 2: Harmonica x-large (onset, offset, pitch)
            "guitar": [],  # Phase 2: Harmonica x-large
            "piano": [],   # Phase 2: Harmonica x-large
            "other": [],   # Phase 2: Harmonica x-large
        },
        "stemsReady": True,
        "modelsRun": ["bs-roformer-sw-6stem", "beat-this-final0"],
    }
    json_path = out_dir / "analysis.json"
    json_path.write_text(json.dumps(analysis, indent=2), encoding="utf-8")

    result = (drums_path, bass_path, guitar_path, piano_path, other_path, str(json_path))
    _result_cache[cache_key] = result
    while len(_result_cache) > CACHE_MAX_ENTRIES:
        _result_cache.popitem(last=False)
    return result


with gr.Blocks(title="Stemline Backend") as demo:
    gr.Markdown(
        "# Stemline Backend\n"
        "Separates an uploaded song into 5 playable stems (BS-RoFormer-SW-6stem on ZeroGPU) "
        "and tracks beats/downbeats (BEAT_THIS on CPU)."
    )
    audio_in = gr.Audio(label="Song (MP3 / WAV / FLAC / M4A)", type="filepath")
    max_sec_in = gr.Slider(
        minimum=0,
        maximum=90,
        step=5,
        value=0,
        label="Fast test length in seconds (0 = full song)",
    )
    run_btn = gr.Button("Analyze Song", variant="primary")

    with gr.Row():
        drums_out = gr.Audio(label="Drums", type="filepath")
        bass_out = gr.Audio(label="Bass", type="filepath")
        guitar_out = gr.Audio(label="Guitar", type="filepath")
    with gr.Row():
        piano_out = gr.Audio(label="Piano", type="filepath")
        other_out = gr.Audio(label="Other", type="filepath")
        json_out = gr.File(label="analysis.json")

    run_btn.click(
        fn=analyze_song,
        inputs=[audio_in, max_sec_in],
        outputs=[drums_out, bass_out, guitar_out, piano_out, other_out, json_out],
        api_name="analyze_song",
    )

if __name__ == "__main__":
    demo.queue().launch()
