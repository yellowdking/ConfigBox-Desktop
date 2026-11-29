/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          'MiSans',
          '"PingFang SC"',
          '"Segoe UI Variable Text"',
          '"Segoe UI"',
          '"Microsoft YaHei UI"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          'Consolas',
          '"SFMono-Regular"',
          'ui-monospace',
          'monospace',
        ],
      },
      colors: {
        cb: {
          surface: '#F8FAFC',
          white: '#FFFFFF',
          border: '#E2E8F0',
          ink: '#0F172A',
          muted: '#64748B',
          sky: '#0284C7',
          skyHover: '#0369A1',
          skyTint: '#E0F2FE',
          emerald: '#059669',
          emeraldHover: '#047857',
          emeraldTint: '#ECFDF5',
          amber: '#D97706',
          amberTint: '#FEF3C7',
          rose: '#DC2626',
          roseTint: '#FEE2E2',
        },
      },
    },
  },
  plugins: [],
};
