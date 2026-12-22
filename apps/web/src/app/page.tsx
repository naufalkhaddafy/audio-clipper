'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { SessionUserDTO } from '@clipper/shared';
import {
  ArrowRight,
  AudioLines,
  AudioWaveform,
  CheckCircle2,
  Cpu,
  KeyRound,
  Lock,
  Scissors,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  Zap,
} from 'lucide-react';
import { Header } from '@/components/Header';
import { useSystemConfig } from '@/components/SystemConfigProvider';
import { getCurrentUser } from '@/lib/api';

const PIPELINE_CARDS = [
  {
    step: '01',
    icon: UploadCloud,
    title: 'Unggah Langsung',
    desc: 'MP3, WAV, M4A, OGG hingga 200 MB (2 jam) via Presigned PUT URL langsung ke Object Storage.',
  },
  {
    step: '02',
    icon: AudioLines,
    title: 'Transkrip Per Kata',
    desc: 'Groq Whisper menghasilkan transkrip presisi tinggi lengkap dengan word-level timestamps.',
  },
  {
    step: '03',
    icon: Sparkles,
    title: 'Segment-ID Anti-Halusinasi',
    desc: 'LLM pilihanmu hanya memilih ID segmen [S001]—tidak pernah mengarang angka detik mentah.',
  },
  {
    step: '04',
    icon: AudioWaveform,
    title: 'Trim & Ekspor -14 LUFS',
    desc: 'Editor waveform instan dari peaks JSON, lalu potong dari audio asli + fade 150 ms.',
  },
] as const;

export default function LandingPage() {
  const { config } = useSystemConfig();
  const [user, setUser] = useState<SessionUserDTO | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getCurrentUser()
      .then((current) => {
        if (!cancelled) setUser(current);
      })
      .catch(() => {
        // Unauthenticated visitor
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-studio-bg text-zinc-100">
      <Header
        user={user}
        rightSlot={
          !user ? (
            <div className="flex items-center gap-2">
              <Link
                href="/login"
                className="rounded-lg border border-studio-border bg-studio-panel px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
              >
                Masuk
              </Link>
              <Link
                href="/register"
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
              >
                Daftar Gratis
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ) : null
        }
      />

      <main>
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-studio-border/80">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(245,158,11,0.12),transparent_55%)]" />
          <div className="relative mx-auto max-w-6xl px-4 py-20 text-center sm:px-6 sm:py-28">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs font-medium text-amber-300">
              <KeyRound className="h-3.5 w-3.5" />
              Bring Your Own Key (BYOK) • Enkripsi AES-256-GCM
            </div>

            <h1 className="mx-auto max-w-4xl text-4xl font-bold leading-tight tracking-tight text-zinc-50 sm:text-5xl lg:text-6xl">
              Potong Highlight Terbaik dari Audio Panjang{' '}
              <span className="bg-gradient-to-r from-amber-300 via-amber-400 to-emerald-400 bg-clip-text text-transparent">
                dalam Hitungan Menit
              </span>
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-sm leading-relaxed text-zinc-400 sm:text-base">
              Studio AI untuk podcaster, tim kajian, webinar, dan kreator. Pakai API key
              Groq Whisper &amp; LLM favoritmu sendiri (Gemini, DeepSeek, OpenAI, atau
              OpenRouter) tanpa markup biaya token, lengkap dengan editor waveform presisi
              0,1 detik dan ekspor standar broadcast `-14 LUFS`.
            </p>

            <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
              {user ? (
                <Link
                  href={user.aiReady ? '/dashboard' : '/settings/ai'}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-7 py-3.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400 sm:w-auto"
                >
                  {user.aiReady ? 'Buka Studio Dashboard' : 'Lengkapi Kunci AI (BYOK)'}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <>
                  <Link
                    href="/register"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-7 py-3.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400 sm:w-auto"
                  >
                    Mulai Sekarang — Daftar Akun
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                  <Link
                    href="/login"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-studio-border bg-studio-panel px-7 py-3.5 text-sm font-medium text-zinc-100 transition hover:border-zinc-500 hover:bg-studio-elevated sm:w-auto"
                  >
                    Sudah Punya Akun? Masuk
                  </Link>
                </>
              )}
            </div>

            {/* Subtle fake waveform preview */}
            <div className="mx-auto mt-14 max-w-4xl rounded-2xl border border-studio-border bg-studio-panel/90 p-5 text-left shadow-2xl">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                  <span className="ml-2 font-mono text-[11px] text-zinc-400">
                    podcast-episode-42.mp3 • 01:12:40
                  </span>
                </div>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  Skor 94 • Segmen S018–S026
                </span>
              </div>

              <div className="relative flex h-24 items-center gap-1 overflow-hidden rounded-xl border border-studio-border bg-studio-bg px-4">
                {Array.from({ length: 72 }).map((_, i) => {
                  const h = 18 + Math.abs(Math.sin(i * 0.42) * 58 + Math.cos(i * 0.17) * 20);
                  const active = i >= 24 && i <= 49;
                  return (
                    <div
                      key={i}
                      className={`flex-1 rounded-full transition ${
                        active ? 'bg-amber-400' : 'bg-zinc-700/70'
                      }`}
                      style={{ height: `${Math.min(88, Math.round(h))}%` }}
                    />
                  );
                })}
                <div className="pointer-events-none absolute inset-y-0 left-[33%] right-[31%] border-x-2 border-amber-300 bg-amber-500/10" />
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>
                  <strong className="text-amber-300">Hook kuat:</strong> &ldquo;Banyak orang
                  mengira produktivitas itu soal bekerja lebih lama...&rdquo;
                </span>
                <span className="font-mono text-zinc-500">
                  00:14:22.4 – 00:15:18.9 (56,5 dtk)
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Pipeline Section */}
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
          <div className="mb-10 text-center">
            <h2 className="text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
              Pipeline Media Presisi Tinggi
            </h2>
            <p className="mt-2 text-sm text-zinc-400">
              Dirancang dari awal untuk file audio panjang dengan akurasi pemotongan profesional.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PIPELINE_CARDS.map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.step}
                  className="rounded-2xl border border-studio-border bg-studio-panel p-5 transition hover:border-amber-500/40"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="font-mono text-xs font-bold text-zinc-600">
                      {card.step}
                    </span>
                  </div>
                  <h3 className="mt-4 text-sm font-semibold text-zinc-100">{card.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{card.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* BYOK Security Section */}
        <section className="border-y border-studio-border/80 bg-studio-panel/40">
          <div className="mx-auto grid max-w-6xl gap-8 px-4 py-16 sm:px-6 md:grid-cols-2 md:items-center sm:py-20">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                Keamanan BYOK Prioritas Utama
              </div>
              <h2 className="mt-4 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
                Kendali Penuh atas API Key &amp; Biaya AI Kamu
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                Setiap pengguna membawa API key sendiri untuk transkripsi (Groq Whisper) dan
                deteksi highlight (Gemini, DeepSeek, OpenAI, OpenRouter, atau endpoint
                OpenAI-compatible lainnya).
              </p>

              <ul className="mt-6 space-y-3 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    Terenkripsi <strong>AES-256-GCM</strong> di PostgreSQL — tidak pernah
                    disimpan sebagai teks biasa.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    Tidak pernah dikirim ke payload Redis/BullMQ, tidak pernah dicatat di log,
                    dan hanya didekripsi di memori worker saat memproses.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Zap className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    Fitur <strong>Tes Koneksi</strong> langsung sebelum memulai analisis untuk
                    memastikan key &amp; model valid.
                  </span>
                </li>
              </ul>
            </div>

            <div className="rounded-2xl border border-studio-border bg-studio-bg p-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Provider yang Didukung
              </h3>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[
                  { name: 'Groq Whisper', tag: 'ASR • Word-Level' },
                  { name: 'Google Gemini', tag: 'LLM • 2.5 Flash' },
                  { name: 'DeepSeek', tag: 'LLM • OpenAI Compat' },
                  { name: 'OpenAI', tag: 'LLM • GPT-4.1 Mini' },
                  { name: 'OpenRouter', tag: 'LLM • Multi-Model' },
                  { name: 'Custom Endpoint', tag: 'Self-hosted / Proxy' },
                ].map((item) => (
                  <div
                    key={item.name}
                    className="rounded-xl border border-studio-border bg-studio-panel p-3.5"
                  >
                    <p className="text-sm font-semibold text-zinc-100">{item.name}</p>
                    <p className="mt-0.5 font-mono text-[10px] text-amber-300/90">
                      {item.tag}
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-5 flex items-center gap-2 rounded-xl border border-studio-border/80 bg-studio-elevated/60 px-3.5 py-2.5 text-xs text-zinc-400">
                <Cpu className="h-4 w-4 shrink-0 text-sky-400" />
                <span>
                  Bebas ganti model &amp; provider kapan saja langsung dari halaman Pengaturan
                  Kunci AI.
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="mx-auto max-w-4xl px-4 py-16 text-center sm:px-6 sm:py-20">
          <Scissors className="mx-auto h-8 w-8 text-amber-400" />
          <h2 className="mt-4 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
            Siap Mengubah Rekaman Panjang Jadi Klip Berkualitas?
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-zinc-400">
            Buat akun dalam hitungan detik, masukkan API key BYOK milikmu, dan mulai hasilkan
            klip highlight pertama hari ini.
          </p>
          <div className="mt-7 flex justify-center gap-3">
            <Link
              href={user ? '/dashboard' : '/register'}
              className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-6 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400"
            >
              {user ? 'Masuk ke Dashboard' : 'Daftar Akun Sekarang'}
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-studio-border/80 py-6 text-center text-xs text-zinc-500">
        {config.siteTitle} • Retensi file otomatis 7 hari • Akses media eksklusif via Presigned URL
      </footer>
    </div>
  );
}
