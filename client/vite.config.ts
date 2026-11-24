import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.BACKEND ?? 'http://localhost:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from other machines on the LAN
    port: 5173,
    proxy: {
      // HTTP and the collaboration sockets (/api/collab, /api/events).
      '/api': { target: backend, ws: true },
    },
  },
});
