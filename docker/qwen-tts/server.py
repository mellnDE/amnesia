"""
Qwen3-TTS behind an OpenAI-compatible /v1/audio/speech for the Vault live mode, in one process.
vLLM-Omni 0.30.0 on Docker Desktop/WSL2 only returned the same noise for every text, so this runs the model directly.

Engines (QWEN_TTS_ENGINE):
- "faster" (default): faster-qwen3-tts with CUDA graphs, streams PCM while it speaks (about 2-4x real time).
- "plain": the reference package (qwen_tts.Qwen3TTSModel), the whole sentence at once (about half real time).

POST /v1/audio/speech  {input, voice, language, instructions, response_format: pcm|wav, speed, sample_rate, stream}
GET  /v1/audio/voices  {"voices": [...]}
GET  /v1/audio/languages  {"languages": [...]} (names as the model takes them, e.g. "german")
GET  /v1/models, /health
"""

import asyncio
import io
import logging
import os
import threading
import time
from typing import Optional

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

MODEL_ID = os.environ.get("QWEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice")
ENGINE = os.environ.get("QWEN_TTS_ENGINE", "faster")
DEVICE = os.environ.get("QWEN_TTS_DEVICE", "cuda:0" if torch.cuda.is_available() else "cpu")
ATTN = os.environ.get("QWEN_TTS_ATTN", "sdpa")
# Codec steps per streamed piece (12 = 1 s of audio): smaller is a faster first sound, larger is less overhead.
CHUNK = int(os.environ.get("QWEN_TTS_CHUNK", "6"))
MAX_CHARS = int(os.environ.get("QWEN_TTS_MAX_CHARS", "2000"))
# Sampling temperature (package default 0.9). 0.6 since 2.18.1 (V-7): steadier and calmer, fewer slips into an
# English accent or a sudden mood.
TEMPERATURE = float(os.environ.get("QWEN_TTS_TEMPERATURE", "0.6"))
RATE = 24000

log = logging.getLogger("qwen-tts")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

app = FastAPI(title="Qwen3-TTS")
model = None
speakers: list = []
languages: list = []
# One generation at a time on the GPU (also across streams, which run in threads).
gpu = threading.Lock()


class SpeechRequest(BaseModel):
    input: str
    model: Optional[str] = None
    voice: Optional[str] = None
    language: Optional[str] = None
    instructions: Optional[str] = None
    response_format: str = "wav"
    speed: float = 1.0
    sample_rate: Optional[int] = None
    stream: bool = False
    stream_format: Optional[str] = None


def supported_languages(m) -> list:
    fn = getattr(m, "get_supported_languages", None)
    try:
        return [str(x) for x in (fn() or [])] if fn else []
    except Exception:  # an older package without the list
        return []


def load():
    global model, speakers, languages
    started = time.time()
    if ENGINE == "faster":
        from faster_qwen3_tts import FasterQwen3TTS

        model = FasterQwen3TTS.from_pretrained(MODEL_ID, device=DEVICE, dtype=torch.bfloat16, attn_implementation=ATTN)
        speakers = model.model.get_supported_speakers() or []
        languages = supported_languages(model.model)
    else:
        from qwen_tts import Qwen3TTSModel

        dtype = torch.bfloat16 if DEVICE.startswith("cuda") else torch.float32
        model = Qwen3TTSModel.from_pretrained(MODEL_ID, device_map=DEVICE, dtype=dtype, attn_implementation=ATTN)
        speakers = model.get_supported_speakers() or []
        languages = supported_languages(model)
    log.info("loaded %s (%s) on %s in %.1f s", MODEL_ID, ENGINE, DEVICE, time.time() - started)
    # Warm up (CUDA graphs are captured on the first run) so the first real sentence is not slow.
    started = time.time()
    with gpu:
        generate("Hallo, das ist ein Test.", None, "German", None)
        if ENGINE == "faster":
            for _ in stream("Hallo, das ist ein Test.", None, "German", None):
                pass
    log.info("warmed up in %.1f s, ready, voices: %s", time.time() - started, ", ".join(speakers))


def speaker_of(voice: Optional[str]) -> str:
    return voice or (speakers[0] if speakers else "")


def generate(text: str, voice: Optional[str], language: Optional[str], instruct: Optional[str]) -> tuple:
    wavs, sr = model.generate_custom_voice(text=text, speaker=speaker_of(voice), language=language or "Auto", instruct=instruct or None, temperature=TEMPERATURE)
    return np.asarray(wavs[0], dtype=np.float32).reshape(-1), sr


def stream(text: str, voice: Optional[str], language: Optional[str], instruct: Optional[str]):
    for audio, sr, _ in model.generate_custom_voice_streaming(text=text, speaker=speaker_of(voice), language=language or "Auto", instruct=instruct or None, chunk_size=CHUNK, temperature=TEMPERATURE):
        yield np.asarray(audio, dtype=np.float32).reshape(-1), sr


def adjust(wav: np.ndarray, sr: int, req: SpeechRequest) -> tuple:
    """Speed and sample rate as asked (librosa: the first time stretch compiles for about 40 s)."""
    if req.speed and abs(req.speed - 1.0) > 0.01:
        import librosa

        wav = librosa.effects.time_stretch(wav, rate=max(0.25, min(4.0, req.speed)))
    rate = req.sample_rate or sr
    if rate != sr:
        import librosa

        wav = librosa.resample(wav, orig_sr=sr, target_sr=rate)
    return wav, rate


def to_pcm16(wav: np.ndarray) -> bytes:
    return (np.clip(wav, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def render(text: str, req: SpeechRequest) -> tuple:
    with gpu:
        wav, sr = generate(text, req.voice, req.language, req.instructions)
    return adjust(wav, sr, req)


@app.on_event("startup")
async def startup():
    await asyncio.to_thread(load)


@app.get("/health")
async def health():
    return {"ok": model is not None, "engine": ENGINE}


@app.get("/v1/models")
async def models():
    return {"object": "list", "data": [{"id": MODEL_ID, "object": "model", "owned_by": "qwen"}]}


@app.get("/v1/audio/voices")
async def list_voices():
    return {"voices": speakers}


@app.get("/v1/audio/languages")
async def list_languages():
    return {"languages": languages}


@app.post("/v1/audio/speech")
async def speech(req: SpeechRequest):
    if model is None:
        raise HTTPException(503, "model is loading")
    text = req.input.strip()
    if not text:
        raise HTTPException(400, "input is empty")
    if len(text) > MAX_CHARS:
        raise HTTPException(400, f"input is longer than {MAX_CHARS} characters")
    fmt = req.response_format.lower()
    if fmt not in ("pcm", "wav"):
        raise HTTPException(400, "response_format must be pcm or wav")
    if req.voice and speakers and req.voice.lower() not in speakers:
        raise HTTPException(400, f"unknown voice {req.voice!r}; known: {', '.join(speakers)}")
    started = time.time()
    if req.stream and fmt == "pcm" and ENGINE == "faster" and abs(req.speed - 1.0) <= 0.01 and (req.sample_rate or RATE) == RATE:
        return StreamingResponse(streamed(text, req, started), media_type="audio/pcm", headers={"x-audio-sample-rate": str(RATE), "x-audio-channels": "1"})
    try:
        wav, rate = await asyncio.to_thread(render, text, req)
    except ValueError as e:
        raise HTTPException(400, str(e))
    log.info("%d chars -> %.2f s audio in %.2f s (%s)", len(text), len(wav) / rate, time.time() - started, req.voice or "default")
    headers = {"x-audio-sample-rate": str(rate), "x-audio-channels": "1"}
    if fmt == "pcm":
        return Response(to_pcm16(wav), media_type="audio/pcm", headers=headers)
    buf = io.BytesIO()
    sf.write(buf, wav, rate, format="WAV", subtype="PCM_16")
    return Response(buf.getvalue(), media_type="audio/wav", headers=headers)


async def streamed(text: str, req: SpeechRequest, started: float):
    """PCM16 pieces while the model speaks; a closed connection stops the generation."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()
    stop = threading.Event()
    put = lambda item: loop.call_soon_threadsafe(queue.put_nowait, item)

    def produce():
        first = None
        seconds = 0.0
        try:
            with gpu:
                for wav, sr in stream(text, req.voice, req.language, req.instructions):
                    if stop.is_set():
                        break
                    first = first or time.time() - started
                    seconds += len(wav) / sr
                    put(to_pcm16(wav))
            log.info("%d chars -> %.2f s audio in %.2f s, first sound after %.2f s (%s, stream)", len(text), seconds, time.time() - started, first or 0, req.voice or "default")
        except Exception as e:  # reported after the bytes sent so far
            log.exception("speech failed")
            put(e)
        put(None)

    worker = loop.run_in_executor(None, produce)
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            if isinstance(item, Exception):
                raise item
            yield item
    finally:
        stop.set()
        await worker


@app.exception_handler(Exception)
async def failed(_, e: Exception):
    log.exception("speech failed")
    return JSONResponse({"error": {"message": str(e)}}, status_code=500)
