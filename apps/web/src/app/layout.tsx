import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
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

export const metadata: Metadata = {
  title: 'KlipSuara AI — Studio Pemotong Highlight Audio Otomatis',
  description:
    'Unggah podcast, kajian, webinar, atau wawancara panjang. Transkrip otomatis, deteksi highlight berbasis AI, dan editor waveform presisi.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <body className="min-h-screen bg-studio-bg font-sans text-zinc-100 antialiased">
        {children}
      </body>
    </html>
  );
}
