'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ProjectDTO, SessionUserDTO } from '@clipper/shared';
import {
  ArrowRight,
  AudioWaveform,
  Cpu,
  KeyRound,
  Loader2,
  Scissors,
} from 'lucide-react';
import { Header } from '@/components/Header';
import { UploadForm } from '@/components/UploadForm';
import { ProjectList } from '@/components/ProjectList';
import { deleteProject, getCurrentUser, listProjects } from '@/lib/api';

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUserDTO | null>(null);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [authChecking, setAuthChecking] = useState(true);
  const [loadingProjects, setLoadingProjects] = useState(true);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const items = await listProjects();
      setProjects(items);
    } catch {
      // Keep dashboard usable
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        const current = await getCurrentUser();
        if (cancelled) return;
        if (!current) {
          router.replace('/login');
          return;
        }
        setUser(current);
        setAuthChecking(false);
        await loadProjects();
      } catch {
        if (!cancelled) {
          router.replace('/login');
        }
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [router, loadProjects]);

  const handleDelete = async (projectId: string) => {
    if (!window.confirm('Hapus proyek ini beserta seluruh file audio & klipnya?')) {
      return;
    }
    try {
      await deleteProject(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
    } catch {
      // Ignore error
    }
  };

  if (authChecking || !user) {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header />
        <div className="flex flex-col items-center justify-center py-28 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          <p className="mt-3 text-sm">Memeriksa sesi akun...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-studio-bg">
      <Header user={user} />

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
        <section className="mb-7 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
              Studio Dashboard
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Unggah audio panjang hingga 200 MB (2 jam) dan kelola klip highlight Anda.
            </p>
          </div>
          <span className="inline-flex w-fit rounded-full border border-studio-border bg-studio-panel px-3 py-1 text-xs text-zinc-400">
            Retensi otomatis 7 hari
          </span>
        </section>

        {/* Strict BYOK gate before uploading */}
        {!user.aiReady ? (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-6 sm:p-8">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
                  <KeyRound className="h-6 w-6" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-amber-100">
                    Kunci AI (BYOK) Wajib Dilengkapi
                  </h2>
                  <p className="mt-1 max-w-xl text-xs leading-relaxed text-amber-200/85">
                    {user.asrSelection === 'faster-whisper' ? (
                      <>
                        Anda menggunakan mode <strong>Self-Hosted Faster-Whisper</strong>.
                        Lengkapi <strong>API key LLM (BYOK)</strong>{' '}
                        {!user.selfHostedAsrAvailable
                          ? 'dan tunggu administrator mengaktifkan Self-Hosted ASR'
                          : ''}{' '}
                        sebelum mengunggah &amp; menganalisis audio.
                      </>
                    ) : (
                      <>
                        Pilih <strong>Self-Hosted Faster-Whisper</strong> (tanpa key Groq) atau
                        masukkan API key{' '}
                        <strong>{!user.hasAsrKey ? 'ASR (Speech-to-Text)' : ''}</strong>
                        {!user.hasAsrKey && !user.hasLlmKey ? ' dan ' : ''}
                        <strong>{!user.hasLlmKey ? 'LLM (Gemini/DeepSeek/OpenAI)' : ''}</strong>{' '}
                        sebelum mulai mengunggah &amp; menganalisis audio.
                      </>
                    )}
                  </p>
                </div>
              </div>

              <Link
                href="/settings/ai"
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
              >
                Atur Kunci AI Sekarang
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        ) : (
          <UploadForm onUploaded={() => void loadProjects()} />
        )}

        {/* Feature highlights strip */}
        <section className="mt-6 grid gap-3 sm:grid-cols-3">
          <div className="flex items-start gap-3 rounded-xl border border-studio-border/80 bg-studio-panel/70 p-4">
            <AudioWaveform className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <h2 className="text-xs font-semibold text-zinc-200">Waveform Pre-Computed</h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                Render instan dari peaks JSON BBC audiowaveform tanpa membebani RAM browser.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 rounded-xl border border-studio-border/80 bg-studio-panel/70 p-4">
            <Cpu className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            <div>
              <h2 className="text-xs font-semibold text-zinc-200">
                Anti-Hallucination Mapping
              </h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                LLM memilih Segment-ID lalu diselaraskan ke jeda hening &amp; padding natural.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 rounded-xl border border-studio-border/80 bg-studio-panel/70 p-4">
            <Scissors className="mt-0.5 h-5 w-5 shrink-0 text-sky-400" />
            <div>
              <h2 className="text-xs font-semibold text-zinc-200">Ekspor Kualitas Asli</h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                Potong langsung dari audio asli dengan fade 150 ms &amp; normalisasi -14 LUFS.
              </p>
            </div>
          </div>
        </section>

        {/* Recent Projects */}
        <section className="mt-12">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-zinc-100">Proyek Saya</h2>
            <span className="text-xs text-zinc-500">{projects.length} proyek</span>
          </div>
          <ProjectList
            projects={projects}
            loading={loadingProjects}
            onDelete={(id) => void handleDelete(id)}
          />
        </section>
      </main>
    </div>
  );
}
