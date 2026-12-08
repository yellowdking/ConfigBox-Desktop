/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI Variable Text"',
          '"Segoe UI Variable"',
          '"Segoe UI"',
          '"PingFang SC"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          'system-ui',
          'sans-serif',
        ],
        mono: [
          '"Cascadia Mono"',
          '"SF Mono"',
          '"SFMono-Regular"',
          'Consolas',
          '"JetBrains Mono"',
          'ui-monospace',
          'monospace',
        ],
      },
      colors: {
        cb: {
          surface: '#E6F1FC',
          white: '#FFFFFF',
          border: 'rgba(255, 255, 255, 0.86)',
          ink: '#0B192E',
          muted: '#334B68',
          sky: '#007AFF',
          skyHover: '#0062CC',
          skyTint: 'rgba(0, 122, 255, 0.12)',
          emerald: '#00823B',
          emeraldHover: '#006B30',
          emeraldTint: 'rgba(0, 130, 59, 0.12)',
          amber: '#B25E00',
          amberTint: 'rgba(178, 94, 0, 0.12)',
          rose: '#D70015',
          roseTint: 'rgba(215, 0, 21, 0.12)',
        },
      },
    },
  },
  plugins: [],
};
