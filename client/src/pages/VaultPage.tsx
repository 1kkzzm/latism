import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../router';
import { api, canEdit, canManage, rawDownloadUrl, rawUrl, zipUrl, type FileEntry, type NoteLink, type ProjectMeta } from '../api';
import { setAppearance, useAppearance } from '../appearance';
import { Modal, useDialog } from '../components/Dialog';
import { FileTree } from '../components/FileTree';
import { Icon } from '../components/Icon';
import { Menu, MENU_SEPARATOR } from '../components/Menu';
import { NoteDisplayControl } from '../components/NoteDisplay';
import { SearchDialog } from '../components/SearchDialog';
import { copyText, ShareByEmailDialog, ShareDialog } from '../components/Share';
import { useProjectEvents, type ProjectEvent } from '../useProjectEvents';
import { AgentChips } from '../components/AgentChips';
import { People } from '../components/People';
import { radioKeys } from '../components/tabKeys';
import { GitHubDialog } from '../components/GitHub';
import { SettingsModal } from '../components/SettingsModal';
import { ConnectAiDialog } from '../components/ConnectAi';
import { SnapshotsDialog } from '../components/Snapshots';
import { Divider } from '../components/Divider';
import { uploadPastedImages } from '../editor/clipboard';
import { countMarkdownWords } from '../wordCount';
import { MARKDOWN_WIDTH_MAX, useSettings } from '../settings';
import { crumb } from '../clientLog';
import { signInUrl, useSession } from '../session';
import { useUser } from '../user';
import { HighlightButton } from '../vault/HighlightButton';
import { NoteEditor, type NoteEditorHandle, type SyncStatus } from '../vault/NoteEditor';
import { QuickSwitcher } from '../vault/QuickSwitcher';
import { VaultGuide } from '../vault/VaultGuide';
import type { LinkClick } from '../vault/livePreview';
import { hydrateMermaidBlocks } from '../vault/mermaid';
import { drawReading } from '../vault/reading';
import { hydrateTikzBlocks } from '../vault/tikz';
import {
  buildLinkResolver, dirOf, headingsOf, isImage, isNote, isPdf, newNotePath, noteName, parsePdfPageHeading, resolveRelative,
  stripHighlights,
} from '../vault/links';
import type { RenderContext } from '../vault/render';
import 'katex/dist/katex.min.css';
import '../vault/vault.css';

const GraphView = lazy(() => import('../vault/GraphView').then((m) => ({ default: m.GraphView })));
const PdfViewer = lazy(() => import('../components/PdfViewer').then((m) => ({ default: m.PdfViewer })));

type RenderFn = (source: string, ctx: RenderContext) => string;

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
          /* storage full or blocked */
        }
      }
    },
    [key],
  );
  return [value, set];
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: { label: string; href: string };
}

/** How narrow and how wide the side panels can be dragged, in pixels. */
const LEFT_MIN = 180;
const RIGHT_MIN = 190;
const PANEL_MAX = 440;

const SYNC_TEXT: Record<SyncStatus, string | null> = {
  // The note itself says "Loading…".
  connecting: null,
  synced: null,
  offline: 'Offline: your changes sync when the connection is back',
  gone: 'This note was moved or deleted',
};

/** The vault workspace: ribbon, notes, the open note, and its backlinks and outline. */
export function VaultPage({ projectId }: { projectId: string }) {
  const user = useUser();
  const dialog = useDialog();
  const session = useSession();
  const appearance = useAppearance();

  const [project, setProject] = useState<ProjectMeta | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [active, setActiveStored] = useStored<string | null>(`latism:vault:${projectId}:note`, null);
  const [recent, setRecent] = useStored<string[]>(`latism:vault:${projectId}:recent`, []);
  const [mode, setMode] = useStored<'edit' | 'read'>(`latism:vault:${projectId}:mode`, 'edit');
  const narrow = useMedia('(max-width: 900px)');
  const phone = useMedia('(max-width: 640px)');
  const [leftPref, setLeftPref] = useStored('latism:vault:left', true);
  const [rightPref, setRightPref] = useStored('latism:vault:right', true);
  const [leftW, setLeftW] = useStored('latism:vault:left-w', 250);
  const [rightW, setRightW] = useStored('latism:vault:right-w', 260);
  const [leftFloat, setLeftFloat] = useState(false);
  const [rightFloat, setRightFloat] = useState(false);
  const leftOpen = phone ? leftFloat : leftPref;
  const rightOpen = narrow ? rightFloat : rightPref;

  const [text, setText] = useState('');
  const [textFor, setTextFor] = useState<string | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [jump, setJump] = useState<{ line: number; nonce: number } | null>(null);
  const [pdfPageJump, setPdfPageJump] = useState<{ page: number; nonce: number } | null>(null);
  const [rawPdfRev, setRawPdfRev] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('connecting');
  const [links, setLinks] = useState<Record<string, NoteLink[]>>({});
  const [switcher, setSwitcher] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [beckon, setBeckon] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectAiOpen, setConnectAiOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [shareVersion, setShareVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [history, setHistory] = useState<{ back: string[]; forward: string[] }>({ back: [], forward: [] });
  const [titleFocus, setTitleFocus] = useState<string | null>(null);
  const pendingHeading = useRef<string | null>(null);
  const pendingLine = useRef<number | null>(null);
  const editor = useRef<NoteEditorHandle | null>(null);
  const focusOnSync = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const readingRef = useRef<HTMLElement>(null);
  const vaultRoot = useRef<HTMLDivElement>(null);

  // Lazy-load `render.ts` (`highlight.js` + `markdown-it` + `DOMPurify`) so opening a vault is fast.
  const renderFnRef = useRef<RenderFn | null>(null);
  const [renderReady, setRenderReady] = useState(false);
  useEffect(() => {
    let alive = true;
    import('../vault/render').then((m) => {
      if (!alive) return;
      renderFnRef.current = m.renderNote;
      setRenderReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const editable = canEdit(project?.role);
  const isGuest = Boolean(session.guest);
  const viaShare = Boolean(project?.viaShareLink);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 30000 : kind === 'error' ? 6000 : 3500);
  }, []);
  const fail = useCallback((err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error'), [toast]);

  // ------------------------------------------------------------ loading

  const loadedOnce = useRef(false);
  const loadProject = useCallback(async () => {
    try {
      const p = await api.project(projectId);
      if (p.kind !== 'vault') {
        navigate(`/project/${projectId}${location.search}`, { replace: true });
        return;
      }
      crumb('vault loaded', { files: p.files.length });
      setProject(p);
      setFiles(p.files);
      loadedOnce.current = true;
    } catch (err) {
      if (!loadedOnce.current) setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [projectId]);
  const refreshFiles = useCallback(() => api.files(projectId).then(setFiles).catch(fail), [projectId, fail]);
  const refreshLinks = useCallback(() => api.links(projectId).then(setLinks).catch(() => {}), [projectId]);

  useEffect(() => {
    loadProject();
    refreshLinks();
  }, [loadProject, refreshLinks]);

  useEffect(() => {
    if (project) document.title = `${project.name} – Latism`;
    return () => {
      document.title = 'Latism';
    };
  }, [project?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const paths = useMemo(() => files.filter((f) => f.type === 'file').map((f) => f.path), [files]);
  const fileSet = useMemo(() => new Set(paths), [paths]);
  const notes = useMemo(() => paths.filter(isNote), [paths]);
  const openable = useMemo(() => paths.filter((p) => isNote(p) || isPdf(p)), [paths]);
  const resolver = useMemo(() => buildLinkResolver(paths), [paths]);
  const resolverRef = useRef(resolver);
  resolverRef.current = resolver;
  const filesVersion = useMemo(() => paths.join('\n').length + paths.length * 7919 + (renderReady ? 1 : 0), [paths, renderReady]);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const fileSetRef = useRef(fileSet);
  fileSetRef.current = fileSet;

  useEffect(() => {
    if (!project) return;
    if (active && fileSet.has(active)) return;
    const fallback = notes.includes(project.mainFile) ? project.mainFile : (notes[0] ?? null);
    if (active !== fallback) setActiveStored(fallback);
  }, [project, fileSet]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ first-run guide hint

  // A vault made a moment ago draws the eye to the guide button once: circles gather into it and it
  // lights up. It stops when the guide is opened, when the owner starts typing (after a few seconds,
  // so it is seen), or on its own after a while; then it never shows again for this vault.
  const guidedKey = `latism:vault:${projectId}:guided`;
  useEffect(() => {
    if (!project || !editable) return;
    let seen = true;
    try {
      seen = localStorage.getItem(guidedKey) === '1';
    } catch {
      /* storage blocked: skip the hint */
    }
    const age = Date.now() - Date.parse(project.createdAt);
    if (seen || !(age >= 0 && age < 15 * 60_000)) return;
    setBeckon(true);
    const started = Date.now();
    let typedTimer = 0;
    const stop = () => {
      setBeckon(false);
      try {
        localStorage.setItem(guidedKey, '1');
      } catch {
        /* ignore */
      }
      cleanup();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const wait = 4000 - (Date.now() - started);
      if (wait <= 0) stop();
      else if (!typedTimer) typedTimer = window.setTimeout(stop, wait);
    };
    const timer = window.setTimeout(stop, 25_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      window.clearTimeout(typedTimer);
      window.removeEventListener('keydown', onKey, true);
    };
    window.addEventListener('keydown', onKey, true);
    return cleanup;
  }, [project?.id, editable]); // eslint-disable-line react-hooks/exhaustive-deps

  const openGuide = () => {
    setGuideOpen(true);
    if (beckon) {
      setBeckon(false);
      try {
        localStorage.setItem(guidedKey, '1');
      } catch {
        /* ignore */
      }
    }
  };

  // ------------------------------------------------------------ navigation

  const jumpTo = useCallback(
    (line: number) => {
      if (mode === 'edit') {
        setJump({ line, nonce: Date.now() });
        return;
      }
      const root = scroller.current?.querySelector<HTMLElement>('article.note-reading');
      if (!root) return;
      const el =
        root.querySelector<HTMLElement>(`[data-line="${line}"]`) ??
        [...root.querySelectorAll<HTMLElement>('[data-line]')].reverse().find((h) => Number(h.dataset.line) <= line);
      el?.scrollIntoView({ block: 'start' });
    },
    [mode],
  );

  const show = useCallback(
    (path: string | null) => {
      setGraphOpen(false);
      setActiveStored(path);
      setJump(null);
      if (path) setRecent([path, ...recent.filter((r) => r !== path)].slice(0, 20));
      if (phone) setLeftFloat(false);
    },
    [setActiveStored, setRecent, recent, phone],
  );

  const openNote = useCallback(
    (path: string, heading?: string | null, line?: number) => {
      setGraphOpen(false);
      if (isPdf(path)) {
        const page = parsePdfPageHeading(heading);
        setPdfPageJump(page ? { page, nonce: Date.now() } : null);
      } else if (path !== active) {
        setPdfPageJump(null);
      }
      pendingHeading.current = heading ?? null;
      pendingLine.current = line ?? null;
      if (path === active) {
        if (line) {
          pendingLine.current = null;
          jumpTo(line);
        } else if (heading && !isPdf(path)) {
          setTextFor(null);
        }
        return;
      }
      if (active) setHistory((h) => ({ back: [...h.back, active].slice(-50), forward: [] }));
      show(path);
    },
    [active, show, jumpTo],
  );

  const goBack = () => {
    const prev = history.back[history.back.length - 1];
    if (!prev) return;
    setHistory((h) => ({ back: h.back.slice(0, -1), forward: active ? [active, ...h.forward] : h.forward }));
    show(prev);
  };
  const goForward = () => {
    const next = history.forward[0];
    if (!next) return;
    setHistory((h) => ({ back: active ? [...h.back, active] : h.back, forward: h.forward.slice(1) }));
    show(next);
  };

  const uniquePath = (dir: string, name: string) => {
    const taken = new Set(paths.map((p) => p.toLowerCase()));
    for (let i = 0; ; i++) {
      const candidate = `${dir ? `${dir}/` : ''}${name}${i ? ` ${i}` : ''}.md`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  };

  const createNote = async (path: string, opts: { focusTitle?: boolean; heading?: string | null } = {}) => {
    try {
      const { path: created } = await api.createFile(projectId, path);
      await refreshFiles();
      openNote(created, opts.heading);
      if (opts.focusTitle) setTitleFocus(created);
      if (mode === 'read' && opts.focusTitle) setMode('edit');
    } catch (err) {
      fail(err);
    }
  };

  const newNote = (dir = active ? dirOf(active) : '') => createNote(uniquePath(dir, 'Untitled'), { focusTitle: true });

  const followLink = useCallback(
    (link: LinkClick) => {
      if (!link.wiki) {
        if (/^(https?:|mailto:)/i.test(link.target)) {
          window.open(link.target, '_blank', 'noopener,noreferrer');
          return;
        }
        const rel = active ? resolveRelative(link.target, active) : null;
        const found = rel && (fileSet.has(rel) ? rel : fileSet.has(`${rel}.md`) ? `${rel}.md` : null);
        if (found) openNote(found);
        else toast('That link does not point to a note in this vault');
        return;
      }
      if (!link.target) {
        if (active && link.heading) openNote(active, link.heading);
        return;
      }
      const target = resolver(link.target, active);
      if (target) {
        if (isNote(target) || isImage(target) || isPdf(target)) openNote(target, link.heading);
        else window.open(rawUrl(projectId, target), '_blank', 'noopener,noreferrer');
      } else if (editable) {
        void createNote(newNotePath(link.target), { heading: link.heading });
      } else {
        toast(`“${link.target}” has not been written yet`);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, fileSet, openNote, toast, resolver, projectId, editable],
  );

  // Jump to a pending line or heading once the linked note's text has synced (works in both Edit and Read views).
  useEffect(() => {
    if (!active || textFor !== active) return;
    if (pendingLine.current !== null) {
      const ln = pendingLine.current;
      pendingLine.current = null;
      requestAnimationFrame(() => jumpTo(ln));
      return;
    }
    if (pendingHeading.current) {
      const wanted = pendingHeading.current.toLowerCase();
      pendingHeading.current = null;
      const h = headingsOf(text).find((x) => x.text.trim().toLowerCase() === wanted);
      if (h) requestAnimationFrame(() => jumpTo(h.line));
    }
  }, [textFor, active, text, jumpTo, renderReady]);

  // ------------------------------------------------------------ keyboard

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'o' && !e.shiftKey) {
        e.preventDefault();
        setSwitcher(true);
      } else if (k === 'f' && e.shiftKey) {
        e.preventDefault();
        setSearchOpen(true);
      } else if (k === 'e' && !e.shiftKey) {
        e.preventDefault();
        setMode(mode === 'edit' ? 'read' : 'edit');
      } else if (k === 'g' && !e.shiftKey) {
        e.preventDefault();
        setGraphOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, setMode]);

  // ------------------------------------------------------------ collaboration events

  const activeRef = useRef(active);
  activeRef.current = active;
  const viaShareRef = useRef(viaShare);
  viaShareRef.current = viaShare;
  const onEvent = useCallback(
    (e: ProjectEvent) => {
      switch (e.type) {
        case 'tree':
          refreshFiles();
          refreshLinks();
          break;
        case 'project':
          loadProject();
          setShareVersion((v) => v + 1);
          break;
        case 'project-deleted':
          dialog
            .alert({ title: 'Vault deleted', message: 'The owner deleted this vault.', confirmLabel: isGuest ? 'Go to Latism' : 'Back to vaults' })
            .then(() => navigate(isGuest ? '/' : '/vaults'));
          break;
        case 'access-removed':
          dialog
            .alert({
              title: viaShareRef.current ? 'Share link inactive' : 'You no longer have access',
              message: viaShareRef.current
                ? 'The owner turned off or reset the share link for this vault.'
                : 'The owner removed you from this vault.',
              confirmLabel: isGuest ? 'Go to Latism' : 'Back to vaults',
            })
            .then(() => navigate(isGuest ? '/' : '/vaults'));
          break;
        case 'renamed': {
          const cur = activeRef.current;
          if (cur && (cur === e.from || cur.startsWith(e.from + '/'))) setActiveStored(e.to + cur.slice(e.from.length));
          break;
        }
        case 'deleted': {
          const cur = activeRef.current;
          if (cur && (cur === e.path || cur.startsWith(e.path + '/'))) {
            setActiveStored(null);
            toast(`“${noteName(cur)}” was deleted`);
          }
          break;
        }
        case 'update-available':
          toast('A new version of Latism is live.', 'info', { label: 'Reload', href: location.pathname + location.search });
          break;
      }
    },
    [refreshFiles, refreshLinks, loadProject, setActiveStored, toast, dialog, isGuest],
  );
  const { users, agents, connected } = useProjectEvents(projectId, user, active, onEvent);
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

  useEffect(() => {
    const t = window.setTimeout(refreshLinks, 1500);
    return () => window.clearTimeout(t);
  }, [text, active, refreshLinks]);

  const [editorNonce, setEditorNonce] = useState(0);
  useEffect(() => {
    if (syncStatus === 'gone' && active && fileSet.has(active)) setEditorNonce((n) => n + 1);
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ file operations

  const createEntry = useCallback(
    async (type: 'file' | 'folder', dir: string) => {
      if (type === 'file') {
        await newNote(dir);
        return;
      }
      const name = await dialog.prompt({
        title: 'New folder',
        message: dir ? `In folder: ${dir}/` : undefined,
        defaultValue: 'New folder',
        confirmLabel: 'Create',
      });
      if (!name) return;
      try {
        await api.createFile(projectId, dir ? `${dir}/${name}` : name, 'folder');
        await refreshFiles();
      } catch (err) {
        fail(err);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dialog, projectId, refreshFiles, fail, active, paths, mode],
  );

  const upload = useCallback(
    async (dir: string, list: File[]) => {
      try {
        const { paths: saved } = await api.upload(projectId, dir, list);
        if (activeRef.current && saved.includes(activeRef.current)) setRawPdfRev((v) => v + 1);
        await refreshFiles();
        toast(`Uploaded ${saved.length} file(s)`);
      } catch (err) {
        fail(err);
      }
    },
    [projectId, refreshFiles, toast, fail],
  );

  const move = useCallback(
    async (from: string, to: string) => {
      try {
        const { relinked } = await api.rename(projectId, from, to);
        if (relinked) toast(`Updated links in ${relinked} ${relinked === 1 ? 'note' : 'notes'}`);
        if (activeRef.current && (activeRef.current === from || activeRef.current.startsWith(from + '/'))) {
          setActiveStored(to + activeRef.current.slice(from.length));
        }
        setRecent(recent.map((r) => (r === from || r.startsWith(from + '/') ? to + r.slice(from.length) : r)));
        await refreshFiles();
        return true;
      } catch (err) {
        fail(err);
        return false;
      }
    },
    [projectId, toast, setActiveStored, setRecent, recent, refreshFiles, fail],
  );

  const rename = useCallback(
    async (path: string) => {
      const to = await dialog.prompt({
        title: 'Rename',
        message: 'Enter the new name.',
        defaultValue: path,
        confirmLabel: 'Rename',
      });
      if (to && to !== path) void move(path, to);
    },
    [dialog, move],
  );

  const remove = useCallback(
    async (path: string) => {
      const ok = await dialog.confirm({
        title: 'Delete',
        message: `Delete “${isNote(path) ? noteName(path) : path}”? This cannot be undone.`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteFile(projectId, path);
        if (activeRef.current && (activeRef.current === path || activeRef.current.startsWith(path + '/'))) setActiveStored(null);
        await refreshFiles();
      } catch (err) {
        fail(err);
      }
    },
    [dialog, projectId, setActiveStored, refreshFiles, fail],
  );

  const handleMoveToDir = useCallback(
    (from: string, dir: string) => {
      const base = from.split('/').pop()!;
      void move(from, dir ? `${dir}/${base}` : base);
    },
    [move],
  );

  const noopSetMain = useCallback(() => {}, []);

  const renameFromTitle = async (title: string) => {
    if (!active) return false;
    const clean = title.replace(/\s+/g, ' ').trim();
    if (!clean || clean === noteName(active)) return false;
    if (/[\\/:*?"<>|#^[\]]/.test(clean)) {
      toast('A note name cannot contain \\ / : * ? " < > | # ^ [ ]', 'error');
      return false;
    }
    const dir = dirOf(active);
    return move(active, `${dir ? `${dir}/` : ''}${clean}.md`);
  };

  // ------------------------------------------------------------ derived

  const resolve = useCallback((target: string) => resolverRef.current(target, activeRef.current), []);
  const preview = useMemo(
    () => ({
      resolve,
      assetUrl: (p: string) => rawUrl(projectId, p),
      projectId: () => projectId,
      relativeAsset: (href: string) => {
        const rel = activeRef.current ? resolveRelative(href, activeRef.current) : null;
        return rel && fileSetRef.current.has(rel) ? rel : null;
      },
      render: (md: string) => {
        const fn = renderFnRef.current;
        if (!fn) return '';
        return fn(md, { path: activeRef.current ?? '', resolve, files: fileSetRef.current, assetUrl: (p) => rawUrl(projectId, p) });
      },
    }),
    [resolve, projectId],
  );

  const backlinks = useMemo(() => {
    if (!active) return [];
    const out: { source: string; items: NoteLink[] }[] = [];
    for (const [source, list] of Object.entries(links)) {
      if (source === active) continue;
      const items = list.filter((l) => (l.by === 'path' ? l.target : resolver(l.target, source)) === active);
      if (items.length) out.push({ source, items });
    }
    return out.sort((a, b) => noteName(a.source).localeCompare(noteName(b.source)));
  }, [links, active, resolver]);

  const liveText = textFor === active ? text : '';
  const headings = useMemo(() => headingsOf(liveText), [liveText]);
  const noteStats = useMemo(() => countMarkdownWords(liveText), [liveText]);
  const minLevel = Math.min(...headings.map((h) => h.level));
  const currentHeading = headings.reduce((acc, h, i) => (h.line <= cursorLine ? i : acc), -1);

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

  const exportToLatex = useCallback(async () => {
    const note = activeRef.current;
    if (!note || exporting) return;
    const ok = await dialog.confirm({
      title: 'Export to LaTeX',
      message: `Create a new LaTeX project from “${noteName(note)}” and its images, then open it? This note stays as it is.`,
      confirmLabel: 'Create project',
    });
    if (!ok) return;
    setExporting(true);
    try {
      const created = await api.exportVaultToLatex(projectId, note);
      navigate(`/project/${created.id}`);
    } catch (err) {
      fail(err);
      setExporting(false);
    }
  }, [projectId, exporting, fail, dialog]);

  // Someone else's project, shared with you: copy it into your own projects and open the copy.
  const [copying, setCopying] = useState(false);
  const makeCopy = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const created = await api.duplicateProject(projectId);
      navigate(`/vault/${created.id}`);
    } catch (err) {
      fail(err);
      setCopying(false);
    }
  };
  const canCopy = !!project && !canManage(project.role) && !isGuest && (session.canCreate ?? true);

  // Prints the note as the reading view sets it, on white, so the browser can save it as a PDF.
  // The note is laid out at the chosen view's text width, then scaled to fit an A4 page.
  const [pdfOpen, setPdfOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const exportPdf = useCallback(async (view: PrintView) => {
    const note = activeRef.current;
    const fn = renderFnRef.current;
    if (!note || !fn || printing || textFor !== note) return;
    setPrinting(true);
    const doc = document.documentElement;
    const prevTheme = doc.dataset.theme;
    const prevTitle = document.title;
    const sheet = document.createElement('div');
    sheet.className = 'print-note';
    const textWidth = printTextWidth(view, scroller.current?.clientWidth ?? window.innerWidth);
    sheet.style.width = `${textWidth}px`;
    sheet.style.setProperty('zoom', String(Math.min(1, A4_TEXT_PX / textWidth)));
    const heading = document.createElement('h1');
    heading.className = 'inline-title';
    heading.textContent = noteName(note);
    const article = document.createElement('article');
    article.className = 'note-reading';
    article.innerHTML = fn(text, { path: note, resolve, files: fileSet, assetUrl: (p) => rawUrl(projectId, p) });
    // Nobody can unfold a callout on paper.
    article.querySelectorAll('details').forEach((d) => (d.open = true));
    sheet.append(heading, article);
    document.body.appendChild(sheet);
    const restore = () => {
      sheet.remove();
      doc.classList.remove('printing-note');
      if (prevTheme) doc.dataset.theme = prevTheme;
      document.title = prevTitle;
      setPrinting(false);
    };
    try {
      doc.dataset.theme = 'light';
      const images = [...sheet.querySelectorAll('img')];
      images.forEach((img) => img.removeAttribute('loading'));
      await Promise.all([
        hydrateMermaidBlocks(article, 'light'),
        hydrateTikzBlocks(article, projectId),
        document.fonts.ready,
        ...images.map((img) =>
          img.complete
            ? null
            : new Promise((done) => {
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
              }),
        ),
      ]);
      // Paper does not scroll: shrink each table or display equation that is wider than the text to fit it.
      sheet.classList.add('print-measure');
      for (const el of article.querySelectorAll<HTMLElement>('table, .math-block')) {
        if (el.scrollWidth > el.clientWidth + 1) el.style.setProperty('zoom', String(el.clientWidth / el.scrollWidth));
      }
      sheet.classList.remove('print-measure');
      document.title = noteName(note);
      doc.classList.add('printing-note');
      window.addEventListener('afterprint', restore, { once: true });
      window.print();
    } catch (err) {
      restore();
      fail(err);
    }
  }, [printing, textFor, text, resolve, fileSet, projectId, fail]);

  const html = useMemo(() => {
    const fn = renderFnRef.current;
    if (!fn || mode !== 'read' || !active || !isNote(active) || textFor !== active) return '';
    return fn(text, { path: active, resolve, files: fileSet, assetUrl: (p) => rawUrl(projectId, p) });
  }, [mode, active, text, textFor, resolve, fileSet, projectId, renderReady]);

  useLayoutEffect(() => {
    if (readingRef.current) drawReading(readingRef.current, html);
  }, [mode, html, active]);

  useEffect(() => {
    if (mode !== 'read' || !html || !readingRef.current) return;
    const ac = new AbortController();
    void hydrateMermaidBlocks(readingRef.current, appearance, ac.signal);
    void hydrateTikzBlocks(readingRef.current, projectId, ac.signal);
    return () => ac.abort();
  }, [mode, html, appearance, projectId]);

  const onReadingClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || !a.classList.contains('wikilink')) return;
    e.preventDefault();
    const target = a.dataset.note ?? '';
    const heading = a.dataset.heading ?? null;
    if (a.dataset.missing) followLink({ target, heading, wiki: true });
    else openNote(target, heading);
  };

  const handleNoteText = useCallback(
    (t: string) => {
      setText(t);
      setTextFor(activeRef.current);
    },
    [],
  );

  const handleNoteStatus = useCallback((s: SyncStatus) => {
    crumb(`note ${s}`);
    setSyncStatus(s);
    if (s === 'synced' && focusOnSync.current) {
      focusOnSync.current = false;
      editor.current?.focus('start');
    }
  }, []);

  const leftLatest = useRef(leftW);
  leftLatest.current = leftW;
  const rightLatest = useRef(rightW);
  rightLatest.current = rightW;

  // ------------------------------------------------------------ render

  if (loadError) {
    return (
      <div className="center-page">
        <h2>Could not open this vault</h2>
        <p className="muted">{loadError}</p>
        <div className="center-actions">
          {isGuest && <a className="btn btn-primary" href={signInUrl()}>Sign in</a>}
          <a className={isGuest ? 'btn' : 'btn btn-primary'} href={isGuest ? '/' : '/vaults'}>
            {isGuest ? 'Latism home' : '← Back to vaults'}
          </a>
        </div>
      </div>
    );
  }
  if (!project) return <div className="center-page muted">Loading…</div>;

  const isActiveNote = !!active && isNote(active) && fileSet.has(active);
  const isActivePdf = !!active && isPdf(active) && fileSet.has(active);
  const activeFileSize = active ? files.find((f) => f.path === active && f.type === 'file')?.size : undefined;
  const crumbs = active ? dirOf(active).split('/').filter(Boolean) : [];
  const syncText = isActiveNote && !graphOpen ? SYNC_TEXT[syncStatus] : null;

  const toggleLeft = () => (phone ? setLeftFloat(!leftFloat) : setLeftPref(!leftPref));
  const toggleRight = () => (narrow ? setRightFloat(!rightFloat) : setRightPref(!rightPref));

  const clampLeft = (w: number) => Math.min(PANEL_MAX, Math.max(LEFT_MIN, w));
  const onDragLeft = (x: number) => setLeftW(clampLeft(x - vaultRoot.current!.getBoundingClientRect().left - 46), false);
  const onEndLeft = () => setLeftW(leftLatest.current, true);

  const clampRight = (w: number) => Math.min(PANEL_MAX, Math.max(RIGHT_MIN, w));
  const onDragRight = (x: number) => setRightW(clampRight(vaultRoot.current!.getBoundingClientRect().right - x), false);
  const onEndRight = () => setRightW(rightLatest.current, true);

  return (
    <div className="vault" ref={vaultRoot}>
      <nav className="ribbon" aria-label="Vault">
        <a className="ribbon-home" href={isGuest ? '/' : '/vaults'} aria-label={isGuest ? 'Latism home' : 'All vaults'} data-tip={isGuest ? 'Latism home' : 'All vaults'}>
          <img src="/favicon.svg" alt="" width={28} height={28} />
        </a>
        <div className="ribbon-group">
          {editable && (
            <button className="ribbon-btn" onClick={() => void newNote()} aria-label="New note" data-tip="New note">
              <Icon name="filePlus" size={18} />
            </button>
          )}
          <button className="ribbon-btn" onClick={() => setSwitcher(true)} aria-label="Open a note by name (Ctrl+O)" data-tip="Open note · Ctrl+O">
            <Icon name="jump" size={18} />
          </button>
          <button className="ribbon-btn" onClick={() => setSearchOpen(true)} aria-label="Search all notes (Ctrl+Shift+F)" data-tip="Search · Ctrl+Shift+F">
            <Icon name="search" size={18} />
          </button>
          <button
            className="ribbon-btn"
            onClick={() => setGraphOpen(!graphOpen)}
            aria-label="Graph view (Ctrl+G)"
            aria-pressed={graphOpen}
            data-tip="Graph view · Ctrl+G"
          >
            <Icon name="graph" size={18} />
          </button>
        </div>
        <span className="spacer" />
        <People className="ribbon-people" label="Also here" users={others} max={phone ? 2 : 6} />
        {!connected && <span className="conn-dot" role="status" aria-label="Reconnecting" title="Reconnecting…" />}
        <div className="ribbon-group">
          <button
            className={`ribbon-btn ribbon-help ${beckon ? 'beckon-on' : ''}`}
            onClick={openGuide}
            aria-label="Vault guide: shortcuts and tips"
            data-tip={beckon ? 'New here? Open the guide' : 'Guide · shortcuts and tips'}
          >
            <Icon name="help" size={18} />
            {beckon && (
              <span className="beckon" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <span key={i} className="beckon-dot" style={{ '--a': `${i * 45 + 10}deg`, '--d': `${(i % 4) * 0.06}s` } as React.CSSProperties} />
                ))}
                <span className="beckon-ring" />
              </span>
            )}
          </button>
          {!isGuest && !viaShare && (
            <button className="ribbon-btn" onClick={() => setConnectAiOpen(true)} aria-label="Connect AI (MCP)" data-tip="Connect AI · Claude, ChatGPT…">
              <Icon name="plug" size={18} />
            </button>
          )}
          {/* On a phone the bar has no room to spare: Settings is in the ⋯ menu. */}
          {!phone && (
            <button className="ribbon-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings" data-tip="Settings">
              <Icon name="settings" size={18} />
            </button>
          )}
        </div>
      </nav>

      <main className="vault-body">
        {leftOpen && (
          <>
            <section
              className={`vault-side ${phone ? 'floating' : 'resized'}`}
              style={phone ? undefined : { width: leftW }}
              aria-label="Notes"
            >
              <FileTree
                projectId={projectId}
                notes
                title={project.name}
                files={files}
                mainFile=""
                activeFile={active}
                presence={others}
                onOpen={(p) => openNote(p)}
                onCreate={createEntry}
                onUpload={upload}
                onRename={rename}
                onMove={handleMoveToDir}
                onDelete={remove}
                onSetMain={noopSetMain}
                readOnly={!editable}
              />
            </section>
            {!phone && (
              <Divider
                label="Resize notes sidebar"
                value={leftW}
                min={LEFT_MIN}
                max={PANEL_MAX}
                valueText={`${Math.round(leftW)} pixels`}
                onDrag={onDragLeft}
                onDragEnd={onEndLeft}
                onNudge={(dx) => setLeftW(clampLeft(leftW + dx))}
                onSet={setLeftW}
              />
            )}
          </>
        )}

        <section className="vault-main" aria-label={graphOpen ? 'Graph' : 'Note'}>
          <div className="view-header">
            <button className="icon-btn" onClick={toggleLeft} aria-label={leftOpen ? 'Hide notes' : 'Show notes'} aria-pressed={leftOpen} title={leftOpen ? 'Hide notes' : 'Show notes'}>
              <Icon name="panelLeft" />
            </button>
            <button className="icon-btn vault-nav" onClick={goBack} disabled={!history.back.length} aria-label="Back" title="Back">
              <Icon name="arrowLeft" />
            </button>
            <button className="icon-btn vault-nav" onClick={goForward} disabled={!history.forward.length} aria-label="Forward" title="Forward">
              <Icon name="arrowRight" />
            </button>
            {graphOpen ? (
              <h1 className="view-title">Graph view</h1>
            ) : (
              <div className="view-title" title={active ?? undefined}>
                {crumbs.map((c, i) => (
                  <span key={i} className="crumb">{c}<span className="crumb-sep" aria-hidden="true">/</span></span>
                ))}
                {active && <span className="crumb-note">{noteName(active)}</span>}
              </div>
            )}
            {syncText && <span className={`sync-status ${syncStatus === 'gone' ? 'gone' : ''}`}>{syncText}</span>}
            <AgentChips agents={agents} />
            {!editable && (
              <span
                className="view-only-note"
                title={viaShare ? 'Viewing via a shared read-only link' : 'The owner shared this vault with you read-only'}
              >
                <Icon name="eye" size={14} />
                <span className="view-only-label">View only</span>
              </span>
            )}
            {graphOpen && (
              <button className="btn-small graph-close" onClick={() => setGraphOpen(false)} title="Back to the note (Ctrl+G)">
                <Icon name="close" size={14} />
                <span className="vault-share-label">Close graph</span>
              </button>
            )}
            {isActiveNote && !graphOpen && (
              <>
                <NoteDisplayControl />
                {phone ? (
                  <button
                    className="icon-btn"
                    onClick={() => setMode(mode === 'edit' ? 'read' : 'edit')}
                    aria-label={mode === 'edit' ? 'Reading view' : editable ? 'Edit' : 'Live preview'}
                    title={mode === 'edit' ? 'Reading view' : editable ? 'Edit' : 'Live preview'}
                  >
                    <Icon name={mode === 'edit' ? 'book' : 'pencil'} />
                  </button>
                ) : (
                  <div className="md-mode-group vault-mode" role="group" aria-label="Note view">
                    <button
                      type="button"
                      className={mode === 'edit' ? 'active' : undefined}
                      aria-pressed={mode === 'edit'}
                      onClick={() => setMode('edit')}
                      title={editable ? 'Edit with live preview (Ctrl+E)' : 'Live preview (Ctrl+E)'}
                    >
                      <Icon name="pencil" size={14} />
                      <span className="vault-mode-label">{editable ? 'Edit' : 'Live'}</span>
                    </button>
                    <button
                      type="button"
                      className={mode === 'read' ? 'active' : undefined}
                      aria-pressed={mode === 'read'}
                      onClick={() => setMode('read')}
                      title="Reading view (Ctrl+E)"
                    >
                      <Icon name="book" size={14} />
                      <span className="vault-mode-label">Read</span>
                    </button>
                  </div>
                )}
              </>
            )}
            {canCopy && (
              <button className="btn-small vault-share" disabled={copying} onClick={() => void makeCopy()} title="Copy this vault into your own vaults">
                <Icon name="copy" size={14} />
                <span className="vault-share-label">{copying ? 'Copying…' : 'Make a copy'}</span>
              </button>
            )}
            {isGuest ? (
              <a className="btn-small btn-primary" href={signInUrl()}>Sign in</a>
            ) : viaShare ? (
              <button className="btn-small vault-share" onClick={() => void copyText(location.href).then(() => toast('Link copied'))} title="Copy share link">
                <Icon name="link" size={14} />
                <span className="vault-share-label">Copy link</span>
              </button>
            ) : !phone && (
              <button className="btn-small vault-share" onClick={() => setShareOpen(true)} title="Share this vault">
                <Icon name="share" size={14} />
                <span className="vault-share-label">Share</span>
              </button>
            )}
            <Menu
              className="icon-btn"
              buttonLabel="More actions"
              title="More actions"
              label={<Icon name="more" size={18} />}
              listClassName="vault-menu"
              items={[
                isActiveNote && editable && { label: 'Rename note', icon: 'pencil', onSelect: () => void rename(active!) },
                (isActiveNote || isActivePdf) && {
                  label: isActivePdf ? 'Download PDF' : 'Download note',
                  hint: isActivePdf ? '.pdf' : '.md',
                  icon: 'download',
                  href: rawDownloadUrl(projectId, active!),
                },
                isActiveNote && {
                  label: printing ? 'Preparing PDF…' : 'Export to PDF',
                  hint: '.pdf',
                  icon: 'pdf',
                  disabled: printing,
                  onSelect: () => setPdfOpen(true),
                },
                isActiveNote && (session.canCreate ?? true) && {
                  label: exporting ? 'Exporting…' : 'Export to LaTeX',
                  hint: 'New project',
                  icon: 'fileTex',
                  disabled: exporting,
                  onSelect: () => void exportToLatex(),
                },
                (isActiveNote || isActivePdf) && editable && { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void remove(active!) },
                MENU_SEPARATOR,
                phone && !isGuest && !viaShare && { label: 'Share', icon: 'share', onSelect: () => setShareOpen(true) },
                !viaShare && { label: 'Version history', icon: 'history', onSelect: () => setSnapshotsOpen(true) },
                editable && { label: 'GitHub sync', icon: 'github', onSelect: () => setGithubOpen(true) },
                { label: 'Download vault', hint: '.zip', icon: 'download', href: zipUrl(projectId) },
                MENU_SEPARATOR,
                {
                  label: appearance === 'dark' ? 'Light mode' : 'Dark mode',
                  icon: appearance === 'dark' ? 'sun' : 'moon',
                  onSelect: () => setAppearance(appearance === 'dark' ? 'light' : 'dark'),
                },
                phone && { label: 'Settings', icon: 'settings', onSelect: () => setSettingsOpen(true) },
              ]}
            />
            <button className="icon-btn" onClick={toggleRight} aria-label={rightOpen ? 'Hide links and outline' : 'Show links and outline'} aria-pressed={rightOpen} title={rightOpen ? 'Hide links and outline' : 'Show links and outline'}>
              <Icon name="panelRight" />
            </button>
          </div>

          <div
            className={`note-scroll ${isActivePdf ? 'note-scroll-pdf' : ''}`}
            hidden={graphOpen}
            ref={scroller}
            onPointerDown={() => {
              if (leftFloat) setLeftFloat(false);
              if (rightFloat) setRightFloat(false);
            }}
          >
            {isActiveNote ? (
              <div
                className="note-column"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget && mode === 'edit' && editable) {
                    e.preventDefault();
                    editor.current?.focus('end');
                  }
                }}
              >
                <InlineTitle
                  key={active}
                  name={noteName(active!)}
                  editable={editable}
                  select={titleFocus === active}
                  onSelected={() => setTitleFocus(null)}
                  onCommit={renameFromTitle}
                  onEnter={(renamed) => {
                    if (mode !== 'edit') return;
                    if (renamed) focusOnSync.current = true;
                    else editor.current?.focus('start');
                  }}
                />
                <div hidden={mode !== 'edit'}>
                  <NoteEditor
                    key={`${active}:${editorNonce}`}
                    projectId={projectId}
                    path={active!}
                    user={user}
                    readOnly={!editable}
                    files={() => pathsRef.current}
                    filesVersion={filesVersion}
                    preview={preview}
                    onOpenLink={followLink}
                    onText={handleNoteText}
                    onCursorLine={setCursorLine}
                    onStatus={handleNoteStatus}
                    jump={jump}
                    handle={editor}
                    onPasteImages={editable ? pasteImages : undefined}
                  />
                </div>
                {mode === 'read' && <article ref={readingRef} className="note-reading" onClick={onReadingClick} />}
                {editable && (
                  <HighlightButton
                    // Not the same key as the title beside it: React then leaves old titles on the page.
                    key={`highlight:${active}`}
                    scroller={scroller}
                    editor={editor}
                    article={readingRef}
                    reading={mode === 'read'}
                    text={text}
                    onHighlight={handleNoteText}
                  />
                )}
              </div>
            ) : isActivePdf ? (
              <Suspense fallback={<div className="note-empty muted">Loading PDF viewer…</div>}>
                <PdfViewer
                  key={active}
                  url={rawUrl(projectId, active!, { s: activeFileSize ?? 0, r: rawPdfRev })}
                  zoomStorageKey="latism:vault-pdf-zoom"
                  initialPage={pdfPageJump}
                  toolbarStart={
                    <>
                      <a
                        className="btn-small"
                        href={rawUrl(projectId, active!)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open PDF in new tab"
                      >
                        <Icon name="externalLink" size={14} />
                        Open
                      </a>
                      <a
                        className="btn-small"
                        href={rawDownloadUrl(projectId, active!)}
                        download={active!.split('/').pop()}
                        title="Download PDF"
                      >
                        <Icon name="download" size={14} />
                        Download
                      </a>
                    </>
                  }
                />
              </Suspense>
            ) : active && fileSet.has(active) && isImage(active) ? (
              <div className="note-file">
                <img src={rawUrl(projectId, active)} alt={noteName(active)} />
              </div>
            ) : active && fileSet.has(active) ? (
              <div className="note-empty">
                <p className="note-empty-title">{noteName(active)}</p>
                <a className="btn" href={rawUrl(projectId, active)} target="_blank" rel="noopener noreferrer">Open the file</a>
              </div>
            ) : (
              <div className="note-empty">
                <p className="note-empty-title">No note open</p>
                <p className="muted">
                  Pick a note from the list, press <kbd>Ctrl</kbd>+<kbd>O</kbd> to jump by name, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> to search text.
                </p>
                {editable && (
                  <button className="btn btn-primary" onClick={() => void newNote('')}>
                    <Icon name="plus" />
                    New note
                  </button>
                )}
              </div>
            )}
          </div>
          {graphOpen && (
            <Suspense fallback={<div className="note-empty muted">Loading graph…</div>}>
              <GraphView
                notes={notes}
                links={links}
                resolve={resolver}
                active={isActiveNote ? active : null}
                onOpen={(p) => openNote(p)}
                onOpenMissing={(name) => followLink({ target: name, heading: null, wiki: true })}
              />
            </Suspense>
          )}
          {isActiveNote && !graphOpen && (
            <div className="vault-status" aria-label="Note statistics">
              <span className="tabular">{noteStats.words.toLocaleString()} {noteStats.words === 1 ? 'word' : 'words'}</span>
              <span className="tabular">{noteStats.chars.toLocaleString()} characters</span>
              <span className="tabular vault-status-extra">~{noteStats.minutes} min read</span>
            </div>
          )}
        </section>

        {rightOpen && (
          <>
            {!narrow && (
              <Divider
                label="Resize backlinks panel"
                value={rightW}
                min={RIGHT_MIN}
                max={PANEL_MAX}
                valueText={`${Math.round(rightW)} pixels`}
                onDrag={onDragRight}
                onDragEnd={onEndRight}
                onNudge={(dx) => setRightW(clampRight(rightW - dx))}
                onSet={setRightW}
              />
            )}
            <section
              className={`vault-panel ${narrow ? 'floating' : 'resized'}`}
              style={narrow ? undefined : { width: rightW }}
              aria-label="Links and outline"
            >
              <section className="panel-section">
                <h2 className="panel-header">
                  <span>Backlinks</span>
                  {backlinks.length > 0 && <span className="panel-count tabular">{backlinks.reduce((n, b) => n + b.items.length, 0)}</span>}
                </h2>
                <div className="panel-scroll">
                  {!active && <p className="panel-empty">No file open.</p>}
                  {active && backlinks.length === 0 && <p className="panel-empty">No notes link here yet.</p>}
                  {backlinks.map((b) => (
                    <div key={b.source} className="backlink">
                      <button className="backlink-note" onClick={() => openNote(b.source)}>{noteName(b.source)}</button>
                      {b.items.map((l, i) => (
                        <button
                          key={i}
                          className="backlink-line"
                          onClick={() => openNote(b.source, null, l.line)}
                          title={`Line ${l.line}`}
                        >
                          {plainSnippet(l.text)}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </section>
              <section className="panel-section">
                <h2 className="panel-header">Outline</h2>
                <nav className="panel-scroll" aria-label="Note outline">
                  {!isActiveNote && <p className="panel-empty">{isActivePdf ? 'Outline is available for notes.' : 'No note open.'}</p>}
                  {isActiveNote && headings.length === 0 && <p className="panel-empty">No headings in this note.</p>}
                  {headings.map((h, i) => (
                    <button
                      key={`${h.line}-${i}`}
                      className={`outline-item ${i === currentHeading && mode === 'edit' ? 'active' : ''}`}
                      style={{ paddingLeft: 12 + (h.level - minLevel) * 14 }}
                      onClick={() => jumpTo(h.line)}
                      title={h.text}
                    >
                      {h.text}
                    </button>
                  ))}
                </nav>
              </section>
            </section>
          </>
        )}
      </main>

      {switcher && (
        <QuickSwitcher
          notes={openable}
          recent={recent}
          onClose={() => setSwitcher(false)}
          onOpen={(p) => {
            setSwitcher(false);
            openNote(p);
          }}
          onCreate={
            editable
              ? (name) => {
                  setSwitcher(false);
                  void createNote(newNotePath(name));
                }
              : undefined
          }
        />
      )}

      {searchOpen && (
        <SearchDialog
          projectId={projectId}
          kind="vault"
          onOpen={(p, line) => openNote(p, null, line)}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {pdfOpen && (
        <ExportPdfDialog
          onExport={(view) => {
            setPdfOpen(false);
            void exportPdf(view);
          }}
          onClose={() => setPdfOpen(false)}
        />
      )}

      {snapshotsOpen && (
        <SnapshotsDialog
          projectId={projectId}
          editable={editable}
          by={session.email ?? (user.name || 'You')}
          onRestored={() => {
            void loadProject();
            refreshLinks();
          }}
          onClose={() => setSnapshotsOpen(false)}
        />
      )}

      {guideOpen && <VaultGuide onClose={() => setGuideOpen(false)} />}
      {githubOpen && <GitHubDialog project={project} onClose={() => setGithubOpen(false)} onChanged={() => void loadProject()} />}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {connectAiOpen && <ConnectAiDialog onClose={() => setConnectAiOpen(false)} />}
      {shareOpen &&
        (session.auth !== 'none' ? (
          <ShareByEmailDialog
            projectId={projectId}
            role={project.role}
            me={session.email}
            version={shareVersion}
            route="vault"
            onClose={() => setShareOpen(false)}
          />
        ) : (
          <ShareDialog projectId={projectId} route="vault" onClose={() => setShareOpen(false)} />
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

function plainSnippet(line: string): string {
  return stripHighlights(line)
    .replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/, '')
    .replace(/(\*\*|__|~~|\*|`)/g, '');
}

function InlineTitle({
  name,
  editable,
  select,
  onSelected,
  onCommit,
  onEnter,
}: {
  name: string;
  editable: boolean;
  select: boolean;
  onSelected: () => void;
  onCommit: (title: string) => Promise<boolean>;
  onEnter: (renamed: boolean) => void;
}) {
  const el = useRef<HTMLHeadingElement>(null);
  const entered = useRef(false);

  useEffect(() => {
    if (el.current && el.current.textContent !== name) el.current.textContent = name;
  }, [name]);

  useEffect(() => {
    if (!select || !el.current) return;
    onSelected();
    el.current.focus();
    const range = document.createRange();
    range.selectNodeContents(el.current);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }, [select]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = async () => {
    const value = el.current?.textContent ?? '';
    const ok = await onCommit(value);
    if (!ok && el.current) el.current.textContent = name;
    if (entered.current) {
      entered.current = false;
      onEnter(ok);
    }
  };

  return (
    <h1
      ref={el}
      className="inline-title"
      contentEditable={editable ? 'plaintext-only' : false}
      suppressContentEditableWarning
      spellCheck={false}
      aria-label={editable ? 'Note title (edit to rename)' : undefined}
      onBlur={editable ? commit : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          entered.current = true;
          (e.target as HTMLElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (el.current) el.current.textContent = name;
          (e.target as HTMLElement).blur();
        }
      }}
    >
      {name}
    </h1>
  );
}

type PrintView = 'standard' | 'wide' | 'full';

const PRINT_VIEWS: { id: PrintView; label: string; hint: string }[] = [
  { id: 'standard', label: 'Standard', hint: '760 px, full size on the page' },
  { id: 'wide', label: 'Wide', hint: '1080 px, scaled to fit' },
  { id: 'full', label: 'Full', hint: 'This window’s width, scaled to fit' },
];

/** Text width of A4 portrait with the 16 mm side margins in vault.css, in CSS pixels. */
const A4_TEXT_PX = ((210 - 2 * 16) / 25.4) * 96;
/** The note column's side padding (2 × 36 px), which the text does not use. */
const COLUMN_PADDING = 72;

function printTextWidth(view: PrintView, windowWidth: number): number {
  const column = view === 'standard' ? 760 : view === 'wide' ? 1080 : Math.min(MARKDOWN_WIDTH_MAX, windowWidth);
  return Math.max(320, column - COLUMN_PADDING);
}

function ExportPdfDialog({ onExport, onClose }: { onExport: (view: PrintView) => void; onClose: () => void }) {
  const settings = useSettings();
  const [view, setView] = useState<PrintView>(
    settings.markdownWidth === 'custom' ? (settings.markdownWidthPx > 900 ? 'wide' : 'standard') : settings.markdownWidth,
  );
  return (
    <Modal title="Export to PDF" onClose={onClose}>
      <div className="seg-group print-views" role="radiogroup" aria-label="Page width" onKeyDown={radioKeys}>
        {PRINT_VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={view === v.id}
            tabIndex={view === v.id ? 0 : -1}
            className={`seg-btn ${view === v.id ? 'active' : ''}`}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <p className="dialog-message print-views-hint">{PRINT_VIEWS.find((v) => v.id === view)!.hint}. Choose “Save as PDF” in the print dialog.</p>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => onExport(view)} autoFocus>Export</button>
      </div>
    </Modal>
  );
}
