# Latism

A self-hosted web app for writing and compiling LaTeX, with
**real-time collaborative editing**.

## Features

- **Projects**: create from templates (blank document, *Report / Thesis*, *Beamer presentation*),
  import a `.zip` or `.tex` file, duplicate, rename, delete, download as `.zip`.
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
- **AI assistant** (optional): rewrites the selected lines or the whole file following an instruction (tidy the
  formatting, convert notes to LaTeX, fix the compile errors, translate...) and shows a diff to apply or discard.
  It runs [omp](https://github.com/can1357/oh-my-pi) with any model it supports, e.g. Gemini with a free key.
- **AI agents**: an [MCP server](mcp/README.md) at `/mcp` (sign-in by OAuth, so Claude adds it as a custom connector
  by URL) lets Claude or another MCP client read, edit and compile your projects and vaults directly, with your
  own permissions. It can also run on your computer.

Shortcuts: `Ctrl+S` / `Ctrl+Enter` compile · `Ctrl+B` bold · `Ctrl+I` italic · `Ctrl+U` underline ·
`Ctrl+/` toggle comment · `Ctrl+F` search · `Ctrl+Space` completion · `Ctrl+K` assistant.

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

With Docker only (TeX Live included, for amd64 and arm64):

```bash
docker run -d --name latism -p 3001:3001 -v latism-data:/data thienkeem/latism
```

Then open http://localhost:3001. Sign-in is off and TeX runs inside the container, so keep it on your own
computer or a trusted LAN. Add `-e GEMINI_API_KEY=...` to turn the assistant on. Build it yourself with
`docker build -t latism .`.

Optional environment variables: `PORT` (default 3001), `HOST` (default `0.0.0.0`), `DATA_DIR`
(default `./data`), `COMPILE_TIMEOUT_MS` (default 180000).

Project data lives in `data/projects/<id>/`:
`files/` is the source, `build/` holds auxiliary files and the PDF, `yjs/` stores collaboration state.

## Collaborating

Click **Share** in the editor.

- **Same Wi-Fi / LAN (no sign-in)**: send a link like `http://192.168.x.x:3001/#/project/...`.
  You may have to allow Node.js through the Windows Firewall the first time.
  Without sign-in, anyone who can reach the server can open and edit every project.
- **Over the Internet**: use Cloudflare Tunnel + Cloudflare Access (below). Everyone signs in with their email,
  sees only their own projects and the ones shared with them, and the owner adds people by email in **Share**,
  as **Can edit** or **Can view** (read-only: no typing, compiling or file changes). Everyone who signs in
  can start projects and use the assistant, so who may sign in is decided by the Access policy.

> Compilation runs with `shell-escape` disabled and ignores any `.latexmkrc` inside projects. Run it in the
> **Docker sandbox** (below) before sharing over the Internet: without it, a document can make TeX read files
> outside its project, including other people's projects.

### Compile sandbox (Docker)

Each project compiles in its own container that sees only that project's files (read-only) and its `build/`
folder, with no network and limited memory, CPU and processes. Your files do not move: sources, PDFs and logs stay
in `data/projects/<id>/` on this computer; containers hold nothing and are removed after 20 minutes unused.

1. Install and start [Docker Desktop](https://www.docker.com/products/docker-desktop/).
2. Download TeX Live once (about 2 GB): `npm run sandbox:pull`.
3. Start the app. The log says `Compilation: Docker sandbox`. The first compile of a project starts its container
   (a few seconds; the very first one also indexes your fonts), later compiles are as fast as before.

Fonts installed on Windows (e.g. Times New Roman) are visible to XeLaTeX/LuaLaTeX inside the sandbox.
`TEX_SANDBOX=auto` (default) falls back to the local TeX while Docker is not available; set `TEX_SANDBOX=docker`
in `.env` to refuse compiling instead, which is what you want when the app is on the Internet.

### Hosting with Cloudflare Tunnel + Access

You need a domain on Cloudflare and a machine that stays on (this PC or a VPS) with Node.js and a TeX distribution.
For a Linux VPS, [`deploy/`](deploy/README.md) has scripts that set up the server and deploy updates in one command;
the steps below are the same on any machine.

1. **Configure the app.** Copy `.env.example` to `.env`, set `ADMIN_EMAILS` to your email and keep `HOST=127.0.0.1`.
   Run `npm start` and check `http://localhost:3001` works.
2. **Create the tunnel.** Install `cloudflared` (`winget install Cloudflare.cloudflared`), then:
   ```bash
   cloudflared tunnel login
   cloudflared tunnel create latism
   cloudflared tunnel route dns latism latex.example.com
   cloudflared tunnel run --url http://localhost:3001 latism
   ```
   (Or create it in the Zero Trust dashboard under *Networks → Tunnels*, with a public hostname pointing to
   `http://localhost:3001`, and run the connector command it gives you. That also installs it as a Windows service.)
3. **Put Access in front.** In the Zero Trust dashboard: *Access → Applications → Add → Self-hosted*, domain
   `latex.example.com` with the path `api`: everything private (projects, files, live editing) is under `/api`,
   and the home page stays public with a *Sign in* button. Add a policy *Allow*: *Include → Everyone* lets any
   account sign in and start projects (they compile on your server and use your assistant quota), or
   *Include → Emails* to let in only the people you list. Login methods: Google (add it under
   *Integrations → Identity providers*) or *One-time PIN*, which works with any email; with a single method,
   turn on *Instant Auth* so people go straight to it.
4. **Connect the app to Access.** Copy the application's **Audience (AUD) tag** into `ACCESS_AUD` and your team
   domain (`<team>.cloudflareaccess.com`, under *Settings → Custom Pages*) into `ACCESS_TEAM_DOMAIN`. Restart
   `npm start`; the log should say `Sign-in: Cloudflare Access`.

The server verifies the signed Access token on every request and WebSocket, so it cannot be bypassed by sending an
email header directly. Projects created before sign-in was enabled have no owner: an admin sees them in the list and
can **Claim** them. Removing someone in **Share** disconnects them immediately; changing their permission applies
to open editors right away. Requests and WebSockets from other sites are refused.

### GitHub sync

Each person connects their own GitHub account, a project or vault can create a GitHub
repository and **Push** to it (a commit with a message) or **Pull** changes made on GitHub (merged; if the same
lines changed on both sides, nothing is pulled and the files are named), and the projects list can import a
repository as a new project. Pulled changes reach open editors live.

It needs a GitHub OAuth App, made once by the server's admin:

1. On GitHub: *Settings → Developer settings → OAuth Apps → New OAuth App*. Homepage URL `https://<your host>`,
   Authorization callback URL `https://<your host>/api/github/callback`.
2. Generate a client secret, then put both in the server's environment and restart:
   `GITHUB_CLIENT_ID=…` and `GITHUB_CLIENT_SECRET=…` (on the VPS: `/etc/latism/latism.env`).

People's GitHub tokens (scope `repo`) stay on the server (`data/github.json`, readable by the server only) and
never reach the browser; Disconnect also revokes the grant on GitHub. git runs with hooks off and symlinks
checked out as plain files, so a repository cannot run code or point outside its project.

## Architecture

```
client/  React + Vite + CodeMirror 6 + pdf.js + Yjs (y-websocket, y-codemirror.next)
server/  Node.js + Express + ws
  src/auth.ts       Cloudflare Access sign-in (verifies the signed token), project roles
  src/projects.ts   project / file storage on disk, path traversal protection
  src/compile.ts    runs latexmk, SyncTeX, one compile at a time per project
  src/logParser.ts  turns the .log file into errors / warnings
  src/collab.ts     collaboration server (y-websocket protocol), persists files and Yjs state
  src/events.ts     per-project event channel: presence, file tree changes, compile notifications
  src/sandbox.ts    Docker compile sandbox, one container per project, shared font caches
  src/ai.ts         AI assistant: runs omp with every tool off and streams its answer
  templates/        project templates (each folder has template.json + files/)
mcp/     MCP server (stdio) for AI agents on your computer, talks to the API with your sign-in
```

To add a template, create a folder in `server/templates/` with a `template.json`
(`name`, `description`, `mainFile`, `engine`) and a `files/` folder.

## Roadmap

1. **Templates and fonts**: more templates (Vietnamese university thesis formats).
   Sign-in, sharing with editors/viewers and the Docker compile sandbox are done.
2. **Version history**: project snapshots over time, diff and restore (could be backed by git).
3. **Comments & track changes**.
4. **AI assistant**: rewriting the selection or a file (formatting, fixing errors, translating) is done; next,
   explaining errors from the log and inserting tables and equations from a description at the cursor.
5. **Insert helpers**: visual table editor, figure insertion with captions, equation editor, citation manager
   (import from DOI / BibTeX).
6. **Spell checking** and word count.
7. Sync with **Git / GitHub**, Dropbox.
