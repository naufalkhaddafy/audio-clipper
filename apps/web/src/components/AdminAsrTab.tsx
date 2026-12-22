'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  FASTER_WHISPER_MODELS,
  type AsrHealthStatusDTO,
  type AsrSelectionMode,
  type FasterWhisperLanguage,
  type SystemAsrSettingsDTO,
} from '@clipper/shared';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Save,
  Server,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  deleteAdminAsrApiKey,
  getAdminAsrSettings,
  saveAdminAsrSettings,
  testAdminAsrHealth,
} from '@/lib/api';

export function AdminAsrTab() {
  const [settings, setSettings] = useState<SystemAsrSettingsDTO | null>(null);
  const [health, setHealth] = useState<AsrHealthStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deletingKey, setDeletingKey] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [asrDefaultProvider, setAsrDefaultProvider] = useState<AsrSelectionMode>('external');
  const [allowSelfHostedAsr, setAllowSelfHostedAsr] = useState(true);
  const [fasterWhisperUrl, setFasterWhisperUrl] = useState('http://whisper-asr:8000');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState('small');
  const [language, setLanguage] = useState<FasterWhisperLanguage>('auto');
  const [vadEnabled, setVadEnabled] = useState(true);

  const applySettings = (dto: SystemAsrSettingsDTO) => {
    setSettings(dto);
    setAsrDefaultProvider(dto.asrDefaultProvider);
    setAllowSelfHostedAsr(dto.allowSelfHostedAsr);
    setFasterWhisperUrl(dto.fasterWhisperUrl);
    setModel(dto.model);
    setLanguage(dto.language);
    setVadEnabled(dto.vadEnabled);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getAdminAsrSettings();
      applySettings(res.settings);
      setHealth(res.health);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat pengaturan ASR global.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveAdminAsrSettings({
        asrDefaultProvider,
        allowSelfHostedAsr,
        fasterWhisperUrl: fasterWhisperUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        model: model.trim(),
        language,
        vadEnabled,
      });
      applySettings(res.settings);
      setHealth(res.health);
      setApiKey('');
      setFeedback({
        type: 'ok',
        text: 'Konfigurasi ASR Self-Hosted global berhasil disimpan.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await testAdminAsrHealth(fasterWhisperUrl.trim());
      setHealth(res);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Tes koneksi gagal.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDeleteKey = async () => {
    if (!window.confirm('Hapus API key opsional Faster-Whisper yang tersimpan?')) return;
    setDeletingKey(true);
    try {
      const updated = await deleteAdminAsrApiKey();
      applySettings(updated);
      setFeedback({ type: 'ok', text: 'API key opsional Faster-Whisper dihapus.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus API key.',
      });
    } finally {
      setDeletingKey(false);
    }
  };

  if (loading || !settings) {
    return (
      <div className="flex items-center justify-center py-16 text-zinc-400">
        <Loader2 className="h-6 w-6 animate-spin text-violet-400" />
        <span className="ml-2 text-xs">Memuat pengaturan ASR global...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-xs ${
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

      {/* Live Health Card */}
      {health && (
        <div
          className={`flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
            health.ok
              ? 'border-emerald-500/30 bg-emerald-500/10'
              : 'border-amber-500/30 bg-amber-500/10'
          }`}
        >
          <div className="flex items-start gap-3">
            <Server
              className={`mt-0.5 h-5 w-5 shrink-0 ${health.ok ? 'text-emerald-400' : 'text-amber-300'}`}
            />
            <div>
              <p className="text-xs font-semibold text-zinc-100">
                Status Service Faster-Whisper:{' '}
                <span className={health.ok ? 'text-emerald-300' : 'text-amber-200'}>
                  {health.ok ? 'ONLINE' : health.status.toUpperCase()}
                </span>
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-300">{health.message}</p>
              {health.ok && (
                <p className="mt-1 font-mono text-[10px] text-zinc-400">
                  model={health.model} • compute={health.computeType} • device={health.device}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-studio-border bg-studio-bg px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wifi className="h-3.5 w-3.5" />}
            Tes Health
          </button>
        </div>
      )}

      {/* Configuration Form */}
      <section className="rounded-2xl border border-studio-border bg-studio-panel p-5 sm:p-6">
        <div className="flex items-start gap-3 border-b border-studio-border pb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-zinc-100">
              Konfigurasi Global Faster-Whisper (Self-Hosted)
            </h2>
            <p className="text-xs text-zinc-400">
              Berjalan opsional pada jaringan internal Docker (<span className="font-mono">cpus: 2</span>,{' '}
              <span className="font-mono">mem_limit: 2g</span>, CPU INT8). External ASR tetap jalan
              normal jika container dihentikan.
            </p>
          </div>
        </div>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          {/* Default Provider */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Provider ASR Default
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'external', label: 'External BYOK' },
                  { id: 'faster-whisper', label: 'Faster-Whisper' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAsrDefaultProvider(opt.id)}
                  className={`rounded-lg border px-3 py-2 text-xs font-medium transition ${
                    asrDefaultProvider === opt.id
                      ? 'border-violet-500/70 bg-violet-500/15 text-violet-200'
                      : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Allow users toggle */}
          <div className="flex flex-col justify-between rounded-xl border border-studio-border bg-studio-elevated/50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200">
                Izinkan Pengguna Memilih Self-Hosted
              </span>
              <input
                type="checkbox"
                checked={allowSelfHostedAsr}
                onChange={(e) => setAllowSelfHostedAsr(e.target.checked)}
                className="h-4 w-4 accent-violet-500"
              />
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">
              Jika aktif, user dapat memilih Self-Hosted Faster-Whisper di{' '}
              <span className="font-mono">/settings/ai</span> tanpa API key Groq.
            </p>
          </div>

          {/* Service Endpoint */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Service Endpoint (Internal Docker)
            </label>
            <input
              type="url"
              value={fasterWhisperUrl}
              onChange={(e) => setFasterWhisperUrl(e.target.value)}
              placeholder="http://whisper-asr:8000"
              className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-violet-500/70"
            />
          </div>

          {/* Optional API key */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-zinc-300">
                API Key Opsional
              </label>
              {settings.hasApiKey && (
                <span className="font-mono text-[10px] text-emerald-300">
                  {settings.apiKeyHint}
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  settings.hasApiKey
                    ? 'Kosongkan untuk mempertahankan key lama'
                    : 'Kosongkan jika tanpa autentikasi'
                }
                className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 pr-10 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500/70"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Model */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Model Faster-Whisper
            </label>
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3 py-2.5 text-xs text-zinc-100 outline-none focus:border-violet-500/70"
            >
              {FASTER_WHISPER_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {/* Default Language */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Bahasa Default
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as FasterWhisperLanguage)}
              className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3 py-2.5 text-xs text-zinc-100 outline-none focus:border-violet-500/70"
            >
              <option value="auto">Auto Detection (Direkomendasikan untuk Campuran AR/ID)</option>
              <option value="ar">Arabic (ar)</option>
              <option value="id">Indonesian (id)</option>
            </select>
          </div>

          {/* VAD Toggle */}
          <div className="sm:col-span-2 flex items-center justify-between rounded-xl border border-studio-border bg-studio-elevated/50 px-4 py-3">
            <div>
              <p className="text-xs font-medium text-zinc-200">Aktifkan Filter VAD (Voice Activity Detection)</p>
              <p className="text-[11px] text-zinc-400">
                Mempercepat CPU pada jeda hening panjang. Matikan bila ada bacaan lembut yang terlewat saat pengujian.
              </p>
            </div>
            <input
              type="checkbox"
              checked={vadEnabled}
              onChange={(e) => setVadEnabled(e.target.checked)}
              className="h-4 w-4 accent-violet-500"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-studio-border pt-4">
          <div>
            {settings.hasApiKey && (
              <button
                type="button"
                disabled={deletingKey}
                onClick={() => void handleDeleteKey()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 py-2 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Hapus API Key
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Simpan Konfigurasi Global
          </button>
        </div>

        {/* Quick Docker Command */}
        <div className="mt-5 rounded-xl border border-studio-border bg-studio-bg p-3.5 text-[11px] text-zinc-400">
          <p className="font-semibold text-zinc-200">Perintah Menyalakan / Menghentikan Container:</p>
          <pre className="mt-1.5 overflow-x-auto font-mono text-[11px] text-amber-300/90">
{`docker compose --profile asr-local up -d --build whisper-asr
docker compose --profile asr-local stop whisper-asr`}
          </pre>
        </div>
      </section>
    </div>
  );
}
