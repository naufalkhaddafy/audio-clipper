'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ASR_MODEL_OPTIONS,
  ASR_PROVIDER_PRESETS,
  LLM_PROVIDER_PRESETS,
  type AiSettingsDTO,
  type AiTestResultDTO,
  type AsrProviderType,
  type AsrSelectionMode,
  type SessionUserDTO,
} from '@clipper/shared';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
} from 'lucide-react';
import { Header } from '@/components/Header';
import {
  activateLlmKey,
  createLlmKey,
  deleteAiKey,
  deleteLlmKey,
  getAiSettings,
  getCurrentUser,
  revealLlmKey,
  saveAiSettings,
  testAiSettings,
} from '@/lib/api';

export default function AiSettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUserDTO | null>(null);
  const [settings, setSettings] = useState<AiSettingsDTO | null>(null);
  const [loading, setLoading] = useState(true);

  // ASR Form state
  const [asrSelection, setAsrSelection] = useState<AsrSelectionMode>('external');
  const [asrProvider, setAsrProvider] = useState<AsrProviderType>('groq');
  const [asrBaseUrl, setAsrBaseUrl] = useState('https://api.groq.com/openai/v1');
  const [asrModel, setAsrModel] = useState('whisper-large-v3-turbo');
  const [asrApiKey, setAsrApiKey] = useState('');
  const [showAsrKey, setShowAsrKey] = useState(false);

  // LLM Form state
  const [llmBaseUrl, setLlmBaseUrl] = useState(
    'https://generativelanguage.googleapis.com/v1beta/openai/',
  );
  const [llmModel, setLlmModel] = useState('gemini-2.5-flash');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [llmKeyLabel, setLlmKeyLabel] = useState('');
  const [selectedLlmKeyId, setSelectedLlmKeyId] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState<string | null>(null);

  // Action feedback
  const [saving, setSaving] = useState<'asr' | 'llm' | null>(null);
  const [testing, setTesting] = useState<'asr' | 'llm' | null>(null);
  const [deleting, setDeleting] = useState<'asr' | 'llm' | null>(null);
  const [asrTestResult, setAsrTestResult] = useState<AiTestResultDTO | null>(null);
  const [llmTestResult, setLlmTestResult] = useState<AiTestResultDTO | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const syncFromSettings = (dto: AiSettingsDTO) => {
    setSettings(dto);
    setAsrSelection(dto.asrSelection);
    setAsrProvider(dto.asr.provider);
    setAsrBaseUrl(dto.asr.baseUrl);
    setAsrModel(dto.asr.model);
    setLlmBaseUrl(dto.llm.baseUrl);
    setLlmModel(dto.llm.model);
    setUser((prev) =>
      prev
        ? {
            ...prev,
            asrSelection: dto.asrSelection,
            selfHostedAsrAvailable: dto.selfHostedAsr.enabled,
            hasAsrKey: dto.asr.hasKey,
            hasLlmKey: dto.llm.hasKey,
            aiReady: dto.aiReady,
          }
        : prev,
    );
  };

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

        const loaded = await getAiSettings();
        if (!cancelled) {
          syncFromSettings(loaded);
        }
      } catch (err) {
        if (!cancelled) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Gagal memuat pengaturan kunci AI.',
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleSave = async (target: 'asr' | 'llm') => {
    setFeedback(null);
    setSaving(target);
    try {
      const payload =
        target === 'asr'
          ? {
              asrSelection,
              asr: {
                provider: asrProvider,
                baseUrl: asrBaseUrl.trim(),
                model: asrModel.trim(),
                ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}),
              },
            }
          : {
              llm: {
                baseUrl: llmBaseUrl.trim(),
                model: llmModel.trim(),
                ...(llmApiKey.trim() ? { apiKey: llmApiKey.trim() } : {}),
              },
            };

      const updated = await saveAiSettings(payload);
      syncFromSettings(updated);
      if (target === 'asr') {
        setAsrApiKey('');
        setAsrTestResult(null);
      } else {
        setLlmApiKey('');
        setLlmTestResult(null);
      }
      setFeedback({
        type: 'ok',
        text: `Pengaturan ${target === 'asr' ? 'ASR' : 'LLM'} berhasil dienkripsi & disimpan.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.',
      });
    } finally {
      setSaving(null);
    }
  };

  const handleTest = async (target: 'asr' | 'llm') => {
    setFeedback(null);
    setTesting(target);
    try {
      const result = await testAiSettings(
        target === 'asr'
          ? {
              target: 'asr',
              baseUrl: asrBaseUrl.trim(),
              model: asrModel.trim(),
              ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}),
            }
          : {
              target: 'llm',
              ...(selectedLlmKeyId ? { keyId: selectedLlmKeyId } : {}),
              baseUrl: llmBaseUrl.trim(),
              model: llmModel.trim(),
              ...(llmApiKey.trim() ? { apiKey: llmApiKey.trim() } : {}),
            },
      );

      if (target === 'asr') {
        setAsrTestResult(result);
      } else {
        setLlmTestResult(result);
      }

      if (result.ok && !(target === 'asr' ? asrApiKey.trim() : llmApiKey.trim())) {
        const refreshed = await getAiSettings();
        syncFromSettings(refreshed);
      }
    } catch (err) {
      const fallback: AiTestResultDTO = {
        target,
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Tes koneksi gagal.',
      };
      if (target === 'asr') setAsrTestResult(fallback);
      else setLlmTestResult(fallback);
    } finally {
      setTesting(null);
    }
  };

  const handleRevealLlmKey = async () => {
    setRevealing(true);
    setFeedback(null);
    try {
      const key = await revealLlmKey();
      setLlmApiKey(key);
      setShowLlmKey(true);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengambil API key tersimpan.',
      });
    } finally {
      setRevealing(false);
    }
  };

  const handleAddLlmKey = async () => {
    setFeedback(null);
    setKeyBusy('add');
    try {
      if (!llmApiKey.trim()) {
        throw new Error('Isi API key dulu untuk menambah key baru.');
      }
      const updated = await createLlmKey({
        label: llmKeyLabel.trim() || llmModel.trim() || 'LLM Key',
        baseUrl: llmBaseUrl.trim(),
        model: llmModel.trim(),
        apiKey: llmApiKey.trim(),
        activate: true,
      });
      syncFromSettings(updated);
      setLlmApiKey('');
      setLlmKeyLabel('');
      setSelectedLlmKeyId(null);
      setLlmTestResult(null);
      setFeedback({ type: 'ok', text: 'Key LLM baru disimpan & diaktifkan.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambah key LLM.',
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleActivateKey = async (id: string) => {
    setFeedback(null);
    setKeyBusy(`act-${id}`);
    try {
      const updated = await activateLlmKey(id);
      syncFromSettings(updated);
      setSelectedLlmKeyId(null);
      const active = updated.llmKeys.find((k) => k.id === id);
      if (active) {
        setLlmBaseUrl(active.baseUrl);
        setLlmModel(active.model);
      }
      setFeedback({ type: 'ok', text: 'Key aktif diganti.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengganti key aktif.',
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleRevealKeyById = async (id: string) => {
    setFeedback(null);
    setKeyBusy(`rev-${id}`);
    try {
      const key = await revealLlmKey(id);
      setLlmApiKey(key);
      setShowLlmKey(true);
      setSelectedLlmKeyId(id);
      const row = settings?.llmKeys.find((k) => k.id === id);
      if (row) {
        setLlmBaseUrl(row.baseUrl);
        setLlmModel(row.model);
        setLlmKeyLabel(row.label);
      }
      setFeedback({ type: 'ok', text: 'Key ditampilkan di form — bisa diedit lalu Simpan.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengambil key.',
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleDeleteKey = async (id: string) => {
    if (!window.confirm('Hapus key LLM ini?')) return;
    setFeedback(null);
    setKeyBusy(`del-${id}`);
    try {
      const updated = await deleteLlmKey(id);
      syncFromSettings(updated);
      if (selectedLlmKeyId === id) setSelectedLlmKeyId(null);
      setFeedback({ type: 'ok', text: 'Key LLM dihapus.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus key.',
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleDelete = async (target: 'asr' | 'llm') => {
    if (
      !window.confirm(
        `Hapus API key ${target === 'asr' ? 'ASR (Groq)' : 'LLM'} yang tersimpan?`,
      )
    ) {
      return;
    }

    setDeleting(target);
    setFeedback(null);
    try {
      const updated = await deleteAiKey(target);
      syncFromSettings(updated);
      if (target === 'asr') setAsrTestResult(null);
      else setLlmTestResult(null);
      setFeedback({
        type: 'ok',
        text: `API key ${target === 'asr' ? 'ASR (Groq)' : 'LLM'} berhasil dihapus.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus API key.',
      });
    } finally {
      setDeleting(null);
    }
  };

  const activeAsrPreset =
    ASR_PROVIDER_PRESETS.find(
      (p) => p.baseUrl && asrBaseUrl.replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, ''),
    ) ?? ASR_PROVIDER_PRESETS[ASR_PROVIDER_PRESETS.length - 1]!;

  const activePresetId =
    LLM_PROVIDER_PRESETS.find(
      (p) => p.baseUrl && llmBaseUrl.replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, ''),
    )?.id ?? 'custom';

  if (loading || !user || !settings) {
    return (
      <div className="min-h-screen bg-studio-bg">
        <Header user={user} />
        <div className="flex flex-col items-center justify-center py-28 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          <p className="mt-3 text-sm">Memuat pengaturan kunci AI...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-studio-bg pb-16">
      <Header user={user} />

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              href="/dashboard"
              className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Kembali ke Studio Dashboard
            </Link>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-50">
              Pengaturan Kunci AI (BYOK)
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Wajib diisi sebelum memproses audio. Seluruh key dienkripsi dengan{' '}
              <strong className="text-zinc-200">AES-256-GCM</strong> di server.
            </p>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
              settings.aiReady
                ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {settings.aiReady ? 'Siap Digunakan (2/2 Key)' : 'Belum Lengkap'}
          </span>
        </div>

        {feedback && (
          <div
            className={`mb-6 flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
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

        <div className="space-y-6">
          {/* Card 1: ASR (OpenAI-Compatible: Groq, OpenAI, Speaches/Lokal, Custom) */}
          <section className="rounded-2xl border border-studio-border bg-studio-panel p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-studio-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
                  <KeyRound className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-zinc-100">
                    1. ASR — Transkripsi Audio (OpenAI-Compatible)
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Mendukung Groq Whisper, OpenAI Whisper, Speaches/faster-whisper lokal,
                    atau endpoint kustom <span className="font-mono">/audio/transcriptions</span>.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {settings.asr.hasKey ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                    Tersimpan: {settings.asr.keyHint}
                  </span>
                ) : (
                  <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-300">
                    Belum Diisi
                  </span>
                )}
              </div>
            </div>

            {/* Mode selector: External BYOK ASR vs Self-Hosted Faster-Whisper */}
            <div className="mt-5">
              <label className="mb-2 block text-xs font-medium text-zinc-300">
                Pilih Sumber ASR
              </label>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setAsrSelection('external')}
                  className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition ${
                    asrSelection === 'external'
                      ? 'border-sky-500/70 bg-sky-500/10 text-sky-100'
                      : 'border-studio-border bg-studio-elevated/60 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  <span className="text-xs font-semibold">External ASR API (BYOK)</span>
                  <span className="mt-0.5 text-[11px] text-zinc-400">
                    Groq Whisper, OpenAI, atau endpoint OpenAI-compatible milik sendiri.
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!settings.selfHostedAsr.enabled}
                  onClick={() => setAsrSelection('faster-whisper')}
                  className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    asrSelection === 'faster-whisper'
                      ? 'border-emerald-500/70 bg-emerald-500/10 text-emerald-100'
                      : 'border-studio-border bg-studio-elevated/60 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-xs font-semibold">Self-Hosted Faster-Whisper</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        !settings.selfHostedAsr.enabled
                          ? 'bg-zinc-700 text-zinc-400'
                          : settings.selfHostedAsr.available
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {!settings.selfHostedAsr.enabled
                        ? 'Nonaktif'
                        : settings.selfHostedAsr.available
                          ? 'Online'
                          : 'Offline'}
                    </span>
                  </div>
                  <span className="mt-0.5 text-[11px] text-zinc-400">
                    Tanpa kuota &amp; tanpa API key Groq • model{' '}
                    <span className="font-mono">{settings.selfHostedAsr.model}</span> (Arab /
                    Indonesia / Auto).
                  </span>
                </button>
              </div>
            </div>

            {asrSelection === 'faster-whisper' ? (
              <div className="mt-4 space-y-4 rounded-xl border border-studio-border bg-studio-bg/60 p-4">
                <p className="text-xs leading-relaxed text-zinc-300">
                  Mode ini menggunakan server lokal <strong>Faster-Whisper (CPU INT8)</strong>{' '}
                  yang dikelola administrator. Anda cukup mengisi <strong>API key LLM</strong>{' '}
                  di kartu 2 di bawah untuk analisis highlight.
                </p>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
                  <span>
                    Model: <strong className="font-mono text-zinc-200">{settings.selfHostedAsr.model}</strong>
                  </span>
                  <span>•</span>
                  <span>
                    Bahasa default:{' '}
                    <strong className="font-mono text-zinc-200">
                      {settings.selfHostedAsr.defaultLanguage}
                    </strong>
                  </span>
                  <span>•</span>
                  <span>
                    Status:{' '}
                    <strong
                      className={
                        settings.selfHostedAsr.available ? 'text-emerald-300' : 'text-amber-300'
                      }
                    >
                      {settings.selfHostedAsr.available ? 'Siap digunakan' : 'Container belum aktif'}
                    </strong>
                  </span>
                </div>
              </div>
            ) : (
            <>
            {/* Quick ASR Presets */}
            <div className="mt-5">
              <label className="mb-2 block text-xs font-medium text-zinc-300">
                Preset Cepat Provider ASR
              </label>
              <div className="flex flex-wrap gap-2">
                {ASR_PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setAsrProvider(preset.provider);
                      if (preset.baseUrl) setAsrBaseUrl(preset.baseUrl);
                      if (preset.defaultModel) setAsrModel(preset.defaultModel);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      activeAsrPreset.id === preset.id
                        ? 'border-sky-500/70 bg-sky-500/15 text-sky-200'
                        : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">
                    ASR API Key
                  </label>
                  {activeAsrPreset.keyHintUrl && (
                    <a
                      href={activeAsrPreset.keyHintUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300"
                    >
                      {activeAsrPreset.keyHintLabel}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showAsrKey ? 'text' : 'password'}
                    value={asrApiKey}
                    onChange={(e) => setAsrApiKey(e.target.value)}
                    placeholder={
                      settings.asr.hasKey
                        ? 'Kosongkan untuk mempertahankan key tersimpan'
                        : activeAsrPreset.keyPlaceholder
                    }
                    className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 pr-10 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-500/70"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAsrKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    aria-label="Tampilkan ASR API key"
                  >
                    {showAsrKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Nama Model ASR
                </label>
                <input
                  type="text"
                  value={asrModel}
                  onChange={(e) => setAsrModel(e.target.value)}
                  placeholder="whisper-large-v3-turbo / whisper-1"
                  className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-amber-500/70"
                />
                {activeAsrPreset.id === 'groq' && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {ASR_MODEL_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAsrModel(opt.id)}
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] transition ${
                          asrModel === opt.id
                            ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                            : 'border-studio-border bg-studio-bg text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {opt.id}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Base URL (OpenAI-Compatible)
                </label>
                <input
                  type="url"
                  value={asrBaseUrl}
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setAsrBaseUrl(nextUrl);
                    setAsrProvider(
                      nextUrl.toLowerCase().includes('api.groq.com')
                        ? 'groq'
                        : 'openai-compatible',
                    );
                  }}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-amber-500/70"
                />
              </div>
            </div>

            {asrTestResult && (
              <div
                className={`mt-4 flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                  asrTestResult.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                }`}
              >
                {asrTestResult.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                )}
                <span>{asrTestResult.message}</span>
              </div>
            )}
            </>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {asrSelection === 'external' && settings.asr.hasKey && (
                  <button
                    type="button"
                    disabled={deleting === 'asr'}
                    onClick={() => void handleDelete('asr')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 py-2 text-xs font-medium text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Hapus Key
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {asrSelection === 'external' && (
                  <button
                    type="button"
                    disabled={testing === 'asr'}
                    onClick={() => void handleTest('asr')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-studio-border bg-studio-elevated px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
                  >
                    {testing === 'asr' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wifi className="h-3.5 w-3.5" />
                    )}
                    Tes Koneksi
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving === 'asr'}
                  onClick={() => void handleSave('asr')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  {saving === 'asr' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {asrSelection === 'faster-whisper' ? 'Simpan Pilihan ASR' : 'Simpan ASR'}
                </button>
              </div>
            </div>
          </section>

          {/* Card 2: LLM (OpenAI-Compatible) */}
          <section className="rounded-2xl border border-studio-border bg-studio-panel p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-studio-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-zinc-100">
                    2. LLM — Deteksi Highlight (OpenAI-Compatible)
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Mendukung Gemini, DeepSeek, OpenAI, OpenRouter, atau endpoint kustom.
                  </p>
                </div>
              </div>

              {settings.llm.hasKey ? (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                  Tersimpan: {settings.llm.keyHint}
                </span>
              ) : (
                <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-300">
                  Belum Diisi
                </span>
              )}
            </div>

            {/* Saved LLM keys (multi) */}
            {settings.llmKeys.length > 0 && (
              <div className="mt-5">
                <label className="mb-2 block text-xs font-medium text-zinc-300">
                  Key LLM Tersimpan ({settings.llmKeys.length}) — pilih yang aktif
                </label>
                <div className="space-y-2">
                  {settings.llmKeys.map((k) => (
                    <div
                      key={k.id}
                      className={`flex flex-wrap items-center gap-2 rounded-xl border px-3.5 py-2.5 ${
                        k.isActive
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-studio-border bg-studio-elevated/60'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-semibold text-zinc-100">
                            {k.label}
                          </span>
                          {k.isActive && (
                            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              AKTIF
                            </span>
                          )}
                          {selectedLlmKeyId === k.id && (
                            <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                              DIPILIH
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-zinc-400">
                          <span>{k.model}</span>
                          <span>{k.keyHint}</span>
                          <span className="truncate">{k.baseUrl}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!k.isActive && (
                          <button
                            type="button"
                            disabled={keyBusy !== null}
                            onClick={() => void handleActivateKey(k.id)}
                            className="rounded-lg border border-studio-border bg-studio-bg px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
                          >
                            {keyBusy === `act-${k.id}` ? '...' : 'Pakai'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={keyBusy !== null}
                          onClick={() => void handleRevealKeyById(k.id)}
                          className="rounded-lg border border-studio-border bg-studio-bg px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
                        >
                          {keyBusy === `rev-${k.id}` ? '...' : 'Lihat'}
                        </button>
                        <button
                          type="button"
                          disabled={keyBusy !== null}
                          onClick={() => void handleDeleteKey(k.id)}
                          className="rounded-lg border border-studio-border bg-studio-bg px-2.5 py-1.5 text-[11px] font-medium text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                        >
                          {keyBusy === `del-${k.id}` ? '...' : 'Hapus'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Quick Presets */}
            <div className="mt-5">
              <label className="mb-2 block text-xs font-medium text-zinc-300">
                Preset Cepat Provider
              </label>
              <div className="flex flex-wrap gap-2">
                {LLM_PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      if (preset.baseUrl) setLlmBaseUrl(preset.baseUrl);
                      if (preset.defaultModel) setLlmModel(preset.defaultModel);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      activePresetId === preset.id
                        ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                        : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Label Key (opsional)
                </label>
                <input
                  type="text"
                  value={llmKeyLabel}
                  onChange={(e) => setLlmKeyLabel(e.target.value)}
                  placeholder="Mis. Gemini utama / OpenRouter cadangan"
                  className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-500/70"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  LLM API Key
                </label>
                <div className="relative">
                  <input
                    type={showLlmKey ? 'text' : 'password'}
                    value={llmApiKey}
                    onChange={(e) => setLlmApiKey(e.target.value)}
                    placeholder={
                      settings.llm.hasKey
                        ? 'Kosongkan untuk mempertahankan key tersimpan'
                        : 'AIza... / sk-...'
                    }
                    className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 pr-10 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-amber-500/70"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLlmKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    aria-label="Tampilkan LLM API key"
                  >
                    {showLlmKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Nama Model
                </label>
                <input
                  type="text"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  placeholder="gemini-2.5-flash"
                  className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-amber-500/70"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Base URL (OpenAI-Compatible)
                </label>
                <input
                  type="url"
                  value={llmBaseUrl}
                  onChange={(e) => setLlmBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-amber-500/70"
                />
              </div>
            </div>

            {llmTestResult && (
              <div
                className={`mt-4 flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                  llmTestResult.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                }`}
              >
                {llmTestResult.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                )}
                <span>
                  {llmTestResult.label && (
                    <span className="mr-1.5 rounded border border-current/30 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                      {llmTestResult.label}
                    </span>
                  )}
                  {llmTestResult.message}
                </span>
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {settings.llm.hasKey && (
                  <button
                    type="button"
                    disabled={revealing}
                    onClick={() => void handleRevealLlmKey()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
                  >
                    {revealing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    Lihat Key Tersimpan
                  </button>
                )}
                {settings.llm.hasKey && (
                  <button
                    type="button"
                    disabled={deleting === 'llm'}
                    onClick={() => void handleDelete('llm')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 py-2 text-xs font-medium text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Hapus Key
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={testing === 'llm'}
                  onClick={() => void handleTest('llm')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-studio-border bg-studio-elevated px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
                >
                  {testing === 'llm' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wifi className="h-3.5 w-3.5" />
                  )}
                  Tes Koneksi
                </button>
                <button
                  type="button"
                  disabled={saving === 'llm'}
                  onClick={() => void handleSave('llm')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  {saving === 'llm' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Simpan LLM
                </button>
                <button
                  type="button"
                  disabled={keyBusy !== null}
                  onClick={() => void handleAddLlmKey()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/60 bg-amber-500/10 px-4 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  {keyBusy === 'add' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  Tambah Key Baru
                </button>
              </div>
            </div>
          </section>

          {settings.aiReady && (
            <div className="flex justify-end">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
              >
                <CheckCircle2 className="h-4 w-4" />
                Lanjut ke Studio Dashboard
              </Link>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
