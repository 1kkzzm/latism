import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.BACKEND ?? 'http://localhost:3001';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // mermaid nests its own (older) katex; resolve every `katex` import to the one the app uses so a
    // single copy ships.
    dedupe: ['katex'],
  },
  build: {
    rolldownOptions: {
      output: {
        // Name the chunks the LaTeX editor and the vault page share after what they hold. Left to
        // itself rolldown names them after one of their modules (the app code chunk became "wordCount").
        codeSplitting: {
          groups: [
            {
              name: 'collab',
              test: /node_modules\/(yjs|lib0|y-websocket|y-protocols|y-codemirror\.next)\//,
              includeDependenciesRecursively: false,
            },
            {
              name: 'codemirror',
              // Language packs (lang-sql, @lezer/rust, ...) stay out: they load one by one on demand.
              test: /node_modules\/(codemirror|@codemirror\/(autocomplete|commands|language|lint|search|state|view)|@lezer\/(common|highlight|lr)|style-mod|w3c-keyname|crelt|@marijn)\//,
              includeDependenciesRecursively: false,
            },
            {
              name: 'editor-langs',
              // The language packs syntax.ts imports up front, plus the lazy language catalogue.
              test: /node_modules\/(@codemirror\/(lang-javascript|lang-css|language-data)|@lezer\/(javascript|css))\//,
              includeDependenciesRecursively: false,
            },
            {
              name: 'workspace',
              // App code both pages import (CodeMirror setup, file tree, search, ...). Nothing the project
              // list needs belongs here (Menu does not): it would load all of CodeMirror with it.
              test: /client\/src\/(editor\/(syntax|templates|clipboard)|components\/(AgentChips|Divider|FileTree|People|SearchDialog)|pdfThumb|useProjectEvents|wordCount)\./,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  server: {
    host: true, // reachable from other machines on the LAN
    port: 5173,
    proxy: {
      // HTTP and the collaboration sockets (/api/collab, /api/events).
      '/api': { target: backend, ws: true },
    },
  },
});
