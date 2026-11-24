# Latism MCP server

Lets an AI agent on your computer (Claude Code, Claude Desktop, any MCP client) read and edit your Latism
projects and vaults on the server directly, instead of downloading a `.zip`, editing and uploading it again.
The agent acts as you: it sees the projects you can open, and a project shared with you as *Can view* stays
read-only. Edits to a file someone has open show up in their editor live, like any other edit.

Tools:

| Tool | What it does |
| --- | --- |
| `list_projects` | Your projects and vaults: name, id, kind (`latex` / `vault`), your role |
| `list_files(project)` | Files and folders of a project |
| `read_file(project, path)` | Content of a text file, including unsaved live edits |
| `write_file(project, path, content)` | Replaces a text file's content (live edit), or creates the file |
| `create_folder(project, path)` | Creates a folder |
| `rename(project, from, to)` | Renames or moves a file or folder (in a vault, links follow the note) |
| `delete_file(project, path)` | Deletes a file or folder |
| `compile(project)` | Compiles a LaTeX project; returns the status, time, errors and warnings, and the PDF address |

`project` is a project id or its exact name.

## Install (Windows, PowerShell)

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

After changing `src\index.ts`, run `npm run build` again.
