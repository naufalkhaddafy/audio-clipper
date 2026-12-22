import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'ui-monospace', 'monospace'],
      },
      colors: {
        studio: {
          bg: 'rgb(var(--studio-bg) / <alpha-value>)',
          panel: 'rgb(var(--studio-panel) / <alpha-value>)',
          elevated: 'rgb(var(--studio-elevated) / <alpha-value>)',
          border: 'rgb(var(--studio-border) / <alpha-value>)',
          muted: 'rgb(var(--studio-muted) / <alpha-value>)',
        },
      },
    },
  },
  plugins: [],
};

export default config;
