import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../router';
import {
  api, canEdit, isImageFile, isTextFile, pdfDownloadUrl, pdfUrl, rawUrl, zipUrl,
  type CompileResult, type Engine, type FileEntry, type ProjectMeta,
  type SyncTexPosition,
} from '../api';
import { AssistantDialog } from '../components/Assistant';
import { Editor, type EditTarget, type EditorHandle, type SyncStatus } from '../components/Editor';
import { FileTree } from '../components/FileTree';
import { LogPanel } from '../components/LogPanel';
import { Outline } from '../components/Outline';
import { PdfViewer } from '../components/PdfViewer';
import { useDialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { Menu } from '../components/Menu';
import { ShareByEmailDialog, ShareDialog } from '../components/Share';
import { AppearanceToggle, Slug, Wordmark, type Severity } from '../components/Marks';
import { useProjectEvents, type ProjectEvent } from '../useProjectEvents';
import { AgentChips } from '../components/AgentChips';
import { GitHubDialog } from '../components/GitHub';
import { nameFromEmail, useSession } from '../session';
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

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/**
 * Draggable divider: reports the pointer's x position while dragging (mouse, pen or touch),
 * and a pixel delta when nudged with the arrow keys.
 */
function Divider({ label, onDrag, onNudge }: { label: string; onDrag: (clientX: number) => void; onNudge: (dx: number) => void }) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    const move = (ev: PointerEvent) => onDrag(ev.clientX);
    const end = () => {
      document.body.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    onNudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 80 : 20));
  };
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

type View = 'files' | 'source' | 'pdf';

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

export function EditorPage({ projectId }: { projectId: string }) {
  const user = useUser();
  const dialog = useDialog();
  const session = useSession();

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
  const editorHandle = useRef<EditorHandle | null>(null);
  const [assistTarget, setAssistTarget] = useState<EditTarget | null>(null);
  const symbols = useRef({ labels: [] as string[], citations: [] as string[] });

  const [sidebarW, setSidebarW] = useStored('latex-studio:sidebar-w', 240);
  const [pdfRatio, setPdfRatio] = useStored('latex-studio:pdf-ratio', 0.5);
  const [outlineOpen, setOutlineOpen] = useStored('latex-studio:outline-open', true);
  const [shareOpen, setShareOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const body = useRef<HTMLDivElement>(null);
  // Below this width the three panes don't fit side by side; show one at a time.
  const narrow = useMedia('(max-width: 900px)');
  const [view, setView] = useState<View>('source');

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);
  const fail = useCallback((err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error'), [toast]);

  // ------------------------------------------------------------ loading

  const loadedOnce = useRef(false);
  const [shareVersion, setShareVersion] = useState(0);
  const loadProject = useCallback(async () => {
    try {
      const p = await api.project(projectId);
      if (p.kind === 'vault') {
        navigate(`/vault/${projectId}`, { replace: true });
        return null;
      }
      setProject(p);
      setFiles(p.files);
      loadedOnce.current = true;
      return p;
    } catch (err) {
      // Only the first load decides whether the page can open; later reloads keep what is shown.
      if (!loadedOnce.current) setLoadError(err instanceof Error ? err.message : String(err));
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
    if (project) document.title = `${project.name} – Latism`;
    return () => void (document.title = 'Latism');
  }, [project?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ compile

  const compilingRef = useRef(false);
  /** The open file: compiling from a .tex document of its own compiles that document (see the server). */
  const openNow = useRef(activeFile);
  openNow.current = activeFile;
  /** A compile asked for while one runs: it runs next, so no edit is left out of the PDF. */
  const queuedRef = useRef<'quick' | 'full' | null>(null);
  const editable = canEdit(project?.role);
  /**
   * Quick compiles (Auto, Ctrl+S) run TeX once so the PDF updates fast. When that leaves references
   * or citations behind, a full compile follows right away and the PDF settles a moment later.
   * The Compile button always compiles fully.
   */
  const runCompile = useCallback(
    async (quick: boolean) => {
      if (!editable) return;
      if (compilingRef.current) {
        if (queuedRef.current !== 'full') queuedRef.current = quick ? 'quick' : 'full';
        return;
      }
      compilingRef.current = true;
      setCompiling(displayName(user));
      let next: 'quick' | 'full' | null = null;
      try {
        const open = openNow.current;
        const r = await api.compile(projectId, displayName(user), quick, open && /\.tex$/i.test(open) ? open : null);
        setResult(r);
        if (r.pdf) {
          setHasPdf(true);
          setBuildId(r.buildId);
        }
        if (r.status === 'failure' || r.status === 'timeout') setShowLog(true);
        refreshSymbols();
        // Only after a quick compile: a full one that still has not settled is not retried.
        if (quick && r.settled === false && r.status !== 'timeout') next = 'full';
      } catch (err) {
        fail(err);
      } finally {
        compilingRef.current = false;
        setCompiling(null);
      }
      // A full compile wins over a quick one: it covers the queued edit and settles the document.
      const queued = queuedRef.current;
      queuedRef.current = null;
      next = queued === 'full' || next === 'full' ? 'full' : queued;
      if (next) void runCompileRef.current(next === 'quick');
    },
    [projectId, user, fail, refreshSymbols, editable],
  );
  const runCompileRef = useRef(runCompile);
  runCompileRef.current = runCompile;
  const compile = useCallback(() => runCompile(false), [runCompile]);
  const quickCompile = useCallback(() => runCompile(true), [runCompile]);

  const autoTimer = useRef<number | undefined>(undefined);
  const onLocalEdit = useCallback(() => {
    if (!autoCompile) return;
    window.clearTimeout(autoTimer.current);
    autoTimer.current = window.setTimeout(quickCompile, AUTO_COMPILE_DELAY);
  }, [autoCompile, quickCompile]);
  useEffect(() => () => window.clearTimeout(autoTimer.current), []);

  // Ctrl+S anywhere on the page compiles instead of "save page as".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
        // The editor handles its own Ctrl+S (and prevents the default): compile once, not twice.
        if (e.defaultPrevented) return;
        e.preventDefault();
        quickCompile();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickCompile]);

  // ------------------------------------------------------------ collaboration events

  const activeRef = useRef(activeFile);
  activeRef.current = activeFile;
  // With sign-in the server names people by email; without it, by the name they typed.
  const self = session.email ?? displayName(user);
  const personName = (who: string) => (who.includes('@') ? nameFromEmail(who) : who);
  const onEvent = useCallback(
    (e: ProjectEvent) => {
      switch (e.type) {
        case 'tree':
          refreshFiles();
          break;
        case 'project':
          loadProject();
          setShareVersion((v) => v + 1);
          break;
        case 'project-deleted':
          dialog
            .confirm({ title: 'Project deleted', message: 'The owner deleted this project.', confirmLabel: 'Back to projects' })
            .then(() => navigate('/'));
          break;
        case 'access-removed':
          dialog
            .confirm({
              title: 'You no longer have access',
              message: 'The owner removed you from this project.',
              confirmLabel: 'Back to projects',
            })
            .then(() => navigate('/'));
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
          if (e.by !== self) setCompiling(e.by ? personName(e.by) : 'someone else');
          break;
        case 'compiled':
          if (e.status !== 'failure') {
            setHasPdf(true);
            setBuildId(e.buildId);
          }
          if (e.by !== self) {
            setCompiling(null);
            toast(`${e.by ? personName(e.by) : 'Someone'} recompiled the document`);
          }
          break;
      }
    },
    [refreshFiles, loadProject, setActiveFile, project?.mainFile, toast, self, dialog],
  );
  const { users, agents, connected } = useProjectEvents(projectId, user, activeFile, onEvent);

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
      setView('source');
      if (line) setJump({ line, nonce: Date.now() });
    },
    [setActiveFile],
  );

  const forwardSync = async () => {
    if (!activeFile) return;
    try {
      const pos = await api.forward(projectId, activeFile, cursor.line, cursor.column);
      if (pos.length) {
        setView('pdf');
        setHighlight({ pos: pos[0], nonce: Date.now() });
      } else toast('Position not found in the PDF (try recompiling)');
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

  // Without sign-in nobody has a name yet: offer one, without blocking the workspace.
  const [nameDismissed, setNameDismissed] = useStored('latex-studio:name-dismissed', false);
  const askName = !user.name && !session.email && !nameDismissed;

  // ------------------------------------------------------------ derived

  const diagnostics = useMemo(
    () => (result?.entries ?? []).filter((e) => e.file === activeFile),
    [result, activeFile],
  );
  const errorCount = result?.entries.filter((e) => e.level === 'error').length ?? 0;
  const issues = useMemo(() => {
    const worst: Record<string, Severity> = {};
    for (const e of result?.entries ?? []) {
      if (!e.file || e.level === 'typesetting') continue;
      if (e.level === 'error' || !worst[e.file]) worst[e.file] = e.level;
    }
    return worst;
  }, [result]);
  const warningCount = result?.entries.filter((e) => e.level === 'warning').length ?? 0;
  const getSymbols = useCallback(
    () => ({ ...symbols.current, files: files.filter((f) => f.type === 'file').map((f) => f.path) }),
    [files],
  );

  if (loadError) {
    return (
      <div className="center-page">
        <h2>Could not open the project</h2>
        <p className="muted">{loadError}</p>
        <a className="btn btn-primary" href="/">← Back to projects</a>
      </div>
    );
  }
  if (!project) return <div className="center-page muted">Loading project…</div>;

  const clampSidebar = (w: number) => Math.min(500, Math.max(160, w));
  const onDragSidebar = (x: number) => setSidebarW(clampSidebar(x - body.current!.getBoundingClientRect().left));
  const clampRatio = (r: number) => Math.min(0.8, Math.max(0.2, r));
  const onDragPdf = (x: number) => {
    const rect = body.current!.getBoundingClientRect();
    const left = rect.left + sidebarW;
    setPdfRatio(clampRatio(1 - (x - left) / (rect.right - left)));
  };
  const onNudgePdf = (dx: number) => {
    const width = body.current!.getBoundingClientRect().width - sidebarW;
    setPdfRatio(clampRatio(pdfRatio - dx / width));
  };

  const activeIsText = activeFile !== null && isTextFile(activeFile);
  const canAssist = !!session.ai && editable && activeIsText && syncStatus === 'synced';
  const openAssistant = () => {
    const target = editorHandle.current?.target();
    if (target) setAssistTarget(target);
  };
  const closeAssistant = () => {
    setAssistTarget(null);
    // After the dialog has handed focus back to whatever opened it.
    requestAnimationFrame(() => editorHandle.current?.focus());
  };
  const me = displayName(user);
  const statusLabel = result
    ? { success: 'Compiled', error: 'Compiled with errors', failure: 'Failed', timeout: 'Timed out' }[result.status]
    : null;

  return (
    <div className="editor-page">
      <header className="topbar">
        <a className="brand" href="/" aria-label="All projects" title="All projects">
          <Wordmark />
        </a>
        {editable ? (
          <button className="project-name" onClick={renameProject} title="Rename project">{project.name}</button>
        ) : (
          <span className="project-name static">{project.name}</span>
        )}
        {!editable && (
          <span className="view-only-badge" title="The owner shared this project with you read-only">
            <Icon name="eye" size={14} />
            View only
          </span>
        )}
        <span className="spacer" />
        <AgentChips agents={agents} />
        <div className="avatars" aria-label={others.length ? `Also editing: ${others.map((u) => u.name).join(', ')}` : undefined}>
          {others.map((u) => (
            <span key={u.clientId} className="avatar" style={{ background: u.color }} title={`${u.name}${u.email ? ` (${u.email})` : ''}${u.file ? ` – in ${u.file}` : ''}`}>
              {u.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          <span
            className={`conn-dot ${connected ? 'on' : 'off'}`}
            role="img"
            aria-label={connected ? 'Connected' : 'Disconnected, retrying'}
            title={connected ? 'Connected' : 'Disconnected, retrying…'}
          />
        </div>
        {editable && (
          <button className="btn topbar-btn" onClick={() => setGithubOpen(true)} title="Push to and pull from GitHub">
            <Icon name="github" />
            <span className="btn-label">GitHub</span>
          </button>
        )}
        <button className="btn topbar-btn" onClick={() => setShareOpen(true)} title="Share for real-time editing">
          <Icon name="share" />
          <span className="btn-label">Share</span>
        </button>
        <Menu
          className="btn topbar-btn"
          label={
            <>
              <Icon name="download" />
              <span className="btn-label">Download</span>
              <Icon name="chevronDown" size={14} className="menu-caret" />
            </>
          }
          items={[
            { label: 'PDF', hint: hasPdf ? 'output.pdf' : 'Compile first', href: hasPdf ? pdfDownloadUrl(projectId) : undefined, disabled: !hasPdf },
            { label: 'Source', hint: '.zip of all files', href: zipUrl(projectId) },
          ]}
        />
        <AppearanceToggle className="btn topbar-btn topbar-icon" />
        <button className="user-chip" onClick={changeUserName} title="Change display name" aria-label={`Display name: ${me}. Change`}>
          <span className="avatar small" style={{ background: user.color }} aria-hidden="true">{me.slice(0, 1).toUpperCase()}</span>
          <span className="btn-label">{me}</span>
        </button>
      </header>

      {askName && <NameStrip onDismiss={() => setNameDismissed(true)} />}

      {narrow && (
        <nav className="view-switch" aria-label="Panes">
          {(['files', 'source', 'pdf'] as View[]).map((v) => (
            <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => setView(v)}>
              {v === 'files' ? 'Files' : v === 'source' ? 'Source' : 'PDF'}
              {v === 'pdf' && errorCount > 0 && (
                <span className="count" aria-label={`${errorCount} errors`}>
                  <Slug level="error" />
                  {errorCount}
                </span>
              )}
            </button>
          ))}
        </nav>
      )}

      <div className={`workspace ${narrow ? `narrow view-${view}` : ''}`} ref={body}>
        <aside className="sidebar" style={narrow ? undefined : { width: sidebarW }} aria-label="Project files">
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
            readOnly={!editable}
            issues={issues}
          />
          {activeIsText && (
            <div className={`outline-wrap ${outlineOpen ? 'open' : ''}`}>
              <button className="outline-toggle" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
                <Icon name={outlineOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                File outline
              </button>
              {outlineOpen && <Outline text={text} currentLine={cursor.line} onJump={(line) => openFile(activeFile!, line)} />}
            </div>
          )}
        </aside>
        <Divider label="Resize file panel" onDrag={onDragSidebar} onNudge={(dx) => setSidebarW(clampSidebar(sidebarW + dx))} />

        <section className="editor-pane" style={narrow ? undefined : { flexBasis: `${(1 - pdfRatio) * 100}%` }} aria-label="Source">
          <div className="pane-toolbar">
            <span className="file-path" title={activeFile ?? undefined}>{activeFile ?? '—'}</span>
            {activeIsText && syncStatus !== 'synced' && (
              <span className={`sync-status ${syncStatus}`} role="status">
                {syncStatus === 'connecting' ? 'Connecting…' : syncStatus === 'offline' ? 'Offline – changes will sync when the connection is back' : 'This file no longer exists'}
              </span>
            )}
            <span className="spacer" />
            {activeIsText && (
              <>
                <span className="muted small tabular">Ln {cursor.line}</span>
                <button className="btn-small" onClick={forwardSync} disabled={!hasPdf} title="Find the cursor position in the PDF">
                  <Icon name="locate" size={14} />
                  Go to PDF
                </button>
                {canAssist && (
                  <button className="btn-small" onClick={openAssistant} title="Rewrite the selected lines, or the whole file, with AI (Ctrl+K)">
                    <Icon name="sparkle" size={14} />
                    Assistant
                  </button>
                )}
              </>
            )}
          </div>
          {activeFile && activeIsText ? (
            <Editor
              key={`${editorNonce}-${editable}`}
              readOnly={!editable}
              projectId={projectId}
              filePath={activeFile}
              user={user}
              diagnostics={diagnostics}
              jump={jump}
              symbols={getSymbols}
              onCompile={quickCompile}
              onLocalEdit={onLocalEdit}
              onText={setText}
              onCursor={(line, column) => setCursor({ line, column })}
              onStatus={setSyncStatus}
              handle={editorHandle}
              onAssistant={canAssist ? openAssistant : undefined}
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
        <Divider label="Resize PDF panel" onDrag={onDragPdf} onNudge={onNudgePdf} />

        <section className="pdf-pane" style={narrow ? undefined : { flexBasis: `${pdfRatio * 100}%` }} aria-label="PDF preview">
          <div className="pdf-area">
            <PdfViewer
              url={hasPdf && buildId ? pdfUrl(projectId, buildId) : null}
              highlight={highlight}
              onReverse={reverseSync}
              compiling={!!compiling}
              toolbarStart={
                <>
                  {editable && (
                    <>
                      <button className="btn-small btn-primary compile-btn" onClick={compile} disabled={!!compiling} title="Compile (Ctrl+S)">
                        {compiling ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" size={13} />}
                        {compiling ? 'Compiling…' : 'Compile'}
                      </button>
                      <select
                        className="select select-small engine-select"
                        value={project.engine}
                        onChange={(e) => updateProject({ engine: e.target.value as Engine })}
                        aria-label="Compiler"
                        title="Compiler"
                      >
                        {(Object.keys(ENGINE_LABEL) as Engine[]).map((e) => (
                          <option key={e} value={e}>{ENGINE_LABEL[e]}</option>
                        ))}
                      </select>
                    </>
                  )}
                  <button
                    className={`btn-small ${showLog ? 'active' : ''}`}
                    aria-pressed={showLog}
                    onClick={() => setShowLog(!showLog)}
                    title="Errors, warnings and the raw log"
                  >
                    <Icon name="list" size={14} />
                    Log
                    {errorCount > 0 && (
                      <span className="count" aria-label={`${errorCount} errors`}>
                        <Slug level="error" />
                        {errorCount}
                      </span>
                    )}
                    {warningCount > 0 && (
                      <span className="count" aria-label={`${warningCount} warnings`}>
                        <Slug level="warning" />
                        {warningCount}
                      </span>
                    )}
                  </button>
                  {editable && (
                    <label className="checkbox auto-compile" title="Recompile 2 seconds after you stop typing">
                      <input type="checkbox" checked={autoCompile} onChange={(e) => setAutoCompile(e.target.checked)} />
                      Auto
                    </label>
                  )}
                  <span role="status" className="compile-status">
                    {compiling && compiling !== me ? (
                      <span className="muted small">{compiling} is compiling…</span>
                    ) : (
                      result && !compiling && <span className={`status-pill status-${result.status}`}>{statusLabel}</span>
                    )}
                  </span>
                </>
              }
            />
            {showLog && (
              <LogPanel
                result={result}
                onJump={(file, line) => openFile(file, line)}
                onClose={() => setShowLog(false)}
                onClearCache={
                  editable
                    ? async () => {
                        await api.clearCache(projectId).catch(fail);
                        compile();
                      }
                    : undefined
                }
              />
            )}
          </div>
        </section>
      </div>

      {assistTarget && activeFile && (
        <AssistantDialog
          projectId={projectId}
          file={activeFile}
          target={assistTarget}
          errors={diagnostics}
          onApply={(text) => {
            const result = editorHandle.current?.apply(assistTarget, text) ?? 'gone';
            if (result === 'applied') toast('Applied. Ctrl+Z undoes it.');
            return result;
          }}
          onClose={closeAssistant}
        />
      )}

      {githubOpen && <GitHubDialog project={project} onClose={() => setGithubOpen(false)} onChanged={() => void loadProject()} />}
      {shareOpen &&
        (session.auth === 'access' ? (
          <ShareByEmailDialog
            projectId={projectId}
            role={project.role}
            me={session.email}
            version={shareVersion}
            onClose={() => setShareOpen(false)}
          />
        ) : (
          <ShareDialog projectId={projectId} onClose={() => setShareOpen(false)} />
        ))}

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}

/** A quiet strip under the shell bar asking for a display name; the editor stays usable. */
function NameStrip({ onDismiss }: { onDismiss: () => void }) {
  const [value, setValue] = useState('');
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (value.trim()) setUserName(value);
  };
  return (
    <form className="name-strip" onSubmit={save}>
      <label htmlFor="name-strip-input">Add your name so the people editing with you know who you are.</label>
      <input
        id="name-strip-input"
        className="text-input"
        placeholder="e.g. Alex"
        maxLength={40}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button className="btn btn-primary" type="submit" disabled={!value.trim()}>Save</button>
      <button className="btn" type="button" onClick={onDismiss}>Not now</button>
    </form>
  );
}
