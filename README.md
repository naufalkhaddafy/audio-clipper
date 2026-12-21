# KlipSuara AI — AI Audio Highlight Clipper

MVP aplikasi web untuk mengunggah rekaman audio panjang (podcast, kajian, webinar, wawancara hingga 200 MB / 2 jam), mentranskrip otomatis dengan *word-level timestamps*, mendeteksi segmen highlight paling menarik menggunakan LLM (**Segment-ID anti-halusinasi**), dan mengedit/mengekspor klip berkualitas tinggi via **Wavesurfer.js** & **FFmpeg**.

---

## Arsitektur Utama

- **Monorepo (npm workspaces):**
  - `apps/web` — Next.js 15 (App Router), TypeScript, Tailwind CSS, Wavesurfer.js v7 (Regions Plugin).
  - `apps/api` — Fastify 5 API Server (Session auth, Presigned PUT/GET URLs, SSE real-time, BullMQ producers).
  - `apps/worker` — BullMQ Dual-Queue Worker (`queue:analyze` & `queue:export`), FFmpeg, BBC `audiowaveform`, adapter Groq ASR & LLM OpenAI-compatible.
  - `packages/shared` — Kontrak tipe data, DTO, nama antrean, batas media, dan helper `STORAGE_KEYS`.
  - `infra/` — Skema PostgreSQL (`001_init.sql`), Dockerfiles, dan bootstrap MinIO (`init.sh`).
  - `scripts/cleanup-retention.ts` — Skrip retensi otomatis (default 7 hari).

### Prinsip Teknis Kunci
1. **Direct Upload via Presigned PUT URL:** Browser mengunggah langsung ke MinIO / Cloudflare R2 (nol beban bandwidth di API server).
2. **Dual Queue Redis (`BullMQ`):**
   - `queue:analyze` — proses berat (preprocessing, ASR, LLM, snapping; retry maks. 3× *exponential backoff*).
   - `queue:export` — proses cepat (FFmpeg cutting on-demand + batch ZIP), tidak tertahan oleh job analisis.
3. **Anti-Hallucination Timestamp Mapping:** Transkrip dikelompokkan menjadi segmen `[S001]`, `[S002]`, dst. LLM hanya mengembalikan `start_segment_id` & `end_segment_id` via *Structured Outputs* JSON Schema, lalu dipetakan kembali ke *word-level timestamps* asli dari PostgreSQL.
4. **Silence-Aware Timestamp Snapping:** FFmpeg `silencedetect` + padding natural (`0,35s` awal / `0,45s` akhir).
5. **Pre-Computed Waveform Peaks:** Render instan di browser menggunakan JSON peaks dari BBC `audiowaveform` + streaming `<audio>` (`MediaElement`) tanpa men-decode file 200 MB di RAM.
6. **Broadcast-Grade Export:** Selalu dipotong dari **file audio asli** dengan *two-pass* `loudnorm` (`-14 LUFS`), *fade-in/fade-out* `150 ms`, dan dikembalikan lewat **Presigned GET URL** berbatas waktu.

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
S3_PUBLIC_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=audio-clipper-prod
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
S3_FORCE_PATH_STYLE=true
```
Pastikan aturan CORS di bucket R2 mengizinkan `PUT`, `GET`, `HEAD` dari domain frontend Anda dengan *exposed header* `ETag`.
