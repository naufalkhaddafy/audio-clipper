# AudioClip AI — AI Audio Highlight Clipper

MVP aplikasi web untuk mengunggah rekaman audio panjang (podcast, kajian, webinar, wawancara hingga 200 MB / 2 jam), mentranskrip otomatis dengan *word-level timestamps*, mendeteksi segmen highlight paling menarik menggunakan LLM (**Segment-ID anti-halusinasi**), dan mengedit/mengekspor klip berkualitas tinggi via **Wavesurfer.js** & **FFmpeg**.

---

## Arsitektur Utama

- **Monorepo (npm workspaces):**
  - `apps/web` — Next.js 15 (App Router), TypeScript, Tailwind CSS, Wavesurfer.js v7 (Regions Plugin).
  - `apps/api` — Fastify 5 API Server (Session auth, same-origin upload & media proxy, SSE real-time, BullMQ producers).
  - `apps/worker` — BullMQ Dual-Queue Worker (`queue:analyze` & `queue:export`), FFmpeg, BBC `audiowaveform`, adapter Groq ASR & LLM OpenAI-compatible.
  - `packages/shared` — Kontrak tipe data, DTO, nama antrean, batas media, dan helper `STORAGE_KEYS`.
  - `infra/` — Skema PostgreSQL (`001_init.sql`), Dockerfiles, dan bootstrap MinIO (`init.sh`).
  - `scripts/cleanup-retention.ts` — Skrip retensi otomatis (default 7 hari).

### Prinsip Teknis Kunci
1. **Same-Origin Media Proxy:** Browser mengunggah dan memutar media lewat API (`/api/projects/:id/upload`, `/api/projects/:id/media/...`); API men-stream ke/dari object storage lewat jaringan internal, jadi tidak butuh hostname storage publik maupun CORS bucket.
2. **Dual Queue Redis (`BullMQ`):**
   - `queue:analyze` — proses berat (preprocessing, ASR, LLM, snapping; retry maks. 3× *exponential backoff*).
   - `queue:export` — proses cepat (FFmpeg cutting on-demand + batch ZIP), tidak tertahan oleh job analisis.
3. **Anti-Hallucination Timestamp Mapping:** Transkrip dikelompokkan menjadi segmen `[S001]`, `[S002]`, dst. LLM hanya mengembalikan `start_segment_id` & `end_segment_id` via *Structured Outputs* JSON Schema, lalu dipetakan kembali ke *word-level timestamps* asli dari PostgreSQL.
4. **Silence-Aware Timestamp Snapping:** FFmpeg `silencedetect` + padding natural (`0,35s` awal / `0,45s` akhir).
5. **Pre-Computed Waveform Peaks:** Render instan di browser menggunakan JSON peaks dari BBC `audiowaveform` + streaming `<audio>` (`MediaElement`) tanpa men-decode file 200 MB di RAM.
6. **Broadcast-Grade Export:** Selalu dipotong dari **file audio asli** dengan *two-pass* `loudnorm` (`-14 LUFS`), *fade-in/fade-out* `150 ms`, dan diunduh lewat proxy API (`/api/projects/:id/exports/:exportId/download`).

---

## Fitur Tambahan

### Impor dari URL (yt-dlp)
Buat proyek langsung dari link YouTube/podcast tanpa upload manual:

```bash
curl -X POST http://localhost:4000/api/projects/from-url \
  -H 'Content-Type: application/json' \
  -b "clipper_session=<cookie>" \
  -d '{"url":"https://www.youtube.com/watch?v=...","language":"id"}'
```

Worker mengunduh stream audio terbaik (`yt-dlp`), mengunggahnya ke object storage,
lalu menjalankan pipeline normal. URL privat/loopback/link-local diblokir (guard SSRF).
Env opsional: `YTDLP_BIN` (default `yt-dlp`), `YTDLP_TIMEOUT_SEC` (default `1800`).

### Ekspor Video Vertikal (MP4)
Ekspor satu highlight sebagai MP4 1080x1920 (waveform + caption word-synced, terbakar)
siap Reels/TikTok/Shorts. Audio dinormalisasi -14 LUFS + fade lebih dulu, lalu dirender
dengan FFmpeg `showwaves` + `ass`. Pilih tombol **Ekspor MP4 Vertikal** di editor.

---

## Cara Menjalankan (Docker Compose)

1. **Salin konfigurasi environment:**
   ```bash
   cp .env.example .env
   ```
   Isi minimal:
   - `SESSION_SECRET` (string acak panjang)
   - `GROQ_API_KEY` (untuk ASR `whisper-large-v3-turbo`)
   - `LLM_API_KEY`, `LLM_BASE_URL`, dan `LLM_MODEL` (default: `gemini-2.5-flash` via endpoint OpenAI-compatible; bisa diganti ke DeepSeek atau OpenAI tanpa ubah kode).

2. **Jalankan seluruh stack:**
   ```bash
   docker compose up -d --build
   ```

3. **Akses layanan lokal:**
   - Web App: `http://localhost:3000`
   - API Health: `http://localhost:4000/health`
   - MinIO Console: `http://localhost:9001` (`minioadmin` / `minioadmin_dev_password`)

---

## Self-Hosted Faster-Whisper ASR (Opsional — Arab, Indonesia & Campuran)

Aplikasi mendukung 2 sumber ASR berdampingan tanpa saling menggantikan:
1. **External ASR API (BYOK):** Groq Whisper, OpenAI Whisper, atau endpoint OpenAI-compatible kustom.
2. **Self-Hosted Faster-Whisper (`whisper-asr`):** Python 3.11 + CTranslate2 (`small` INT8, **3 CPU core, 2 GB RAM**, `beam_size=1`, `temperature=0.0`, jaringan internal Docker saja, volume model persisten).

### Menjalankan & Menghentikan Container Opsional
```bash
# Menyalakan service Faster-Whisper (profile opsional)
docker compose --profile asr-local up -d --build whisper-asr

# Cek log & status health
docker compose --profile asr-local logs -f whisper-asr

# Menghentikan tanpa memengaruhi aplikasi utama / External ASR
docker compose --profile asr-local stop whisper-asr
```

### Variabel Environment Utama
| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `ASR_PROVIDER` | `external` | `external` \| `faster-whisper` |
| `FASTER_WHISPER_URL` | `http://whisper-asr:8000` | URL internal Docker (tidak diekspos ke publik) |
| `FASTER_WHISPER_API_KEY` | *(kosong)* | Opsional; jika diisi wajib dikirim sebagai Bearer token |
| `FASTER_WHISPER_LANGUAGE` | `auto` | `auto` \| `ar` \| `id` (`task="transcribe"`, tidak menerjemahkan) |
| `FASTER_WHISPER_MODEL` | `small` | `small` (rekomendasi RAM 2 GB) \| `base` \| `medium` |
| `FASTER_WHISPER_COMPUTE_TYPE` | `int8` | Inferensi CPU hemat RAM |
| `FASTER_WHISPER_TIMEOUT` | `3600` | Timeout transkripsi dalam detik |

### Konfigurasi & Troubleshooting
- **Admin:** Buka `/admin` → tab **ASR Self-Hosted** untuk mengatur endpoint, model, bahasa default, VAD, toggle izin user, dan tombol **Tes Health**.
- **User:** Buka `/settings/ai` → pilih **External ASR API (BYOK)** atau **Self-Hosted Faster-Whisper** (API key LLM tetap wajib).
- **Audio Arab & Campuran:** Mode `auto` menghindari penguncian 1 bahasa; `condition_on_previous_text=False` mengurangi halusinasi saat *code-switching*. Teks Arab dirender **RTL per segmen** dan segmen ber-confidence rendah ditandai **Perlu Tinjau** tanpa diubah otomatis.
- **Jika VAD memotong bacaan lembut/tajwid:** matikan **Aktifkan Filter VAD** di `/admin` → tab **ASR Self-Hosted**.
- **Jika container OOM di RAM 8 GB:** pastikan `FASTER_WHISPER_MODEL=small` (atau turunkan ke `base`), jangan naikkan ke `medium` di RAM 2 GB.

---

## Retensi File Otomatis (Default 7 Hari)

MinIO dikonfigurasi dengan *lifecycle expiration rule* (`infra/minio/init.sh`). Untuk membersihkan objek S3 sekaligus menandai status `EXPIRED` di PostgreSQL dan menghapus sesi kedaluwarsa, jalankan via cron harian:

```bash
# Cek dulu tanpa menghapus
npm run cleanup:retention -- --dry-run

# Eksekusi pembersihan nyata
npm run cleanup:retention
```

---

## Migrasi ke Cloudflare R2 (Produksi)

Ubah variabel berikut di `.env`:
```env
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=audio-clipper-prod
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
S3_FORCE_PATH_STYLE=true
```
Pastikan ukuran body yang diizinkan reverse proxy Anda cukup besar (nginx: `client_max_body_size`) — unggahan lewat API.
