'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  AdminExportDTO,
  AdminOverviewDTO,
  AdminProjectDTO,
  AdminUserDTO,
  SessionUserDTO,
  UserRole,
} from '@clipper/shared';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  FileAudio2,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { Header } from '@/components/Header';
import { AdminAsrTab } from '@/components/AdminAsrTab';
import { AdminSystemTab } from '@/components/AdminSystemTab';
import {
  deleteAdminProject,
  deleteAdminUser,
  getAdminOverview,
  getCurrentUser,
  listAdminExports,
  listAdminProjects,
  listAdminUsers,
  updateAdminUserRole,
} from '@/lib/api';
import {
  STATUS_LABELS,
  formatBytes,
  formatDurationLabel,
  getStatusBadgeTone,
} from '@/lib/format';

type AdminTab = 'overview' | 'users' | 'content' | 'asr' | 'system';

export default function AdminPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUserDTO | null>(null);
  const [authState, setAuthState] = useState<'loading' | 'forbidden' | 'ready'>('loading');
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');

  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [users, setUsers] = useState<AdminUserDTO[]>([]);
  const [projects, setProjects] = useState<AdminProjectDTO[]>([]);
  const [exportsList, setExportsList] = useState<AdminExportDTO[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [ov, us, pr, ex] = await Promise.all([
        getAdminOverview(),
        listAdminUsers(),
        listAdminProjects(),
        listAdminExports(),
      ]);
      setOverview(ov);
      setUsers(us);
      setProjects(pr);
      setExportsList(ex);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat data admin.',
      });
    } finally {
      setRefreshing(false);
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
        if (current.role !== 'admin') {
          setAuthState('forbidden');
          return;
        }
        setAuthState('ready');
        await loadAll();
      } catch {
        if (!cancelled) router.replace('/login');
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [router, loadAll]);

  const handleToggleRole = async (target: AdminUserDTO) => {
    const nextRole: UserRole = target.role === 'admin' ? 'user' : 'admin';
    const label = nextRole === 'admin' ? 'Administrator' : 'User biasa';
    if (!window.confirm(`Ubah role "${target.email}" menjadi ${label}?`)) {
      return;
    }

    setFeedback(null);
    try {
      await updateAdminUserRole(target.id, nextRole);
      setFeedback({
        type: 'ok',
        text: `Role ${target.email} berhasil diubah menjadi ${label}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah role pengguna.',
      });
    }
  };

  const handleDeleteUser = async (target: AdminUserDTO) => {
    if (
      !window.confirm(
        `Hapus akun "${target.email}" beserta seluruh proyek & file storage miliknya? Tindakan ini tidak dapat dibatalkan.`,
      )
    ) {
      return;
    }

    setFeedback(null);
    try {
      await deleteAdminUser(target.id);
      setFeedback({ type: 'ok', text: `Akun ${target.email} berhasil dihapus.` });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus akun.',
      });
    }
  };

  const handleDeleteProject = async (proj: AdminProjectDTO) => {
    if (
      !window.confirm(`Hapus paksa proyek "${proj.title}" milik ${proj.ownerEmail}?`)
    ) {
      return;
    }

    setFeedback(null);
    try {
      await deleteAdminProject(proj.id);
      setFeedback({ type: 'ok', text: `Proyek "${proj.title}" berhasil dihapus.` });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus proyek.',
      });
    }
  };

  if (authState === 'loading') {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header user={user} />
        <div className="flex flex-col items-center justify-center py-28 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin text-violet-400" />
          <p className="mt-3 text-sm">Memverifikasi akses administrator...</p>
        </div>
      </div>
    );
  }

  if (authState === 'forbidden') {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header user={user} />
        <div className="mx-auto max-w-md px-4 py-24 text-center">
          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-7">
            <ShieldAlert className="mx-auto h-10 w-10 text-rose-400" />
            <h1 className="mt-3 text-lg font-semibold text-zinc-100">Akses Ditolak (403)</h1>
            <p className="mt-1.5 text-xs text-zinc-300">
              Halaman ini hanya dapat diakses oleh akun dengan role{' '}
              <span className="font-mono text-violet-300">admin</span>.
            </p>
            <Link
              href="/dashboard"
              className="mt-5 inline-flex items-center rounded-xl bg-studio-elevated px-4 py-2 text-xs font-medium text-zinc-100 ring-1 ring-studio-border transition hover:bg-zinc-700"
            >
              Kembali ke Studio Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const filteredProjects =
    statusFilter === 'ALL'
      ? projects
      : projects.filter((p) => p.status === statusFilter);

  return (
    <div className="min-h-screen bg-studio-bg pb-16">
      <Header user={user} />

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6">
        {/* Title bar */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-500/15 px-3 py-0.5 text-[11px] font-semibold text-violet-200">
              <ShieldCheck className="h-3.5 w-3.5" />
              Panel Administrator
            </div>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-50">
              Manajemen Sistem &amp; Pengguna
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Pantau pengguna, kesiapan BYOK (tanpa ekspos API key), antrean Redis BullMQ, dan
              seluruh proyek audio.
            </p>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-studio-border bg-studio-panel px-4 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Segarkan Data
          </button>
        </div>

        {feedback && (
          <div
            className={`mb-5 flex items-start gap-2 rounded-xl border px-4 py-3 text-xs ${
              feedback.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Tabs */}
        <div className="mb-6 flex flex-wrap gap-2 border-b border-studio-border pb-3">
          {(
            [
              { id: 'overview', label: 'Ringkasan & Antrean', icon: Activity },
              { id: 'users', label: `Pengguna (${users.length})`, icon: Users },
              {
                id: 'content',
                label: `Proyek & Ekspor (${projects.length})`,
                icon: FileAudio2,
              },
              {
                id: 'asr',
                label: 'ASR Self-Hosted',
                icon: Server,
              },
              {
                id: 'system',
                label: 'Konfigurasi Sistem',
                icon: Settings,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  if (tab.id === 'overview' || tab.id === 'users' || tab.id === 'content') {
                    void loadAll();
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                  activeTab === tab.id
                    ? 'bg-violet-500/20 text-violet-200 ring-1 ring-violet-500/50'
                    : 'bg-studio-panel text-zinc-400 ring-1 ring-studio-border hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Overview */}
        {activeTab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-studio-border bg-studio-panel p-5">
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="text-xs">Total Pengguna</span>
                  <Users className="h-4 w-4 text-violet-400" />
                </div>
                <p className="mt-2 font-mono text-3xl font-bold text-zinc-50">
                  {overview.users.total}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {overview.users.admins} administrator terdaftar
                </p>
              </div>

              <div className="rounded-2xl border border-studio-border bg-studio-panel p-5">
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="text-xs">Pengguna BYOK Siap</span>
                  <KeyRound className="h-4 w-4 text-emerald-400" />
                </div>
                <p className="mt-2 font-mono text-3xl font-bold text-emerald-300">
                  {overview.users.byokReady}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  ASR aktif (BYOK / Self-Hosted) + LLM key siap
                </p>
              </div>

              <div className="rounded-2xl border border-studio-border bg-studio-panel p-5">
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="text-xs">Total Proyek Audio</span>
                  <FileAudio2 className="h-4 w-4 text-amber-400" />
                </div>
                <p className="mt-2 font-mono text-3xl font-bold text-zinc-50">
                  {overview.projects.total}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {overview.projects.byStatus.READY ?? 0} siap •{' '}
                  {overview.projects.byStatus.FAILED ?? 0} gagal
                </p>
              </div>

              <div className="rounded-2xl border border-studio-border bg-studio-panel p-5">
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="text-xs">Storage Terpakai</span>
                  <HardDrive className="h-4 w-4 text-sky-400" />
                </div>
                <p className="mt-2 font-mono text-3xl font-bold text-zinc-50">
                  {formatBytes(overview.projects.storageBytes + overview.exports.storageBytes)}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {overview.exports.total} total job ekspor ({overview.exports.ready} siap)
                </p>
              </div>
            </div>

            {/* Dual Queue Live Telemetry */}
            <div className="grid gap-4 md:grid-cols-2">
              {(
                [
                  {
                    name: 'queue-analyze',
                    title: 'Antrean Analisis Berat (ASR + LLM + Snapping)',
                    stats: overview.queues.analyze,
                  },
                  {
                    name: 'queue-export',
                    title: 'Antrean Ekspor Cepat (FFmpeg -14 LUFS + ZIP)',
                    stats: overview.queues.export,
                  },
                ] as const
              ).map((q) => (
                <div
                  key={q.name}
                  className="rounded-2xl border border-studio-border bg-studio-panel p-5"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-mono text-xs font-semibold text-amber-300">
                        {q.name}
                      </span>
                      <p className="mt-0.5 text-xs text-zinc-400">{q.title}</p>
                    </div>
                    <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  </div>

                  <div className="mt-4 grid grid-cols-5 gap-2 text-center font-mono">
                    {[
                      { label: 'Wait', val: q.stats.waiting, cls: 'text-sky-300' },
                      { label: 'Active', val: q.stats.active, cls: 'text-amber-300' },
                      { label: 'Delay', val: q.stats.delayed, cls: 'text-zinc-300' },
                      { label: 'Done', val: q.stats.completed, cls: 'text-emerald-300' },
                      { label: 'Fail', val: q.stats.failed, cls: 'text-rose-300' },
                    ].map((s) => (
                      <div
                        key={s.label}
                        className="rounded-xl border border-studio-border bg-studio-bg py-2.5"
                      >
                        <p className={`text-lg font-bold ${s.cls}`}>{s.val}</p>
                        <p className="text-[10px] text-zinc-500">{s.label}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab 2: Users */}
        {activeTab === 'users' && (
          <div className="overflow-x-auto rounded-2xl border border-studio-border bg-studio-panel">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="border-b border-studio-border bg-studio-elevated/60 text-[11px] uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Pengguna</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status BYOK</th>
                  <th className="px-4 py-3">Proyek / Ekspor</th>
                  <th className="px-4 py-3">Storage</th>
                  <th className="px-4 py-3">Terdaftar</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-studio-border/60">
                {users.map((u) => {
                  const isSelf = u.id === user?.id;
                  return (
                    <tr key={u.id} className="hover:bg-studio-elevated/40">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-zinc-100">
                          {u.displayName ?? '—'}{' '}
                          {isSelf && (
                            <span className="ml-1 text-[10px] text-amber-400">(Anda)</span>
                          )}
                        </p>
                        <p className="font-mono text-[11px] text-zinc-400">{u.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                            u.role === 'admin'
                              ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                              : 'border-zinc-600 bg-zinc-800 text-zinc-300'
                          }`}
                        >
                          {u.role}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1">
                          <span
                            className={`text-[11px] ${
                              u.asrReady
                                ? 'text-emerald-300'
                                : u.asrSelection === 'faster-whisper'
                                  ? 'text-rose-300'
                                  : 'text-zinc-500'
                            }`}
                          >
                            ASR:{' '}
                            {u.asrSelection === 'faster-whisper'
                              ? u.asrReady
                                ? `Self-Hosted (${u.activeAsrModel ?? 'small'})`
                                : 'Self-Hosted nonaktif'
                              : u.hasAsrKey
                                ? `${u.activeAsrProvider === 'groq' ? 'Groq' : 'Custom'} (${u.activeAsrModel ?? u.asrModel ?? 'Aktif'})`
                                : 'Belum diisi'}
                          </span>
                          <span
                            className={`text-[11px] ${u.hasLlmKey ? 'text-emerald-300' : 'text-zinc-500'}`}
                          >
                            LLM:{' '}
                            {u.hasLlmKey
                              ? `${u.llmModel ?? 'Aktif'}${u.llmVerifiedAt ? ' (terverifikasi)' : ''}`
                              : 'Belum diisi'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-300">
                        {u.projectCount} / {u.exportCount}
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-300">
                        {formatBytes(u.storageBytes)}
                      </td>
                      <td className="px-4 py-3 text-zinc-400">
                        {new Date(u.createdAt).toLocaleDateString('id-ID')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isSelf && u.role === 'admin'}
                            onClick={() => void handleToggleRole(u)}
                            className="rounded-lg border border-studio-border bg-studio-elevated px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-violet-500/50 hover:text-violet-200 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {u.role === 'admin' ? 'Jadikan User' : 'Jadikan Admin'}
                          </button>
                          <button
                            type="button"
                            disabled={isSelf}
                            onClick={() => void handleDeleteUser(u)}
                            title="Hapus akun"
                            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 3: Projects & Exports */}
        {activeTab === 'content' && (
          <div className="space-y-6">
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  Semua Proyek Audio ({filteredProjects.length})
                </h2>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-lg border border-studio-border bg-studio-panel px-3 py-1.5 text-xs text-zinc-200 outline-none"
                >
                  <option value="ALL">Semua Status</option>
                  {Object.entries(STATUS_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-studio-border bg-studio-panel">
                <table className="w-full min-w-[820px] text-left text-xs">
                  <thead className="border-b border-studio-border bg-studio-elevated/60 text-[11px] uppercase tracking-wider text-zinc-400">
                    <tr>
                      <th className="px-4 py-3">Proyek</th>
                      <th className="px-4 py-3">Pemilik</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Ukuran / Durasi</th>
                      <th className="px-4 py-3">Highlight</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-studio-border/60">
                    {filteredProjects.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-zinc-500">
                          Belum ada proyek pada filter ini.
                        </td>
                      </tr>
                    ) : (
                      filteredProjects.map((p) => (
                        <tr key={p.id} className="hover:bg-studio-elevated/40">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-zinc-100">{p.title}</p>
                            <p className="truncate font-mono text-[10px] text-zinc-500">
                              {p.originalFilename}
                            </p>
                            {p.errorMessage && (
                              <p className="mt-1 max-w-xs text-[11px] text-rose-300">
                                {p.errorMessage}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                            {p.ownerEmail ?? '—'}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${getStatusBadgeTone(p.status)}`}
                            >
                              {STATUS_LABELS[p.status]} ({p.progressPercent}%)
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-zinc-300">
                            {formatBytes(p.fileSizeBytes)} •{' '}
                            {formatDurationLabel(p.durationSeconds)}
                          </td>
                          <td className="px-4 py-3 font-mono text-zinc-300">
                            {p.highlightCount} klip
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => void handleDeleteProject(p)}
                              title="Hapus proyek"
                              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Exports history */}
            <div>
              <h2 className="mb-3 text-sm font-semibold text-zinc-100">
                Riwayat Job Ekspor Terbaru ({exportsList.length})
              </h2>
              <div className="overflow-x-auto rounded-2xl border border-studio-border bg-studio-panel">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead className="border-b border-studio-border bg-studio-elevated/60 text-[11px] uppercase tracking-wider text-zinc-400">
                    <tr>
                      <th className="px-4 py-3">Proyek</th>
                      <th className="px-4 py-3">Pemilik</th>
                      <th className="px-4 py-3">Tipe / Format</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Ukuran</th>
                      <th className="px-4 py-3">Dibuat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-studio-border/60">
                    {exportsList.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-zinc-500">
                          Belum ada job ekspor.
                        </td>
                      </tr>
                    ) : (
                      exportsList.map((e) => (
                        <tr key={e.id} className="hover:bg-studio-elevated/40">
                          <td className="px-4 py-3 font-medium text-zinc-100">
                            {e.projectTitle}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                            {e.ownerEmail ?? '—'}
                          </td>
                          <td className="px-4 py-3 font-mono uppercase text-zinc-300">
                            {e.exportType} • {e.format}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                            {e.status}
                          </td>
                          <td className="px-4 py-3 font-mono text-zinc-300">
                            {e.fileSizeBytes !== null ? formatBytes(e.fileSizeBytes) : '—'}
                          </td>
                          <td className="px-4 py-3 text-zinc-400">
                            {new Date(e.createdAt).toLocaleString('id-ID')}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Tab 4: Global Self-Hosted Faster-Whisper ASR */}
        {activeTab === 'asr' && <AdminAsrTab />}

        {/* Tab 5: Global System Configuration (branding & theme) */}
        {activeTab === 'system' && <AdminSystemTab />}
      </main>
    </div>
  );
}
