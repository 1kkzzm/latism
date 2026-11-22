import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import multer from 'multer';
import AdmZip from 'adm-zip';
import { CLIENT_DIST, HOST, MAX_UPLOAD_BYTES, PORT, PROJECTS_DIR } from './config.js';
import { closeForDelete, closeForMove, createCollabServer, flushAll, flushProject } from './collab.js';
import { broadcast, createEventServer } from './events.js';
import {
  checkTexInstallation, clearBuild, compileProject, outputPdfPath, synctexForward, synctexReverse,
} from './compile.js';
import {
  HttpError, collectSymbols, createEntry, createProject, createProjectFromFiles, deleteEntry, deleteProject,
  duplicateProject, filesRoot, getProject, isTextFile, listFiles, listProjects, listTemplates, normalizeRel,
  renameEntry, resolveInProject, updateProject, writeFileData,
} from './projects.js';

const app = express();
app.use(express.json({ limit: '5mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES } });

const api = express.Router();

/** Express 5 forwards rejected promises to the error handler, so handlers can be async. */
const by = (req: Request) => (typeof req.body?.by === 'string' ? req.body.by.slice(0, 40) : null);
const id = (req: Request) => String(req.params.id);

/** multer decodes file names as latin1; restore the UTF-8 name sent by the browser. */
const utf8Name = (name: string) => Buffer.from(name, 'latin1').toString('utf8');

api.get('/info', async (_req, res) => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
  res.json({ addresses, port: PORT, tex: await checkTexInstallation() });
});

api.get('/templates', async (_req, res) => res.json(await listTemplates()));

api.get('/projects', async (_req, res) => res.json(await listProjects()));

api.post('/projects', async (req, res) => {
  res.status(201).json(await createProject(String(req.body?.name ?? ''), req.body?.template));
});

api.post('/projects/import', upload.single('file'), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'No .zip file selected');
  let zip: AdmZip;
  try {
    zip = new AdmZip(req.file.buffer);
  } catch {
    throw new HttpError(400, 'Invalid .zip file');
  }
  const entries = zip.getEntries().filter((e) => !e.isDirectory && !/(^|\/)(__MACOSX|\.git)\//.test(e.entryName));
  // If everything sits inside a single top-level folder, strip it.
  const tops = new Set(entries.map((e) => e.entryName.split('/')[0]));
  const strip = tops.size === 1 && entries.every((e) => e.entryName.includes('/')) ? [...tops][0].length + 1 : 0;
  const files = entries.map((e) => ({ path: normalizeRel(e.entryName.slice(strip)), data: e.getData() }));
  const name = String(req.body?.name || utf8Name(req.file.originalname).replace(/\.zip$/i, ''));
  res.status(201).json(await createProjectFromFiles(name, files));
});

api.get('/projects/:id', async (req, res) => {
  const hasPdf = (await outputPdfPath(id(req))) !== null;
  res.json({ ...(await getProject(id(req))), files: await listFiles(id(req)), hasPdf });
});

api.patch('/projects/:id', async (req, res) => {
  const { name, mainFile, engine } = req.body ?? {};
  const meta = await updateProject(id(req), { name, mainFile, engine });
  broadcast(id(req), { type: 'project' });
  res.json(meta);
});

api.delete('/projects/:id', async (req, res) => {
  closeForDelete(id(req));
  await deleteProject(id(req));
  res.status(204).end();
});

api.post('/projects/:id/duplicate', async (req, res) => {
  flushProject(id(req));
  res.status(201).json(await duplicateProject(id(req)));
});

api.get('/projects/:id/files', async (req, res) => res.json(await listFiles(id(req))));

api.post('/projects/:id/files', async (req, res) => {
  const { path: rel, type = 'file', content = '' } = req.body ?? {};
  const created = await createEntry(id(req), rel, type === 'folder' ? 'folder' : 'file', String(content));
  broadcast(id(req), { type: 'tree' });
  res.status(201).json({ path: created });
});

api.post('/projects/:id/upload', upload.array('files', 200), async (req, res) => {
  const dir = req.body?.dir ? normalizeRel(String(req.body.dir)) : '';
  const saved: string[] = [];
  for (const f of (req.files as Express.Multer.File[]) ?? []) {
    const name = utf8Name(f.originalname);
    const rel = normalizeRel(dir ? `${dir}/${name}` : name);
    closeForDelete(id(req), rel); // an open editor for an overwritten file must reload
    saved.push(await writeFileData(id(req), rel, f.buffer));
  }
  broadcast(id(req), { type: 'tree' });
  res.status(201).json({ paths: saved });
});

api.post('/projects/:id/rename', async (req, res) => {
  const { from, to } = req.body ?? {};
  const src = normalizeRel(from);
  closeForMove(id(req), src);
  const result = await renameEntry(id(req), src, to);
  broadcast(id(req), { type: 'renamed', ...result });
  broadcast(id(req), { type: 'tree' });
  res.json(result);
});

api.delete('/projects/:id/files', async (req, res) => {
  const rel = normalizeRel(String(req.query.path ?? ''));
  closeForDelete(id(req), rel);
  await deleteEntry(id(req), rel);
  broadcast(id(req), { type: 'deleted', path: rel });
  broadcast(id(req), { type: 'tree' });
  res.status(204).end();
});

api.get('/projects/:id/raw/*path', async (req, res) => {
  const rel = (req.params as any).path.join('/');
  const { abs } = resolveInProject(id(req), rel);
  if (!existsSync(abs)) throw new HttpError(404, 'File not found');
  if (isTextFile(rel)) flushProject(id(req));
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(abs, { dotfiles: 'allow' });
});

api.get('/projects/:id/symbols', async (req, res) => {
  flushProject(id(req));
  res.json(await collectSymbols(id(req)));
});

api.post('/projects/:id/compile', async (req, res) => {
  broadcast(id(req), { type: 'compiling', by: by(req) });
  const result = await compileProject(id(req));
  broadcast(id(req), { type: 'compiled', by: by(req), buildId: result.buildId, status: result.status });
  res.json(result);
});

api.post('/projects/:id/clear-cache', async (req, res) => {
  await clearBuild(id(req));
  res.status(204).end();
});

api.get('/projects/:id/output.pdf', async (req, res) => {
  const pdf = await outputPdfPath(id(req));
  if (!pdf) throw new HttpError(404, 'No PDF yet, compile the project first');
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.download) {
    const meta = await getProject(id(req));
    res.attachment(`${meta.name}.pdf`);
  }
  res.sendFile(pdf);
});

api.get('/projects/:id/download.zip', async (req, res) => {
  flushProject(id(req));
  const meta = await getProject(id(req));
  const zip = new AdmZip();
  zip.addLocalFolder(filesRoot(id(req)));
  res.attachment(`${meta.name}.zip`);
  res.send(zip.toBuffer());
});

api.get('/projects/:id/synctex/forward', async (req, res) => {
  const file = normalizeRel(String(req.query.file ?? ''));
  res.json(await synctexForward(id(req), file, Number(req.query.line) || 1, Number(req.query.column) || 0));
});

api.get('/projects/:id/synctex/reverse', async (req, res) => {
  const result = await synctexReverse(id(req), Number(req.query.page), Number(req.query.x), Number(req.query.y));
  res.json(result);
});

app.use('/api', api);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API not found' }));

// Serve the built client (npm run build) when available.
if (existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('/{*splat}', (_req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof multer.MulterError) return res.status(400).json({ error: `Upload error: ${err.message}` });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const server = createServer(app);
const collab = createCollabServer();
const events = createEventServer();

server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url ?? '').split('?')[0];
  const target = pathname.startsWith('/collab/') ? collab : pathname.startsWith('/events/') ? events : null;
  if (!target) return socket.destroy();
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    flushAll();
    process.exit(0);
  });
}

server.listen(PORT, HOST, async () => {
  const tex = await checkTexInstallation();
  console.log(`LaTeX Studio is running at http://localhost:${PORT}`);
  console.log(`Project data: ${PROJECTS_DIR}`);
  if (!tex) console.warn('WARNING: latexmk not found. Install MiKTeX or TeX Live.');
});
