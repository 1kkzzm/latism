import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.BACKEND ?? 'http://localhost:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from other machines on the LAN
    port: 5173,
    proxy: {
      '/api': backend,
      '/collab': { target: backend.replace(/^http/, 'ws'), ws: true },
      '/events': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
});
