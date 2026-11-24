import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, canEdit, rawUrl, type FileEntry, type NoteLink, type ProjectMeta } from '../api';
import { useDialog } from '../components/Dialog';
import { FileTree } from '../components/FileTree';
import { Icon } from '../components/Icon';
import { AppearanceToggle } from '../components/Marks';
import { ShareByEmailDialog, ShareDialog } from '../components/Share';
import { useProjectEvents, type ProjectEvent } from '../useProjectEvents';
import { AgentChips } from '../components/AgentChips';
import { GitHubDialog } from '../components/GitHub';
import { useSession } from '../session';
import { useUser } from '../user';
import { NoteEditor, type NoteEditorHandle, type SyncStatus } from '../vault/NoteEditor';
import { QuickSwitcher } from '../vault/QuickSwitcher';
import type { LinkClick } from '../vault/livePreview';
import {
  dirOf, headingsOf, isImage, isNote, newNotePath, noteName, resolveLink, resolveRelative,
} from '../vault/links';
import { renderNote } from '../vault/render';
import '../vault/vault.css';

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
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {
        /* storage full or blocked */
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
}

const SYNC_TEXT: Record<SyncStatus, string | null> = {
  connecting: 'Connecting…',
  synced: null,
  offline: 'Offline: your changes sync when the connection is back',
  gone: 'This note was moved or deleted',
};

/** The vault workspace: ribbon, notes, the open note, and its backlinks and outline. */
export function VaultPage({ projectId }: { projectId: string }) {
  const user = useUser();
  const dialog = useDialog();
  const session = useSession();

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
  // On small screens the side panels float over the note and start closed.
  const [leftFloat, setLeftFloat] = useState(false);
  const [rightFloat, setRightFloat] = useState(false);
  const leftOpen = phone ? leftFloat : leftPref;
  const rightOpen = narrow ? rightFloat : rightPref;

  const [text, setText] = useState('');
  const [textFor, setTextFor] = useState<string | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [jump, setJump] = useState<{ line: number; nonce: number } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('connecting');
  const [links, setLinks] = useState<Record<string, NoteLink[]>>({});
  const [switcher, setSwitcher] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [shareVersion, setShareVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [history, setHistory] = useState<{ back: string[]; forward: string[] }>({ back: [], forward: [] });
  /** A note just created from the ribbon or the list: its title is selected so typing names it. */
  const [titleFocus, setTitleFocus] = useState<string | null>(null);
  const pendingHeading = useRef<string | null>(null);
  const editor = useRef<NoteEditorHandle | null>(null);
  const focusOnSync = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);

  const editable = canEdit(project?.role);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);
  const fail = useCallback((err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error'), [toast]);

  // ------------------------------------------------------------ loading

  const loadedOnce = useRef(false);
  const loadProject = useCallback(async () => {
    try {
      const p = await api.project(projectId);
      if (p.kind !== 'vault') {
        location.replace(`#/project/${projectId}`);
        return;
      }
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
  const filesVersion = useMemo(() => paths.join('\n').length + paths.length * 7919, [paths]);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;

  // Open the last note, else the vault's first note, once the files are known.
  useEffect(() => {
    if (!project) return;
    if (active && fileSet.has(active)) return;
    const fallback = notes.includes(project.mainFile) ? project.mainFile : (notes[0] ?? null);
    if (active !== fallback) setActiveStored(fallback);
  }, [project, fileSet]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ navigation

  const show = useCallback(
    (path: string | null) => {
      setActiveStored(path);
      setJump(null);
      if (path) setRecent([path, ...recent.filter((r) => r !== path)].slice(0, 20));
      if (phone) setLeftFloat(false);
    },
    [setActiveStored, setRecent, recent, phone],
  );

  const openNote = useCallback(
    (path: string, heading?: string | null) => {
      pendingHeading.current = heading ?? null;
      if (path === active) {
        if (heading) setTextFor(null); // re-run the heading jump on the current text
        return;
      }
      if (active) setHistory((h) => ({ back: [...h.back, active].slice(-50), forward: [] }));
      show(path);
    },
    [active, show],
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

  const followLink = (link: LinkClick) => {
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
    const target = resolveLink(link.target, paths, active);
    if (target) {
      if (isNote(target) || isImage(target)) openNote(target, link.heading);
      else window.open(rawUrl(projectId, target), '_blank', 'noopener,noreferrer');
    } else if (editable) {
      createNote(newNotePath(link.target), { heading: link.heading });
    } else {
      toast(`“${link.target}” has not been written yet`);
    }
  };

  // Jump to a heading once the linked note's text is in.
  useEffect(() => {
    if (!active || textFor !== active || !pendingHeading.current) return;
    const wanted = pendingHeading.current.toLowerCase();
    pendingHeading.current = null;
    const h = headingsOf(text).find((x) => x.text.trim().toLowerCase() === wanted);
    if (h) jumpTo(h.line);
  }, [textFor, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const jumpTo = (line: number) => {
    if (mode === 'edit') {
      setJump({ line, nonce: Date.now() });
      return;
    }
    const el = scroller.current?.querySelector<HTMLElement>(`.note-reading [data-line="${line}"]`);
    el?.scrollIntoView({ block: 'start' });
  };

  // ------------------------------------------------------------ keyboard

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'o') {
        e.preventDefault();
        setSwitcher(true);
      } else if (k === 'e' && !e.shiftKey) {
        e.preventDefault();
        setMode(mode === 'edit' ? 'read' : 'edit');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, setMode]);

  // ------------------------------------------------------------ collaboration events

  const activeRef = useRef(active);
  activeRef.current = active;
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
            .confirm({ title: 'Vault deleted', message: 'The owner deleted this vault.', confirmLabel: 'Back to vaults' })
            .then(() => (location.hash = '#/vaults'));
          break;
        case 'access-removed':
          dialog
            .confirm({ title: 'You no longer have access', message: 'The owner removed you from this vault.', confirmLabel: 'Back to vaults' })
            .then(() => (location.hash = '#/vaults'));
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
      }
    },
    [refreshFiles, refreshLinks, loadProject, setActiveStored, toast, dialog],
  );
  const { users, agents, connected } = useProjectEvents(projectId, user, active, onEvent);
  const others = users.filter((u) => u.clientId !== user.clientId);

  // Backlinks follow edits: the index is re-read a moment after the text settles.
  useEffect(() => {
    const t = window.setTimeout(refreshLinks, 1500);
    return () => window.clearTimeout(t);
  }, [text, active, refreshLinks]);

  // Reopen a note whose room was closed (e.g. replaced by an upload) once it is still there.
  const [editorNonce, setEditorNonce] = useState(0);
  useEffect(() => {
    if (syncStatus === 'gone' && active && fileSet.has(active)) setEditorNonce((n) => n + 1);
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ file operations

  const createEntry = async (type: 'file' | 'folder', dir: string) => {
    if (type === 'file') return newNote(dir);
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
  };

  const upload = async (dir: string, list: File[]) => {
    try {
      const { paths: saved } = await api.upload(projectId, dir, list);
      await refreshFiles();
      toast(`Uploaded ${saved.length} file(s)`);
    } catch (err) {
      fail(err);
    }
  };

  const move = async (from: string, to: string) => {
    try {
      const { relinked } = await api.rename(projectId, from, to);
      if (relinked) toast(`Updated links in ${relinked} ${relinked === 1 ? 'note' : 'notes'}`);
      if (active && (active === from || active.startsWith(from + '/'))) setActiveStored(to + active.slice(from.length));
      setRecent(recent.map((r) => (r === from || r.startsWith(from + '/') ? to + r.slice(from.length) : r)));
      await refreshFiles();
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  };

  const rename = async (path: string) => {
    const to = await dialog.prompt({
      title: 'Rename / move',
      message: 'Enter the new path (may include folders, e.g. projects/Plan.md).',
      defaultValue: path,
      confirmLabel: 'Rename',
    });
    if (to && to !== path) move(path, to);
  };

  const remove = async (path: string) => {
    const ok = await dialog.confirm({
      title: 'Delete',
      message: `Delete “${isNote(path) ? noteName(path) : path}”? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteFile(projectId, path);
      if (active && (active === path || active.startsWith(path + '/'))) setActiveStored(null);
      await refreshFiles();
    } catch (err) {
      fail(err);
    }
  };

  /** The inline title renames the note. */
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

  const resolve = useCallback((target: string) => resolveLink(target, pathsRef.current, activeRef.current), []);
  const preview = useMemo(
    () => ({
      resolve,
      assetUrl: (p: string) => rawUrl(projectId, p),
      relativeAsset: (href: string) => {
        const rel = activeRef.current ? resolveRelative(href, activeRef.current) : null;
        return rel && pathsRef.current.includes(rel) ? rel : null;
      },
      render: (md: string) =>
        renderNote(md, { path: activeRef.current ?? '', resolve, files: new Set(pathsRef.current), assetUrl: (p) => rawUrl(projectId, p) }),
    }),
    [resolve, projectId],
  );

  const backlinks = useMemo(() => {
    if (!active) return [];
    const out: { source: string; items: NoteLink[] }[] = [];
    for (const [source, list] of Object.entries(links)) {
      if (source === active) continue;
      const items = list.filter((l) => (l.by === 'path' ? l.target : resolveLink(l.target, paths, source)) === active);
      if (items.length) out.push({ source, items });
    }
    return out.sort((a, b) => noteName(a.source).localeCompare(noteName(b.source)));
  }, [links, active, paths]);

  const liveText = textFor === active ? text : '';
  const headings = useMemo(() => headingsOf(liveText), [liveText]);
  const minLevel = Math.min(...headings.map((h) => h.level));
  const currentHeading = headings.reduce((acc, h, i) => (h.line <= cursorLine ? i : acc), -1);

  const html = useMemo(() => {
    if (mode !== 'read' || !active || !isNote(active) || textFor !== active) return '';
    return renderNote(text, { path: active, resolve, files: fileSet, assetUrl: (p) => rawUrl(projectId, p) });
  }, [mode, active, text, textFor, resolve, fileSet, projectId]);

  const onReadingClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || !a.classList.contains('wikilink')) return;
    e.preventDefault();
    const target = a.dataset.note ?? '';
    const heading = a.dataset.heading ?? null;
    if (a.dataset.missing) followLink({ target, heading, wiki: true });
    else openNote(target, heading);
  };

  // ------------------------------------------------------------ render

  if (loadError) {
    return (
      <div className="center-page">
        <h2>Could not open this vault</h2>
        <p className="muted">{loadError}</p>
        <a className="btn" href="#/vaults">Back to vaults</a>
      </div>
    );
  }
  if (!project) return <div className="center-page muted">Loading…</div>;

  const isActiveNote = !!active && isNote(active) && fileSet.has(active);
  const crumbs = active ? dirOf(active).split('/').filter(Boolean) : [];
  const syncText = isActiveNote ? SYNC_TEXT[syncStatus] : null;

  const toggleLeft = () => (phone ? setLeftFloat(!leftFloat) : setLeftPref(!leftPref));
  const toggleRight = () => (narrow ? setRightFloat(!rightFloat) : setRightPref(!rightPref));

  return (
    <div className="vault">
      <nav className="ribbon" aria-label="Vault">
        <a className="ribbon-home" href="#/vaults" aria-label="All vaults" title="All vaults">
          <img src="/favicon.svg" alt="" width={28} height={28} />
        </a>
        <button className="ribbon-btn" onClick={() => setSwitcher(true)} aria-label="Open a note (Ctrl+O)" title="Open a note (Ctrl+O)">
          <Icon name="search" size={18} />
        </button>
        {editable && (
          <button className="ribbon-btn" onClick={() => newNote()} aria-label="New note" title="New note">
            <Icon name="filePlus" size={18} />
          </button>
        )}
        <span className="spacer" />
        {others.length > 0 && (
          <div className="ribbon-people" aria-label={`Also here: ${others.map((u) => u.name).join(', ')}`}>
            {others.map((u) => (
              <span
                key={u.clientId}
                className="avatar"
                style={{ background: u.color }}
                title={`${u.name}${u.email ? ` (${u.email})` : ''}${u.file ? ` – in ${noteName(u.file)}` : ''}`}
              >
                {u.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
          </div>
        )}
        <span
          className={`conn-dot ${connected ? 'on' : 'off'}`}
          role="img"
          aria-label={connected ? 'Connected' : 'Disconnected, retrying'}
          title={connected ? 'Connected' : 'Disconnected, retrying…'}
        />
        {editable && (
          <button className="ribbon-btn" onClick={() => setGithubOpen(true)} aria-label="GitHub" title="Push to and pull from GitHub">
            <Icon name="github" size={17} />
          </button>
        )}
        <button className="ribbon-btn" onClick={() => setShareOpen(true)} aria-label="Share" title="Share">
          <Icon name="share" size={18} />
        </button>
        <AppearanceToggle className="ribbon-btn" />
      </nav>

      {leftOpen && (
        <aside className={`vault-side ${phone ? 'floating' : ''}`} aria-label="Notes">
          <FileTree
            notes
            title={project.name}
            files={files}
            mainFile=""
            activeFile={active}
            presence={users.filter((u) => u.clientId !== user.clientId)}
            onOpen={(p) => openNote(p)}
            onCreate={createEntry}
            onUpload={upload}
            onRename={rename}
            onMove={(from, dir) => move(from, dir ? `${dir}/${from.split('/').pop()}` : from.split('/').pop()!)}
            onDelete={remove}
            onSetMain={() => {}}
            readOnly={!editable}
          />
        </aside>
      )}

      <main className="vault-main">
        <div className="view-header">
          <button className="icon-btn" onClick={toggleLeft} aria-label={leftOpen ? 'Hide notes' : 'Show notes'} aria-pressed={leftOpen} title={leftOpen ? 'Hide notes' : 'Show notes'}>
            <Icon name="panelLeft" />
          </button>
          <button className="icon-btn" onClick={goBack} disabled={!history.back.length} aria-label="Back" title="Back">
            <Icon name="arrowLeft" />
          </button>
          <button className="icon-btn" onClick={goForward} disabled={!history.forward.length} aria-label="Forward" title="Forward">
            <Icon name="arrowRight" />
          </button>
          <div className="view-title" title={active ?? undefined}>
            {crumbs.map((c, i) => (
              <span key={i} className="crumb">{c}<span className="crumb-sep" aria-hidden="true">/</span></span>
            ))}
            {active && <span className="crumb-note">{noteName(active)}</span>}
          </div>
          {syncText && <span className={`sync-status ${syncStatus === 'gone' ? 'gone' : ''}`}>{syncText}</span>}
          <AgentChips agents={agents} />
          {!editable && (
            <span className="view-only-note" title="The owner shared this vault with you read-only">
              <Icon name="eye" size={14} />
              <span className="view-only-label">View only</span>
            </span>
          )}
          {isActiveNote && (
            <button
              className="icon-btn"
              onClick={() => setMode(mode === 'edit' ? 'read' : 'edit')}
              aria-label={mode === 'edit' ? 'Reading view (Ctrl+E)' : 'Editing view (Ctrl+E)'}
              title={mode === 'edit' ? 'Reading view (Ctrl+E)' : 'Editing view (Ctrl+E)'}
            >
              <Icon name={mode === 'edit' ? 'book' : 'pencil'} />
            </button>
          )}
          <button className="icon-btn" onClick={toggleRight} aria-label={rightOpen ? 'Hide links and outline' : 'Show links and outline'} aria-pressed={rightOpen} title={rightOpen ? 'Hide links and outline' : 'Show links and outline'}>
            <Icon name="panelRight" />
          </button>
        </div>

        <div
          className="note-scroll"
          ref={scroller}
          onMouseDown={() => {
            // Floating panels close when the note is touched.
            if (leftFloat) setLeftFloat(false);
            if (rightFloat) setRightFloat(false);
          }}
        >
          {isActiveNote ? (
            <div
              className="note-column"
              onMouseDown={(e) => {
                // A click in the empty space under a short note puts the cursor at its end.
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
                  // A renamed note reopens under its new path: focus it once it has loaded.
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
                  onText={(t) => {
                    setText(t);
                    setTextFor(active);
                  }}
                  onCursorLine={setCursorLine}
                  onStatus={(s) => {
                    setSyncStatus(s);
                    if (s === 'synced' && focusOnSync.current) {
                      focusOnSync.current = false;
                      editor.current?.focus('start');
                    }
                  }}
                  jump={jump}
                  handle={editor}
                />
              </div>
              {mode === 'read' && (
                <article className="note-reading" onClick={onReadingClick} dangerouslySetInnerHTML={{ __html: html }} />
              )}
            </div>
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
                Pick a note from the list, or press <kbd>Ctrl</kbd> <kbd>O</kbd> to find one by name.
              </p>
              {editable && (
                <button className="btn btn-primary" onClick={() => newNote('')}>
                  <Icon name="plus" />
                  New note
                </button>
              )}
            </div>
          )}
        </div>
      </main>

      {rightOpen && (
        <aside className={`vault-panel ${narrow ? 'floating' : ''}`} aria-label="Links and outline">
          <section className="panel-section">
            <h2 className="panel-header">
              <span>Backlinks</span>
              {backlinks.length > 0 && <span className="panel-count tabular">{backlinks.reduce((n, b) => n + b.items.length, 0)}</span>}
            </h2>
            <div className="panel-scroll">
              {!isActiveNote && <p className="panel-empty">No note open.</p>}
              {isActiveNote && backlinks.length === 0 && <p className="panel-empty">No notes link here yet.</p>}
              {backlinks.map((b) => (
                <div key={b.source} className="backlink">
                  <button className="backlink-note" onClick={() => openNote(b.source)}>{noteName(b.source)}</button>
                  {b.items.map((l, i) => (
                    <button
                      key={i}
                      className="backlink-line"
                      onClick={() => {
                        openNote(b.source);
                        if (b.source === active) jumpTo(l.line);
                        else window.setTimeout(() => setJump({ line: l.line, nonce: Date.now() }), 0);
                      }}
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
        </aside>
      )}

      {switcher && (
        <QuickSwitcher
          notes={notes}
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
                  createNote(newNotePath(name));
                }
              : undefined
          }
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
            route="vault"
            onClose={() => setShareOpen(false)}
          />
        ) : (
          <ShareDialog projectId={projectId} route="vault" onClose={() => setShareOpen(false)} />
        ))}

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}

/** A line of Markdown as plain words, for the backlinks list. */
function plainSnippet(line: string): string {
  return line
    .replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/, '')
    .replace(/(\*\*|__|~~|\*|`)/g, '');
}

/** The note's name above its text, set like a document title; editing it renames the note. */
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

  // A new note: select its "Untitled" name so typing replaces it.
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
