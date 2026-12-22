'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SITE_ICON_PRESETS,
  type AppTheme,
  type SiteIconName,
  type SiteIconType,
} from '@clipper/shared';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Moon,
  RotateCcw,
  Save,
  Sun,
  Upload,
} from 'lucide-react';
import {
  getSystemConfig,
  resetAdminSystemIcon,
  saveAdminSystemConfig,
} from '@/lib/api';
import { BrandIcon, PRESET_ICON_COMPONENTS } from '@/components/BrandIcon';
import { useSystemConfig } from '@/components/SystemConfigProvider';

const MAX_UPLOAD_BYTES = 256 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

export function AdminSystemTab() {
  const { setConfig, theme, setTheme } = useSystemConfig();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resettingIcon, setResettingIcon] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [siteTitle, setSiteTitle] = useState('');
  const [siteTagline, setSiteTagline] = useState('');
  const [siteDescription, setSiteDescription] = useState('');
  const [siteIconType, setSiteIconType] = useState<SiteIconType>('preset');
  const [siteIconName, setSiteIconName] = useState<SiteIconName>('audio-lines');
  const [siteIconDataUrl, setSiteIconDataUrl] = useState<string>('');
  const [defaultTheme, setDefaultTheme] = useState<AppTheme>('dark');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const applyConfigToForm = useCallback(
    (dto: {
      siteTitle: string;
      siteTagline: string;
      siteDescription: string;
      siteIconType: SiteIconType;
      siteIconName: SiteIconName;
      siteIconDataUrl: string | null;
      defaultTheme: AppTheme;
      updatedAt: string;
    }) => {
      setSiteTitle(dto.siteTitle);
      setSiteTagline(dto.siteTagline);
      setSiteDescription(dto.siteDescription);
      setSiteIconType(dto.siteIconType);
      setSiteIconName(dto.siteIconName);
      setSiteIconDataUrl(dto.siteIconDataUrl ?? '');
      setDefaultTheme(dto.defaultTheme);
      setUpdatedAt(dto.updatedAt);
    },
    [],
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const dto = await getSystemConfig();
      applyConfigToForm(dto);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat konfigurasi sistem.',
      });
    } finally {
      setLoading(false);
    }
  }, [applyConfigToForm]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleIconFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setFeedback(null);
    const file = event.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setFeedback({
        type: 'err',
        text: 'Format ikon harus PNG, JPG, WEBP, atau ICO (SVG dinonaktifkan demi keamanan).',
      });
      event.target.value = '';
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setFeedback({
        type: 'err',
        text: `Ukuran ikon (${Math.round(file.size / 1024)} KB) melebihi batas 256 KB.`,
      });
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSiteIconDataUrl(reader.result);
        setSiteIconType('custom');
      }
    };
    reader.onerror = () => {
      setFeedback({ type: 'err', text: 'Gagal membaca file gambar ikon.' });
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    if (siteTitle.trim().length < 2) {
      setFeedback({ type: 'err', text: 'Judul aplikasi minimal 2 karakter.' });
      return;
    }
    if (siteDescription.trim().length < 10) {
      setFeedback({ type: 'err', text: 'Deskripsi aplikasi minimal 10 karakter.' });
      return;
    }
    if (siteIconType === 'custom' && !siteIconDataUrl.trim()) {
      setFeedback({
        type: 'err',
        text: 'Unggah gambar ikon atau masukkan URL gambar http/https.',
      });
      return;
    }

    setSaving(true);
    try {
      const updated = await saveAdminSystemConfig({
        siteTitle: siteTitle.trim(),
        siteTagline: siteTagline.trim(),
        siteDescription: siteDescription.trim(),
        siteIconType,
        siteIconName,
        siteIconDataUrl: siteIconType === 'custom' ? siteIconDataUrl.trim() : undefined,
        defaultTheme,
      });
      applyConfigToForm(updated);
      setConfig(updated);
      setTheme(updated.defaultTheme, true);
      setFeedback({
        type: 'ok',
        text: 'Konfigurasi sistem disimpan. Judul tab, ikon, deskripsi, dan tema langsung diperbarui.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi sistem.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResetIcon = async () => {
    setResettingIcon(true);
    setFeedback(null);
    try {
      const updated = await resetAdminSystemIcon();
      applyConfigToForm(updated);
      setConfig(updated);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setFeedback({
        type: 'ok',
        text: 'Ikon kustom dihapus dan dikembalikan ke ikon bawaan.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mereset ikon.',
      });
    } finally {
      setResettingIcon(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-2xl border border-studio-border bg-studio-panel py-16 text-zinc-400">
        <Loader2 className="h-5 w-5 animate-spin text-amber-400" aria-hidden={true} />
        <span className="ml-2 text-xs">Memuat konfigurasi sistem...</span>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSave(e)} className="grid gap-6 lg:grid-cols-[1fr_340px]">
      {/* Main Form */}
      <div className="space-y-6 rounded-2xl border border-studio-border bg-studio-panel p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-studio-border pb-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Konfigurasi Sistem</h2>
            <p className="mt-1 text-xs text-zinc-400">
              Atur identitas aplikasi (title, tagline, deskripsi, ikon/favicon) dan tema default
              untuk seluruh pengguna.
            </p>
          </div>
          {updatedAt && (
            <span className="font-mono text-[11px] text-zinc-500">
              Diperbarui: {new Date(updatedAt).toLocaleString('id-ID')}
            </span>
          )}
        </div>

        {feedback && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-xs ${
              feedback.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden={true} />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden={true} />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Title & Tagline */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="sys-site-title"
              className="mb-1.5 flex items-center justify-between text-xs font-medium text-zinc-200"
            >
              <span>Judul Aplikasi (Title)</span>
              <span className="font-mono text-[11px] text-zinc-500">{siteTitle.length}/60</span>
            </label>
            <input
              id="sys-site-title"
              type="text"
              required
              minLength={2}
              maxLength={60}
              value={siteTitle}
              onChange={(e) => setSiteTitle(e.target.value)}
              placeholder="Contoh: AudioClip AI"
              className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-500"
            />
          </div>

          <div>
            <label
              htmlFor="sys-site-tagline"
              className="mb-1.5 flex items-center justify-between text-xs font-medium text-zinc-200"
            >
              <span>Subjudul / Tagline</span>
              <span className="font-mono text-[11px] text-zinc-500">{siteTagline.length}/80</span>
            </label>
            <input
              id="sys-site-tagline"
              type="text"
              maxLength={80}
              value={siteTagline}
              onChange={(e) => setSiteTagline(e.target.value)}
              placeholder="Pemotong Highlight Audio Otomatis"
              className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-500"
            />
          </div>
        </div>

        {/* Description */}
        <div>
          <label
            htmlFor="sys-site-desc"
            className="mb-1.5 flex items-center justify-between text-xs font-medium text-zinc-200"
          >
            <span>Deskripsi Aplikasi (Meta Description)</span>
            <span className="font-mono text-[11px] text-zinc-500">
              {siteDescription.length}/300
            </span>
          </label>
          <textarea
            id="sys-site-desc"
            required
            rows={3}
            minLength={10}
            maxLength={300}
            value={siteDescription}
            onChange={(e) => setSiteDescription(e.target.value)}
            placeholder="Jelaskan fungsi utama aplikasi untuk metadata halaman..."
            className="w-full resize-y rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-500"
          />
        </div>

        {/* Icon / Favicon Picker */}
        <div className="space-y-3 border-t border-studio-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Ikon &amp; Favicon Aplikasi</h3>
              <p className="text-xs text-zinc-400">
                Pilih ikon studio bawaan atau unggah logo kustom (PNG/JPG/WEBP/ICO, maks. 256 KB).
              </p>
            </div>
            {siteIconType === 'custom' && (
              <button
                type="button"
                disabled={resettingIcon}
                onClick={() => void handleResetIcon()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 text-xs font-medium text-zinc-200 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden={true} />
                Reset Bawaan
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
            {SITE_ICON_PRESETS.map((preset) => {
              const Icon = PRESET_ICON_COMPONENTS[preset.id];
              const isSelected = siteIconType === 'preset' && siteIconName === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSiteIconType('preset');
                    setSiteIconName(preset.id);
                  }}
                  className={`flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-[11px] font-medium transition ${
                    isSelected
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-studio-border bg-studio-elevated text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  <Icon className="h-5 w-5" aria-hidden={true} />
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 pt-1 sm:grid-cols-[1fr_auto]">
            <div>
              <label
                htmlFor="sys-icon-url"
                className="mb-1 block text-xs font-medium text-zinc-300"
              >
                URL Ikon Kustom (opsional)
              </label>
              <input
                id="sys-icon-url"
                type="text"
                value={siteIconDataUrl.startsWith('data:') ? '' : siteIconDataUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setSiteIconDataUrl(val);
                  if (val.trim()) setSiteIconType('custom');
                }}
                placeholder={
                  siteIconDataUrl.startsWith('data:')
                    ? 'Gambar lokal sudah dipilih (klik Upload untuk mengganti)'
                    : 'https://domain-anda.com/icon.png'
                }
                className="w-full rounded-lg border border-studio-border bg-studio-elevated px-3.5 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex items-end">
              <input
                ref={fileInputRef}
                id="sys-icon-file"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/x-icon"
                className="hidden"
                onChange={handleIconFileChange}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-4 text-xs font-medium text-zinc-100 transition hover:border-amber-500 sm:w-auto"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden={true} />
                Upload Gambar
              </button>
            </div>
          </div>
        </div>

        {/* Default Theme Picker */}
        <div className="space-y-3 border-t border-studio-border pt-5">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Tema Default Aplikasi</h3>
            <p className="text-xs text-zinc-400">
              Menjadi tema bawaan saat membuka aplikasi. Setiap pengguna tetap bisa mengganti tema
              lewat tombol di header.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                {
                  id: 'light' as const,
                  label: 'Tema Terang (Light)',
                  hint: 'Latar bersih abu-abu terang, nyaman di ruangan terang.',
                  icon: Sun,
                },
                {
                  id: 'dark' as const,
                  label: 'Tema Gelap (Dark)',
                  hint: 'Tampilan studio gelap, nyaman untuk sesi editing panjang.',
                  icon: Moon,
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const isSelected = defaultTheme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setDefaultTheme(opt.id);
                    setTheme(opt.id, false);
                  }}
                  className={`flex min-h-[68px] items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                    isSelected
                      ? 'border-amber-500 bg-amber-500/15'
                      : 'border-studio-border bg-studio-elevated hover:border-zinc-500'
                  }`}
                >
                  <Icon
                    className={`mt-0.5 h-5 w-5 shrink-0 ${
                      isSelected ? 'text-amber-400' : 'text-zinc-400'
                    }`}
                    aria-hidden={true}
                  />
                  <div>
                    <p className="text-xs font-semibold text-zinc-100">{opt.label}</p>
                    <p className="mt-0.5 text-[11px] text-zinc-400">{opt.hint}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Save bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-studio-border pt-5">
          <span className="text-[11px] text-zinc-500">
            Tema aktif saat ini:{' '}
            <strong className="font-medium text-zinc-200">
              {theme === 'light' ? 'Light' : 'Dark'}
            </strong>
          </span>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-500 px-5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
            ) : (
              <Save className="h-4 w-4" aria-hidden={true} />
            )}
            Simpan Konfigurasi
          </button>
        </div>
      </div>

      {/* Live Preview Sidebar */}
      <aside className="space-y-4">
        <div className="rounded-2xl border border-studio-border bg-studio-panel p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Pratinjau Header &amp; Tab Browser
          </h3>

          {/* Simulated browser tab */}
          <div className="mt-4 rounded-t-xl border border-b-0 border-studio-border bg-studio-elevated px-3 py-2">
            <div className="flex items-center gap-2">
              <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-500/20 text-amber-400">
                <BrandIcon
                  iconType={siteIconType}
                  iconName={siteIconName}
                  iconDataUrl={siteIconDataUrl || null}
                  className="h-3.5 w-3.5"
                  sizePx={16}
                />
              </div>
              <span className="truncate text-xs font-medium text-zinc-100">
                {siteTitle || 'Judul Aplikasi'}
                {siteTagline ? ` | ${siteTagline}` : ''}
              </span>
            </div>
          </div>

          {/* Simulated header brand */}
          <div className="rounded-b-xl border border-studio-border bg-studio-bg px-4 py-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
                <BrandIcon
                  iconType={siteIconType}
                  iconName={siteIconName}
                  iconDataUrl={siteIconDataUrl || null}
                  className="h-5 w-5"
                  sizePx={24}
                />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-100">
                  {siteTitle || 'Judul Aplikasi'}
                </p>
                <p className="truncate text-[11px] text-zinc-400">
                  {siteTagline || 'Subjudul aplikasi'}
                </p>
              </div>
            </div>
          </div>

          <p className="mt-4 text-[11px] leading-relaxed text-zinc-400">
            {siteDescription || 'Deskripsi meta halaman akan tampil di sini.'}
          </p>
        </div>

        <div className="rounded-2xl border border-studio-border bg-studio-panel p-5 text-[11px] leading-relaxed text-zinc-400">
          <p className="font-semibold text-zinc-200">Catatan Tema &amp; Keamanan</p>
          <p className="mt-1.5">
            Ikon unggahan disimpan langsung di database (maks. 256 KB) dan hanya menerima format
            raster PNG, JPG, WEBP, atau ICO. Pilihan tema Light/Dark pengguna disimpan lokal di
            browser masing-masing.
          </p>
        </div>
      </aside>
    </form>
  );
}
