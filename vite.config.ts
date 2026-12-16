import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/server/**'],
    },
    proxy: {
      '/api': 'http://127.0.0.1:17890',
      '/sub': 'http://127.0.0.1:17890',
    },
  },
  build: {
    target: 'es2020',
  },
});
