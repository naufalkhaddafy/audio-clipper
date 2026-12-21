import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'ui-monospace', 'monospace'],
      },
      colors: {
        studio: {
          bg: '#09090d',
          panel: '#111218',
          elevated: '#181a22',
          border: '#262936',
          muted: '#8c93a8',
        },
      },
    },
  },
  plugins: [],
};

export default config;
