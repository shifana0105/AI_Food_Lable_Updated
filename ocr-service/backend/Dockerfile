# Explicit container definition for the OCR service, rather than
# relying on a host's generic Python buildpack to guess the right
# system packages — PaddlePaddle (CPU inference) needs libgomp for
# OpenMP, and while opencv-python-headless avoids the GUI library
# dependency opencv-python would otherwise need, a couple of shared
# libraries below it still expects to exist are included explicitly
# so this works the same way on any host that can run a Dockerfile
# (Render, Railway, Fly.io, a plain VM), not just one specific
# platform's buildpack.
FROM python:3.11-slim

WORKDIR /app

# libgomp1: required by PaddlePaddle's CPU inference (OpenMP runtime)
# libglib2.0-0, libsm6, libxext6: transitive shared-library
# dependencies some OpenCV/Pillow image codecs still expect even in
# the headless build
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

COPY . .

# Render (and most hosts) inject the port to listen on via $PORT —
# defaulting to 8000 keeps `docker run` usable for local testing too.
ENV PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT}"]
