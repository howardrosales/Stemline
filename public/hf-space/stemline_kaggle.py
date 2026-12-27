# Stemline Backend — Kaggle Phase 2 (Dual T4 · Single OR Batch · 6 Stems w/ Vocals · Fast Compact Bundle)
# Setup: Settings -> Accelerator: GPU T4 x2 | Internet: ON | Upload 1 or many songs via Add Input / Upload

# Cell 1: Install dependencies & verify BOTH GPUs
import subprocess, sys

print(subprocess.check_output(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"]).decode().strip())

subprocess.check_call([
    sys.executable, "-m", "pip", "install", "-q",
    "onnxruntime-gpu[cuda,cudnn]>=1.20.0",
    "huggingface_hub>=0.34.0,<1.0",
    "tokenizers>=0.22.0,<0.24",
    "librosa>=0.11.0",
    "soundfile>=0.12.1",
    "harmonica-amt",
    "pretty_midi",
    "omegaconf",
    "safetensors",
    "transformers==4.57.6",
    "easydict",
    "x-clip",
    "muq",
    "x-transformers",
    "ema-pytorch",
    "msaf",
    "einops",
])

# Verify transformers on disk is internally consistent (fixes Kaggle 5.x -> 4.x mixed installs)
_tf_check = subprocess.run(
    [sys.executable, "-c", "from transformers import AutoModel; from transformers.pytorch_utils import isin_mps_friendly; import transformers; print('transformers ok:', transformers.__version__)"],
    capture_output=True, text=True,
)
if _tf_check.returncode != 0:
    print("[setup] transformers install looked inconsistent; repairing transformers==4.57.6...")
    subprocess.check_call([
        sys.executable, "-m", "pip", "install", "-q",
        "--upgrade", "--force-reinstall", "--no-deps",
        "transformers==4.57.6",
    ])
    _tf_check2 = subprocess.run(
        [sys.executable, "-c", "from transformers import AutoModel; from transformers.pytorch_utils import isin_mps_friendly; import transformers; print('transformers repaired:', transformers.__version__)"],
        capture_output=True, text=True,
    )
    print(_tf_check2.stdout.strip() or _tf_check2.stderr.strip())
else:
    print(_tf_check.stdout.strip())

import torch
print("torch:", torch.__version__, "| cuda GPUs:", torch.cuda.device_count())
import onnxruntime as ort
if hasattr(ort, "preload_dlls"):
    ort.preload_dlls()
print("onnxruntime:", ort.__version__, "| providers:", ort.get_available_providers())

########################################################################

# Cell 2: Configure song(s) & toggles (supports single song OR full batch upload!)
from pathlib import Path

SONG_PATH = ""             # Optional: process ONLY this exact path like "/kaggle/input/my-song/track.mp3"
SONG_PATHS = []            # Optional: explicit list of paths; leave empty to auto-discover ALL songs in /kaggle/input
BATCH_LIMIT = 0            # 0 = process ALL discovered songs; set e.g. 2 for a quick batch test
MAX_SECONDS = 0            # 0 = full song; set e.g. 30 for quick tests
RUN_HARMONICA = True       # Pitched transcription (bass, guitar, piano, other)
RUN_ADT_STR = True         # Drum transcription (Pierfrancesco/adt-str setting-tau-0.8)
RUN_SONGFORMER = True      # Macro song structure (ASLP-lab/SongFormer -> intro/verse/chorus/bridge/etc.)
HARMONICA_BATCH_SIZE = 32  # Uses ~1 GB on T4 (default 8)
AUDIO_FORMAT = "mp3"       # "mp3" (~33 MB/song, fast download), "flac" (~115 MB/song), or "wav" (~240 MB/song)
MP3_BITRATE = "192k"
SHOW_AUDIO_PREVIEW = False # Keep False for zero browser lag; True renders tiny 12 s mono previews of the 1st song
PREVIEW_SECONDS = 12

AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac", ".opus"}


def _is_valid_audio_file(p: Path) -> bool:
    if not p.is_file() or p.suffix.lower() not in AUDIO_EXTS:
        return False
    parts = p.parts
    if "__MACOSX" in parts or p.name.startswith("._"):
        return False
    return True


if SONG_PATH:
    target_songs = [str(Path(SONG_PATH))]
elif SONG_PATHS:
    target_songs = [str(Path(p)) for p in SONG_PATHS]
else:
    seen_resolved = set()
    found = []
    for p in sorted(Path("/kaggle/input").rglob("*")):
        if not _is_valid_audio_file(p):
            continue
        rp = str(p.resolve())
        if rp in seen_resolved:
            continue
        seen_resolved.add(rp)
        found.append(str(p))
    if not found:
        raise FileNotFoundError(
            "No audio file found in /kaggle/input. Upload 1 or more songs via Add Input / Upload on the right sidebar, "
            "or set SONG_PATH / SONG_PATHS above."
        )
    if BATCH_LIMIT and BATCH_LIMIT > 0:
        found = found[:BATCH_LIMIT]
    target_songs = found

print(f"Found {len(target_songs)} song(s) | max_seconds: {MAX_SECONDS or 'full'} | format: {AUDIO_FORMAT}")
for idx, sp in enumerate(target_songs, 1):
    print(f"  {idx}. {Path(sp).name}  ({sp})")

########################################################################

# Cell 3: Full Dual-T4 Stemline pipeline (Batch-optimized: loads every heavy model ONCE!)
import gc
import inspect
import json
import re
import shutil
import subprocess
import sys
import time
import traceback
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import librosa
import numpy as np
import onnxruntime as ort
import pretty_midi
import soundfile as sf
import torch
from huggingface_hub import hf_hub_download, list_repo_files, snapshot_download
from scipy.signal import find_peaks

if hasattr(ort, "preload_dlls"):
    ort.preload_dlls()

ROFORMER_REPO = "Acapellas/bs-roformer-sw-6stem-FP16-FP32-onnx"
ROFORMER_FILE = "bs_roformer_sw_6stem_fp16.onnx"
ROFORMER_STEM_ORDER = ["bass", "drums", "other", "vocals", "guitar", "piano"]
ALL_EXPORT_STEMS = ("drums", "bass", "guitar", "piano", "other", "vocals")
OUTPUT_STEMS = [(idx, name) for idx, name in enumerate(ROFORMER_STEM_ORDER)]
OUTPUT_STEM_INDICES = [idx for idx, _name in OUTPUT_STEMS]
PITCHED_STEMS = ("bass", "guitar", "piano", "other")

BEAT_THIS_REPO = "aaatmy/beat-this-onnx"
BEAT_THIS_CANDIDATES = ("beat-this-final0.onnx", "final0.onnx", "beat_this.onnx")

ADT_STR_REPO = "Pierfrancesco/adt-str"
ADT_STR_VARIANT = "setting-tau-0.8"
SONGFORMER_REPO = "ASLP-lab/SongFormer"
SONGFORMER_SR = 24000

TARGET_SR = 44100
N_FFT = 2048
HOP_LENGTH = 512
CHUNK_SAMPLES = 4 * TARGET_SR
OVERLAP_FRAC = 0.25

# Keep temporary files in /tmp so /kaggle/working only holds the single output zip!
OUT_DIR = Path("/tmp/stemline_out")
if OUT_DIR.exists():
    shutil.rmtree(OUT_DIR)
OUT_DIR.mkdir(parents=True, exist_ok=True)

_old_working_out = Path("/kaggle/working/stemline_out")
if _old_working_out.exists():
    shutil.rmtree(_old_working_out)

# Clean old output ZIPs so Kaggle Output panel stays unambiguous
SINGLE_ZIP = Path("/kaggle/working/stemline_bundle.zip")
BATCH_ZIP = Path("/kaggle/working/stemline_batch.zip")
for _old_z in (SINGLE_ZIP, BATCH_ZIP):
    if _old_z.exists():
        _old_z.unlink()

IS_BATCH_RUN = len(target_songs) > 1
BUNDLE_ZIP = BATCH_ZIP if IS_BATCH_RUN else SINGLE_ZIP

t_total = time.perf_counter()


def make_unique_slug(stem_title: str, used: set[str]) -> str:
    base = re.sub(r"[^a-zA-Z0-9]+", "_", stem_title).strip("_").lower()
    base = base[:48] or "track"
    slug = base
    n = 2
    while slug in used:
        slug = f"{base}_{n}"
        n += 1
    used.add(slug)
    return slug


def free_cuda_memory():
    gc.collect()
    if torch.cuda.is_available():
        for dev_id in range(torch.cuda.device_count()):
            with torch.cuda.device(dev_id):
                torch.cuda.empty_cache()
        if hasattr(torch.cuda, "ipc_collect"):
            torch.cuda.ipc_collect()


def purge_stale_globals():
    for name in ("sessions", "bt_sess", "windows", "stem_idx_tensor_cache", "chunk_results", "accum", "h_model", "transcriber", "songformer_model"):
        globals().pop(name, None)
    free_cuda_memory()


def make_gpu_session(model_path: str, device_id: int):
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.enable_mem_pattern = True
    avail = ort.get_available_providers()
    if "CUDAExecutionProvider" in avail:
        providers = [
            (
                "CUDAExecutionProvider",
                {
                    "device_id": device_id,
                    "cudnn_conv_algo_search": "HEURISTIC",
                    "cudnn_conv_use_max_workspace": "0",
                    "arena_extend_strategy": "kSameAsRequested",
                },
            ),
            "CPUExecutionProvider",
        ]
    else:
        providers = ["CPUExecutionProvider"]
    return ort.InferenceSession(model_path, sess_options=opts, providers=providers)


def midi_to_events(midi_path: Path, is_drums: bool = False) -> list[dict]:
    pm = pretty_midi.PrettyMIDI(str(midi_path))
    events = []
    for inst in pm.instruments:
        for n in inst.notes:
            if is_drums:
                events.append({
                    "onset": round(float(n.start), 4),
                    "class": int(n.pitch),
                    "velocity": int(n.velocity),
                })
            else:
                events.append({
                    "onset": round(float(n.start), 4),
                    "offset": round(float(n.end), 4),
                    "pitch": int(n.pitch),
                    "velocity": int(n.velocity),
                })
    events.sort(key=lambda e: (e["onset"], e.get("class", e.get("pitch", 0))))
    return events


def harmonica_notes_to_events(notes_obj, fallback_midi: Path | None = None) -> list[dict]:
    if all(hasattr(notes_obj, attr) for attr in ("onsets", "offsets", "pitches")):
        onsets = notes_obj.onsets
        offsets = notes_obj.offsets
        pitches = notes_obj.pitches
        velocities = getattr(notes_obj, "velocities", None)
        events = []
        for idx, (on, off, pitch) in enumerate(zip(onsets, offsets, pitches)):
            vel = int(velocities[idx]) if velocities is not None and idx < len(velocities) else 80
            events.append({
                "onset": round(float(on), 4),
                "offset": round(float(off), 4),
                "pitch": int(pitch),
                "velocity": vel,
            })
        events.sort(key=lambda e: (e["onset"], e["pitch"]))
        return events
    if fallback_midi is not None and fallback_midi.is_file():
        return midi_to_events(fallback_midi, is_drums=False)
    raise RuntimeError(f"Unsupported Harmonica Notes object: {type(notes_obj)} attrs={dir(notes_obj)}")


def resolve_adt_midi_path(drum_out, adt_out_dir: Path) -> Path | None:
    candidates = []
    if isinstance(drum_out, (list, tuple)):
        candidates.extend(Path(p) for p in drum_out if p)
    elif isinstance(drum_out, (str, Path)):
        p = Path(drum_out)
        if p.is_file():
            return p
        if p.is_dir():
            candidates.extend(sorted(p.rglob("*.mid"), key=lambda x: x.stat().st_mtime, reverse=True))
    for c in candidates:
        if c.is_file() and c.suffix.lower() in (".mid", ".midi"):
            return c
    if adt_out_dir.is_dir():
        found = sorted(adt_out_dir.rglob("*.mid"), key=lambda x: x.stat().st_mtime, reverse=True)
        if found:
            return found[0]
    return None


def encode_bundle_audio(stem_name: str, wav_path: Path, fmt: str, bitrate: str) -> Path:
    fmt = fmt.lower().strip()
    if fmt == "mp3" and shutil.which("ffmpeg"):
        out_path = wav_path.with_suffix(".mp3")
        try:
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error", "-threads", "2",
                    "-i", str(wav_path),
                    "-codec:a", "libmp3lame", "-b:a", bitrate,
                    str(out_path),
                ],
                check=True,
            )
            return out_path
        except subprocess.CalledProcessError as exc:
            print(f"[encode:{stem_name}] ffmpeg mp3 failed ({exc}); falling back to flac")
            fmt = "flac"
    elif fmt == "mp3":
        fmt = "flac"
    if fmt == "flac":
        out_path = wav_path.with_suffix(".flac")
        data, sr = sf.read(str(wav_path), dtype="float32")
        sf.write(str(out_path), data, sr, format="FLAC", subtype="PCM_16")
        return out_path
    return wav_path


SECTION_LABEL_ALIASES = {
    "intro": "intro",
    "opening": "intro",
    "rhythmlessintro": "intro",
    "intropt": "intro",
    "verse": "verse",
    "verse_slow": "verse",
    "verse1a": "verse",
    "slowverse": "verse",
    "miniverse": "verse",
    "versepart": "verse",
    "pre-chorus": "pre-chorus",
    "prechorus": "pre-chorus",
    "pre_chorus": "pre-chorus",
    "build": "pre-chorus",
    "chorus": "chorus",
    "refrain": "chorus",
    "altchorus": "chorus",
    "choruspart": "chorus",
    "quietchorus": "chorus",
    "chorushalf": "chorus",
    "bridge": "bridge",
    "break": "bridge",
    "breakdown": "bridge",
    "transition": "bridge",
    "inst": "inst",
    "instrumental": "inst",
    "solo": "inst",
    "guitarsolo": "inst",
    "gtrbreak": "inst",
    "interlude": "inst",
    "mainriff": "inst",
    "silence": "silence",
    "quiet": "silence",
    "outro": "outro",
    "ending": "outro",
    "outroa": "outro",
    "bigoutro": "outro",
    "vocaloutro": "outro",
}


def normalize_songformer_sections(raw_segments, duration_s: float) -> list[dict]:
    if not isinstance(raw_segments, list):
        return []
    cleaned: list[dict] = []
    for item in raw_segments:
        if not isinstance(item, dict):
            continue
        raw_lbl = str(item.get("label", "")).strip().lower()
        label = SECTION_LABEL_ALIASES.get(raw_lbl, "verse")
        try:
            start = max(0.0, min(duration_s, float(item.get("start", 0.0))))
            end = max(start, min(duration_s, float(item.get("end", start))))
        except (TypeError, ValueError):
            continue
        if end - start < 0.25:
            continue
        if cleaned and cleaned[-1]["label"] == label and abs(cleaned[-1]["end"] - start) <= 0.1:
            cleaned[-1]["end"] = round(end, 3)
        else:
            cleaned.append({
                "start": round(start, 3),
                "end": round(end, 3),
                "label": label,
            })
    return cleaned


def compute_stem_beat_energy(stem_arrays: dict[str, np.ndarray], beats: list[float], duration_s: float) -> dict[str, list[float]]:
    if not beats:
        return {}
    beat_arr = np.asarray(beats, dtype=np.float64)
    med_beat = 0.5
    if len(beat_arr) >= 2:
        diffs = np.diff(beat_arr)
        diffs = diffs[(diffs > 0.15) & (diffs < 2.0)]
        if len(diffs) > 0:
            med_beat = float(np.median(diffs))

    out: dict[str, list[float]] = {}
    for stem_name in ("drums", "bass", "guitar", "piano", "other"):
        arr = stem_arrays.get(stem_name)
        if arr is None or arr.size == 0:
            out[stem_name] = [0.0] * len(beat_arr)
            continue
        mono = arr.mean(axis=0) if arr.ndim == 2 else arr
        n_samp = len(mono)
        rms_vals = np.zeros(len(beat_arr), dtype=np.float64)
        for i, b in enumerate(beat_arr):
            t0 = max(0.0, float(b))
            t1 = float(beat_arr[i + 1]) if i + 1 < len(beat_arr) else min(duration_s, t0 + med_beat)
            s0 = min(n_samp, max(0, int(round(t0 * TARGET_SR))))
            s1 = min(n_samp, max(s0 + 1, int(round(t1 * TARGET_SR))))
            if s1 > s0:
                seg = mono[s0:s1]
                rms_vals[i] = float(np.sqrt(np.mean(seg * seg)))
        nonzero = rms_vals[rms_vals > 1e-5]
        ref = max(float(np.percentile(nonzero, 95)) if len(nonzero) > 0 else 0.0, 0.015)
        out[stem_name] = [round(min(1.0, max(0.0, float(v / ref))), 3) for v in rms_vals]
    return out


def track_beats_cpu(bt_sess, audio_path: str, max_seconds: float):
    t_b = time.perf_counter()
    bt_sr = 22050
    bt_hop = 441
    fps = bt_sr / bt_hop
    dur = float(max_seconds) if max_seconds and max_seconds > 0 else None
    mono, _ = librosa.load(audio_path, sr=bt_sr, mono=True, duration=dur)

    try:
        import torchaudio
        melspec_tf = torchaudio.transforms.MelSpectrogram(
            sample_rate=bt_sr, n_fft=1024, hop_length=bt_hop, f_min=30.0, f_max=11000.0,
            n_mels=128, mel_scale="slaney", normalized="frame_length", power=1.0,
        )
        with torch.no_grad():
            mel_t = melspec_tf(torch.from_numpy(mono).unsqueeze(0)).squeeze(0)
            log_mel = torch.log1p(mel_t.clamp_min(0.0) * 1000.0).T.numpy().astype(np.float32)
    except Exception:
        mel = librosa.feature.melspectrogram(
            y=mono, sr=bt_sr, n_fft=1024, hop_length=bt_hop, n_mels=128,
            fmin=30.0, fmax=11000.0, power=1.0, norm="slaney",
        )
        log_mel = np.log1p(1000.0 * np.maximum(mel, 0.0)).T.astype(np.float32)

    bt_in = bt_sess.get_inputs()[0].name
    bt_outs = [o.name for o in bt_sess.get_outputs()]
    win_frames = int(30.0 * fps)
    total_frames = log_mel.shape[0]
    beat_logits = np.full(total_frames, -10.0, dtype=np.float32)
    downbeat_logits = np.full(total_frames, -10.0, dtype=np.float32)

    for start in range(0, total_frames, win_frames):
        end = min(total_frames, start + win_frames)
        outputs = bt_sess.run(bt_outs, {bt_in: log_mel[start:end][np.newaxis, :, :]})
        if len(outputs) >= 2:
            b_out = np.atleast_1d(np.squeeze(outputs[0]))
            d_out = np.atleast_1d(np.squeeze(outputs[1]))
        else:
            stacked = np.squeeze(outputs[0])
            b_out = np.atleast_1d(stacked[..., 0])
            d_out = np.atleast_1d(stacked[..., 1]) if stacked.ndim > 0 and stacked.shape[-1] > 1 else np.full_like(b_out, -10.0)
        beat_logits[start:end] = b_out[: end - start]
        downbeat_logits[start:end] = d_out[: end - start]

    def pick_peaks(logits, threshold=0.0, min_gap_s=0.22):
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
        min_prob = 1.0 / (1.0 + np.exp(-threshold))
        peaks, _ = find_peaks(probs, height=min_prob, distance=max(1, int(round(min_gap_s * fps))))
        return [round(float(p / fps), 4) for p in peaks]

    beats = pick_peaks(beat_logits, threshold=0.0, min_gap_s=0.22)
    downbeats = pick_peaks(downbeat_logits, threshold=0.0, min_gap_s=0.50)
    bpm = 120.0
    if len(beats) >= 2:
        intervals = np.diff(beats)
        intervals = intervals[(intervals > 0.25) & (intervals < 1.5)]
        if len(intervals) > 0:
            bpm = round(float(60.0 / np.median(intervals)), 2)

    print(f"  [beat_this cpu] {time.perf_counter() - t_b:.2f}s | bpm={bpm} beats={len(beats)} downbeats={len(downbeats)}")
    return beats, downbeats, bpm


# Build song job descriptors preserving exact uploaded Kaggle filename as `title`
used_slugs: set[str] = set()
jobs: list[dict] = []
failed_jobs: list[dict] = []

for sp in target_songs:
    p = Path(sp)
    title = p.stem.strip() or p.name
    slug = make_unique_slug(title, used_slugs)
    song_dir = OUT_DIR / slug
    song_dir.mkdir(parents=True, exist_ok=True)
    jobs.append({
        "slug": slug,
        "title": title,
        "sourceFile": p.name,
        "sourcePath": str(p),
        "dir": song_dir,
        "duration": 0.0,
        "bpm": 120.0,
        "beats": [],
        "downbeats": [],
        "sections": [],
        "stemEnergy": {},
        "events": {"drums": [], "bass": [], "guitar": [], "piano": [], "other": []},
        "wavPaths": {},
        "midiPaths": {},
        "modelsRun": [],
        "audioFormat": AUDIO_FORMAT,
    })

# 1) Download ONNX models ONCE
t0 = time.perf_counter()
roformer_path = hf_hub_download(repo_id=ROFORMER_REPO, filename=ROFORMER_FILE)
bt_files = list_repo_files(BEAT_THIS_REPO)
bt_model_file = next(
    (f for f in BEAT_THIS_CANDIDATES if f in bt_files),
    next((f for f in bt_files if f.endswith(".onnx")), None),
)
if not bt_model_file:
    raise FileNotFoundError(f"No .onnx model found in {BEAT_THIS_REPO}")
bt_path = hf_hub_download(repo_id=BEAT_THIS_REPO, filename=bt_model_file)
print(f"[download] {time.perf_counter() - t0:.2f}s")

# 2) Phase 1: Dual-T4 BS-RoFormer + CPU BEAT_THIS (BOTH initialized ONCE across entire batch!)
purge_stale_globals()
cpu_window = torch.hann_window(N_FFT, periodic=True)
cpu_stem_keep = torch.tensor(OUTPUT_STEM_INDICES, dtype=torch.long)

step = int(CHUNK_SAMPLES * (1.0 - OVERLAP_FRAC))
fade_len = CHUNK_SAMPLES - step
blend = np.ones(CHUNK_SAMPLES, dtype=np.float32)
if fade_len > 0:
    ramp = np.linspace(0.0, 1.0, fade_len, dtype=np.float32)
    blend[:fade_len] = ramp
    blend[-fade_len:] = ramp[::-1]

num_gpus = min(2, torch.cuda.device_count()) if torch.cuda.is_available() else 0
device_ids = list(range(num_gpus)) if num_gpus > 0 else [0]
sessions = []
bt_sess = None
active_jobs: list[dict] = []

t1 = time.perf_counter()
try:
    sessions = [make_gpu_session(roformer_path, d) for d in device_ids]
    gpu_count = len(sessions)
    bt_opts = ort.SessionOptions()
    bt_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    bt_sess = ort.InferenceSession(bt_path, sess_options=bt_opts, providers=["CPUExecutionProvider"])
    print(f"[phase1 init] {time.perf_counter() - t1:.2f}s | gpus={gpu_count} | songs={len(jobs)}")

    for job_idx, job in enumerate(jobs, 1):
        t_song = time.perf_counter()
        print(f"\n[phase1 {job_idx}/{len(jobs)}] {job['sourceFile']} (title={job['title']!r})")
        try:
            dur = float(MAX_SECONDS) if MAX_SECONDS and MAX_SECONDS > 0 else None
            wav, _ = librosa.load(job["sourcePath"], sr=TARGET_SR, mono=False, duration=dur)
            if wav.ndim == 1:
                wav = np.stack([wav, wav], axis=0)
            elif wav.shape[0] > 2:
                wav = wav[:2]
            elif wav.shape[0] == 1:
                wav = np.repeat(wav, 2, axis=0)
            wav = wav.astype(np.float32, copy=False)
            duration_s = round(float(wav.shape[1] / TARGET_SR), 3)
            if duration_s <= 0.1:
                raise RuntimeError("Audio file is empty or shorter than 0.1s")
            print(f"  [audio] {duration_s:.2f}s stereo @ {TARGET_SR} Hz")

            total_samples = wav.shape[1]
            if total_samples <= CHUNK_SAMPLES:
                starts = [0]
            else:
                starts = list(range(0, max(1, total_samples - CHUNK_SAMPLES + 1), step))
                if starts[-1] + CHUNK_SAMPLES < total_samples:
                    starts.append(max(0, total_samples - CHUNK_SAMPLES))

            chunk_results: list[np.ndarray | None] = [None] * len(starts)

            def run_roformer_worker(worker_id: int, _wav=wav, _starts=starts, _total=total_samples, _res=chunk_results):
                sess = sessions[worker_id]
                in_names = [i.name for i in sess.get_inputs()]
                out_names = [o.name for o in sess.get_outputs()]
                for c_idx in range(worker_id, len(_starts), len(sessions)):
                    c_start = _starts[c_idx]
                    c_end = min(_total, c_start + CHUNK_SAMPLES)
                    chunk = _wav[:, c_start:c_end]
                    pad = CHUNK_SAMPLES - chunk.shape[1]
                    if pad > 0:
                        chunk = np.pad(chunk, ((0, 0), (0, pad)), mode="constant")
                    with torch.no_grad():
                        x = torch.from_numpy(chunk)
                        spec = torch.stft(
                            x, n_fft=N_FFT, hop_length=HOP_LENGTH, win_length=N_FFT,
                            window=cpu_window, center=True, pad_mode="reflect", return_complex=True,
                        )
                        out_real, out_imag = sess.run(
                            out_names[:2],
                            {in_names[0]: spec.real.unsqueeze(0).numpy(), in_names[1]: spec.imag.unsqueeze(0).numpy()},
                        )
                        r_t = torch.from_numpy(out_real[0]).index_select(0, cpu_stem_keep)
                        i_t = torch.from_numpy(out_imag[0]).index_select(0, cpu_stem_keep)
                        c_t = torch.complex(r_t, i_t)
                        n_s, n_c, n_f, n_t = c_t.shape
                        wavs_t = torch.istft(
                            c_t.reshape(n_s * n_c, n_f, n_t),
                            n_fft=N_FFT, hop_length=HOP_LENGTH, win_length=N_FFT,
                            window=cpu_window, center=True, length=CHUNK_SAMPLES,
                        ).reshape(n_s, n_c, CHUNK_SAMPLES)
                        _res[c_idx] = wavs_t.numpy()

            with ThreadPoolExecutor(max_workers=len(sessions) + 1) as ex:
                beat_future = ex.submit(track_beats_cpu, bt_sess, job["sourcePath"], MAX_SECONDS)
                rf_futures = [ex.submit(run_roformer_worker, wid) for wid in range(len(sessions))]
                for f in rf_futures:
                    f.result()
                beats, downbeats, bpm = beat_future.result()

            accum = np.zeros((len(OUTPUT_STEMS), 2, total_samples), dtype=np.float32)
            weight = np.zeros(total_samples, dtype=np.float32)
            for c_idx, c_start in enumerate(starts):
                c_end = min(total_samples, c_start + CHUNK_SAMPLES)
                valid_len = c_end - c_start
                win_w = blend
                if (c_idx == 0 or c_idx == len(starts) - 1) and fade_len > 0:
                    win_w = blend.copy()
                    if c_idx == 0:
                        win_w[:fade_len] = 1.0
                    if c_idx == len(starts) - 1:
                        win_w[-fade_len:] = 1.0
                w_slice = win_w[:valid_len]
                chunk_arr = chunk_results[c_idx]
                if chunk_arr is None:
                    raise RuntimeError(f"Missing RoFormer output for chunk {c_idx}/{len(starts)}")
                accum[:, :, c_start:c_end] += chunk_arr[:, :, :valid_len] * w_slice
                weight[c_start:c_end] += w_slice

            weight = np.maximum(weight, 1e-6)
            stem_arrays: dict[str, np.ndarray] = {}
            for out_idx, (_stem_idx, stem_name) in enumerate(OUTPUT_STEMS):
                audio = accum[out_idx] / weight[np.newaxis, :]
                peak = float(np.max(np.abs(audio)))
                if peak > 0.99:
                    audio = audio * (0.99 / peak)
                stem_arrays[stem_name] = audio
                out_wav = job["dir"] / f"{stem_name}.wav"
                sf.write(str(out_wav), audio.T, TARGET_SR, subtype="PCM_16")
                job["wavPaths"][stem_name] = out_wav

            job["duration"] = duration_s
            job["bpm"] = bpm
            job["beats"] = beats
            job["downbeats"] = downbeats
            job["stemEnergy"] = compute_stem_beat_energy(stem_arrays, beats, duration_s)
            job["modelsRun"] = ["bs-roformer-sw-6stem", "beat-this-final0"]
            active_jobs.append(job)

            print(f"  [phase1 ok] {time.perf_counter() - t_song:.2f}s (chunks={len(starts)}, gpus={gpu_count})")
            del wav, chunk_results, accum, weight, stem_arrays
            gc.collect()
        except Exception as exc:
            print(f"  [phase1 FAILED] {job['sourceFile']}: {exc}")
            traceback.print_exc()
            failed_jobs.append({"sourceFile": job["sourceFile"], "title": job["title"], "error": str(exc)})
            shutil.rmtree(job["dir"], ignore_errors=True)
finally:
    sessions.clear()
    bt_sess = None
    free_cuda_memory()

if not active_jobs:
    raise RuntimeError(f"All {len(jobs)} song(s) failed in Phase 1. First error: {failed_jobs[0]['error'] if failed_jobs else 'unknown'}")


# 3) Phase 2: Harmonica x-large (cuda:0) and ADT_STR (cuda:1) loaded ONCE across ALL songs IN PARALLEL!
def run_harmonica_all():
    if not RUN_HARMONICA:
        return
    t_h_all = time.perf_counter()
    from harmonica import Harmonica

    dev = "cuda:0" if torch.cuda.is_available() else "cpu"
    h_model = Harmonica(model="x-large", device=dev, batch_size=HARMONICA_BATCH_SIZE)
    print(f"[harmonica] loaded x-large ONCE on {dev} (batch_size={HARMONICA_BATCH_SIZE}) for {len(active_jobs)} song(s)")

    for j_idx, job in enumerate(active_jobs, 1):
        t_j = time.perf_counter()
        counts = {}
        try:
            for stem_name in PITCHED_STEMS:
                wav_p = job["wavPaths"][stem_name]
                data, sr = sf.read(str(wav_p), dtype="float32")
                mono_44k = data.mean(axis=1).astype(np.float32) if data.ndim == 2 else data.astype(np.float32)
                if sr != TARGET_SR:
                    mono_44k = librosa.resample(mono_44k, orig_sr=sr, target_sr=TARGET_SR).astype(np.float32)
                notes_obj = h_model.transcribe(mono_44k, TARGET_SR)
                out_mid = job["dir"] / f"{stem_name}.mid"
                if hasattr(notes_obj, "save_midi"):
                    notes_obj.save_midi(str(out_mid))
                    job["midiPaths"][stem_name] = out_mid
                ev = harmonica_notes_to_events(notes_obj, fallback_midi=out_mid)
                job["events"][stem_name] = ev
                counts[stem_name] = len(ev)
            job["modelsRun"].append("harmonica-x-large")
            print(f"  [harmonica {j_idx}/{len(active_jobs)}] {job['title']}: {counts} in {time.perf_counter() - t_j:.2f}s")
        except Exception as exc:
            print(f"  [harmonica FAILED] {job['title']}: {exc}")
            traceback.print_exc()
    print(f"[harmonica total] {time.perf_counter() - t_h_all:.2f}s")


def run_adt_str_all():
    if not RUN_ADT_STR:
        return
    t_d_all = time.perf_counter()
    try:
        repo_dir = snapshot_download(ADT_STR_REPO)
        if repo_dir not in sys.path:
            sys.path.insert(0, repo_dir)
        from adt_transcriber import ADTTranscriber

        dev = "cuda:1" if torch.cuda.device_count() >= 2 else ("cuda:0" if torch.cuda.is_available() else "cpu")
        print(f"[adt_str] loading {ADT_STR_REPO} ({ADT_STR_VARIANT}) ONCE on {dev} for {len(active_jobs)} song(s)...")
        transcriber = ADTTranscriber.from_pretrained(repo_dir, variant=ADT_STR_VARIANT)
        if hasattr(transcriber, "to"):
            transcriber.to(dev)
        has_output_dir = "output_dir" in inspect.signature(transcriber.transcribe).parameters

        for j_idx, job in enumerate(active_jobs, 1):
            t_j = time.perf_counter()
            adt_out_dir = job["dir"] / "adt_out"
            try:
                if adt_out_dir.exists():
                    shutil.rmtree(adt_out_dir)
                adt_out_dir.mkdir(parents=True, exist_ok=True)
                if has_output_dir:
                    drum_out = transcriber.transcribe(str(job["wavPaths"]["drums"]), output_dir=str(adt_out_dir))
                else:
                    drum_out = transcriber.transcribe(str(job["wavPaths"]["drums"]))

                src_mid = resolve_adt_midi_path(drum_out, adt_out_dir)
                if src_mid is None:
                    print(f"  [adt_str {j_idx}/{len(active_jobs)}] {job['title']}: no MIDI produced")
                    continue

                drum_mid = job["dir"] / "drums.mid"
                if src_mid.resolve() != drum_mid.resolve():
                    shutil.copy2(src_mid, drum_mid)

                job["events"]["drums"] = midi_to_events(drum_mid, is_drums=True)
                job["midiPaths"]["drums"] = drum_mid
                job["modelsRun"].append("adt-str-tau-0.8")
                print(f"  [adt_str {j_idx}/{len(active_jobs)}] {job['title']}: {len(job['events']['drums'])} hits in {time.perf_counter() - t_j:.2f}s")
            except Exception as exc:
                print(f"  [adt_str FAILED] {job['title']}: {exc}")
                traceback.print_exc()
            finally:
                shutil.rmtree(adt_out_dir, ignore_errors=True)
        print(f"[adt_str total] {time.perf_counter() - t_d_all:.2f}s")
    except Exception as exc:
        print(f"[adt_str init FAILED]: {exc}")
        traceback.print_exc()


t_p2 = time.perf_counter()
try:
    with ThreadPoolExecutor(max_workers=2) as ex:
        f_h = ex.submit(run_harmonica_all)
        f_d = ex.submit(run_adt_str_all)
        f_h.result()
        f_d.result()
finally:
    free_cuda_memory()
print(f"[phase2 parallel] {time.perf_counter() - t_p2:.2f}s")

# 4) Phase 3: SongFormer macro song structure for ALL songs in ONE clean isolated subprocess
#    (loads SongFormer ONCE, avoids stale sys.modules['transformers'], guarantees 100% VRAM release on exit!)
SONGFORMER_BATCH_WORKER_CODE = r"""
import json, os, sys, traceback
from pathlib import Path
import numpy as np
import scipy
scipy.inf = getattr(scipy, "inf", np.inf)
import torch
from huggingface_hub import snapshot_download
from transformers import AutoModel

manifest_json, out_json, repo_id = sys.argv[1], sys.argv[2], sys.argv[3]
items = json.loads(Path(manifest_json).read_text(encoding="utf-8"))

local_dir = snapshot_download(
    repo_id=repo_id,
    ignore_patterns=["SongFormer.pt", "SongFormer.safetensors"],
)
if local_dir not in sys.path:
    sys.path.insert(0, local_dir)
os.environ["SONGFORMER_LOCAL_DIR"] = local_dir

dev = "cuda:0" if torch.cuda.is_available() else "cpu"
print(f"[songformer-worker] loading {repo_id} ONCE on {dev} for {len(items)} song(s)...", flush=True)
model = AutoModel.from_pretrained(
    local_dir,
    trust_remote_code=True,
    low_cpu_mem_usage=False,
)
model.to(dev)
model.eval()

results = {}
for idx, item in enumerate(items, 1):
    slug = item["slug"]
    npy_path = item["audio_npy"]
    try:
        mono_24k = np.ascontiguousarray(np.load(npy_path), dtype=np.float32)
        with torch.inference_mode():
            raw_sections = model(mono_24k)
        results[slug] = {"ok": True, "sections": raw_sections}
        print(f"  [songformer-worker {idx}/{len(items)}] {slug}: {len(raw_sections) if isinstance(raw_sections, list) else 0} raw segs", flush=True)
    except Exception as exc:
        print(f"  [songformer-worker {idx}/{len(items)}] {slug} FAILED: {exc}", flush=True)
        traceback.print_exc()
        results[slug] = {"ok": False, "error": str(exc), "sections": []}

Path(out_json).write_text(json.dumps(results), encoding="utf-8")
"""


def run_songformer_batch():
    if not RUN_SONGFORMER:
        return
    t_sf = time.perf_counter()
    manifest_json = OUT_DIR / "_sf_batch_manifest.json"
    out_json = OUT_DIR / "_sf_batch_results.json"
    worker_py = OUT_DIR / "_sf_worker.py"
    temp_npys: list[Path] = []
    try:
        dur = float(MAX_SECONDS) if MAX_SECONDS and MAX_SECONDS > 0 else None
        manifest_items = []
        for job in active_jobs:
            mono_24k, _ = librosa.load(job["sourcePath"], sr=SONGFORMER_SR, mono=True, duration=dur)
            mono_24k = mono_24k.astype(np.float32, copy=False)
            if len(mono_24k) < SONGFORMER_SR * 5:
                print(f"  [songformer] {job['title']}: shorter than 5s; skipping")
                continue
            # Avoid SongFormer modeling_songformer.py <=1024-sample tail bug on 420s/30s chunk edges
            for boundary in (420 * SONGFORMER_SR, 30 * SONGFORMER_SR):
                rem = len(mono_24k) % boundary
                if 0 < rem <= 2400 and len(mono_24k) - rem >= SONGFORMER_SR * 5:
                    mono_24k = mono_24k[:-rem]
            mono_24k = np.ascontiguousarray(mono_24k, dtype=np.float32)
            npy_p = OUT_DIR / f"_sf_{job['slug']}.npy"
            np.save(str(npy_p), mono_24k)
            temp_npys.append(npy_p)
            manifest_items.append({"slug": job["slug"], "audio_npy": str(npy_p)})

        if not manifest_items:
            return

        manifest_json.write_text(json.dumps(manifest_items), encoding="utf-8")
        worker_py.write_text(SONGFORMER_BATCH_WORKER_CODE, encoding="utf-8")
        if out_json.exists():
            out_json.unlink()

        proc = subprocess.run(
            [sys.executable, str(worker_py), str(manifest_json), str(out_json), SONGFORMER_REPO],
            capture_output=True,
            text=True,
        )
        if proc.stdout.strip():
            print(proc.stdout.strip())
        if proc.returncode != 0:
            err_tail = (proc.stderr or "").strip()
            print(f"[songformer] FAILED (exit={proc.returncode}, non-fatal, sections=[]):\n{err_tail}")
            return
        if not out_json.is_file():
            print("[songformer] worker produced no output JSON (non-fatal, sections=[])")
            return

        results = json.loads(out_json.read_text(encoding="utf-8"))
        for job in active_jobs:
            res = results.get(job["slug"])
            if not res or not res.get("ok"):
                continue
            parsed = normalize_songformer_sections(res.get("sections"), job["duration"])
            job["sections"] = parsed
            job["modelsRun"].append("songformer")
            print(f"  [songformer] {job['title']}: {len(parsed)} sections -> {[s['label'] for s in parsed]}")
        print(f"[songformer total] {time.perf_counter() - t_sf:.2f}s")
    except Exception as exc:
        print(f"[songformer] FAILED (non-fatal, sections=[]): {exc}")
        traceback.print_exc()
    finally:
        for tmp_p in [manifest_json, out_json, worker_py, *temp_npys]:
            try:
                if tmp_p.exists():
                    tmp_p.unlink()
            except OSError:
                pass
        free_cuda_memory()


run_songformer_batch()

# 5) Phase 4: Encode stems -> compact audio, write analysis.json, delete raw WAVs, pack ONE ZIP_STORED archive
t_enc_all = time.perf_counter()
manifest_songs = []
final_jobs = []
BUNDLE_ZIP.parent.mkdir(parents=True, exist_ok=True)

with zipfile.ZipFile(BUNDLE_ZIP, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
    for job_idx, job in enumerate(active_jobs, 1):
        try:
            t_enc = time.perf_counter()
            bundle_audio_paths: dict[str, Path] = {}
            with ThreadPoolExecutor(max_workers=4) as ex:
                futs = {
                    stem_name: ex.submit(encode_bundle_audio, stem_name, job["wavPaths"][stem_name], AUDIO_FORMAT, MP3_BITRATE)
                    for stem_name in ALL_EXPORT_STEMS
                }
                for stem_name, fut in futs.items():
                    bundle_audio_paths[stem_name] = fut.result()
            actual_fmt = bundle_audio_paths["drums"].suffix.lstrip(".")
            job["audioFormat"] = actual_fmt

            analysis = {
                "version": 2,
                "title": job["title"],
                "duration": job["duration"],
                "bpm": job["bpm"],
                "beats": job["beats"],
                "downbeats": job["downbeats"],
                "sections": job["sections"],
                "stemEnergy": job["stemEnergy"],
                "events": job["events"],
                "stemsReady": True,
                "vocalsIncluded": True,
                "audioFormat": actual_fmt,
                "modelsRun": job["modelsRun"],
            }
            json_path = job["dir"] / "analysis.json"
            json_path.write_text(json.dumps(analysis, indent=2), encoding="utf-8")

            prefix = f"{job['slug']}/" if IS_BATCH_RUN else ""
            for stem_name in ALL_EXPORT_STEMS:
                p = bundle_audio_paths[stem_name]
                zf.write(p, arcname=f"{prefix}{stem_name}{p.suffix}")
            for stem_name, mid_p in job["midiPaths"].items():
                if mid_p.is_file():
                    zf.write(mid_p, arcname=f"{prefix}{stem_name}.mid")
            zf.write(json_path, arcname=f"{prefix}analysis.json")

            manifest_songs.append({
                "slug": job["slug"],
                "title": job["title"],
                "sourceFile": job["sourceFile"],
                "duration": job["duration"],
                "bpm": job["bpm"],
                "audioFormat": actual_fmt,
                "modelsRun": job["modelsRun"],
            })
            job["analysis"] = analysis
            final_jobs.append(job)
            print(f"  [pack {job_idx}/{len(active_jobs)}] {job['title']} ({actual_fmt}) in {time.perf_counter() - t_enc:.2f}s")

            # Free raw WAVs & encoded audio from /tmp right after adding to the zip to keep disk usage tiny
            if not (SHOW_AUDIO_PREVIEW and job_idx == 1):
                shutil.rmtree(job["dir"], ignore_errors=True)
        except Exception as exc:
            print(f"  [pack FAILED] {job['title']}: {exc}")
            traceback.print_exc()
            failed_jobs.append({"sourceFile": job["sourceFile"], "title": job["title"], "error": str(exc)})

    if IS_BATCH_RUN:
        manifest_payload = {
            "version": 2,
            "isBatch": True,
            "songs": manifest_songs,
            "failed": failed_jobs,
        }
        zf.writestr("manifest.json", json.dumps(manifest_payload, indent=2))

print(f"\n[encode+zip] {time.perf_counter() - t_enc_all:.2f}s | {BUNDLE_ZIP.stat().st_size / 1e6:.1f} MB -> {BUNDLE_ZIP}")
print(f"[TOTAL] {time.perf_counter() - t_total:.2f}s for {len(final_jobs)} succeeded / {len(failed_jobs)} failed")

########################################################################

# Cell 4: Lightweight summary + instant Jupyter download link
import os
from IPython.display import FileLink, display

print(f"Output archive: {BUNDLE_ZIP.name} ({BUNDLE_ZIP.stat().st_size / 1e6:.1f} MB) | Mode: {'BATCH' if IS_BATCH_RUN else 'SINGLE'}")
for idx, job in enumerate(final_jobs, 1):
    a = job["analysis"]
    ev_counts = {k: len(v) for k, v in a["events"].items()}
    print(f"  {idx}. {job['title']} | {a['duration']}s | {a['bpm']} BPM | beats={len(a['beats'])} sec={len(a['sections'])} | events={ev_counts}")

if failed_jobs:
    print(f"\nSkipped / failed ({len(failed_jobs)}):")
    for f in failed_jobs:
        print(f"  - {f['sourceFile']}: {f['error']}")

try:
    rel_zip = os.path.relpath(BUNDLE_ZIP, Path.cwd())
    if not rel_zip.startswith(".."):
        display(FileLink(rel_zip))
except Exception:
    pass

if SHOW_AUDIO_PREVIEW and final_jobs:
    from IPython.display import Audio
    first = final_jobs[0]
    for name in ALL_EXPORT_STEMS:
        wp = first["wavPaths"].get(name)
        if wp and wp.is_file():
            clip, _ = librosa.load(str(wp), sr=16000, mono=True, duration=PREVIEW_SECONDS)
            print(f"--- {first['title']} / {name.upper()} (first {PREVIEW_SECONDS}s mono preview) ---")
            display(Audio(clip, rate=16000))
