import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, isImageFile, isTextFile, pdfDownloadUrl, pdfUrl, rawUrl, zipUrl,
  type CompileResult, type Engine, type FileEntry, type ProjectMeta, type SyncTexPosition,
} from '../api';
import { Editor, type SyncStatus } from '../components/Editor';
import { FileTree } from '../components/FileTree';
import { LogPanel } from '../components/LogPanel';
import { Outline } from '../components/Outline';
import { PdfViewer } from '../components/PdfViewer';
import { Modal, useDialog } from '../components/Dialog';
import { useProjectEvents, type ProjectEvent } from '../useProjectEvents';
import { displayName, setUserName, useUser } from '../user';

const ENGINE_LABEL: Record<Engine, string> = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const AUTO_COMPILE_DELAY = 2000;

function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T) => {
      setValue(v);
      localStorage.setItem(key, JSON.stringify(v));
    },
    [key],
  );
  return [value, set];
}

/** Draggable divider: reports the pointer's x position while dragging. */
function Divider({ onDrag }: { onDrag: (clientX: number) => void }) {
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    document.body.classList.add('dragging');
    const move = (ev: MouseEvent) => onDrag(ev.clientX);
    const up = () => {
      document.body.classList.remove('dragging');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return <div className="divider" onMouseDown={onMouseDown} />;
}

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

export function EditorPage({ projectId }: { projectId: string }) {
  const user = useUser();
  const dialog = useDialog();

  const [project, setProject] = useState<ProjectMeta | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useStored<string | null>(`latex-studio:${projectId}:file`, null);

  const [compiling, setCompiling] = useState<string | null>(null); // who is compiling
  const [result, setResult] = useState<CompileResult | null>(null);
  const [buildId, setBuildId] = useState<string | null>(null);
  const [hasPdf, setHasPdf] = useState(false);
  const [autoCompile, setAutoCompile] = useStored('latex-studio:auto-compile', false);
  const [showLog, setShowLog] = useState(false);

  const [text, setText] = useState('');
  const [cursor, setCursor] = useState({ line: 1, column: 0 });
  const [jump, setJump] = useState<{ line: number; nonce: number } | null>(null);
  const [highlight, setHighlight] = useState<{ pos: SyncTexPosition; nonce: number } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('connecting');
  const [editorNonce, setEditorNonce] = useState(0);
  const symbols = useRef({ labels: [] as string[], citations: [] as string[] });

  const [sidebarW, setSidebarW] = useStored('latex-studio:sidebar-w', 240);
  const [pdfRatio, setPdfRatio] = useStored('latex-studio:pdf-ratio', 0.5);
  const [outlineOpen, setOutlineOpen] = useStored('latex-studio:outline-open', true);
  const [shareOpen, setShareOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const body = useRef<HTMLDivElement>(null);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);
  const fail = useCallback((err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error'), [toast]);

  // ------------------------------------------------------------ loading

  const loadProject = useCallback(async () => {
    try {
      const p = await api.project(projectId);
      setProject(p);
      setFiles(p.files);
      return p;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [projectId]);

  const refreshFiles = useCallback(() => api.files(projectId).then(setFiles).catch(fail), [projectId, fail]);
  const refreshSymbols = useCallback(
    () => api.symbols(projectId).then((s) => (symbols.current = s)).catch(() => {}),
    [projectId],
  );

  useEffect(() => {
    loadProject().then((p) => {
      if (!p) return;
      const exists = (f: string | null) => f !== null && p.files.some((e) => e.path === f && e.type === 'file');
      if (!exists(activeFile)) setActiveFile(p.mainFile);
      // Show the last PDF if one exists.
      if (p.hasPdf) {
        setHasPdf(true);
        setBuildId(String(Date.now()));
      }
    });
    refreshSymbols();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (project) document.title = `${project.name} – LaTeX Studio`;
    return () => void (document.title = 'LaTeX Studio');
  }, [project?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ compile

  const compilingRef = useRef(false);
  const compile = useCallback(async () => {
    if (compilingRef.current) return;
    compilingRef.current = true;
    setCompiling(displayName(user));
    try {
      const r = await api.compile(projectId, displayName(user));
      setResult(r);
      if (r.pdf) {
        setHasPdf(true);
        setBuildId(r.buildId);
      }
      if (r.status === 'failure' || r.status === 'timeout') setShowLog(true);
      refreshSymbols();
    } catch (err) {
      fail(err);
    } finally {
      compilingRef.current = false;
      setCompiling(null);
    }
  }, [projectId, user, fail, refreshSymbols]);

  const autoTimer = useRef<number | undefined>(undefined);
  const onLocalEdit = useCallback(() => {
    if (!autoCompile) return;
    window.clearTimeout(autoTimer.current);
    autoTimer.current = window.setTimeout(compile, AUTO_COMPILE_DELAY);
  }, [autoCompile, compile]);
  useEffect(() => () => window.clearTimeout(autoTimer.current), []);

  // Ctrl+S anywhere on the page compiles instead of "save page as".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
        e.preventDefault();
        compile();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compile]);

  // ------------------------------------------------------------ collaboration events

  const activeRef = useRef(activeFile);
  activeRef.current = activeFile;
  const onEvent = useCallback(
    (e: ProjectEvent) => {
      switch (e.type) {
        case 'tree':
          refreshFiles();
          break;
        case 'project':
          loadProject();
          break;
        case 'renamed': {
          const cur = activeRef.current;
          if (cur && (cur === e.from || cur.startsWith(e.from + '/'))) setActiveFile(e.to + cur.slice(e.from.length));
          break;
        }
        case 'deleted': {
          const cur = activeRef.current;
          if (cur && (cur === e.path || cur.startsWith(e.path + '/'))) {
            setActiveFile(project?.mainFile ?? null);
            toast(`"${cur}" was deleted`);
          }
          break;
        }
        case 'compiling':
          if (e.by !== displayName(user)) setCompiling(e.by ?? 'someone else');
          break;
        case 'compiled':
          if (e.status !== 'failure') {
            setHasPdf(true);
            setBuildId(e.buildId);
          }
          if (e.by !== displayName(user)) {
            setCompiling(null);
            toast(`${e.by ?? 'Someone'} recompiled the document`);
          }
          break;
      }
    },
    [refreshFiles, loadProject, setActiveFile, project?.mainFile, toast, user],
  );
  const { users, connected } = useProjectEvents(projectId, user, activeFile, onEvent);

  // The server closes a file's room when it is replaced (e.g. upload over it). Once the refreshed
  // file list shows the file still exists, reopen it with a fresh document.
  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;
  useEffect(() => {
    if (syncStatusRef.current === 'gone' && activeFile && files.some((f) => f.path === activeFile)) {
      setEditorNonce((n) => n + 1);
    }
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps
  const others = users.filter((u) => u.clientId !== user.clientId);

  // ------------------------------------------------------------ navigation

  const openFile = useCallback(
    (path: string, line?: number) => {
      setActiveFile(path);
      if (line) setJump({ line, nonce: Date.now() });
    },
    [setActiveFile],
  );

  const forwardSync = async () => {
    if (!activeFile) return;
    try {
      const pos = await api.forward(projectId, activeFile, cursor.line, cursor.column);
      if (pos.length) setHighlight({ pos: pos[0], nonce: Date.now() });
      else toast('Position not found in the PDF (try recompiling)');
    } catch (err) {
      fail(err);
    }
  };

  const reverseSync = async (page: number, x: number, y: number) => {
    try {
      const r = await api.reverse(projectId, page, x, y);
      if (r) openFile(r.file, r.line);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ file operations

  const createEntry = async (type: 'file' | 'folder', dir: string) => {
    const name = await dialog.prompt({
      title: type === 'file' ? 'New file' : 'New folder',
      message: dir ? `In folder: ${dir}/` : undefined,
      defaultValue: type === 'file' ? 'new-chapter.tex' : 'new-folder',
      confirmLabel: 'Create',
    });
    if (!name) return;
    try {
      const { path } = await api.createFile(projectId, dir ? `${dir}/${name}` : name, type);
      await refreshFiles();
      if (type === 'file' && isTextFile(path)) openFile(path);
    } catch (err) {
      fail(err);
    }
  };

  const upload = async (dir: string, list: File[]) => {
    try {
      const { paths } = await api.upload(projectId, dir, list);
      await refreshFiles();
      toast(`Uploaded ${paths.length} file(s)`);
    } catch (err) {
      fail(err);
    }
  };

  const rename = async (path: string) => {
    const to = await dialog.prompt({
      title: 'Rename / move',
      message: 'Enter the new path (may include folders, e.g. chapters/introduction.tex).',
      defaultValue: path,
      confirmLabel: 'Rename',
    });
    if (!to || to === path) return;
    move(path, to);
  };

  const move = async (from: string, to: string) => {
    try {
      await api.rename(projectId, from, to);
      if (activeFile && (activeFile === from || activeFile.startsWith(from + '/'))) {
        setActiveFile(to + activeFile.slice(from.length));
      }
      await Promise.all([refreshFiles(), loadProject()]);
    } catch (err) {
      fail(err);
    }
  };

  const remove = async (path: string) => {
    const ok = await dialog.confirm({
      title: 'Delete',
      message: `Delete "${path}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteFile(projectId, path);
      if (activeFile && (activeFile === path || activeFile.startsWith(path + '/'))) setActiveFile(project?.mainFile ?? null);
      await refreshFiles();
    } catch (err) {
      fail(err);
    }
  };

  const updateProject = async (patch: Partial<Pick<ProjectMeta, 'name' | 'mainFile' | 'engine'>>) => {
    try {
      setProject(await api.updateProject(projectId, patch));
    } catch (err) {
      fail(err);
    }
  };

  const renameProject = async () => {
    const name = await dialog.prompt({ title: 'Rename project', defaultValue: project?.name, confirmLabel: 'Save' });
    if (name) updateProject({ name });
  };

  const changeUserName = async () => {
    const name = await dialog.prompt({
      title: 'Display name',
      message: 'Shown to the people editing with you.',
      defaultValue: user.name,
      placeholder: 'e.g. Alex',
      confirmLabel: 'Save',
    });
    if (name) setUserName(name);
  };

  // Ask for a display name the first time someone opens a project.
  useEffect(() => {
    if (!user.name) changeUserName();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------ derived

  const diagnostics = useMemo(
    () => (result?.entries ?? []).filter((e) => e.file === activeFile),
    [result, activeFile],
  );
  const errorCount = result?.entries.filter((e) => e.level === 'error').length ?? 0;
  const warningCount = result?.entries.filter((e) => e.level === 'warning').length ?? 0;
  const texFiles = files.filter((f) => f.type === 'file' && /\.tex$/i.test(f.path));
  const getSymbols = useCallback(
    () => ({ ...symbols.current, files: files.filter((f) => f.type === 'file').map((f) => f.path) }),
    [files],
  );

  if (loadError) {
    return (
      <div className="center-page">
        <h2>Could not open the project</h2>
        <p className="muted">{loadError}</p>
        <a className="btn btn-primary" href="#/">← Back to projects</a>
      </div>
    );
  }
  if (!project) return <div className="center-page muted">Loading project…</div>;

  const onDragSidebar = (x: number) => setSidebarW(Math.min(500, Math.max(160, x)));
  const onDragPdf = (x: number) => {
    const rect = body.current!.getBoundingClientRect();
    const left = rect.left + sidebarW;
    const ratio = 1 - (x - left) / (rect.right - left);
    setPdfRatio(Math.min(0.8, Math.max(0.2, ratio)));
  };

  const activeIsText = activeFile !== null && isTextFile(activeFile);

  return (
    <div className="editor-page">
      <header className="topbar">
        <a className="brand" href="#/" title="Back to projects">
          <span className="brand-mark">TeX</span>
        </a>
        <button className="project-name" onClick={renameProject} title="Rename project">{project.name}</button>
        <div className="topbar-group">
          <select
            className="select"
            value={project.engine}
            onChange={(e) => updateProject({ engine: e.target.value as Engine })}
            title="Compiler"
          >
            {(Object.keys(ENGINE_LABEL) as Engine[]).map((e) => (
              <option key={e} value={e}>{ENGINE_LABEL[e]}</option>
            ))}
          </select>
          <button className="btn btn-primary compile-btn" onClick={compile} disabled={!!compiling} title="Compile (Ctrl+S)">
            {compiling ? <span className="spinner" /> : '▶'} {compiling ? 'Compiling…' : 'Compile'}
          </button>
          <label className="checkbox" title="Recompile 2 seconds after you stop typing">
            <input type="checkbox" checked={autoCompile} onChange={(e) => setAutoCompile(e.target.checked)} />
            Auto
          </label>
        </div>
        <span className="spacer" />
        <div className="avatars">
          {others.map((u) => (
            <span key={u.clientId} className="avatar" style={{ background: u.color }} title={`${u.name}${u.file ? ` – in ${u.file}` : ''}`}>
              {u.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          <span className={`conn-dot ${connected ? 'on' : 'off'}`} title={connected ? 'Connected' : 'Disconnected, retrying…'} />
        </div>
        <button className="btn" onClick={() => setShareOpen(true)}>Share</button>
        <a className={`btn ${hasPdf ? '' : 'disabled'}`} href={hasPdf ? pdfDownloadUrl(projectId) : undefined}>Download PDF</a>
        <a className="btn" href={zipUrl(projectId)} title="Download source (.zip)">Download .zip</a>
        <button className="user-chip" onClick={changeUserName} title="Change display name">
          <span className="avatar small" style={{ background: user.color }}>{displayName(user).slice(0, 1).toUpperCase()}</span>
          {displayName(user)}
        </button>
      </header>

      <div className="workspace" ref={body}>
        <aside className="sidebar" style={{ width: sidebarW }}>
          <FileTree
            files={files}
            mainFile={project.mainFile}
            activeFile={activeFile}
            presence={others}
            onOpen={(p) => openFile(p)}
            onCreate={createEntry}
            onUpload={upload}
            onRename={rename}
            onMove={(from, dir) => move(from, dir ? `${dir}/${from.split('/').pop()}` : from.split('/').pop()!)}
            onDelete={remove}
            onSetMain={(p) => updateProject({ mainFile: p })}
          />
          {activeIsText && (
            <div className={`outline-wrap ${outlineOpen ? 'open' : ''}`}>
              <button className="outline-toggle" onClick={() => setOutlineOpen(!outlineOpen)}>
                {outlineOpen ? '▾' : '▸'} File outline
              </button>
              {outlineOpen && <Outline text={text} currentLine={cursor.line} onJump={(line) => setJump({ line, nonce: Date.now() })} />}
            </div>
          )}
        </aside>
        <Divider onDrag={onDragSidebar} />

        <section className="editor-pane" style={{ flexBasis: `${(1 - pdfRatio) * 100}%` }}>
          <div className="pane-toolbar">
            <span className="file-path">{activeFile ?? '—'}</span>
            {activeIsText && syncStatus !== 'synced' && (
              <span className={`sync-status ${syncStatus}`}>
                {syncStatus === 'connecting' ? 'Connecting…' : syncStatus === 'offline' ? 'Offline – changes will sync when the connection is back' : 'This file no longer exists'}
              </span>
            )}
            <span className="spacer" />
            {activeIsText && (
              <>
                <span className="muted small">Line {cursor.line}</span>
                <button className="btn-small" onClick={forwardSync} disabled={!hasPdf} title="Find the cursor position in the PDF">Go to PDF →</button>
              </>
            )}
          </div>
          {activeFile && activeIsText ? (
            <Editor
              key={editorNonce}
              projectId={projectId}
              filePath={activeFile}
              user={user}
              diagnostics={diagnostics}
              jump={jump}
              symbols={getSymbols}
              onCompile={compile}
              onLocalEdit={onLocalEdit}
              onText={setText}
              onCursor={(line, column) => setCursor({ line, column })}
              onStatus={setSyncStatus}
            />
          ) : activeFile && isImageFile(activeFile) ? (
            <div className="file-preview">
              <img src={rawUrl(projectId, activeFile)} alt={activeFile} />
            </div>
          ) : activeFile ? (
            <div className="file-preview muted">
              <p>This file type cannot be edited in the editor.</p>
              <a className="btn" href={rawUrl(projectId, activeFile)} target="_blank" rel="noreferrer">Open / download</a>
            </div>
          ) : (
            <div className="file-preview muted">Select a file to start.</div>
          )}
        </section>
        <Divider onDrag={onDragPdf} />

        <section className="pdf-pane" style={{ flexBasis: `${pdfRatio * 100}%` }}>
          <div className="pane-toolbar">
            <button className={`btn-small ${showLog ? 'active' : ''}`} onClick={() => setShowLog(!showLog)}>
              Log
              {errorCount > 0 && <span className="badge badge-error">{errorCount}</span>}
              {warningCount > 0 && <span className="badge badge-warning">{warningCount}</span>}
            </button>
            {result && (
              <span className={`status-pill status-${result.status}`}>
                {result.status === 'success' ? 'Success' : result.status === 'error' ? 'Errors' : result.status === 'timeout' ? 'Timed out' : 'Failed'}
              </span>
            )}
            {compiling && compiling !== displayName(user) && <span className="muted small">{compiling} is compiling…</span>}
            <span className="spacer" />
            <select
              className="select select-small"
              value={project.mainFile}
              onChange={(e) => updateProject({ mainFile: e.target.value })}
              title="Main file to compile"
            >
              {texFiles.map((f) => (
                <option key={f.path} value={f.path}>{f.path}</option>
              ))}
            </select>
          </div>
          <div className="pdf-area">
            <PdfViewer url={hasPdf && buildId ? pdfUrl(projectId, buildId) : null} highlight={highlight} onReverse={reverseSync} />
            {showLog && (
              <LogPanel
                result={result}
                onJump={(file, line) => openFile(file, line)}
                onClose={() => setShowLog(false)}
                onClearCache={async () => {
                  await api.clearCache(projectId).catch(fail);
                  compile();
                }}
              />
            )}
          </div>
        </section>
      </div>

      {shareOpen && <ShareDialog projectId={projectId} onClose={() => setShareOpen(false)} />}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}

function ShareDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [addresses, setAddresses] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    api.info().then((i) => setAddresses(i.addresses)).catch(() => {});
  }, []);

  const port = location.port ? `:${location.port}` : '';
  const hash = `#/project/${projectId}`;
  const links = [
    `${location.protocol}//${location.host}/${hash}`,
    ...addresses.filter((a) => !location.host.startsWith(a)).map((a) => `${location.protocol}//${a}${port}/${hash}`),
  ];

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Clipboard API needs a secure context; fall back to a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = link;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(link);
  };

  return (
    <Modal title="Share for real-time editing" onClose={onClose}>
      <p className="dialog-message">
        Anyone who can open one of these links can <b>view and edit</b> this project in real time.
      </p>
      {links.map((link) => (
        <div key={link} className="share-row">
          <input className="text-input" readOnly value={link} onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => copy(link)}>{copied === link ? 'Copied ✓' : 'Copy'}</button>
        </div>
      ))}
      <p className="muted small">
        <code>192.168.x.x</code> links work for other computers <b>on the same Wi-Fi/LAN</b>. To collaborate over the
        Internet, run the app on a server (VPS) or use a tunnel such as Cloudflare Tunnel — see the README.
      </p>
    </Modal>
  );
}
