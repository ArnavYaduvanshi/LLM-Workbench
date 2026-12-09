import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  // In dev, Vite serves the UI on 5173 and forwards /api calls and the sandbox Worker
  // script (which needs the server's CSP header) to Express on 3000.
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/sandbox-worker.js': 'http://localhost:3000',
    },
  },
});
