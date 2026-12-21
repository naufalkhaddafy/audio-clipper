'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SessionUserDTO } from '@clipper/shared';
import { AudioLines, KeyRound, LayoutDashboard, LogOut, ShieldCheck } from 'lucide-react';
import { logoutUser } from '@/lib/api';

interface HeaderProps {
  user?: SessionUserDTO | null;
  rightSlot?: React.ReactNode;
}

export function Header({ user, rightSlot }: HeaderProps) {
  const router = useRouter();

  const handleLogout = async () => {
    try {
      await logoutUser();
    } catch {
      // Clear navigation even if session already expired
    }
    router.push('/login');
    router.refresh();
  };

  return (
    <header className="sticky top-0 z-30 border-b border-studio-border bg-studio-bg/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
        <Link href={user ? '/dashboard' : '/'} className="group flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30 transition group-hover:bg-amber-500/25">
            <AudioLines className="h-5 w-5" />
          </div>
          <div className="flex flex-col">
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              KlipSuara AI
            </span>
            <span className="hidden text-[11px] text-zinc-400 sm:block">
              Pemotong Highlight Audio Otomatis
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-2 sm:gap-3">
          {rightSlot}

          {user && (
            <>
              <Link
                href="/dashboard"
                className="hidden items-center gap-1.5 rounded-lg border border-studio-border bg-studio-panel px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 sm:inline-flex"
              >
                <LayoutDashboard className="h-3.5 w-3.5" />
                Studio
              </Link>

              {user.role === 'admin' && (
                <Link
                  href="/admin"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Admin</span>
                </Link>
              )}

              <Link
                href="/settings/ai"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  user.aiReady
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                }`}
                title={
                  user.aiReady
                    ? 'Kunci AI BYOK siap digunakan'
                    : 'Kunci AI BYOK belum lengkap'
                }
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Kunci AI</span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    user.aiReady ? 'bg-emerald-400' : 'animate-pulse bg-amber-400'
                  }`}
                />
              </Link>

              <div className="hidden flex-col items-end text-right lg:flex">
                <span className="text-xs font-medium text-zinc-200">
                  {user.displayName ?? 'Kreator'}
                </span>
                <span className="text-[10px] text-zinc-500">{user.email}</span>
              </div>

              <button
                type="button"
                onClick={() => void handleLogout()}
                title="Keluar"
                className="inline-flex items-center gap-1 rounded-lg border border-studio-border bg-studio-elevated px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-rose-500/50 hover:text-rose-300"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Keluar</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
