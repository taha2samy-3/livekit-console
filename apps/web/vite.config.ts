import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const api = process.env.API_URL ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: { conditions: ['source'] },
  server: {
    port: 5173,
    strictPort: true,
    // Same origin for the SPA and the BFF (no CORS, cookies just work).
    proxy: { '/api': api, '/auth': api },
  },
  test: { environment: 'jsdom' },
});
