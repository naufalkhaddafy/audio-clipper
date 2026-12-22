import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { DEFAULT_SYSTEM_CONFIG, type SystemConfigDTO } from '@clipper/shared';
import { SystemConfigProvider } from '@/components/SystemConfigProvider';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const dynamic = 'force-dynamic';

async function fetchServerSystemConfig(): Promise<SystemConfigDTO> {
  const apiUrl = (
    process.env.INTERNAL_API_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000'
  ).replace(/\/+$/, '');

  try {
    const res = await fetch(`${apiUrl}/api/system-config`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as { config?: SystemConfigDTO };
    if (json.config) {
      return json.config;
    }
  } catch {
    // Graceful fallback if API is warming up during build or startup
  }

  return {
    ...DEFAULT_SYSTEM_CONFIG,
    updatedAt: new Date(0).toISOString(),
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const cfg = await fetchServerSystemConfig();
  const title = cfg.siteTagline
    ? `${cfg.siteTitle} | ${cfg.siteTagline}`
    : cfg.siteTitle;

  return {
    title,
    description: cfg.siteDescription,
    ...(cfg.siteIconType === 'custom' && cfg.siteIconDataUrl
      ? { icons: { icon: cfg.siteIconDataUrl } }
      : {}),
  };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const systemConfig = await fetchServerSystemConfig();
  const defaultThemeClass = systemConfig.defaultTheme === 'dark' ? 'dark' : '';
  const themeBootstrap = `(function(){try{var s=localStorage.getItem('audioclip-theme');var t=(s==='light'||s==='dark')?s:${JSON.stringify(systemConfig.defaultTheme)};if(t==='dark'){document.documentElement.classList.add('dark');}else{document.documentElement.classList.remove('dark');}document.documentElement.dataset.theme=t;}catch(e){}})();`;

  return (
    <html
      lang="id"
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable} ${defaultThemeClass}`.trim()}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body className="min-h-screen bg-studio-bg font-sans text-zinc-100 antialiased">
        <SystemConfigProvider initialConfig={systemConfig}>
          {children}
        </SystemConfigProvider>
      </body>
    </html>
  );
}
