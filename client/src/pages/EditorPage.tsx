import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../router';
import { crumb } from '../clientLog';
import {
  api, AuthExpiredError, canEdit, canManage, isImageFile, isMarkdownFile, isPdfFile, isTextFile, pdfDownloadUrl, pdfUrl, rawDownloadUrl, rawUrl, zipUrl,
  type CitationDetail, type CompileEntry, type CompileResult, type Engine, type FileEntry,
  type LabelDetail, type OutlineItem, type ProjectMeta, type SyncTexPosition,
} from '../api';
import { AssistantDialog } from '../components/Assistant';
import { Editor, type EditTarget, type EditorHandle, type SyncStatus } from '../components/Editor';
import { FileSwitcher } from '../components/FileSwitcher';
import { FileTree } from '../components/FileTree';
import { LogPanel } from '../components/LogPanel';
import { Outline } from '../components/Outline';
import { PdfViewer } from '../components/PdfViewer';
import { Divider } from '../components/Divider';
import { SearchDialog } from '../components/SearchDialog';
import { useDialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { NoteDisplayControl } from '../components/NoteDisplay';
import { Menu, MENU_SEPARATOR } from '../components/Menu';
import { setAppearance, useAppearance } from '../appearance';
import { copyText, ShareByEmailDialog, ShareDialog } from '../components/Share';
import { AppearanceToggle, Slug, Wordmark, type Severity } from '../components/Marks';
import { useProjectEvents, type ProjectEvent } from '../useProjectEvents';
import { AgentChips } from '../components/AgentChips';
import { GitHubDialog } from '../components/GitHub';
import { SettingsModal } from '../components/SettingsModal';
import { ConnectAiDialog } from '../components/ConnectAi';
import { SnapshotsDialog } from '../components/Snapshots';
import { uploadPastedImages } from '../editor/clipboard';
import { countLatexWords, countMarkdownWords } from '../wordCount';
import { nameFromEmail, signInUrl, useSession } from '../session';
import { displayName, setUserName, useUser } from '../user';

const MarkdownPane = lazy(() => import('../components/MarkdownPane').then((m) => ({ default: m.MarkdownPane })));

const ENGINE_LABEL: Record<Engine, string> = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const AUTO_COMPILE_DELAY = 2000;

function useStored<T>(key: string, initial: T): [T, (v: T, persist?: boolean) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T, persist = true) => {
      setValue(v);
      if (persist) {
        try {
          localStorage.setItem(key, JSON.stringify(v));
        } catch {
          /* storage full */
        }
      }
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

type View = 'files' | 'source' | 'pdf';

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: { label: string; href: string };
}

export function EditorPage({ projectId }: { projectId: string }) {
  const user = useUser();
  const dialog = useDialog();
  const session = useSession();

  const [project, setProject] = useState<ProjectMeta | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useStored<string | null>(`latex-studio:${projectId}:file`, null);

  const [compiling, setCompiling] = useState<string | null>(null);
  const [result, setResult] = useState<CompileResult | null>(null);
  const [buildId, setBuildId] = useState<string | null>(null);
  const [hasPdf, setHasPdf] = useState(false);
  const [rawPdfRev, setRawPdfRev] = useState(0);
  /** Which .tex document produced the PDF currently shown in the viewer. */
  const [compiledFile, setCompiledFile] = useState<string | null>(null);
  const [autoCompile, setAutoCompile] = useStored('latex-studio:auto-compile', false);
  const [showLog, setShowLog] = useState(false);

  const [text, setText] = useState('');
  const [wordStats, setWordStats] = useState({ words: 0, chars: 0 });
  /** Full cursor coordinates in a ref for SyncTeX; only line changes trigger a React render. */
  const cursorRef = useRef({ line: 1, column: 0 });
  const [cursorLine, setCursorLine] = useState(1);
  const [jump, setJump] = useState<{ line: number; nonce: number } | null>(null);
  const [highlight, setHighlight] = useState<{ pos: SyncTexPosition; nonce: number } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('connecting');
  useEffect(() => crumb(`editor ${syncStatus}`), [syncStatus]);
  const [editorNonce, setEditorNonce] = useState(0);
  const editorHandle = useRef<EditorHandle | null>(null);
  const [assistTarget, setAssistTarget] = useState<EditTarget | null>(null);
  const [assistInit, setAssistInit] = useState<{
    instruction?: string;
    autoRun?: boolean;
    extraErrors?: CompileEntry[];
  } | null>(null);
  const pendingFixRef = useRef<{ file: string; entry: CompileEntry } | null>(null);
  const symbols = useRef<{
    labels: string[];
    citations: string[];
    commands?: string[];
    labelDetails?: Record<string, LabelDetail>;
    citationDetails?: Record<string, CitationDetail>;
    outline?: OutlineItem[];
  }>({
    labels: [],
    citations: [],
    commands: [],
    outline: [],
  });

  const [sidebarW, setSidebarW] = useStored('latex-studio:sidebar-w', 240);
  const [pdfRatio, setPdfRatio] = useStored('latex-studio:pdf-ratio', 0.5);
  const [outlineOpen, setOutlineOpen] = useStored('latex-studio:outline-open', true);
  const [sidebarOpen, setSidebarOpen] = useStored('latism:sidebar-open', true);
  const [pdfOpen, setPdfOpen] = useStored('latism:pdf-open', true);
  const [mdMode, setMdMode] = useStored<'live' | 'read' | 'source'>('latism:md-mode', 'live');
  const [recentFiles, setRecentFiles] = useStored<string[]>(`latism:project:${projectId}:recent`, []);
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const recentRef = useRef(recentFiles);
  recentRef.current = recentFiles;
  const outlineOpenRef = useRef(outlineOpen);
  outlineOpenRef.current = outlineOpen;
  const latestTextRef = useRef('');

  const [shareOpen, setShareOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectAiOpen, setConnectAiOpen] = useState(false);
  const [authExpired, setAuthExpired] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const body = useRef<HTMLDivElement>(null);
  const narrow = useMedia('(max-width: 900px)');
  // Phones: the secondary top bar buttons go into one menu so the bar stays one row.
  const phone = useMedia('(max-width: 640px)');
  const appearance = useAppearance();
  const [view, setView] = useState<View>('source');

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 30000 : kind === 'error' ? 6000 : 3500);
  }, []);
  const fail = useCallback(
    (err: unknown) =>
      toast(
        err instanceof Error ? err.message : String(err),
        'error',
        err instanceof AuthExpiredError ? { label: 'Sign in again', href: signInUrl() } : undefined,
      ),
    [toast],
  );

  // ------------------------------------------------------------ loading

  const loadedOnce = useRef(false);
  const [shareVersion, setShareVersion] = useState(0);
  const loadProject = useCallback(async () => {
    try {
      const p = await api.project(projectId);
      if (p.kind === 'vault') {
        navigate(`/vault/${projectId}${location.search}`, { replace: true });
        return null;
      }
      crumb('project loaded', { files: p.files.length, pdf: p.hasPdf });
      setProject(p);
      setFiles(p.files);
      setAuthExpired(false);
      loadedOnce.current = true;
      return p;
    } catch (err) {
      if (!loadedOnce.current) {
        setAuthExpired(err instanceof AuthExpiredError);
        setLoadError(err instanceof Error ? err.message : String(err));
      }
      return null;
    }
  }, [projectId]);

  const refreshFiles = useCallback(() => api.files(projectId).then(setFiles).catch(fail), [projectId, fail]);
  const [symbolsVersion, setSymbolsVersion] = useState(0);
  const [liveDiagnostics, setLiveDiagnostics] = useState<CompileEntry[]>([]);
  const refreshSymbols = useCallback(
    () =>
      api
        .symbols(projectId)
        .then((s) => {
          symbols.current = s;
          setSymbolsVersion((v) => v + 1);
        })
        .catch(() => {}),
    [projectId],
  );

  useEffect(() => {
    setSymbolsVersion(0);
    setLiveDiagnostics([]);
    loadProject().then((p) => {
      if (!p) return;
      const exists = (f: string | null) => f !== null && p.files.some((e) => e.path === f && e.type === 'file');
      if (!exists(activeFile)) setActiveFile(p.mainFile);
      if (p.hasPdf) {
        setCompiledFile(p.compiledFile ?? p.mainFile);
        setHasPdf(true);
        setBuildId(String(Date.now()));
      }
    });
    refreshSymbols();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    setLiveDiagnostics([]);
  }, [activeFile]);

  useEffect(() => {
    if (project) document.title = `${project.name} – Latism`;
    return () => void (document.title = 'Latism');
  }, [project?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  // Populate outline immediately if toggled open after editing while closed.
  useEffect(() => {
    if (outlineOpen) setText(latestTextRef.current);
  }, [outlineOpen]);

  // Refresh \label, \cite and custom macro completions when switching files (e.g. after editing references.bib).
  useEffect(() => {
    if (activeFile) refreshSymbols();
  }, [activeFile, refreshSymbols]);

  // ------------------------------------------------------------ compile

  const compilingRef = useRef(false);
  const openNow = useRef(activeFile);
  openNow.current = activeFile;
  const compiledFileRef = useRef(compiledFile);
  compiledFileRef.current = compiledFile;
  const queuedRef = useRef<'quick' | 'full' | null>(null);
  const editable = canEdit(project?.role);
  const isGuest = Boolean(session.guest);
  const viaShare = Boolean(project?.viaShareLink);
  const viaShareRef = useRef(viaShare);
  // Someone else's project, shared with you: copy it into your own projects and open the copy.
  const [copying, setCopying] = useState(false);
  const makeCopy = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const created = await api.duplicateProject(projectId);
      navigate(`/project/${created.id}`);
    } catch (err) {
      fail(err);
      setCopying(false);
    }
  };
  const canCopy = !!project && !canManage(project.role) && !isGuest && (session.canCreate ?? true);
  viaShareRef.current = viaShare;

  /**
   * Compiles whichever .tex document is currently open (or the root document that includes it if it is
   * a chapter fragment; or the last compiled .tex document when viewing a .bib/.sty/image).
   * Quick compiles run a single fast TeX pass (with precompiled .fmt for pdfLaTeX); the Compile button
   * runs a full multi-pass latexmk build.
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
      try {
        const open = openNow.current;
        const targetHint =
          open && /\.tex$/i.test(open) ? open : (compiledFileRef.current ?? project?.mainFile ?? null);
        const r = await api.compile(projectId, displayName(user), quick, targetHint, user.clientId);
        setResult(r);
        setCompiledFile(r.mainFile);
        if (r.pdf) {
          setHasPdf(true);
          setBuildId(r.buildId);
        } else {
          // Never leave an older PDF from a different .tex file on screen when this compile failed!
          setHasPdf(false);
          setBuildId(null);
        }
        if (r.status === 'failure' || r.status === 'timeout' || !r.pdf) {
          setShowLog(true);
          setPdfOpen(true);
        }
        refreshSymbols();
      } catch (err) {
        fail(err);
      } finally {
        compilingRef.current = false;
        setCompiling(null);
      }
      const queued = queuedRef.current;
      queuedRef.current = null;
      if (queued) void runCompileRef.current(queued === 'quick');
    },
    [projectId, project?.mainFile, user, fail, refreshSymbols, editable],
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

  // Global keyboard shortcuts: Ctrl+S / Ctrl+Enter compile; Ctrl+Shift+F searches all project files; Ctrl+P quick file switcher; Ctrl+\ toggle sidebar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (!e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setSwitcherOpen(true);
        return;
      }
      if (!e.shiftKey && (e.key === '\\' || e.code === 'Backslash')) {
        e.preventDefault();
        setSidebarOpen(!sidebarOpenRef.current);
        return;
      }
      if (!e.shiftKey && (e.key === 's' || e.key === 'Enter')) {
        if (e.defaultPrevented) return;
        e.preventDefault();
        quickCompile();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickCompile, setSidebarOpen]);

  // ------------------------------------------------------------ collaboration events

  const activeRef = useRef(activeFile);
  activeRef.current = activeFile;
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
            .alert({ title: 'Project deleted', message: 'The owner deleted this project.', confirmLabel: isGuest ? 'Go to Latism' : 'Back to projects' })
            .then(() => navigate('/'));
          break;
        case 'access-removed':
          dialog
            .alert({
              title: viaShareRef.current ? 'Share link inactive' : 'You no longer have access',
              message: viaShareRef.current
                ? 'The owner turned off or reset the share link for this project.'
                : 'The owner removed you from this project.',
              confirmLabel: isGuest ? 'Go to Latism' : 'Back to projects',
            })
            .then(() => navigate('/'));
          break;
        case 'renamed': {
          const cur = activeRef.current;
          if (cur && (cur === e.from || cur.startsWith(e.from + '/'))) setActiveFile(e.to + cur.slice(e.from.length));
          const comp = compiledFileRef.current;
          if (comp && (comp === e.from || comp.startsWith(e.from + '/'))) setCompiledFile(e.to + comp.slice(e.from.length));
          break;
        }
        case 'deleted': {
          const cur = activeRef.current;
          if (cur && (cur === e.path || cur.startsWith(e.path + '/'))) {
            setActiveFile(project?.mainFile ?? null);
            toast(`"${cur}" was deleted`);
          }
          const comp = compiledFileRef.current;
          if (comp && (comp === e.path || comp.startsWith(e.path + '/'))) {
            setCompiledFile(project?.mainFile ?? null);
          }
          break;
        }
        case 'compiling': {
          const fromElsewhere = e.clientId ? e.clientId !== user.clientId : !compilingRef.current;
          if (fromElsewhere && (!e.mainFile || !compiledFileRef.current || e.mainFile === compiledFileRef.current)) {
            setCompiling(e.by ? personName(e.by) : 'someone else');
          }
          break;
        }
        case 'compiled': {
          const fromElsewhere = e.clientId ? e.clientId !== user.clientId : !compilingRef.current;
          if (fromElsewhere) {
            setCompiling(null);
            // Only replace our displayed PDF when we have none yet or are viewing the same compiled target.
            const sameTarget = !compiledFileRef.current || !e.mainFile || e.mainFile === compiledFileRef.current;
            if (sameTarget && e.status !== 'failure') {
              if (e.mainFile) setCompiledFile(e.mainFile);
              setHasPdf(true);
              setBuildId(e.buildId);
              toast(`${e.by ? personName(e.by) : 'Someone'} recompiled ${e.mainFile ?? 'the document'}`);
            }
          }
          break;
        }
        case 'update-available':
          toast('A new version of Latism is live.', 'info', { label: 'Reload', href: location.pathname + location.search });
          break;
      }
    },
    [refreshFiles, loadProject, setActiveFile, project?.mainFile, toast, user.clientId, dialog, isGuest],
  );
  const { users, agents, connected } = useProjectEvents(projectId, user, activeFile, onEvent);

  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;
  useEffect(() => {
    if (syncStatusRef.current === 'gone' && activeFile && files.some((f) => f.path === activeFile)) {
      setEditorNonce((n) => n + 1);
    }
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps
  const others = useMemo(() => {
    const myEmail = session.email?.toLowerCase();
    const byKey = new Map<string, (typeof users)[number]>();
    for (const u of users) {
      if (u.clientId === user.clientId) continue;
      if (myEmail && u.email?.toLowerCase() === myEmail) continue;
      const key = u.email ? `email:${u.email.toLowerCase()}` : `client:${u.clientId}`;
      byKey.set(key, u);
    }
    return [...byKey.values()];
  }, [users, user.clientId, session.email]);

  // ------------------------------------------------------------ navigation & callbacks

  const handleText = useCallback((nextText: string) => {
    latestTextRef.current = nextText;
    const isMd = isMarkdownFile(activeRef.current ?? '');
    setWordStats(isMd ? countMarkdownWords(nextText) : countLatexWords(nextText));
    if (outlineOpenRef.current) setText(nextText);
  }, []);

  const handleCursor = useCallback((line: number, column: number) => {
    cursorRef.current = { line, column };
    setCursorLine((prev) => (prev === line ? prev : line));
  }, []);
  const handleMarkdownCursor = useCallback((line: number) => handleCursor(line, 0), [handleCursor]);

  const recordRecent = useCallback(
    (path: string) => {
      const next = [path, ...recentRef.current.filter((p) => p !== path)].slice(0, 12);
      setRecentFiles(next);
    },
    [setRecentFiles],
  );

  const openFile = useCallback(
    (path: string, line?: number) => {
      recordRecent(path);
      setActiveFile(path);
      setView('source');
      if (line) setJump({ line, nonce: Date.now() });
    },
    [recordRecent, setActiveFile],
  );

  const forwardSync = async () => {
    if (!activeFile) return;
    try {
      const { line, column } = cursorRef.current;
      const pos = await api.forward(projectId, activeFile, line, column, compiledFile);
      if (pos.length) {
        setView('pdf');
        setHighlight({ pos: pos[0], nonce: Date.now() });
      } else toast('Position not found in the PDF (try recompiling this file)');
    } catch (err) {
      fail(err);
    }
  };

  const reverseSync = useCallback(
    async (page: number, x: number, y: number) => {
      try {
        const r = await api.reverse(projectId, page, x, y, compiledFileRef.current);
        if (r) openFile(r.file, r.line);
      } catch (err) {
        fail(err);
      }
    },
    [projectId, openFile, fail],
  );

  // ------------------------------------------------------------ file operations

  const createEntry = useCallback(
    async (type: 'file' | 'folder', dir: string) => {
      const name = await dialog.prompt({
        title: type === 'file' ? 'New file' : 'New folder',
        message: dir ? `In folder: ${dir}/` : undefined,
        defaultValue: type === 'file' ? 'new-document.tex' : 'new-folder',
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
    },
    [dialog, projectId, refreshFiles, openFile, fail],
  );

  const upload = useCallback(
    async (dir: string, list: File[]) => {
      try {
        const { paths } = await api.upload(projectId, dir, list);
        if (activeRef.current && paths.includes(activeRef.current)) setRawPdfRev((v) => v + 1);
        await refreshFiles();
        toast(`Uploaded ${paths.length} file(s)`);
      } catch (err) {
        fail(err);
      }
    },
    [projectId, refreshFiles, toast, fail],
  );

  const move = useCallback(
    async (from: string, to: string) => {
      try {
        await api.rename(projectId, from, to);
        if (activeRef.current && (activeRef.current === from || activeRef.current.startsWith(from + '/'))) {
          setActiveFile(to + activeRef.current.slice(from.length));
        }
        await Promise.all([refreshFiles(), loadProject()]);
      } catch (err) {
        fail(err);
      }
    },
    [projectId, setActiveFile, refreshFiles, loadProject, fail],
  );

  const rename = useCallback(
    async (path: string) => {
      const to = await dialog.prompt({
        title: 'Rename',
        message: 'Enter the new name.',
        defaultValue: path,
        confirmLabel: 'Rename',
      });
      if (!to || to === path) return;
      void move(path, to);
    },
    [dialog, move],
  );

  const remove = useCallback(
    async (path: string) => {
      const ok = await dialog.confirm({
        title: 'Delete',
        message: `Delete "${path}"? This cannot be undone.`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteFile(projectId, path);
        if (activeRef.current && (activeRef.current === path || activeRef.current.startsWith(path + '/'))) {
          setActiveFile(project?.mainFile ?? null);
        }
        await refreshFiles();
      } catch (err) {
        fail(err);
      }
    },
    [dialog, projectId, project?.mainFile, setActiveFile, refreshFiles, fail],
  );

  const handleMoveToDir = useCallback(
    (from: string, dir: string) => {
      const base = from.split('/').pop()!;
      void move(from, dir ? `${dir}/${base}` : base);
    },
    [move],
  );

  const updateProject = useCallback(
    async (patch: Partial<Pick<ProjectMeta, 'name' | 'mainFile' | 'engine'>>) => {
      try {
        setProject(await api.updateProject(projectId, patch));
      } catch (err) {
        fail(err);
      }
    },
    [projectId, fail],
  );

  const handleSetMain = useCallback((p: string) => void updateProject({ mainFile: p }), [updateProject]);

  const renameProject = async () => {
    const name = await dialog.prompt({ title: 'Rename project', defaultValue: project?.name, confirmLabel: 'Save' });
    if (name) void updateProject({ name });
  };

  const changeUserName = async () => {
    const name = await dialog.prompt({
      title: 'Display name',
      message: 'Shown to the people editing with you.',
      defaultValue: user.name,
      placeholder: 'e.g. Clara',
      confirmLabel: 'Save',
    });
    if (!name) return;
    if (session.email) {
      try {
        const res = await api.updateProfile(name);
        setUserName(res.name);
        return;
      } catch (err) {
        fail(err);
        return;
      }
    }
    setUserName(name);
  };

  const [nameDismissed, setNameDismissed] = useStored('latex-studio:name-dismissed', false);
  const askName = editable && !user.name && !session.email && !nameDismissed;

  // ------------------------------------------------------------ derived

  const compileDiagnostics = useMemo(
    () => (result?.entries ?? []).filter((e) => e.file === activeFile),
    [result, activeFile],
  );
  const activeLiveSupported = activeFile !== null && /\.(tex|bib)$/i.test(activeFile);
  const allEntries = useMemo(() => {
    const others = (result?.entries ?? []).filter((e) => !activeLiveSupported || e.file !== activeFile);
    return activeLiveSupported ? [...liveDiagnostics, ...others] : (result?.entries ?? []);
  }, [result, activeFile, activeLiveSupported, liveDiagnostics]);
  const errorCount = allEntries.filter((e) => e.level === 'error').length;
  const warningCount = allEntries.filter((e) => e.level === 'warning').length;
  const issues = useMemo(() => {
    const worst: Record<string, Severity> = {};
    for (const e of allEntries) {
      if (!e.file || e.level === 'typesetting') continue;
      if (e.level === 'error' || !worst[e.file]) worst[e.file] = e.level;
    }
    return worst;
  }, [allEntries]);
  const getSymbols = useCallback(
    () => ({ ...symbols.current, files: files.filter((f) => f.type === 'file').map((f) => f.path) }),
    [files],
  );

  const activeIsText = activeFile !== null && isTextFile(activeFile);
  const activeIsMd = activeFile !== null && isMarkdownFile(activeFile);
  const activeIsPdf = activeFile !== null && isPdfFile(activeFile);
  const activeFileSize = useMemo(
    () => (activeFile ? files.find((f) => f.path === activeFile && f.type === 'file')?.size : undefined),
    [files, activeFile],
  );
  const canAssist = !!session.ai && editable && activeIsText && (!activeIsMd || mdMode === 'source') && syncStatus === 'synced';
  const openAssistant = useCallback(() => {
    const target = editorHandle.current?.target();
    if (target) {
      setAssistInit(null);
      setAssistTarget(target);
    }
  }, []);

  const launchFixForEntry = useCallback((entry: CompileEntry) => {
    const h = editorHandle.current;
    if (!h) return;
    const target =
      entry.line !== null
        ? h.targetRange(Math.max(1, entry.line - 15), entry.line + 15)
        : h.target();
    const useWholeIfSmall = target.lines <= 60 ? h.target() : target;
    setAssistInit({
      instruction: `Fix this LaTeX compile error with the smallest safe change${entry.line ? ` (near line ${entry.line})` : ''}: ${entry.message}`,
      autoRun: true,
      extraErrors: [entry],
    });
    setAssistTarget(useWholeIfSmall);
  }, []);

  useEffect(() => {
    const pending = pendingFixRef.current;
    if (!pending || !session.ai || !editable) return;
    if (activeFile === pending.file && syncStatus === 'synced' && editorHandle.current) {
      pendingFixRef.current = null;
      launchFixForEntry(pending.entry);
    }
  }, [activeFile, syncStatus, session.ai, editable, launchFixForEntry]);

  const fixWithAi = useCallback(
    (entry: CompileEntry) => {
      const targetFile = entry.file ?? compiledFileRef.current ?? project?.mainFile ?? null;
      if (!targetFile) return;
      if (activeRef.current === targetFile && syncStatusRef.current === 'synced' && editorHandle.current) {
        launchFixForEntry(entry);
      } else {
        pendingFixRef.current = { file: targetFile, entry };
        openFile(targetFile, entry.line ?? undefined);
      }
    },
    [project?.mainFile, launchFixForEntry, openFile],
  );

  const closeAssistant = () => {
    setAssistTarget(null);
    setAssistInit(null);
    requestAnimationFrame(() => editorHandle.current?.focus());
  };

  const filesRef = useRef(files);
  filesRef.current = files;
  const pasteImages = useCallback(
    async (blobs: File[]) => {
      try {
        const paths = await uploadPastedImages(projectId, blobs, filesRef.current);
        await refreshFiles();
        toast(`Pasted ${paths.join(', ')}`);
        return paths;
      } catch (err) {
        fail(err);
        return [];
      }
    },
    [projectId, refreshFiles, toast, fail],
  );

  const insertBibEntry = useCallback(async () => {
    const q = await dialog.prompt({
      title: 'Insert BibTeX from DOI or arXiv',
      message: 'Paste a DOI (e.g. 10.1038/nature14539) or arXiv ID / URL (e.g. 2301.07041).',
      placeholder: '10.1038/nature14539 or 2301.07041',
      confirmLabel: 'Insert',
    });
    if (!q) return;
    try {
      const res = await api.bibLookup(projectId, q);
      editorHandle.current?.append(res.bibtex);
      refreshSymbols();
      toast(`Inserted @${res.key} (${res.source.toUpperCase()})`);
    } catch (err) {
      fail(err);
    }
  }, [dialog, projectId, refreshSymbols, toast, fail]);

  const me = displayName(user);
  const statusLabel = result
    ? result.status === 'success' && result.settled === false
      ? 'Quick preview'
      : { success: 'Compiled', error: 'Compiled with errors', failure: 'Failed', timeout: 'Timed out' }[result.status]
    : null;
  const statusTitle =
    result?.status === 'success' && result.settled === false
      ? `${result.mainFile} · Quick 1-pass preview (${(result.durationMs / 1000).toFixed(2)}s). Click Compile to update references & contents.`
      : result
        ? `${result.mainFile} (${(result.durationMs / 1000).toFixed(2)}s)`
        : undefined;

  const pdfToolbarStart = useMemo(
    () => (
      <>
        {editable && (
          <>
            <button
              className="btn-small btn-primary compile-btn"
              onClick={compile}
              disabled={!!compiling}
              title={activeFile && /\.tex$/i.test(activeFile) ? `Compile ${activeFile} (Ctrl+S for quick pass)` : 'Compile (Ctrl+S)'}
            >
              {compiling ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" size={13} />}
              {compiling ? 'Compiling…' : 'Compile'}
            </button>
            <select
              className="select select-small engine-select"
              value={project?.engine ?? 'pdflatex'}
              onChange={(e) => void updateProject({ engine: e.target.value as Engine })}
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
          onClick={() => setShowLog((s) => !s)}
          title="Errors, warnings and the raw log"
        >
          <Icon name="list" size={14} />
          Log
          {errorCount > 0 && (
            <span className="count count-error" aria-label={`${errorCount} errors`}>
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
          <button
            type="button"
            className={`btn-small auto-toggle ${autoCompile ? 'active' : ''}`}
            aria-pressed={autoCompile}
            onClick={() => setAutoCompile(!autoCompile)}
            title="Automatically run a quick compile 2 seconds after you stop typing"
          >
            <span className="auto-dot" aria-hidden="true" />
            Auto
          </button>
        )}
        <span role="status" className="compile-status">
          {compiling && compiling !== me ? (
            <span className="muted small">{compiling} is compiling…</span>
          ) : (
            result && !compiling && (
              <span className={`status-pill status-${result.status}`} title={statusTitle}>
                {statusLabel}
                {compiledFile && project && compiledFile !== project.mainFile ? ` · ${compiledFile.split('/').pop()}` : ''}
              </span>
            )
          )}
        </span>
      </>
    ),
    [
      editable, compile, compiling, activeFile, project, updateProject, showLog,
      errorCount, warningCount, autoCompile, setAutoCompile, me, result, statusTitle, statusLabel, compiledFile,
    ],
  );

  const sidebarLatest = useRef(sidebarW);
  sidebarLatest.current = sidebarW;
  const ratioLatest = useRef(pdfRatio);
  ratioLatest.current = pdfRatio;

  if (loadError) {
    return (
      <div className="center-page">
        <h2>Could not open the project</h2>
        <p className="muted">{loadError}</p>
        <div className="center-actions">
          {(authExpired || isGuest) && <a className="btn btn-primary" href={signInUrl()}>{authExpired ? 'Sign in again' : 'Sign in'}</a>}
          <a className={authExpired || isGuest ? 'btn' : 'btn btn-primary'} href="/">{isGuest ? 'Latism home' : '← Back to projects'}</a>
        </div>
      </div>
    );
  }
  if (!project) return <div className="center-page muted">Loading project…</div>;

  const clampSidebar = (w: number) => Math.min(500, Math.max(160, w));
  const onDragSidebar = (x: number) => setSidebarW(clampSidebar(x - body.current!.getBoundingClientRect().left), false);
  const onEndSidebar = () => setSidebarW(sidebarLatest.current, true);

  const clampRatio = (r: number) => Math.min(0.8, Math.max(0.2, r));
  const onDragPdf = (x: number) => {
    const rect = body.current!.getBoundingClientRect();
    const sw = sidebarOpen ? sidebarW : 0;
    const left = rect.left + sw;
    setPdfRatio(clampRatio(1 - (x - left) / (rect.right - left)), false);
  };
  const onEndPdf = () => setPdfRatio(ratioLatest.current, true);
  const onNudgePdf = (dx: number) => {
    const sw = sidebarOpen ? sidebarW : 0;
    const width = body.current!.getBoundingClientRect().width - sw;
    setPdfRatio(clampRatio(pdfRatio - dx / width), true);
  };

  return (
    <div className="editor-page">
      <header className="topbar">
        <div className="topbar-start">
          <a className="brand" href="/" aria-label={isGuest ? 'Latism home' : 'All projects'} title={isGuest ? 'Latism home' : 'All projects'}>
            <Wordmark />
          </a>
          {!narrow && (
            <>
              <button
                className={`btn topbar-btn topbar-icon ${sidebarOpen ? 'active' : ''}`}
                aria-pressed={sidebarOpen}
                onClick={() => setSidebarOpen(!sidebarOpen)}
                aria-label="Toggle file panel (Ctrl+\)"
                title="Toggle file panel (Ctrl+\)"
              >
                <Icon name="panelLeft" />
              </button>
              <button
                className={`btn topbar-btn topbar-icon ${pdfOpen ? 'active' : ''}`}
                aria-pressed={pdfOpen}
                onClick={() => setPdfOpen(!pdfOpen)}
                aria-label="Toggle PDF preview"
                title="Toggle PDF preview"
              >
                <Icon name="panelRight" />
              </button>
            </>
          )}
          <button
            className="btn topbar-btn topbar-icon"
            onClick={() => setSearchOpen(true)}
            aria-label="Search in project (Ctrl+Shift+F)"
            title="Search in project (Ctrl+Shift+F) · Quick file open (Ctrl+P)"
          >
            <Icon name="search" />
          </button>
        </div>

        <div className="topbar-center">
          {editable ? (
            <button className="project-name" onClick={renameProject} title="Rename project">{project.name}</button>
          ) : (
            <span className="project-name static">{project.name}</span>
          )}
          {!editable && (
            <span
              className="view-only-badge"
              title={viaShare ? 'Viewing via a shared read-only link' : 'The owner shared this project with you read-only'}
            >
              <Icon name="eye" size={14} />
              View only
            </span>
          )}
        </div>

        <div className="topbar-end">
          <AgentChips agents={agents} />
          <div className="avatars" aria-label={others.length ? `Also editing: ${others.map((u) => u.name).join(', ')}` : undefined}>
            {others.map((u) => (
              <span key={u.email ? u.email.toLowerCase() : u.clientId} className="avatar" style={{ background: u.color }} title={`${u.name}${u.email ? ` (${u.email})` : ''}${u.file ? ` – in ${u.file}` : ''}`}>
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
          {!phone && !viaShare && (
            <button className="btn topbar-btn" onClick={() => setSnapshotsOpen(true)} title="Version history & snapshots">
              <Icon name="history" />
              <span className="btn-label">History</span>
            </button>
          )}
          {!phone && editable && (
            <button className="btn topbar-btn" onClick={() => setGithubOpen(true)} title="Push to and pull from GitHub">
              <Icon name="github" />
              <span className="btn-label">GitHub</span>
            </button>
          )}
          {!phone && !isGuest && !viaShare && (
            <button className="btn topbar-btn" onClick={() => setConnectAiOpen(true)} title="Let Claude, ChatGPT or another AI app work in your projects (MCP)">
              <Icon name="plug" />
              <span className="btn-label">Connect AI</span>
            </button>
          )}
          {canCopy && (
            <button className="btn topbar-btn" disabled={copying} onClick={() => void makeCopy()} title="Copy this project into your own projects">
              <Icon name="copy" />
              <span className="btn-label">{copying ? 'Copying…' : 'Make a copy'}</span>
            </button>
          )}
          {viaShare ? (
            <button
              className="btn topbar-btn"
              onClick={() => void copyText(location.href).then(() => toast('Link copied'))}
              title="Copy share link"
            >
              <Icon name="copy" />
              <span className="btn-label">Copy link</span>
            </button>
          ) : (
            <button className="btn topbar-btn" onClick={() => setShareOpen(true)} title="Share for real-time editing">
              <Icon name="share" />
              <span className="btn-label">Share</span>
            </button>
          )}
          {phone ? (
            <Menu
              className="btn topbar-btn topbar-icon"
              buttonLabel="More actions"
              title="More actions"
              label={<Icon name="more" />}
              items={[
                {
                  label: 'Download PDF',
                  icon: 'download',
                  hint: hasPdf ? undefined : 'Compile first',
                  href: hasPdf ? pdfDownloadUrl(projectId, compiledFile) : undefined,
                  disabled: !hasPdf,
                },
                { label: 'Download source', icon: 'download', hint: '.zip', href: zipUrl(projectId) },
                MENU_SEPARATOR,
                !viaShare && { label: 'Version history', icon: 'history', onSelect: () => setSnapshotsOpen(true) },
                editable && { label: 'GitHub sync', icon: 'github', onSelect: () => setGithubOpen(true) },
                !isGuest && !viaShare && { label: 'Connect AI', icon: 'plug', onSelect: () => setConnectAiOpen(true) },
                MENU_SEPARATOR,
                {
                  label: appearance === 'dark' ? 'Light mode' : 'Dark mode',
                  icon: appearance === 'dark' ? 'sun' : 'moon',
                  onSelect: () => setAppearance(appearance === 'dark' ? 'light' : 'dark'),
                },
                { label: 'Settings', icon: 'settings', onSelect: () => setSettingsOpen(true) },
              ]}
            />
          ) : (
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
              {
                label: 'PDF',
                hint: hasPdf ? (compiledFile ? compiledFile.replace(/\.tex$/i, '.pdf') : 'output.pdf') : 'Compile first',
                href: hasPdf ? pdfDownloadUrl(projectId, compiledFile) : undefined,
                disabled: !hasPdf,
              },
              { label: 'Source', hint: '.zip of all files', href: zipUrl(projectId) },
            ]}
          />
          )}
          {!phone && (
            <>
              <AppearanceToggle className="btn topbar-btn topbar-icon" />
              <button
                className="btn topbar-btn topbar-icon"
                onClick={() => setSettingsOpen(true)}
                aria-label="Settings"
                title="Settings"
              >
                <Icon name="settings" />
              </button>
            </>
          )}
          {isGuest ? (
            <a className="btn btn-primary topbar-btn" href={signInUrl()}>Sign in</a>
          ) : (
            <button className="user-chip" onClick={changeUserName} title="Change display name" aria-label={`Display name: ${me}. Change`}>
              <span className="avatar small" style={{ background: user.color }} aria-hidden="true">{me.slice(0, 1).toUpperCase()}</span>
              <span className="btn-label">{me}</span>
            </button>
          )}
        </div>
      </header>

      {askName && <NameStrip onDismiss={() => setNameDismissed(true)} />}

      {narrow && (
        <nav className="view-switch" aria-label="Panes">
          <div className="view-tabs">
            {(['files', 'source', 'pdf'] as View[]).map((v) => (
              <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => setView(v)}>
                {v === 'files' ? 'Files' : v === 'source' ? 'Source' : 'PDF'}
                {v === 'pdf' && errorCount > 0 && (
                  <span className="count count-error" aria-label={`${errorCount} errors`}>
                    <Slug level="error" />
                    {errorCount}
                  </span>
                )}
              </button>
            ))}
          </div>
          {editable && (
            <button
              className="btn btn-primary mobile-compile-btn"
              onClick={async () => {
                await compile();
                setView('pdf');
              }}
              disabled={!!compiling}
              title="Compile open document"
            >
              {compiling ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" size={13} />}
              {compiling ? 'Compiling…' : 'Compile'}
            </button>
          )}
        </nav>
      )}

      <div className={`workspace ${narrow ? `narrow view-${view}` : ''}`} ref={body}>
        <aside className="sidebar" style={narrow ? undefined : sidebarOpen ? { width: sidebarW } : { display: 'none' }} aria-label="Project files">
          <FileTree
            files={files}
            mainFile={project.mainFile}
            activeFile={activeFile}
            presence={others}
            onOpen={openFile}
            onCreate={createEntry}
            onUpload={upload}
            onRename={rename}
            onMove={handleMoveToDir}
            onDelete={remove}
            onSetMain={handleSetMain}
            readOnly={!editable}
            issues={issues}
          />
          {(activeIsText || (symbols.current.outline && symbols.current.outline.length > 0)) && (
            <div className={`outline-wrap ${outlineOpen ? 'open' : ''}`}>
              <button className="outline-toggle" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
                <Icon name={outlineOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                Outline
              </button>
              {outlineOpen && (
                <Outline
                  text={activeIsText ? text : ''}
                  currentLine={cursorLine}
                  activeFile={activeFile}
                  projectOutline={symbols.current.outline}
                  onJump={(file, line) => openFile(file ?? activeFile ?? project.mainFile, line)}
                />
              )}
            </div>
          )}
        </aside>
        {(narrow || sidebarOpen) && (
          <Divider label="Resize file panel" onDrag={onDragSidebar} onDragEnd={onEndSidebar} onNudge={(dx) => setSidebarW(clampSidebar(sidebarW + dx))} />
        )}

        <section
          className={`editor-pane ${activeIsPdf ? 'editor-pane-pdf' : ''}`}
          style={narrow ? undefined : { flexBasis: pdfOpen ? `${(1 - pdfRatio) * 100}%` : '100%' }}
          aria-label={activeIsPdf ? 'PDF file' : 'Source'}
        >
          {activeFile && activeIsPdf ? (
            <PdfViewer
              key={activeFile}
              url={rawUrl(projectId, activeFile, { s: activeFileSize ?? 0, r: rawPdfRev })}
              zoomStorageKey="latism:file-pdf-zoom"
              toolbarStart={
                <>
                  <span className="file-path" title={activeFile}>{activeFile}</span>
                  <a
                    className="icon-btn"
                    href={rawUrl(projectId, activeFile)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open PDF in new tab"
                    title="Open in new tab"
                  >
                    <Icon name="externalLink" size={14} />
                  </a>
                  <a
                    className="icon-btn"
                    href={rawDownloadUrl(projectId, activeFile)}
                    download={activeFile.split('/').pop()}
                    aria-label={`Download ${activeFile}`}
                    title="Download PDF"
                  >
                    <Icon name="download" size={14} />
                  </a>
                  {!narrow && !pdfOpen && editable && (
                    <button className="btn-small btn-primary" onClick={compile} disabled={!!compiling} title="Compile (Ctrl+S for quick pass)">
                      {compiling ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" size={13} />}
                      {compiling ? 'Compiling…' : 'Compile'}
                    </button>
                  )}
                  {!narrow && !pdfOpen && (
                    <button className="btn-small" onClick={() => setPdfOpen(true)} title="Show PDF preview">
                      <Icon name="panelRight" size={14} />
                      Show PDF
                    </button>
                  )}
                </>
              }
            />
          ) : (
            <>
              <div className="pane-toolbar">
                <span className="file-path" title={activeFile ?? undefined}>{activeFile ?? '—'}</span>
                {activeIsText && syncStatus !== 'synced' && (
                  <span className={`sync-status ${syncStatus}`} role="status">
                    {syncStatus === 'connecting' ? 'Connecting…' : syncStatus === 'offline' ? 'Offline – changes will sync when the connection is back' : 'This file no longer exists'}
                  </span>
                )}
                <span className="spacer" />
                {!narrow && !pdfOpen && editable && (
                  <button className="btn-small btn-primary" onClick={compile} disabled={!!compiling} title="Compile (Ctrl+S for quick pass)">
                    {compiling ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" size={13} />}
                    {compiling ? 'Compiling…' : 'Compile'}
                  </button>
                )}
                {!narrow && !pdfOpen && (
                  <button className="btn-small" onClick={() => setPdfOpen(true)} title="Show PDF preview">
                    <Icon name="panelRight" size={14} />
                    Show PDF
                  </button>
                )}
                {activeIsText && (
                  <>
                    <span
                      className="muted small tabular pane-count"
                      title={`${wordStats.words.toLocaleString()} words · ${wordStats.chars.toLocaleString()} characters`}
                    >
                      {wordStats.words.toLocaleString()} {wordStats.words === 1 ? 'word' : 'words'} · Ln {cursorLine}
                    </span>
                    {activeFile && /\.bib$/i.test(activeFile) && editable && (
                      <button
                        className="btn-small"
                        onClick={insertBibEntry}
                        title="Look up a DOI or arXiv ID and insert formatted BibTeX"
                      >
                        + DOI / arXiv
                      </button>
                    )}
                    {activeIsMd && (
                      <>
                        {mdMode !== 'source' && <NoteDisplayControl variant="toolbar" />}
                        <div className="md-mode-group" role="group" aria-label="Markdown view">
                          {(['live', 'read', 'source'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={mdMode === m ? 'active' : undefined}
                              aria-pressed={mdMode === m}
                              onClick={() => setMdMode(m)}
                            >
                              {m === 'live' ? 'Live' : m === 'read' ? 'Preview' : 'Source'}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {!activeIsMd && (
                      <button className="btn-small" onClick={forwardSync} disabled={!hasPdf} title="Find the cursor position in the PDF">
                        <Icon name="locate" size={14} />
                        Go to PDF
                      </button>
                    )}
                    {canAssist && (
                      <button className="btn-small" onClick={openAssistant} title="Rewrite the selected lines, or the whole file, with AI (Ctrl+K)">
                        <Icon name="sparkle" size={14} />
                        Assistant
                      </button>
                    )}
                  </>
                )}
              </div>
              {activeFile && activeIsMd && mdMode !== 'source' ? (
                <Suspense fallback={<div className="editor-loading">Loading Markdown…</div>}>
                  <MarkdownPane
                    key={`${activeFile}-${editorNonce}-${editable}`}
                    projectId={projectId}
                    path={activeFile}
                    user={user}
                    readOnly={!editable}
                    mode={mdMode}
                    files={files}
                    jump={jump}
                    onText={handleText}
                    onCursorLine={handleMarkdownCursor}
                    onStatus={setSyncStatus}
                    onOpenFile={openFile}
                    onPasteImages={editable ? pasteImages : undefined}
                  />
                </Suspense>
              ) : activeFile && activeIsText ? (
                <Editor
                  key={`${editorNonce}-${editable}`}
                  readOnly={!editable}
                  projectId={projectId}
                  filePath={activeFile}
                  user={user}
                  diagnostics={compileDiagnostics}
                  symbolsVersion={symbolsVersion}
                  onLiveDiagnostics={setLiveDiagnostics}
                  jump={jump}
                  symbols={getSymbols}
                  onCompile={quickCompile}
                  onLocalEdit={onLocalEdit}
                  onText={handleText}
                  onCursor={handleCursor}
                  onStatus={setSyncStatus}
                  handle={editorHandle}
                  onAssistant={canAssist ? openAssistant : undefined}
                  onPasteImages={editable ? pasteImages : undefined}
                  onTablePasted={() => toast('Converted pasted spreadsheet table to LaTeX (booktabs)')}
                  onOpenFile={openFile}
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
            </>
          )}
        </section>
        {(narrow || pdfOpen) && <Divider label="Resize PDF panel" onDrag={onDragPdf} onDragEnd={onEndPdf} onNudge={onNudgePdf} />}

        <section
          className="pdf-pane"
          style={narrow ? undefined : pdfOpen ? { flexBasis: `${pdfRatio * 100}%` } : { display: 'none' }}
          aria-label="PDF preview"
        >
          <div className="pdf-area">
            <PdfViewer
              url={hasPdf && buildId ? pdfUrl(projectId, buildId, compiledFile) : null}
              highlight={highlight}
              onReverse={reverseSync}
              compiling={!!compiling}
              toolbarStart={pdfToolbarStart}
            />
            {showLog && (
              <LogPanel
                result={result}
                entries={allEntries}
                onJump={openFile}
                onClose={() => setShowLog(false)}
                onClearCache={
                  editable
                    ? async () => {
                        await api.clearCache(projectId).catch(fail);
                        void compile();
                      }
                    : undefined
                }
                onFixWithAi={session.ai && editable ? fixWithAi : undefined}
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
          errors={activeLiveSupported ? liveDiagnostics : compileDiagnostics}
          extraErrors={assistInit?.extraErrors}
          initialInstruction={assistInit?.instruction}
          autoRun={assistInit?.autoRun}
          onApply={(nextText) => {
            const applied = editorHandle.current?.apply(assistTarget, nextText) ?? 'gone';
            if (applied === 'applied') toast('Applied. Ctrl+Z undoes it.');
            return applied;
          }}
          onClose={closeAssistant}
        />
      )}

      {snapshotsOpen && (
        <SnapshotsDialog
          projectId={projectId}
          editable={editable}
          by={session.email ?? me}
          onRestored={() => {
            void loadProject();
            refreshSymbols();
          }}
          onClose={() => setSnapshotsOpen(false)}
        />
      )}

      {switcherOpen && (
        <FileSwitcher
          files={files}
          recent={recentFiles}
          onOpen={(path) => {
            setSwitcherOpen(false);
            openFile(path);
          }}
          onClose={() => setSwitcherOpen(false)}
        />
      )}
      {searchOpen && <SearchDialog projectId={projectId} kind="latex" onOpen={openFile} onClose={() => setSearchOpen(false)} />}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {connectAiOpen && <ConnectAiDialog onClose={() => setConnectAiOpen(false)} />}
      {githubOpen && <GitHubDialog project={project} onClose={() => setGithubOpen(false)} onChanged={() => void loadProject()} />}
      {shareOpen &&
        (session.auth !== 'none' ? (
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
          <div key={t.id} className={`toast toast-${t.kind}`}>
            <span className="toast-row">
              <span>{t.text}</span>
              {t.action && (
                <a className="toast-action" href={t.action.href}>
                  {t.action.label}
                </a>
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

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
