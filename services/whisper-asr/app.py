"""
Self-Hosted Faster-Whisper ASR Microservice (CPU-Only, INT8)

Exposes:
  - GET  /health      : Readiness & loaded model metadata
  - POST /transcribe  : Multipart audio upload -> normalized segments + words JSON

Designed for low-RAM (2 GB) CPU environments with Arabic, Indonesian, and mixed
Arabic-Indonesian recordings (`task="transcribe"`, never translates).
"""

from __future__ import annotations

import logging
import os
import tempfile
import threading
import time
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from faster_whisper import WhisperModel

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [whisper-asr] %(levelname)s %(message)s",
)
logger = logging.getLogger("whisper-asr")

MODEL_NAME = os.getenv("FASTER_WHISPER_MODEL", "small")
COMPUTE_TYPE = os.getenv("FASTER_WHISPER_COMPUTE_TYPE", "int8")
CPU_THREADS = int(os.getenv("FASTER_WHISPER_CPU_THREADS", "3"))
BEAM_SIZE = int(os.getenv("FASTER_WHISPER_BEAM_SIZE", "1"))
TEMPERATURE = float(os.getenv("FASTER_WHISPER_TEMPERATURE", "0.0"))
DEFAULT_LANGUAGE = os.getenv("FASTER_WHISPER_LANGUAGE", "auto")
API_KEY = os.getenv("FASTER_WHISPER_API_KEY", "").strip()
MODEL_CACHE_DIR = os.getenv("HF_HOME", "/models/huggingface")

app = FastAPI(title="AudioClip AI Self-Hosted Faster-Whisper ASR", version="1.0.0")

# Serialize inference so a single CPU worker never exceeds the 2 GB RAM budget.
_model_lock = threading.Lock()
_inference_lock = threading.Lock()
_model: Optional[WhisperModel] = None


def verify_api_key(authorization: Optional[str] = Header(default=None)) -> None:
    if not API_KEY:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer API key.")
    provided = authorization.removeprefix("Bearer ").strip()
    if provided != API_KEY:
        raise HTTPException(status_code=403, detail="Invalid API key.")


def get_model() -> WhisperModel:
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                logger.info(
                    "Loading Faster-Whisper model=%s compute_type=%s cpu_threads=%d",
                    MODEL_NAME,
                    COMPUTE_TYPE,
                    CPU_THREADS,
                )
                start = time.time()
                _model = WhisperModel(
                    MODEL_NAME,
                    device="cpu",
                    compute_type=COMPUTE_TYPE,
                    cpu_threads=CPU_THREADS,
                    num_workers=1,
                    download_root=MODEL_CACHE_DIR,
                )
                logger.info("Model loaded in %.1fs", time.time() - start)
    return _model


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "provider": "faster-whisper",
        "model": MODEL_NAME,
        "compute_type": COMPUTE_TYPE,
        "device": "cpu",
        "model_loaded": _model is not None,
    }


def _run_transcription(
    temp_path: str,
    lang_norm: str,
    vad_filter: bool,
    word_timestamps: bool,
    started_at: float,
) -> dict:
    model = get_model()
    whisper_lang = None if lang_norm == "auto" else lang_norm

    # task="transcribe" is hardcoded so Arabic is never translated into Indonesian or vice versa.
    # condition_on_previous_text=False reduces language lock-in & hallucination loops on mixed speech.
    # temperature=0.0 disables the 6x fallback retry loop that causes 2-3 minute spikes on CPU.
    segments_iter, info = model.transcribe(
        temp_path,
        language=whisper_lang,
        task="transcribe",
        beam_size=BEAM_SIZE,
        best_of=1,
        temperature=TEMPERATURE,
        vad_filter=vad_filter,
        word_timestamps=word_timestamps,
        condition_on_previous_text=False,
    )

    segments_out = []
    text_parts = []
    for seg in segments_iter:
        seg_text = (seg.text or "").strip()
        if not seg_text:
            continue
        text_parts.append(seg_text)

        entry: dict = {
            "start": round(float(seg.start), 3),
            "end": round(float(seg.end), 3),
            "text": seg_text,
            "avg_logprob": round(float(seg.avg_logprob), 4),
            "no_speech_prob": round(float(seg.no_speech_prob), 4),
        }

        if word_timestamps and seg.words:
            entry["words"] = [
                {
                    "word": (w.word or "").strip(),
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                    "probability": round(float(w.probability), 4),
                }
                for w in seg.words
                if (w.word or "").strip()
            ]

        segments_out.append(entry)

    elapsed_ms = int((time.time() - started_at) * 1000)
    detected_lang = getattr(info, "language", None)
    lang_prob = getattr(info, "language_probability", None)
    duration = getattr(info, "duration", None)

    logger.info(
        "Transcribed duration=%.1fs elapsed=%dms language_mode=%s detected=%s segments=%d",
        float(duration or 0.0),
        elapsed_ms,
        lang_norm,
        detected_lang,
        len(segments_out),
    )

    return {
        "provider": "faster-whisper",
        "model": MODEL_NAME,
        "language": detected_lang,
        "language_probability": round(float(lang_prob), 4) if lang_prob is not None else None,
        "duration": round(float(duration), 3) if duration is not None else None,
        "text": " ".join(text_parts).strip(),
        "segments": segments_out,
    }


@app.post("/transcribe", dependencies=[Depends(verify_api_key)])
async def transcribe(
    file: UploadFile = File(...),
    language: str = Form(default=DEFAULT_LANGUAGE),
    vad_filter: bool = Form(default=True),
    word_timestamps: bool = Form(default=True),
) -> dict:
    lang_norm = (language or "auto").strip().lower()
    if lang_norm not in {"auto", "ar", "id"}:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported language '{language}'. Use 'auto', 'ar', or 'id'.",
        )

    suffix = os.path.splitext(file.filename or "audio.mp3")[1] or ".mp3"
    temp_path: Optional[str] = None
    started_at = time.time()

    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            temp_path = tmp.name
            while chunk := await file.read(1024 * 1024):
                tmp.write(chunk)

        if not _inference_lock.acquire(blocking=False):
            raise HTTPException(
                status_code=503,
                detail="ASR worker is currently busy processing another recording.",
            )

        try:
            # Execute blocking CPU inference in a worker thread so /health stays responsive.
            return await run_in_threadpool(
                _run_transcription,
                temp_path,
                lang_norm,
                vad_filter,
                word_timestamps,
                started_at,
            )
        finally:
            _inference_lock.release()
    finally:
        if temp_path and os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass
