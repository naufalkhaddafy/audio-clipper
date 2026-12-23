# ==============================================================================
# Media & AI Worker Dockerfile
# Includes Node.js 22 (Bookworm Slim), FFmpeg, and BBC audiowaveform CLI.
# ==============================================================================
FROM node:22-bookworm-slim AS base

ARG TARGETARCH
ARG AUDIO_WAVEFORM_VERSION=1.10.2

ENV DEBIAN_FRONTEND=noninteractive

# Install FFmpeg (transcoding, precise cutting, loudnorm, afade, silencedetect),
# curl/ca-certificates (for fetching audiowaveform .deb), and tini (PID 1 reaper).
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
    fonts-dejavu-core \
    tini \
    && rm -rf /var/lib/apt/lists/*

# Install yt-dlp (standalone PyInstaller build) for URL import, plus confirm it runs.
RUN curl -fsSLo /usr/local/bin/yt-dlp \
       "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux" \
    && chmod +x /usr/local/bin/yt-dlp \
    && yt-dlp --version

# Install BBC audiowaveform from official Debian 12 (Bookworm) release package.
RUN ARCH="${TARGETARCH:-amd64}" \
    && curl -fsSLo /tmp/audiowaveform.deb \
       "https://github.com/bbc/audiowaveform/releases/download/${AUDIO_WAVEFORM_VERSION}/audiowaveform_${AUDIO_WAVEFORM_VERSION}-1-12_${ARCH}.deb" \
    && apt-get update \
    && apt-get install -y --no-install-recommends /tmp/audiowaveform.deb \
    && rm -f /tmp/audiowaveform.deb \
    && rm -rf /var/lib/apt/lists/* \
    && ffmpeg -version | head -n 1 \
    && audiowaveform --version

WORKDIR /app

# Copy workspace manifests first for Docker layer caching
COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/worker/package.json ./apps/worker/

RUN npm install --workspace=@clipper/shared --workspace=@clipper/worker --include-workspace-root

# Copy source files and build TypeScript packages
COPY packages/shared ./packages/shared
COPY apps/worker ./apps/worker

RUN npm run build --workspace=@clipper/shared \
    && npm run build --workspace=@clipper/worker \
    && mkdir -p /tmp/audio-clipper

ENV NODE_ENV=production
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/worker/dist/index.js"]
