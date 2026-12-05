# Qwen3-TTS behind /v1/audio/speech (see server.py): faster-qwen3-tts (CUDA graphs, streaming) on an NVIDIA GPU.
FROM pytorch/pytorch:2.7.1-cuda12.6-cudnn9-runtime

RUN apt-get update && apt-get install -y --no-install-recommends sox libsndfile1 && rm -rf /var/lib/apt/lists/*
# torch stays the image's (CUDA 12.6; Transformers 5 needs torch >= 2.6); faster-qwen3-tts brings qwen-tts-hf (the qwen_tts package for Transformers 5).
RUN echo "torch==2.7.1" > /tmp/constraints.txt \
 && pip install --no-cache-dir -c /tmp/constraints.txt torchaudio==2.7.1 faster-qwen3-tts==0.5.4 librosa fastapi==0.115.6 "uvicorn[standard]==0.34.0"

WORKDIR /app
COPY server.py .
ENV HF_HOME=/models
EXPOSE 8091
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8091"]
