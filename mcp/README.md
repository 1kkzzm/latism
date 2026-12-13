# Latism MCP server

Lets an AI agent on your computer (Claude Code, Claude Desktop, any MCP client) read and edit your Latism
projects and vaults on the server directly, instead of downloading a `.zip`, editing and uploading it again.
The agent acts as you: it sees the projects you can open, and a project shared with you as *Can view* stays
read-only. Edits to a file someone has open show up in their editor live, like any other edit.

Tools:

| Tool | What it does |
| --- | --- |
| `list_projects` | Your projects and vaults: name, id, kind (`latex` / `vault`), your role |
| `create_project(name, kind, template?)` | Creates a vault (`kind: vault`) or a LaTeX project from a template (`blank`, `report`, `slide`) |
| `list_files(project)` | Files and folders of a project |
| `read_file(project, path)` | Content of a text file, including unsaved live edits |
| `write_file(project, path, content)` | Replaces a text file's content (live edit), or creates the file |
| `edit_file(project, path, old_string, new_string, replace_all?)` | Replaces one exact piece of a text file (live edit), instead of sending the whole file |
| `upload_file(project, path, url \| local_path \| content_base64)` | Uploads an image or other binary file from a public URL, a file on your computer (this local server only) or base64; with none of them, returns a one-time link to send the file with curl |
| `create_folder(project, path)` | Creates a folder |
| `rename(project, from, to)` | Renames or moves a file or folder (in a vault, links follow the note) |
| `delete_file(project, path)` | Deletes a file or folder |
| `search(project, query)` | Finds text in every file (case and accents ignored): matching file names, then `path:line` |
| `backlinks(project, note)` | In a vault, the notes that link to a note, with the line of each link |
| `set_compiler(project, compiler, main_file?)` | Chooses pdfLaTeX, XeLaTeX or LuaLaTeX, and optionally the main `.tex` file |
| `compile(project)` | Compiles a LaTeX project; returns the status, time, errors and warnings, and the PDF address |
| `download_file(project, what?, path?, file?, local_path?)` | Downloads a file (`what: file`), the compiled PDF (`pdf`) or the whole project as a `.zip` (`zip`): saved straight to `local_path` (this local server only), otherwise a 15-minute link and a curl command |
| `copy_project(project)` | Copies a project or vault, including one shared with you read-only, into a new one you own |
| `rename_project(project, name)` | Renames a project or vault |
| `export_note_to_latex(project, note?)` | Turns a vault note into a new LaTeX project (main.tex plus its images) |
| `sharing(project, action, email?, role?)` | Lists who it is shared with, shares it by email as editor or viewer, or removes someone |
| `versions(project, action, label?, version_id?, path?)` | Lists saved versions, saves one, or restores one (all files or one path); a restore can be undone |

`project` is a project id, its exact name, or a share link (`https://…/project/<id>?share=…`). Opening an *edit* link adds you
to the project as an editor, as in the browser; a *view* link lets the agent read it, and the agent can then use the id alone.

## Connect by URL (easiest)

Latism runs the same tools as a remote MCP server at `https://latism.1kkzzm.com/mcp`, with its own sign-in
(OAuth): nothing to install.

- **Claude (web, desktop or mobile):** *Settings → Connectors → Add custom connector*, name `Latism`, URL
  `https://latism.1kkzzm.com/mcp`, then **Connect**. Sign in with Google and press **Allow**.
- **Claude Code:**

  ```powershell
  claude mcp add --transport http latism https://latism.1kkzzm.com/mcp
  ```

  Then type `/mcp` in Claude Code, pick `latism` and choose *Authenticate*.

The sign-in lasts 60 days of use; reconnect from the same place if it ever stops working.

The sections below run the server on your own computer instead (`node`, signed in with `cloudflared`).

## Install without this repository (Windows, PowerShell)

The site serves the whole server as one file, so anyone with a Latism account can set it up. Needs
[Node.js](https://nodejs.org) 20+ and Claude Code. In a new PowerShell window after installing `cloudflared`:

```powershell
winget install Cloudflare.cloudflared
mkdir $HOME\latism-mcp -Force; Invoke-WebRequest https://latism.1kkzzm.com/latism-mcp.mjs -OutFile $HOME\latism-mcp\latism-mcp.mjs
cloudflared access login https://latism.1kkzzm.com/api
claude mcp add latism --scope user -- node "$HOME\latism-mcp\latism-mcp.mjs"
```

The browser opens at the third step: sign in with the Google account you use for Latism. Download the file
again to update it.

## Install from this repository (Windows, PowerShell)

Needs [Node.js](https://nodejs.org) 20+ and `cloudflared`.

```powershell
winget install Cloudflare.cloudflared
cd <path-to-latism>\mcp
npm install          # also builds dist\index.js
```

## Sign in

The site is behind Cloudflare Access. Sign in once from a terminal; it opens the browser, and `cloudflared` keeps
the token for the MCP server to use:

```powershell
cloudflared access login https://latism.1kkzzm.com/api
```

When the sign-in expires, the tools answer with this command again: run it and retry. The token is never shown
to the agent.

## Register

Use the full path to `dist\index.js` (below, the repository is in `C:\Users\you\latism`).

**Claude Code:**

```powershell
claude mcp add latism --scope user -- node C:\Users\you\latism\mcp\dist\index.js
```

**Claude Desktop:** open *Settings → Developer → Edit Config* (the file is
`%APPDATA%\Claude\claude_desktop_config.json`), add the server and restart Claude Desktop:

```json
{
  "mcpServers": {
    "latism": {
      "command": "node",
      "args": ["C:\\Users\\you\\latism\\mcp\\dist\\index.js"]
    }
  }
}
```

## Another server

`LATISM_URL` sets the server (default `https://latism.1kkzzm.com`). A server on this computer with sign-in off
needs no token, e.g. for testing:

```powershell
claude mcp add latism-local --scope user -e LATISM_URL=http://localhost:3001 -- node C:\Users\you\latism\mcp\dist\index.js
```

After changing `src\index.ts`, run `npm run build` again, and `npm run bundle` to refresh the file the site
serves (`client/public/latism-mcp.mjs`).
