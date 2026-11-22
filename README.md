# LaTeX Studio

A self-hosted web app for writing and compiling LaTeX (similar to Overleaf), with
**real-time collaborative editing**.

## Features

- **Projects**: create from templates (blank document, *Report / Thesis*, *Beamer presentation*),
  import a `.zip` (e.g. downloaded from Overleaf), duplicate, rename, delete, download as `.zip`.
- **File tree**: create / rename / move (drag and drop) / delete files and folders, drag-and-drop uploads,
  image preview, choose the main file.
- **Editor** (CodeMirror 6): LaTeX syntax highlighting, command and environment completion,
  `\ref{}` / `\cite{}` completion from the labels and `.bib` files of the whole project, file name completion for
  `\includegraphics` / `\input`, search & replace (Ctrl+F), per-file outline (click to jump).
- **Compilation** with `latexmk` using pdfLaTeX / XeLaTeX / LuaLaTeX, BibTeX/Biber run automatically,
  optional *auto-compile* after you stop typing.
- **PDF viewer** in the browser, zoom (Ctrl + mouse wheel), keeps your reading position across recompiles.
- **SyncTeX**: double-click the PDF to jump to the source line; *Go to PDF →* shows the cursor position in the PDF.
- **Readable logs**: errors / warnings / typesetting warnings, click to jump to the line, inline markers in the
  editor, and short **fix hints** for common errors.
- **Real-time collaboration** (Yjs CRDT): several people typing in the same file, with live cursors and names,
  who is in which file, and the PDF refreshes for everyone when someone compiles.

Shortcuts: `Ctrl+S` / `Ctrl+Enter` compile · `Ctrl+B` bold · `Ctrl+I` italic · `Ctrl+U` underline ·
`Ctrl+/` toggle comment · `Ctrl+F` search · `Ctrl+Space` completion.

## Requirements

- [Node.js](https://nodejs.org) 20+
- A TeX distribution with `latexmk`: **MiKTeX** (Windows) or **TeX Live**.
  With MiKTeX, enable installing missing packages on the fly
  (MiKTeX Console → Settings → "Always install missing packages").

## Running

```bash
npm install
npm start          # builds the UI and starts the server at http://localhost:3001
```

Development (auto-reload):

```bash
npm run dev        # server on :3001 + Vite UI at http://localhost:5173
```

Optional environment variables: `PORT` (default 3001), `HOST` (default `0.0.0.0`), `DATA_DIR`
(default `./data`), `COMPILE_TIMEOUT_MS` (default 180000).

Project data lives in `data/projects/<id>/`:
`files/` is the source, `build/` holds auxiliary files and the PDF, `yjs/` stores collaboration state.

## Collaborating

Click **Share** in the editor to get a link.

- **Same Wi-Fi / LAN**: send a link like `http://192.168.x.x:3001/#/project/...`.
  You may have to allow Node.js through the Windows Firewall the first time.
- **Over the Internet**: run the app on a server (VPS) with TeX Live, or expose it temporarily with
  [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/):
  `cloudflared tunnel --url http://localhost:3001`.

> ⚠️ There is **no login yet**: anyone with a link can view and edit the project. Only share it with people you
> trust and do not expose it publicly before accounts are implemented (see the roadmap).
> For safety, compilation runs with `shell-escape` disabled and ignores any `.latexmkrc` inside projects.

## Architecture

```
client/  React + Vite + CodeMirror 6 + pdf.js + Yjs (y-websocket, y-codemirror.next)
server/  Node.js + Express + ws
  src/projects.ts   project / file storage on disk, path traversal protection
  src/compile.ts    runs latexmk, SyncTeX, one compile at a time per project
  src/logParser.ts  turns the .log file into errors / warnings
  src/collab.ts     collaboration server (y-websocket protocol), persists files and Yjs state
  src/events.ts     per-project event channel: presence, file tree changes, compile notifications
  templates/        project templates (each folder has template.json + files/)
```

To add a template, create a folder in `server/templates/` with a `template.json`
(`name`, `description`, `mainFile`, `engine`) and a `files/` folder.

## Roadmap

1. **Accounts & permissions**: login, owner / editor / viewer roles, read-only share links.
   Required before putting the app on the Internet.
2. **Version history**: project snapshots over time, diff and restore (could be backed by git).
3. **Comments & track changes**.
4. **AI assistant**: explain and fix compile errors, rewrite / translate paragraphs, generate tables and equations
   from a description.
5. **Insert helpers**: visual table editor, figure insertion with captions, equation editor, citation manager
   (import from DOI / BibTeX).
6. **Spell checking** and word count.
7. **Sandboxed compilation in Docker** (TeX Live) for isolation and easier deployment.
8. Sync with **Git / GitHub**, Dropbox.
