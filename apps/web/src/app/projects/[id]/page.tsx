'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { ProjectDTO, SessionUserDTO } from '@clipper/shared';
import { AlertCircle, ArrowLeft, Loader2 } from 'lucide-react';
import { Header } from '@/components/Header';
import { ProcessingTracker } from '@/components/ProcessingTracker';
import { EditorWorkspace } from '@/components/EditorWorkspace';
import { getCurrentUser, getEditorData, getProject } from '@/lib/api';
import type { EditorDataDTO } from '@/lib/types';

export default function ProjectWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const projectId = params?.id;

  const [user, setUser] = useState<SessionUserDTO | null>(null);
  const [project, setProject] = useState<ProjectDTO | null>(null);
  const [editorData, setEditorData] = useState<EditorDataDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadEditor = useCallback(async (id: string) => {
    try {
      const data = await getEditorData(id);
      setProject(data.project);
      setEditorData(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data editor.');
    }
  }, []);

  useEffect(() => {
    if (!projectId) return;

    let cancelled = false;
    const loadInitial = async () => {
      try {
        const current = await getCurrentUser();
        if (cancelled) return;
        if (!current) {
          router.replace('/login');
          return;
        }
        setUser(current);

        const proj = await getProject(projectId);
        if (cancelled) return;
        setProject(proj);

        if (proj.status === 'READY') {
          const data = await getEditorData(projectId);
          if (cancelled) return;
          setEditorData(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Proyek tidak ditemukan.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadInitial();

    return () => {
      cancelled = true;
    };
  }, [projectId, router]);

  if (loading) {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header />
        <div className="flex flex-col items-center justify-center py-28 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          <p className="mt-3 text-sm">Memuat workspace proyek...</p>
        </div>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header />
        <div className="mx-auto max-w-lg px-4 py-20 text-center">
          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6">
            <AlertCircle className="mx-auto h-9 w-9 text-rose-400" />
            <h1 className="mt-3 text-base font-semibold text-zinc-100">
              Proyek Tidak Dapat Dimuat
            </h1>
            <p className="mt-1.5 text-xs text-rose-200/90">
              {error ?? 'Proyek tidak ditemukan atau sudah kedaluwarsa.'}
            </p>
            <Link
              href="/dashboard"
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-studio-elevated px-4 py-2 text-xs font-medium text-zinc-100 ring-1 ring-studio-border transition hover:bg-zinc-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Kembali ke Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (project.status === 'READY' && editorData) {
    return <EditorWorkspace initialData={editorData} user={user} />;
  }

  return (
    <div className="min-h-screen bg-studio-bg">
      <Header user={user} />
      <ProcessingTracker
        project={project}
        onReady={() => {
          if (projectId) void loadEditor(projectId);
        }}
      />
    </div>
  );
}
