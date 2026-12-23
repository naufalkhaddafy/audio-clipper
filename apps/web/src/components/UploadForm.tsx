'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ALLOWED_AUDIO_EXTENSIONS,
  MEDIA_LIMITS,
  type ProjectLanguage,
} from '@clipper/shared';
import {
  AlertCircle,
  CheckCircle2,
  FileAudio2,
  Loader2,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import {
  confirmProjectUpload,
  createProject,
  createProjectFromUrl,
  uploadFileToPresignedUrl,
} from '@/lib/api';
import { formatBytes, formatDurationLabel } from '@/lib/format';

interface UploadFormProps {
  onUploaded?: () => void;
}

const DURATION_PRESETS = [
  { id: 'short', label: '15–45 detik', min: 15, max: 45, hint: 'Reels / Shorts cepat' },
  { id: 'medium', label: '30–60 detik', min: 30, max: 60, hint: 'Standar paling ideal' },
  { id: 'long', label: '60–90 detik', min: 60, max: 90, hint: 'Narasi & kajian utuh' },
] as const;

const EXT_TO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

function readAudioDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      audio.src = '';
    };

    const timeout = window.setTimeout(() => {
      cleanup();
      resolve(null);
    }, 5000);

    audio.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const duration = Number.isFinite(audio.duration) ? audio.duration : null;
      cleanup();
      resolve(duration);
    };

    audio.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve(null);
    };

    audio.src = objectUrl;
  });
}

export function UploadForm({ onUploaded }: UploadFormProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [measuredDuration, setMeasuredDuration] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState<ProjectLanguage>('id');
  const [presetId, setPresetId] = useState<(typeof DURATION_PRESETS)[number]['id']>('medium');
  const [mode, setMode] = useState<'upload' | 'url'>('upload');
  const [sourceUrl, setSourceUrl] = useState('');

  const [isDragging, setIsDragging] = useState(false);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [uploadStage, setUploadStage] = useState<
    'idle' | 'creating' | 'uploading' | 'confirming'
  >('idle');
  const [uploadPercent, setUploadPercent] = useState(0);

  const isBusy = uploadStage !== 'idle' || validating;

  const handleFileSelection = async (selected: File | null) => {
    setError(null);
    if (!selected) return;

    const lowerName = selected.name.toLowerCase();
    const ext = lowerName.slice(lowerName.lastIndexOf('.'));

    if (!(ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
      setError(
        `Format file "${ext || 'tidak dikenal'}" tidak didukung. Gunakan MP3, WAV, M4A, atau OGG.`,
      );
      setFile(null);
      setMeasuredDuration(null);
      return;
    }

    if (selected.size <= 0) {
      setError('File audio kosong atau rusak.');
      return;
    }

    if (selected.size > MEDIA_LIMITS.MAX_UPLOAD_BYTES) {
      setError(
        `Ukuran file (${formatBytes(selected.size)}) melebihi batas maksimal 200 MB.`,
      );
      return;
    }

    setValidating(true);
    const duration = await readAudioDuration(selected);
    setValidating(false);

    if (duration !== null && duration > MEDIA_LIMITS.MAX_DURATION_SECONDS) {
      setError(
        `Durasi audio (${formatDurationLabel(duration)}) melebihi batas maksimal 2 jam.`,
      );
      return;
    }

    setFile(selected);
    setMeasuredDuration(duration);
    if (!title.trim()) {
      setTitle(selected.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleUrlSubmit = async () => {
    if (!sourceUrl.trim()) {
      setError('Tempel URL audio/video (YouTube, podcast, dll) terlebih dahulu.');
      return;
    }

    const preset = DURATION_PRESETS.find((p) => p.id === presetId) ?? DURATION_PRESETS[1];
    setError(null);

    try {
      setUploadStage('creating');
      const created = await createProjectFromUrl({
        url: sourceUrl.trim(),
        title: title.trim() || undefined,
        language,
        targetClipMinSec: preset.min,
        targetClipMaxSec: preset.max,
      });
      onUploaded?.();
      router.push(`/projects/${created.project.id}`);
    } catch (err) {
      setUploadStage('idle');
      setError(err instanceof Error ? err.message : 'Gagal mengimpor audio dari URL.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'url') {
      await handleUrlSubmit();
      return;
    }
    if (!file) {
      setError('Pilih file audio terlebih dahulu.');
      return;
    }

    const preset = DURATION_PRESETS.find((p) => p.id === presetId) ?? DURATION_PRESETS[1];
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    const mimeType = EXT_TO_MIME[ext] ?? (file.type || 'audio/mpeg');

    setError(null);
    setUploadPercent(0);

    try {
      setUploadStage('creating');
      const created = await createProject({
        title: title.trim() || undefined,
        filename: file.name,
        mimeType,
        fileSizeBytes: file.size,
        durationSeconds: measuredDuration ?? undefined,
        language,
        targetClipMinSec: preset.min,
        targetClipMaxSec: preset.max,
      });

      setUploadStage('uploading');
      await uploadFileToPresignedUrl({
        url: created.upload.url,
        file,
        headers: created.upload.headers,
        onProgress: (pct) => setUploadPercent(pct),
      });

      setUploadStage('confirming');
      await confirmProjectUpload(
        created.project.id,
        measuredDuration ?? undefined,
      );

      onUploaded?.();
      router.push(`/projects/${created.project.id}`);
    } catch (err) {
      setUploadStage('idle');
      setUploadPercent(0);
      setError(err instanceof Error ? err.message : 'Gagal mengunggah audio.');
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-studio-border bg-studio-panel p-5 sm:p-7"
    >
      {/* Source mode toggle */}
      <div className="mb-4 inline-flex overflow-hidden rounded-xl border border-studio-border bg-studio-elevated">
        {(['upload', 'url'] as const).map((m) => (
          <button
            key={m}
            type="button"
            disabled={isBusy}
            onClick={() => {
              setMode(m);
              setError(null);
            }}
            className={`px-4 py-2 text-xs font-semibold transition ${
              mode === m ? 'bg-amber-500 text-zinc-950' : 'text-zinc-300 hover:text-amber-300'
            }`}
          >
            {m === 'upload' ? 'Unggah File' : 'Impor dari URL'}
          </button>
        ))}
      </div>

      {mode === 'url' && (
        <div className="rounded-xl border border-dashed border-studio-border bg-studio-elevated/50 p-5">
          <label
            htmlFor="source-url"
            className="mb-1.5 block text-xs font-medium text-zinc-300"
          >
            URL Audio / Video
          </label>
          <input
            id="source-url"
            type="url"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            disabled={isBusy}
            placeholder="https://www.youtube.com/watch?v=..."
            className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20 disabled:opacity-60"
          />
          <p className="mt-2 text-[11px] text-zinc-500">
            Didukung YouTube, SoundCloud, podcast, dan situs yang dikenali yt-dlp. Worker
            mengunduh audio terbaik lalu memprosesnya seperti unggahan biasa.
          </p>
        </div>
      )}

      {/* Dropzone */}
      {mode === 'upload' && (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isBusy) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!isBusy) {
            void handleFileSelection(e.dataTransfer.files?.[0] ?? null);
          }
        }}
        onClick={() => {
          if (!isBusy) inputRef.current?.click();
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isBusy) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
          isDragging
            ? 'border-amber-400 bg-amber-500/10'
            : file
              ? 'border-emerald-500/50 bg-emerald-500/5'
              : 'border-studio-border bg-studio-elevated/50 hover:border-amber-500/50 hover:bg-studio-elevated'
        } ${isBusy ? 'cursor-not-allowed opacity-75' : ''}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".mp3,.wav,.m4a,.ogg,audio/*"
          className="hidden"
          disabled={isBusy}
          onChange={(e) => void handleFileSelection(e.target.files?.[0] ?? null)}
        />

        {validating ? (
          <div className="flex flex-col items-center gap-2 text-zinc-300">
            <Loader2 className="h-9 w-9 animate-spin text-amber-400" />
            <p className="text-sm font-medium">Memeriksa metadata & durasi audio...</p>
          </div>
        ) : file ? (
          <div className="flex flex-col items-center gap-2">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <FileAudio2 className="h-6 w-6" />
            </div>
            <p className="max-w-md truncate text-sm font-semibold text-zinc-100">
              {file.name}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-zinc-400">
              <span>{formatBytes(file.size)}</span>
              <span>•</span>
              <span>
                Durasi: {measuredDuration ? formatDurationLabel(measuredDuration) : 'Akan dihitung server'}
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Valid
              </span>
            </div>
            <span className="mt-1 text-xs text-amber-400 underline-offset-2 group-hover:underline">
              Klik untuk ganti file audio
            </span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 transition group-hover:scale-105">
              <UploadCloud className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium text-zinc-100">
              Seret & lepas file audio di sini, atau klik untuk memilih
            </p>
            <p className="text-xs text-zinc-400">
              Mendukung MP3, WAV, M4A, OGG • Maksimal 200 MB (durasi maks. 2 jam)
            </p>
            <p className="text-[11px] text-zinc-500">
              Diunggah langsung ke Object Storage via Presigned URL (aman & cepat)
            </p>
          </div>
        )}
      </div>
      )}

      {/* Preferences */}
      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <div>
          <label
            htmlFor="project-title"
            className="mb-1.5 block text-xs font-medium text-zinc-300"
          >
            Judul Proyek (Opsional)
          </label>
          <input
            id="project-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={isBusy}
            placeholder="Contoh: Podcast Episode 42 — Produktivitas"
            className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20 disabled:opacity-60"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-300">
            Bahasa Utama Audio
          </label>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {(
              [
                { value: 'auto', label: 'Auto' },
                { value: 'id', label: 'Indonesia' },
                { value: 'ar', label: 'Arab' },
                { value: 'en', label: 'Inggris' },
                { value: 'mixed', label: 'Campuran' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={isBusy}
                onClick={() => setLanguage(opt.value)}
                className={`rounded-lg border px-2 py-2.5 text-xs font-medium transition ${
                  language === opt.value
                    ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                    : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5">
        <label className="mb-1.5 block text-xs font-medium text-zinc-300">
          Preferensi Durasi Klip
        </label>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {DURATION_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={isBusy}
              onClick={() => setPresetId(preset.id)}
              className={`flex flex-col items-start rounded-lg border px-3.5 py-2.5 text-left transition ${
                presetId === preset.id
                  ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                  : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
              }`}
            >
              <span className="text-sm font-semibold">{preset.label}</span>
              <span className="text-[11px] text-zinc-400">{preset.hint}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Upload Progress */}
      {uploadStage !== 'idle' && (
        <div className="mt-5 rounded-xl border border-studio-border bg-studio-elevated p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-200">
              {uploadStage === 'creating' &&
                (mode === 'url'
                  ? 'Membuat proyek impor URL...'
                  : 'Menyiapkan Presigned Upload URL...')}
              {uploadStage === 'uploading' && 'Mengunggah langsung ke Object Storage...'}
              {uploadStage === 'confirming' && 'Memverifikasi file & masuk ke antrean analisis...'}
            </span>
            <span className="font-mono font-semibold text-amber-400">
              {uploadStage === 'uploading' ? `${uploadPercent}%` : uploadStage === 'confirming' ? '100%' : '—'}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-200"
              style={{
                width:
                  uploadStage === 'creating'
                    ? '8%'
                    : uploadStage === 'uploading'
                      ? `${Math.max(8, uploadPercent)}%`
                      : '100%',
              }}
            />
          </div>
        </div>
      )}

      {/* Submit */}
      <div className="mt-6 flex items-center justify-end">
        <button
          type="submit"
          disabled={mode === 'upload' ? !file || isBusy : isBusy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-6 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
        >
          {isBusy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Memproses...
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" />
              {mode === 'url' ? 'Impor & Deteksi Highlight' : 'Unggah & Deteksi Highlight'}
            </>
          )}
        </button>
      </div>
    </form>
  );
}
