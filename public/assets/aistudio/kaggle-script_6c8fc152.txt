# Stemline Backend v3.1 — Kaggle (Dual T4 · Single OR Batch · 6 Stems w/ Vocals · Compact Bundle)
# Setup: Settings -> Accelerator: GPU T4 x2 | Internet: ON | Upload 1 or many songs via Add Input / Upload
# Run unattended with "Save Version -> Save & Run All" so no idle time is billed.
#
# Models
#   Separation : BS-RoFormer SW 6-stem, ORIGINAL PyTorch checkpoint, native 13.35 s chunks
#   Beats      : Beat This! final0, official package (official mel + post-processing)
#   Drums      : ADT_STR setting-tau-0.8 (exported as General MIDI)
#   Piano      : Transkun V2 (piano specialist)
#   Bass/Gtr/Other : Harmonica x-large
#   Structure  : SongFormer

########################################################################
# Cell 1: Install dependencies & verify BOTH GPUs
import subprocess, sys, time

T_SESSION = time.perf_counter()

print(subprocess.check_output(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"]).decode().strip())

PACKAGES = [
    "huggingface_hub>=0.34.0,<1.0",
    "tokenizers>=0.22.0,<0.24",
    "librosa>=0.11.0",
    "soundfile>=0.13",
    "harmonica-amt==0.3.0",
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
    "ml_collections",
    "beartype",
    "rotary-embedding-torch",
    "soxr",
    "ncls",
    "moduleconf",
    "pydub",
    "pyyaml",
]
# Installed WITHOUT their dependency lists so they can never replace Kaggle's CUDA torch
# (their real runtime dependencies are listed above)
NO_DEPS_PACKAGES = [
    "bs-roformer-infer==0.1.5",
    "transkun==2.0.1",
    "https://github.com/CPJKU/beat_this/archive/b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c.zip",
]

# uv installs much faster than pip; plain pip stays as the fallback
try:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "uv"])
    uv = [sys.executable, "-m", "uv", "pip", "install", "-q", "--python", sys.executable]
    subprocess.check_call([*uv, *PACKAGES])
    subprocess.check_call([*uv, "--no-deps", *NO_DEPS_PACKAGES])
except subprocess.CalledProcessError as exc:
    print(f"[setup] uv failed ({exc}); falling back to pip")
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *PACKAGES])
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "--no-deps", *NO_DEPS_PACKAGES])

# Verify transformers on disk is internally consistent (fixes Kaggle 5.x -> 4.x mixed installs)
_TF_PROBE = "from transformers import AutoModel; from transformers.pytorch_utils import isin_mps_friendly; import transformers; print('transformers ok:', transformers.__version__)"
_tf_check = subprocess.run([sys.executable, "-c", _TF_PROBE], capture_output=True, text=True)
if _tf_check.returncode != 0:
    print("[setup] transformers install looked inconsistent; repairing transformers==4.57.6...")
    subprocess.check_call([
        sys.executable, "-m", "pip", "install", "-q",
        "--upgrade", "--force-reinstall", "--no-deps",
        "transformers==4.57.6",
    ])
    _tf_check = subprocess.run([sys.executable, "-c", _TF_PROBE], capture_output=True, text=True)
print(_tf_check.stdout.strip() or _tf_check.stderr.strip())

import torch
print("torch:", torch.__version__, "| cuda GPUs:", torch.cuda.device_count())
if not torch.cuda.is_available():
    raise RuntimeError("No GPU. Set Settings -> Accelerator -> GPU T4 x2 and run again.")
print(f"[setup total] {time.perf_counter() - T_SESSION:.1f}s")

########################################################################
# Cell 2: Configure song(s) & toggles (supports single song OR full batch upload!)
from pathlib import Path

SONG_PATH = ""             # Optional: process ONLY this exact path like "/kaggle/input/my-song/track.mp3"
SONG_PATHS = []            # Optional: explicit list of paths; leave empty to auto-discover ALL songs in /kaggle/input
BATCH_LIMIT = 0            # 0 = process ALL discovered songs; set e.g. 2 for a quick batch test
MAX_SECONDS = 0            # 0 = full song; set e.g. 30 for quick tests

SEPARATION_OVERLAP = 2     # 2 = the checkpoint's own setting; 4 = slightly smoother, ~2x separation time
OTHER_AS_RESIDUAL = True   # exported other = mix - the other 5 stems, so muting/unmuting in-game sums back to the song
RUN_HARMONICA = True       # Pitched transcription (bass, guitar, other; piano if PIANO_ENGINE="harmonica")
PIANO_ENGINE = "transkun"  # "transkun" (piano specialist) or "harmonica"
RUN_ADT_STR = True         # Drum transcription (Pierfrancesco/adt-str setting-tau-0.8)
RUN_SONGFORMER = True      # Macro song structure (ASLP-lab/SongFormer -> intro/verse/chorus/bridge/etc.)

HARMONICA_MODEL = "x-large"
HARMONICA_BATCH_SIZE = 32  # x-large at 32 needs roughly 7 GB on a T4; failed stems are retried at 8
ADT_BATCH_SIZE = 32        # adt-str default is 8; greedy decoding, so only speed should change

SKIP_SILENT_STEMS = True   # Don't transcribe stems that are only bleed/noise (e.g. no piano in the song)
SILENCE_DBFS = -55.0       # a stem whose loudest moments stay below this is "absent"...
SILENCE_REL_DB = -35.0     # ...or if they stay this far below the loudest moments of the full mix

AUDIO_FORMAT = "mp3"       # "mp3" (small, plays everywhere), "ogg" (sample-accurate, small), "flac", or "wav"
AUDIO_BITRATE = "192k"

SHOW_AUDIO_PREVIEW = False # Keep False for zero browser lag; True renders tiny 12 s mono previews of the 1st song
PREVIEW_SECONDS = 12

AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac", ".opus"}

def _is_valid_audio_file(p: Path) -> bool:
    if not p.is_file() or p.suffix.lower() not in AUDIO_EXTS:
        return False
    if "__MACOSX" in p.parts or p.name.startswith("._"):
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
# Cell 3: Full Dual-T4 Stemline pipeline (every heavy model loaded once; CPU work overlaps GPU work)
import gc
import hashlib
import inspect
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import zipfile
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import librosa
import numpy as np
import pretty_midi
import soundfile as sf
import torch
import yaml
from huggingface_hub import hf_hub_download, snapshot_download

ROFORMER_STEM_ORDER = ["bass", "drums", "other", "vocals", "guitar", "piano"]
ALL_EXPORT_STEMS = ("drums", "bass", "guitar", "piano", "other", "vocals")
PITCHED_STEMS = ("bass", "guitar", "piano", "other")

# The SW checkpoint's original uploader deleted the account, so try several mirrors and verify hashes.
# You can also attach BS-Rofo-SW-Fixed.ckpt as a Kaggle input to be independent of all of them.
SW_CKPT_NAME = "BS-Rofo-SW-Fixed.ckpt"
SW_CKPT_SHA256 = "24e7d35ee9c64415673d3fd33e06a67cac2c103c5df6267ba1576459c775916e"
SW_SOURCES = [
    ("enerjazzer/BS-ROFO-SW-Fixed", SW_CKPT_NAME, SW_CKPT_SHA256),
    ("lumabeat/bs-roformer-sw", "bs_roformer_sw.safetensors",
     "6c8303a829575d03f21562ea185be7b6b23e922052883dec1b9518ca00a920fc"),
]
SW_CHUNK = 588800          # 13.35 s @ 44.1 kHz, the checkpoint's native inference window
TARGET_SR = 44100

# Both repos run their own Python code, so pin the exact versions this script was tested with
ADT_STR_REPO = "Pierfrancesco/adt-str"
ADT_STR_REVISION = "07afc8ccf7a9ae3efd2532df7868e5abcf317cff"
ADT_STR_VARIANT = "setting-tau-0.8"
ADT_STR_IGNORE = ["model.safetensors", "setting-tau-0.4/*", "setting-tau-0.6/*"]  # unused weights
SONGFORMER_REPO = "ASLP-lab/SongFormer"
SONGFORMER_REVISION = "a75880ed1b7375ac71860ec6c4fc9c899cf99515"
SONGFORMER_IGNORE = ["SongFormer.pt", "SongFormer.safetensors"]
SONGFORMER_SR = 24000

# adt-str writes its own compact class numbers, not General MIDI (35..42 are the same in both).
# Same table as the game's src/game/drumClasses.ts.
ADT_TO_GM = {
    43: 44, 44: 46, 45: 47, 46: 49, 47: 50, 48: 51, 49: 52, 50: 54, 51: 55,
    52: 56, 53: 58, 54: 63, 55: 70, 56: 71, 57: 73, 58: 75, 59: 78, 60: 81,
}

# Kaggle gives only 4 vCPUs: stop torch from oversubscribing them
torch.set_num_threads(2)

# Keep temporary files in /tmp so /kaggle/working only holds the single output zip!
OUT_DIR = Path("/tmp/stemline_out")
if OUT_DIR.exists():
    shutil.rmtree(OUT_DIR)
OUT_DIR.mkdir(parents=True, exist_ok=True)

# Clean old output ZIPs so Kaggle Output panel stays unambiguous
SINGLE_ZIP = Path("/kaggle/working/stemline_bundle.zip")
BATCH_ZIP = Path("/kaggle/working/stemline_batch.zip")
for _old_z in (SINGLE_ZIP, BATCH_ZIP):
    if _old_z.exists():
        _old_z.unlink()

IS_BATCH_RUN = len(target_songs) > 1
BUNDLE_ZIP = BATCH_ZIP if IS_BATCH_RUN else SINGLE_ZIP

t_total = time.perf_counter()

def make_unique_slug(stem_title: str, used: set) -> str:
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

# ---------------------------------------------------------------- separation
def file_sha256(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(8 << 20), b""):
            h.update(block)
    return h.hexdigest()

def fetch_sw_checkpoint() -> str:
    input_root = Path("/kaggle/input")
    if input_root.is_dir():
        for p in input_root.rglob(SW_CKPT_NAME):
            if file_sha256(p) == SW_CKPT_SHA256:
                print(f"[separator] using attached checkpoint {p}")
                return str(p)
    errors = []
    for repo, filename, sha in SW_SOURCES:
        try:
            path = hf_hub_download(repo_id=repo, filename=filename)
            if file_sha256(path) != sha:
                raise RuntimeError("sha256 mismatch")
            return path
        except Exception as exc:
            errors.append(f"{repo}: {exc}")
            print(f"[separator] mirror {repo} failed: {exc}")
    raise RuntimeError("Could not obtain the BS-RoFormer SW checkpoint:\n" + "\n".join(errors))

class SWSeparator:
    """BS-RoFormer SW on one device. [2, SW_CHUNK] float32 in -> [6, 2, SW_CHUNK] float32 out."""

    def __init__(self, ckpt_path: str, device: str):
        import bs_roformer
        from ml_collections import ConfigDict

        cfg_path = Path(bs_roformer.__file__).parent / "configs" / "BS-Rofo-SW-Fixed.yaml"
        cfg = ConfigDict(yaml.safe_load(cfg_path.read_text()))
        model = bs_roformer.get_model_from_config("bs_roformer", cfg)
        if ckpt_path.endswith(".safetensors"):
            from safetensors.torch import load_file
            state = load_file(ckpt_path, device="cpu")
        else:
            state = torch.load(ckpt_path, map_location="cpu", weights_only=True, mmap=True)
        state = state.get("state_dict", state)
        model.load_state_dict(state)  # strict: fail loudly on any mismatch
        self.device = torch.device(device)
        self.model = model.to(self.device).eval()

    def __call__(self, chunk: np.ndarray) -> np.ndarray:
        x = torch.from_numpy(np.ascontiguousarray(chunk, dtype=np.float32)).unsqueeze(0).to(self.device)
        cuda = self.device.type == "cuda"
        with torch.inference_mode():
            # fp16 first (fits and is fast on a T4); fp32 only if fp16 ever produces NaN/Inf
            for use_fp16 in ((True, False) if cuda else (False,)):
                with torch.autocast("cuda", dtype=torch.float16, enabled=use_fp16):
                    out = self.model(x)[0]
                if torch.isfinite(out).all():
                    # the iSTFT returns a whole number of hops; keep the caller's length
                    out = torch.nn.functional.pad(out.float(), (0, x.shape[-1] - out.shape[-1]))
                    return out.cpu().numpy()
        raise RuntimeError("Separator produced non-finite audio")

def separate_song(wav: np.ndarray, separators: list, gpu_pool) -> np.ndarray:
    """Overlap-add like the reference MSST inference; chunks are shared between the GPUs."""
    step = SW_CHUNK // SEPARATION_OVERLAP
    fade = SW_CHUNK // 10
    border = SW_CHUNK - step
    original_len = wav.shape[1]
    padded = original_len > 2 * border and border > 0
    mix = np.pad(wav, ((0, 0), (border, border)), mode="reflect") if padded else wav
    total = mix.shape[1]

    starts = list(range(0, total, step))
    while len(starts) > 1 and starts[-2] + SW_CHUNK >= total:
        starts.pop()

    base_window = np.ones(SW_CHUNK, dtype=np.float32)
    base_window[:fade] = np.linspace(0.0, 1.0, fade, dtype=np.float32)
    base_window[-fade:] = np.linspace(1.0, 0.0, fade, dtype=np.float32)

    accum = np.zeros((len(ROFORMER_STEM_ORDER), 2, total), dtype=np.float32)
    weight = np.zeros(total, dtype=np.float32)
    lock = threading.Lock()

    def worker(worker_id: int):
        for idx in range(worker_id, len(starts), len(separators)):
            start = starts[idx]
            part = mix[:, start:start + SW_CHUNK]
            length = part.shape[1]
            if length < SW_CHUNK:
                mode = "reflect" if length > SW_CHUNK // 2 + 1 else "constant"
                part = np.pad(part, ((0, 0), (0, SW_CHUNK - length)), mode=mode)
            out = separators[worker_id](part)
            window = base_window.copy()
            if idx == 0:
                window[:fade] = 1.0
            if idx == len(starts) - 1:
                window[-fade:] = 1.0
            with lock:
                accum[:, :, start:start + length] += out[:, :, :length] * window[:length]
                weight[start:start + length] += window[:length]

    list(gpu_pool.map(worker, range(len(separators))))
    accum /= np.maximum(weight, 1e-6)
    if padded:
        accum = accum[:, :, border:border + original_len]
    return accum

def loud_level_db(audio: np.ndarray) -> float:
    """99th percentile of 100 ms RMS frames: 'how loud does this stem get when it actually plays'."""
    mono = audio.mean(axis=0) if audio.ndim == 2 else audio
    hop = TARGET_SR // 10
    n = max(1, len(mono) // hop)
    frames = mono[: n * hop] if len(mono) >= hop else np.pad(mono, (0, hop - len(mono)))
    rms = np.sqrt(np.mean(frames.reshape(n, hop) ** 2, axis=1))
    return float(20.0 * np.log10(np.percentile(rms, 99) + 1e-9))

# ---------------------------------------------------------------- events
def midi_to_events(midi_path: Path, is_drums: bool = False) -> list:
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

def write_gm_drum_midi(src_mid: Path, out_mid: Path):
    """Copy an adt-str MIDI file, renumbering its drum classes to General MIDI."""
    pm = pretty_midi.PrettyMIDI(str(src_mid))
    for inst in pm.instruments:
        inst.is_drum = True
        for n in inst.notes:
            n.pitch = ADT_TO_GM.get(n.pitch, n.pitch)
    pm.write(str(out_mid))

def dedupe_drum_hits(events: list, window_s: float = 0.03) -> list:
    """Merge the same drum reported twice within 30 ms (window seams); keep the louder velocity."""
    last = {}
    out = []
    for e in events:
        prev = last.get(e["class"])
        if prev is not None and e["onset"] - prev["onset"] < window_s:
            prev["velocity"] = max(prev["velocity"], e["velocity"])
            continue
        out.append(e)
        last[e["class"]] = e
    return out

def harmonica_notes_to_events(notes_obj, fallback_midi: Path) -> list:
    if all(hasattr(notes_obj, attr) for attr in ("onsets", "offsets", "pitches")):
        velocities = getattr(notes_obj, "velocities", None)
        events = []
        for idx, (on, off, pitch) in enumerate(zip(notes_obj.onsets, notes_obj.offsets, notes_obj.pitches)):
            vel = int(velocities[idx]) if velocities is not None and idx < len(velocities) else 80
            events.append({
                "onset": round(float(on), 4),
                "offset": round(float(off), 4),
                "pitch": int(pitch),
                "velocity": max(1, min(127, vel)),
            })
        events.sort(key=lambda e: (e["onset"], e["pitch"]))
        return events
    if fallback_midi.is_file():
        return midi_to_events(fallback_midi, is_drums=False)
    raise RuntimeError(f"Unsupported Harmonica Notes object: {type(notes_obj)}")

def resolve_adt_midi_path(drum_out, adt_out_dir: Path):
    if isinstance(drum_out, (str, Path)) and Path(drum_out).is_file():
        return Path(drum_out)
    if isinstance(drum_out, (list, tuple)):
        for c in drum_out:
            if c and Path(c).is_file():
                return Path(c)
    found = sorted(adt_out_dir.rglob("*.mid"), key=lambda x: x.stat().st_mtime, reverse=True)
    return found[0] if found else None

# ---------------------------------------------------------------- encode / structure / energy
def encode_bundle_audio(stem_name: str, wav_path: Path, fmt: str, bitrate: str) -> Path:
    fmt = fmt.lower().strip()
    codecs = {"mp3": "libmp3lame", "ogg": "libvorbis"}
    if fmt in codecs and shutil.which("ffmpeg"):
        out_path = wav_path.with_suffix(f".{fmt}")
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-threads", "1", "-i", str(wav_path),
                 "-codec:a", codecs[fmt], "-b:a", bitrate, str(out_path)],
                check=True,
            )
            return out_path
        except subprocess.CalledProcessError as exc:
            print(f"[encode:{stem_name}] ffmpeg {fmt} failed ({exc}); falling back to flac")
            fmt = "flac"
    elif fmt in codecs:
        fmt = "flac"
    if fmt == "flac":
        out_path = wav_path.with_suffix(".flac")
        data, sr = sf.read(str(wav_path), dtype="float32")
        sf.write(str(out_path), data, sr, format="FLAC", subtype="PCM_16")
        return out_path
    return wav_path

SECTION_LABEL_ALIASES = {
    "intro": "intro", "opening": "intro", "rhythmlessintro": "intro", "intropt": "intro",
    "verse": "verse", "verse_slow": "verse", "verse1a": "verse", "slowverse": "verse",
    "miniverse": "verse", "versepart": "verse",
    "pre-chorus": "pre-chorus", "prechorus": "pre-chorus", "pre_chorus": "pre-chorus", "build": "pre-chorus",
    "chorus": "chorus", "refrain": "chorus", "altchorus": "chorus", "choruspart": "chorus",
    "quietchorus": "chorus", "chorushalf": "chorus",
    "bridge": "bridge", "break": "bridge", "breakdown": "bridge", "transition": "bridge",
    "inst": "inst", "instrumental": "inst", "solo": "inst", "guitarsolo": "inst",
    "gtrbreak": "inst", "interlude": "inst", "mainriff": "inst",
    "silence": "silence", "quiet": "silence",
    "outro": "outro", "ending": "outro", "outroa": "outro", "bigoutro": "outro", "vocaloutro": "outro",
}

def normalize_songformer_sections(raw_segments, duration_s: float) -> list:
    if not isinstance(raw_segments, list):
        return []
    cleaned = []
    for item in raw_segments:
        if not isinstance(item, dict):
            continue
        raw_lbl = str(item.get("label", "")).strip().lower()
        if raw_lbl == "end":
            continue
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
            cleaned.append({"start": round(start, 3), "end": round(end, 3), "label": label})
    return cleaned

def compute_stem_beat_energy(wav_paths: dict, beats: list, duration_s: float) -> dict:
    if not beats:
        return {}
    beat_arr = np.asarray(beats, dtype=np.float64)
    med_beat = 0.5
    if len(beat_arr) >= 2:
        diffs = np.diff(beat_arr)
        diffs = diffs[(diffs > 0.15) & (diffs < 2.0)]
        if len(diffs) > 0:
            med_beat = float(np.median(diffs))
    out = {}
    for stem_name in ("drums", "bass", "guitar", "piano", "other"):
        data, _sr = sf.read(str(wav_paths[stem_name]), dtype="float32")
        mono = data.mean(axis=1) if data.ndim == 2 else data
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

def tempo_summary(beats: list, downbeats: list):
    bpm, stable, per_bar = 120.0, False, 4
    if len(beats) >= 2:
        intervals = np.diff(beats)
        intervals = intervals[(intervals > 0.2) & (intervals < 2.0)]
        if len(intervals) > 0:
            med = float(np.median(intervals))
            # Beat times sit on a 20 ms grid, so average the near-median intervals instead of using the median
            near = intervals[np.abs(intervals - med) <= 0.08 * med]
            bpm = round(60.0 / float(near.mean()), 2)
            stable = bool(np.std(intervals) / med < 0.05)
    if len(downbeats) >= 3:
        b = np.asarray(beats)
        counts = [int(np.sum((b >= a - 0.01) & (b < c - 0.01))) for a, c in zip(downbeats[:-1], downbeats[1:])]
        counts = [c for c in counts if 1 < c <= 12]
        if counts:
            per_bar = max(set(counts), key=counts.count)
    return bpm, stable, per_bar

def decode_song(audio_path: str) -> dict:
    """Decode each file ONCE and derive the 44.1k stereo and 24k mono views."""
    dur = float(MAX_SECONDS) if MAX_SECONDS and MAX_SECONDS > 0 else None
    native, sr = librosa.load(audio_path, sr=None, mono=False, duration=dur)

    def to_sr(y, target):
        return y if sr == target else librosa.resample(y, orig_sr=sr, target_sr=target)

    wav = to_sr(native, TARGET_SR)
    if wav.ndim == 1:
        wav = np.stack([wav, wav], axis=0)
    elif wav.shape[0] == 1:
        wav = np.repeat(wav, 2, axis=0)
    wav = wav[:2].astype(np.float32, copy=False)

    mono24 = None
    if RUN_SONGFORMER:
        mono24 = to_sr(librosa.to_mono(native), SONGFORMER_SR).astype(np.float32, copy=False)
    return {"wav": wav, "mono24": mono24}

# ---------------------------------------------------------------- jobs
used_slugs = set()
jobs = []
failed_jobs = []

for sp in target_songs:
    p = Path(sp)
    title = p.stem.strip() or p.name
    slug = make_unique_slug(title, used_slugs)
    song_dir = OUT_DIR / slug
    song_dir.mkdir(parents=True, exist_ok=True)
    jobs.append({
        "slug": slug, "title": title, "sourceFile": p.name, "sourcePath": str(p), "dir": song_dir,
        "duration": 0.0, "bpm": 120.0, "tempoStable": False, "beatsPerBar": 4,
        "beats": [], "downbeats": [], "sections": [], "stemEnergy": {},
        "events": {"drums": [], "bass": [], "guitar": [], "piano": [], "other": []},
        "wavPaths": {}, "transcribePaths": {}, "midiPaths": {}, "engines": {}, "presence": {},
        "modelsRun": [], "silent": set(), "encodeFutures": {}, "stemGain": 1.0,
    })

# 1) Downloads run in parallel; transcription models fetch in the background during separation
t0 = time.perf_counter()
prefetch_pool = ThreadPoolExecutor(max_workers=3)
sw_future = prefetch_pool.submit(fetch_sw_checkpoint)
adt_repo_future = (
    prefetch_pool.submit(snapshot_download, repo_id=ADT_STR_REPO, revision=ADT_STR_REVISION,
                         ignore_patterns=ADT_STR_IGNORE)
    if RUN_ADT_STR else None
)
sf_repo_future = (
    prefetch_pool.submit(snapshot_download, repo_id=SONGFORMER_REPO, revision=SONGFORMER_REVISION,
                         ignore_patterns=SONGFORMER_IGNORE)
    if RUN_SONGFORMER else None
)
sw_path = sw_future.result()
print(f"[download] separator ready in {time.perf_counter() - t0:.2f}s")

# 2) Phase 1: separation on both T4s. Decode, post-processing and encoding run beside the GPUs.
for _name in ("separators", "transcriber", "beat_tracker", "transkun_model"):
    globals().pop(_name, None)
free_cuda_memory()

num_gpus = min(2, torch.cuda.device_count()) if torch.cuda.is_available() else 0
device_names = [f"cuda:{i}" for i in range(num_gpus)] or ["cpu"]

decode_pool = ThreadPoolExecutor(max_workers=1)
post_pool = ThreadPoolExecutor(max_workers=1)
encode_pool = ThreadPoolExecutor(max_workers=2)
separators = []
active_jobs = []
sf_items = []

def record_failure(job: dict, exc: Exception):
    print(f"  [phase1 FAILED] {job['sourceFile']}: {exc}")
    traceback.print_exception(type(exc), exc, exc.__traceback__)
    failed_jobs.append({"sourceFile": job["sourceFile"], "title": job["title"], "error": str(exc)})
    shutil.rmtree(job["dir"], ignore_errors=True)

def save_songformer_input(job: dict, mono_24k: np.ndarray):
    if len(mono_24k) < SONGFORMER_SR * 5:
        print(f"  [songformer] {job['title']}: shorter than 5s; skipping")
        return
    # Avoid SongFormer modeling_songformer.py <=1024-sample tail bug on 420s/30s chunk edges
    for boundary in (420 * SONGFORMER_SR, 30 * SONGFORMER_SR):
        rem = len(mono_24k) % boundary
        if 0 < rem <= 2400 and len(mono_24k) - rem >= SONGFORMER_SR * 5:
            mono_24k = mono_24k[:-rem]
    npy_p = OUT_DIR / f"_sf_{job['slug']}.npy"
    np.save(str(npy_p), np.ascontiguousarray(mono_24k, dtype=np.float32))
    sf_items.append({"slug": job["slug"], "audio_npy": str(npy_p)})

def postprocess_song(job: dict, mix: np.ndarray, sources: np.ndarray, t_song: float):
    stems = {name: sources[i] for i, name in enumerate(ROFORMER_STEM_ORDER)}
    model_other = stems["other"]
    if OTHER_AS_RESIDUAL:
        stems["other"] = mix - (stems["drums"] + stems["bass"] + stems["guitar"] + stems["piano"] + stems["vocals"])

    # ONE shared gain keeps the stem balance intact (per-stem scaling would change the in-game mix)
    peak = max(float(np.max(np.abs(a))) for a in [*stems.values(), model_other])
    gain = min(1.0, 0.99 / max(peak, 1e-9))
    job["stemGain"] = round(gain, 5)

    mix_db = loud_level_db(mix)
    for name in ALL_EXPORT_STEMS:
        # Judge presence on what the model itself heard, not on the residual
        level = loud_level_db(model_other if name == "other" else stems[name])
        silent = bool(level < SILENCE_DBFS or level - mix_db < SILENCE_REL_DB)
        if silent and SKIP_SILENT_STEMS:
            job["silent"].add(name)
        job["presence"][name] = {"levelDb": round(level, 1), "relativeDb": round(level - mix_db, 1), "present": not silent}

        out_wav = job["dir"] / f"{name}.wav"
        sf.write(str(out_wav), (stems[name] * gain).T, TARGET_SR, subtype="PCM_16")
        job["wavPaths"][name] = out_wav
        job["transcribePaths"][name] = out_wav
        job["encodeFutures"][name] = encode_pool.submit(
            encode_bundle_audio, name, out_wav, AUDIO_FORMAT, AUDIO_BITRATE
        )

    if OTHER_AS_RESIDUAL:
        other_in = job["dir"] / "_other_model.wav"
        sf.write(str(other_in), (model_other * gain).T, TARGET_SR, subtype="PCM_16")
        job["transcribePaths"]["other"] = other_in

    mix_mono = job["dir"] / "_mix_mono.npy"
    np.save(str(mix_mono), mix.mean(axis=0).astype(np.float32))
    job["mixMono"] = mix_mono
    job["modelsRun"] = ["bs-roformer-sw-6stem"]
    print(f"  [phase1 ok] {job['title']} {time.perf_counter() - t_song:.2f}s | silent: {sorted(job['silent']) or 'none'}")

pending = deque()

def settle_oldest():
    job, future = pending.popleft()
    try:
        future.result()
        active_jobs.append(job)
    except Exception as exc:
        record_failure(job, exc)

t1 = time.perf_counter()
try:
    with ThreadPoolExecutor(max_workers=len(device_names)) as gpu_pool:
        # Loaded one after the other: simpler on host RAM and only takes seconds
        separators = [SWSeparator(sw_path, d) for d in device_names]
        print(f"[phase1 init] {time.perf_counter() - t1:.2f}s | devices={device_names} | songs={len(jobs)}")

        next_decode = decode_pool.submit(decode_song, jobs[0]["sourcePath"])
        for job_idx, job in enumerate(jobs, 1):
            t_song = time.perf_counter()
            current = next_decode
            next_decode = decode_pool.submit(decode_song, jobs[job_idx]["sourcePath"]) if job_idx < len(jobs) else None
            print(f"\n[phase1 {job_idx}/{len(jobs)}] {job['sourceFile']} (title={job['title']!r})")
            try:
                decoded = current.result()
                wav = decoded["wav"]
                job["duration"] = round(float(wav.shape[1] / TARGET_SR), 3)
                if job["duration"] <= 0.5:
                    raise RuntimeError("Audio file is empty or shorter than 0.5s")
                print(f"  [audio] {job['duration']:.2f}s stereo @ {TARGET_SR} Hz")
                sources = separate_song(wav, separators, gpu_pool)
                if RUN_SONGFORMER:
                    save_songformer_input(job, decoded["mono24"])
                pending.append((job, post_pool.submit(postprocess_song, job, wav, sources, t_song)))
                del decoded, wav, sources
            except Exception as exc:
                record_failure(job, exc)
            while len(pending) > 1:  # keep at most one finished song waiting in RAM
                settle_oldest()
        while pending:
            settle_oldest()
finally:
    separators.clear()
    free_cuda_memory()
print(f"[phase1 total] {time.perf_counter() - t1:.2f}s")

if not active_jobs:
    raise RuntimeError(f"All {len(jobs)} song(s) failed in Phase 1. First error: {failed_jobs[0]['error'] if failed_jobs else 'unknown'}")

active_slugs = {j["slug"] for j in active_jobs}
sf_items = [i for i in sf_items if i["slug"] in active_slugs]

# 3) Phase 2: GPU1 = SongFormer ALONE (it needs most of a T4). GPU0 = Beat This, ADT_STR, Transkun, Harmonica.
#    When the SongFormer process exits, GPU1 joins the Harmonica queue.
SONGFORMER_BATCH_WORKER_CODE = r"""
import gc, json, os, sys, traceback
from pathlib import Path
import numpy as np
import scipy
scipy.inf = getattr(scipy, "inf", np.inf)
import torch
from huggingface_hub import snapshot_download
from transformers import AutoModel

manifest_json, out_json, repo_id, revision = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
items = json.loads(Path(manifest_json).read_text(encoding="utf-8"))

local_dir = snapshot_download(
    repo_id=repo_id,
    revision=revision,
    ignore_patterns=["SongFormer.pt", "SongFormer.safetensors"],
)
if local_dir not in sys.path:
    sys.path.insert(0, local_dir)
os.environ["SONGFORMER_LOCAL_DIR"] = local_dir
use_cuda = torch.cuda.is_available()
dev = "cuda:0" if use_cuda else "cpu"
print(f"[songformer-worker] loading {repo_id} ONCE on {dev} (CUDA_VISIBLE_DEVICES={os.environ.get('CUDA_VISIBLE_DEVICES', 'all')}) for {len(items)} song(s)...", flush=True)
model = AutoModel.from_pretrained(
    local_dir,
    trust_remote_code=True,
    low_cpu_mem_usage=False,
)
model.to(dev)
model.eval()

def release():
    gc.collect()
    if use_cuda:
        torch.cuda.empty_cache()

results = {}
for idx, item in enumerate(items, 1):
    slug = item["slug"]
    npy_path = item["audio_npy"]
    error = None
    # Second attempt (mixed precision, less activation memory) only happens after an out-of-memory
    for half in ((False, True) if use_cuda else (False,)):
        try:
            mono_24k = np.ascontiguousarray(np.load(npy_path), dtype=np.float32)
            with torch.inference_mode(), torch.autocast("cuda", dtype=torch.float16, enabled=half):
                raw_sections = model(mono_24k)
            results[slug] = {"ok": True, "sections": raw_sections}
            print(f"  [songformer-worker {idx}/{len(items)}] {slug}: {len(raw_sections) if isinstance(raw_sections, list) else 0} raw segs{' (fp16)' if half else ''}", flush=True)
            error = None
            break
        except torch.cuda.OutOfMemoryError as exc:
            error = str(exc)
            print(f"  [songformer-worker {idx}/{len(items)}] {slug} out of memory{' (fp16)' if half else ''}", flush=True)
        except Exception as exc:
            error = str(exc)
            traceback.print_exc()
            break
        # Runs outside the except block, so the failed pass's tensors can actually be freed
        release()
    if error is not None:
        print(f"  [songformer-worker {idx}/{len(items)}] {slug} FAILED: {error}", flush=True)
        results[slug] = {"ok": False, "error": error, "sections": []}
    release()
    # Saved after every song so a later crash keeps the finished ones
    Path(out_json).write_text(json.dumps(results), encoding="utf-8")
"""

def start_songformer(items: list, gpu, tag: str):
    manifest_json = OUT_DIR / f"_sf_manifest_{tag}.json"
    out_json = OUT_DIR / f"_sf_results_{tag}.json"
    log_path = OUT_DIR / f"_sf_{tag}.log"
    worker_py = OUT_DIR / "_sf_worker.py"
    manifest_json.write_text(json.dumps(items), encoding="utf-8")
    worker_py.write_text(SONGFORMER_BATCH_WORKER_CODE, encoding="utf-8")
    env = dict(os.environ)
    env["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"  # less fragmentation between songs
    if gpu is not None:
        env["CUDA_VISIBLE_DEVICES"] = gpu
    with open(log_path, "w") as log:
        proc = subprocess.Popen(
            [sys.executable, str(worker_py), str(manifest_json), str(out_json), SONGFORMER_REPO, SONGFORMER_REVISION],
            stdout=log, stderr=subprocess.STDOUT, env=env,
        )
    return proc, out_json, log_path

def collect_songformer(handle) -> dict:
    proc, out_json, log_path = handle
    proc.wait()
    lines = log_path.read_text(errors="replace").splitlines()
    print("\n".join(l for l in lines if "[songformer-worker" in l))
    if proc.returncode != 0:
        print(f"[songformer] worker exit={proc.returncode}:\n" + "\n".join(lines[-30:]))
    try:
        return json.loads(out_json.read_text(encoding="utf-8")) if out_json.is_file() else {}
    except ValueError:
        return {}

t_p2 = time.perf_counter()
harmonica_tasks = queue.Queue()
harmonica_retry = []
adt_retry = []
Harmonica = None
ADTTranscriber = None
adt_repo_dir = None
use_transkun = PIANO_ENGINE == "transkun"

# Import in the main thread: concurrent first-time imports from two threads can fail
if RUN_HARMONICA:
    from harmonica import Harmonica
    for job in active_jobs:
        for stem_name in PITCHED_STEMS:
            if not (stem_name == "piano" and use_transkun):
                harmonica_tasks.put((job, stem_name))

if RUN_ADT_STR:
    try:
        adt_repo_dir = adt_repo_future.result()
        if adt_repo_dir not in sys.path:
            sys.path.insert(0, adt_repo_dir)
        from adt_transcriber import ADTTranscriber
    except Exception as exc:
        print(f"[adt_str init FAILED]: {exc}")
        traceback.print_exc()

def write_silent_stem(job: dict, stem_name: str):
    out_mid = job["dir"] / f"{stem_name}.mid"
    pretty_midi.PrettyMIDI().write(str(out_mid))
    job["midiPaths"][stem_name] = out_mid
    job["events"][stem_name] = []
    job["engines"][stem_name] = "skipped-silent"

def run_beat_this(dev: str):
    t_b = time.perf_counter()
    try:
        from beat_this.inference import Audio2Beats
        tracker = Audio2Beats(checkpoint_path="final0", device=dev, dbn=False)
    except Exception as exc:
        print(f"[beat_this init FAILED]: {exc}")
        traceback.print_exc()
        return
    for job in active_jobs:
        try:
            beats, downbeats = tracker(np.load(str(job["mixMono"])), TARGET_SR)
            job["beats"] = [round(float(t), 4) for t in beats]
            job["downbeats"] = [round(float(t), 4) for t in downbeats]
            job["bpm"], job["tempoStable"], job["beatsPerBar"] = tempo_summary(job["beats"], job["downbeats"])
            job["modelsRun"].append("beat-this-final0")
            print(f"  [beat_this] {job['title']}: bpm={job['bpm']} beats={len(beats)} downbeats={len(downbeats)} {job['beatsPerBar']}/bar")
        except Exception as exc:
            print(f"  [beat_this FAILED] {job['title']}: {exc}")
            traceback.print_exc()
    print(f"[beat_this total] {time.perf_counter() - t_b:.2f}s")

def run_transkun(dev: str):
    if not use_transkun:
        return
    t_k = time.perf_counter()
    todo = []
    for job in active_jobs:
        if "piano" in job["silent"]:
            write_silent_stem(job, "piano")
        else:
            todo.append(job)
    if not todo:
        return
    try:
        # Transkun decorates functions with torch.jit.script (only a speed-up); newer torch may not ship it
        if not hasattr(torch.jit, "script"):
            torch.jit.script = lambda fn, *args, **kwargs: fn
        import moduleconf
        import transkun
        from transkun.Data import writeMidi

        pretrained = Path(transkun.__file__).parent / "pretrained"
        conf_manager = moduleconf.parseFromFile(str(pretrained / "2.0.conf"))
        model = conf_manager["Model"].module.TransKun(conf=conf_manager["Model"].config).to(dev)
        checkpoint = torch.load(str(pretrained / "2.0.pt"), map_location=dev, weights_only=False)
        model.load_state_dict(checkpoint.get("best_state_dict", checkpoint.get("state_dict")), strict=False)
        model.eval()
    except Exception as exc:
        print(f"[transkun init FAILED]: {exc}")
        traceback.print_exc()
        if RUN_HARMONICA:
            print("  [transkun] Harmonica will transcribe the piano instead")
            for job in todo:
                harmonica_tasks.put((job, "piano"))
        return
    for job in todo:
        try:
            data, sr = sf.read(str(job["transcribePaths"]["piano"]), dtype="float32", always_2d=True)
            x = torch.from_numpy(np.ascontiguousarray(data)).to(dev)  # [samples, channels] @ 44.1 kHz
            with torch.inference_mode():
                notes = model.transcribe(x, discardSecondHalf=False)
            out_mid = job["dir"] / "piano.mid"
            writeMidi(notes).write(str(out_mid))
            job["midiPaths"]["piano"] = out_mid
            job["events"]["piano"] = midi_to_events(out_mid)
            job["engines"]["piano"] = "transkun-v2"
            print(f"  [transkun] {job['title']}: {len(job['events']['piano'])} notes")
        except Exception as exc:
            print(f"  [transkun FAILED] {job['title']}: {exc}")
            if RUN_HARMONICA:
                harmonica_tasks.put((job, "piano"))
    print(f"[transkun total] {time.perf_counter() - t_k:.2f}s")

def transcribe_pitched(h_model, job: dict, stem_name: str):
    if stem_name in job["silent"]:
        write_silent_stem(job, stem_name)
        return
    out_mid = job["dir"] / f"{stem_name}.mid"
    data, sr = sf.read(str(job["transcribePaths"][stem_name]), dtype="float32")
    mono = data.mean(axis=1).astype(np.float32) if data.ndim == 2 else data
    notes_obj = h_model.transcribe(mono, sr)
    if hasattr(notes_obj, "save_midi"):
        notes_obj.save_midi(str(out_mid))
        job["midiPaths"][stem_name] = out_mid
    job["events"][stem_name] = harmonica_notes_to_events(notes_obj, out_mid)
    job["engines"][stem_name] = f"harmonica-{HARMONICA_MODEL}"
    print(f"  [harmonica] {job['title']}/{stem_name}: {len(job['events'][stem_name])} notes")

def run_harmonica_queue(dev: str, batch_size: int = HARMONICA_BATCH_SIZE):
    if harmonica_tasks.empty():
        return
    t_h = time.perf_counter()
    h_model = Harmonica(model=HARMONICA_MODEL, device=dev, batch_size=batch_size)
    print(f"[harmonica] loaded {HARMONICA_MODEL} on {dev} (batch_size={batch_size})")
    while True:
        try:
            job, stem_name = harmonica_tasks.get_nowait()
        except queue.Empty:
            break
        failed = False
        try:
            transcribe_pitched(h_model, job, stem_name)
        except Exception as exc:
            print(f"  [harmonica {dev}] {job['title']}/{stem_name} failed, will retry: {exc}")
            harmonica_retry.append((job, stem_name))
            failed = True
        if failed and dev.startswith("cuda"):
            with torch.cuda.device(dev):
                torch.cuda.empty_cache()
    print(f"[harmonica {dev}] {time.perf_counter() - t_h:.2f}s")

def run_adt_str(dev: str, todo: list, retry_into: list):
    if ADTTranscriber is None or not todo:
        return
    t_d = time.perf_counter()
    try:
        print(f"[adt_str] loading {ADT_STR_REPO} ({ADT_STR_VARIANT}) on {dev} for {len(todo)} song(s)...")
        # device= matters: ADTTranscriber has no .to(), and without it always lands on cuda:0
        transcriber = ADTTranscriber.from_pretrained(adt_repo_dir, variant=ADT_STR_VARIANT, device=dev)
        params = inspect.signature(transcriber.transcribe).parameters
    except Exception as exc:
        print(f"[adt_str init FAILED]: {exc}")
        traceback.print_exc()
        retry_into.extend(todo)
        return
    for j_idx, job in enumerate(todo, 1):
        t_j = time.perf_counter()
        adt_out_dir = job["dir"] / "adt_out"
        drum_mid = job["dir"] / "drums.mid"
        try:
            if "drums" in job["silent"]:
                write_silent_stem(job, "drums")
                job["adtOk"] = True
                continue
            shutil.rmtree(adt_out_dir, ignore_errors=True)
            adt_out_dir.mkdir(parents=True, exist_ok=True)
            kwargs = {}
            if "output_dir" in params:
                kwargs["output_dir"] = str(adt_out_dir)
            if "batch_size" in params:
                kwargs["batch_size"] = ADT_BATCH_SIZE
            # Hand over a tensor: the path loader uses torchaudio.load, which needs torchcodec on newer torch
            drum_audio, drum_sr = sf.read(str(job["transcribePaths"]["drums"]), dtype="float32", always_2d=True)
            drum_tensor = torch.from_numpy(drum_audio.mean(axis=1))
            drum_out = transcriber.transcribe(drum_tensor, sample_rate=drum_sr, **kwargs)
            src_mid = resolve_adt_midi_path(drum_out, adt_out_dir)
            if src_mid is None:
                print(f"  [adt_str {j_idx}/{len(todo)}] {job['title']}: no MIDI produced")
                continue
            write_gm_drum_midi(src_mid, drum_mid)
            job["events"]["drums"] = dedupe_drum_hits(midi_to_events(drum_mid, is_drums=True))
            job["midiPaths"]["drums"] = drum_mid
            job["engines"]["drums"] = "adt-str-tau-0.8"
            job["adtOk"] = True
            print(f"  [adt_str {j_idx}/{len(todo)}] {job['title']}: {len(job['events']['drums'])} hits in {time.perf_counter() - t_j:.2f}s")
        except Exception as exc:
            print(f"  [adt_str FAILED] {job['title']}: {exc}")
            traceback.print_exc()
            retry_into.append(job)
        finally:
            shutil.rmtree(adt_out_dir, ignore_errors=True)
    print(f"[adt_str total] {time.perf_counter() - t_d:.2f}s")

dev0 = "cuda:0" if torch.cuda.is_available() else "cpu"
dual = num_gpus >= 2
dev1 = "cuda:1" if dual else dev0

if sf_repo_future is not None:
    try:
        sf_repo_future.result()
    except Exception as exc:
        print(f"[songformer] prefetch failed ({exc}); worker will retry the download")

# SongFormer only needs the source mix, so it runs alongside transcription on its own GPU
sf_handle = start_songformer(sf_items, "1", "main") if sf_items and dual else None

def gpu0_lane():
    run_beat_this(dev0)
    free_cuda_memory()
    run_adt_str(dev0, active_jobs, adt_retry)
    free_cuda_memory()
    run_transkun(dev0)
    free_cuda_memory()
    run_harmonica_queue(dev0)

def gpu1_lane() -> dict:
    # Wait for SongFormer to EXIT before anything else touches GPU1
    results = collect_songformer(sf_handle) if sf_handle else {}
    if dual and RUN_HARMONICA and harmonica_tasks.qsize() >= 3:
        try:
            run_harmonica_queue(dev1)
        except Exception as exc:
            print(f"[harmonica {dev1}] could not load ({exc}); {dev0} will finish the queue")
    return results

try:
    with ThreadPoolExecutor(max_workers=2) as ex:
        lane0 = ex.submit(gpu0_lane)
        lane1 = ex.submit(gpu1_lane)
        lane0.result()
        sf_results = lane1.result()
finally:
    free_cuda_memory()

# Retries run with the GPUs otherwise idle, with a smaller Harmonica batch
while not harmonica_tasks.empty():
    harmonica_retry.append(harmonica_tasks.get())
if harmonica_retry:
    for task in harmonica_retry:
        harmonica_tasks.put(task)
    harmonica_retry.clear()
    run_harmonica_queue(dev0, batch_size=min(8, HARMONICA_BATCH_SIZE))
    for job, stem_name in harmonica_retry:
        print(f"  [harmonica FAILED] {job['title']}/{stem_name}")
    free_cuda_memory()
if adt_retry:
    run_adt_str(dev0, list(adt_retry), [])
    free_cuda_memory()

# Single-GPU runs do all of SongFormer here; dual-GPU runs only retry failures
sf_missing = [i for i in sf_items if not sf_results.get(i["slug"], {}).get("ok")]
if sf_missing:
    sf_results.update(collect_songformer(start_songformer(sf_missing, "1" if dual else None, "retry")))

for job in active_jobs:
    job["modelsRun"] += sorted({e for e in job["engines"].values() if e != "skipped-silent"})
    res = sf_results.get(job["slug"])
    if res and res.get("ok"):
        job["sections"] = normalize_songformer_sections(res.get("sections"), job["duration"])
        job["modelsRun"].append("songformer")
        print(f"  [songformer] {job['title']}: {[s['label'] for s in job['sections']]}")
    elif any(i["slug"] == job["slug"] for i in sf_items):
        print(f"  [songformer WARNING] {job['title']}: no sections (bundle will have an empty list)")

for tmp_p in OUT_DIR.glob("_sf*"):
    tmp_p.unlink(missing_ok=True)
print(f"[phase2 total] {time.perf_counter() - t_p2:.2f}s")

# 4) Phase 3: write analysis.json and pack ONE ZIP_STORED archive (audio is already encoded by now)
t_enc_all = time.perf_counter()
manifest_songs = []
final_jobs = []
BUNDLE_ZIP.parent.mkdir(parents=True, exist_ok=True)

with zipfile.ZipFile(BUNDLE_ZIP, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
    for job_idx, job in enumerate(active_jobs, 1):
        try:
            t_enc = time.perf_counter()
            bundle_audio_paths = {s: job["encodeFutures"][s].result() for s in ALL_EXPORT_STEMS}
            actual_fmt = bundle_audio_paths["drums"].suffix.lstrip(".")
            job["stemEnergy"] = compute_stem_beat_energy(job["wavPaths"], job["beats"], job["duration"])

            expected = {
                "drums": RUN_ADT_STR,
                "bass": RUN_HARMONICA,
                "guitar": RUN_HARMONICA,
                "piano": RUN_HARMONICA or use_transkun,
                "other": RUN_HARMONICA,
            }
            missing = [s for s, wanted in expected.items() if wanted and s not in job["engines"]]
            analysis = {
                "version": 3,
                "title": job["title"],
                "duration": job["duration"],
                "bpm": job["bpm"],
                "tempoStable": job["tempoStable"],
                "beatsPerBar": job["beatsPerBar"],
                "beats": job["beats"],
                "downbeats": job["downbeats"],
                "sections": job["sections"],
                "stemEnergy": job["stemEnergy"],
                "events": job["events"],
                "drumMap": "gm",          # drum classes above are General MIDI; the game must not convert them again
                "presence": job["presence"],
                "engines": job["engines"],
                "failedStems": missing,   # empty events here mean "model failed", not "no notes"
                "stemGain": job["stemGain"],
                "stemsReady": True,
                "vocalsIncluded": True,
                "audioFormat": actual_fmt,
                "modelsRun": job["modelsRun"],
            }
            json_path = job["dir"] / "analysis.json"
            json_path.write_text(json.dumps(analysis), encoding="utf-8")

            prefix = f"{job['slug']}/" if IS_BATCH_RUN else ""
            for stem_name in ALL_EXPORT_STEMS:
                p = bundle_audio_paths[stem_name]
                zf.write(p, arcname=f"{prefix}{stem_name}{p.suffix}")
            for stem_name, mid_p in job["midiPaths"].items():
                if mid_p.is_file():
                    zf.write(mid_p, arcname=f"{prefix}{stem_name}.mid")
            zf.write(json_path, arcname=f"{prefix}analysis.json")

            manifest_songs.append({
                "slug": job["slug"], "title": job["title"], "sourceFile": job["sourceFile"],
                "duration": job["duration"], "bpm": job["bpm"], "audioFormat": actual_fmt,
                "modelsRun": job["modelsRun"],
            })
            job["analysis"] = analysis
            final_jobs.append(job)
            print(f"  [pack {job_idx}/{len(active_jobs)}] {job['title']} ({actual_fmt}) in {time.perf_counter() - t_enc:.2f}s")
            if not (SHOW_AUDIO_PREVIEW and job_idx == 1):
                shutil.rmtree(job["dir"], ignore_errors=True)
        except Exception as exc:
            print(f"  [pack FAILED] {job['title']}: {exc}")
            traceback.print_exc()
            failed_jobs.append({"sourceFile": job["sourceFile"], "title": job["title"], "error": str(exc)})
    if IS_BATCH_RUN:
        zf.writestr("manifest.json", json.dumps(
            {"version": 3, "isBatch": True, "songs": manifest_songs, "failed": failed_jobs}, indent=2))

for pool in (prefetch_pool, decode_pool, post_pool, encode_pool):
    pool.shutdown()

print(f"\n[encode+zip] {time.perf_counter() - t_enc_all:.2f}s | {BUNDLE_ZIP.stat().st_size / 1e6:.1f} MB -> {BUNDLE_ZIP}")
print(f"[TOTAL] {time.perf_counter() - t_total:.2f}s for {len(final_jobs)} succeeded / {len(failed_jobs)} failed")
if final_jobs:
    audio_min = sum(j["duration"] for j in final_jobs) / 60
    session_s = time.perf_counter() - globals().get("T_SESSION", t_total)
    print(f"[quota] ~{session_s / 60:.1f} session min | {session_s / len(final_jobs):.0f}s per song | {session_s / max(audio_min, 0.01):.1f}s per audio minute")

########################################################################
# Cell 4: Lightweight summary + instant Jupyter download link
import os
from IPython.display import FileLink, display

print(f"Output archive: {BUNDLE_ZIP.name} ({BUNDLE_ZIP.stat().st_size / 1e6:.1f} MB) | Mode: {'BATCH' if IS_BATCH_RUN else 'SINGLE'}")
for idx, job in enumerate(final_jobs, 1):
    a = job["analysis"]
    ev_counts = {k: len(v) for k, v in a["events"].items()}
    print(f"  {idx}. {job['title']} | {a['duration']}s | {a['bpm']} BPM | beats={len(a['beats'])} sec={len(a['sections'])} | events={ev_counts}")
    if a["failedStems"]:
        print(f"     WARNING: transcription failed for {a['failedStems']}")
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

