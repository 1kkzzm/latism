import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { rawDownloadUrl, type FileEntry } from '../api';
import type { PresenceUser } from '../useProjectEvents';
import { Icon, type IconName } from './Icon';
import { Slug, type Severity } from './Marks';
import { useMenuKeys } from './menuKeys';

interface Node {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children: Node[];
}

function buildTree(files: FileEntry[]): Node[] {
  const root: Node = { name: '', path: '', type: 'folder', children: [] };
  const folders = new Map<string, Node>([['', root]]);
  const ensureFolder = (path: string): Node => {
    let node = folders.get(path);
    if (node) return node;
    const idx = path.lastIndexOf('/');
    const parent = ensureFolder(idx === -1 ? '' : path.slice(0, idx));
    node = { name: path.slice(idx + 1), path, type: 'folder', children: [] };
    parent.children.push(node);
    folders.set(path, node);
    return node;
  };
  for (const f of files) {
    if (f.type === 'folder') ensureFolder(f.path);
    else {
      const idx = f.path.lastIndexOf('/');
      ensureFolder(idx === -1 ? '' : f.path.slice(0, idx)).children.push({
        name: f.path.slice(idx + 1),
        path: f.path,
        type: 'file',
        children: [],
      });
    }
  }
  const sort = (n: Node) => {
    n.children.sort((a, b) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name)));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

export type FileKind = 'tex' | 'bib' | 'md' | 'img' | 'pdf' | 'sty' | 'other';

export function fileIconMeta(name: string): { icon: IconName; kind: FileKind } {
  if (/\.tex$/i.test(name)) return { icon: 'fileTex', kind: 'tex' };
  if (/\.bib$/i.test(name)) return { icon: 'fileBib', kind: 'bib' };
  if (/\.(md|markdown)$/i.test(name)) return { icon: 'fileMd', kind: 'md' };
  if (/\.(png|jpe?g|gif|svg|webp|bmp|eps)$/i.test(name)) return { icon: 'fileImg', kind: 'img' };
  if (/\.pdf$/i.test(name)) return { icon: 'pdf', kind: 'pdf' };
  if (/\.(sty|cls|bst|bbx|cbx|py|js|ts|json|ya?ml|sh|c|cpp|h|java|r|m)$/i.test(name)) {
    return { icon: 'fileCode', kind: 'sty' };
  }
  return { icon: 'file', kind: 'other' };
}

interface Props {
  projectId: string;
  files: FileEntry[];
  mainFile: string;
  activeFile: string | null;
  presence: PresenceUser[];
  onOpen: (path: string) => void;
  onCreate: (type: 'file' | 'folder', dir: string) => void;
  onUpload: (dir: string, files: File[]) => void;
  onRename: (path: string) => void;
  onMove: (from: string, toDir: string) => void;
  onDelete: (path: string) => void;
  onSetMain: (path: string) => void;
  /** View-only access: browse, open and download files, nothing else. */
  readOnly?: boolean;
  /** Worst problem per file from the last compile, drawn as an overfull slug. */
  issues?: Record<string, Severity>;
  /** Replaces the "Files" panel label (a vault shows its name). */
  title?: React.ReactNode;
  /** A vault: notes are listed by name, without the .md extension or a type chip. */
  notes?: boolean;
}

interface ContextState {
  x: number;
  y: number;
  entry: FileEntry | null;
}

/** The place of the focused row among the rows on screen. */
const tabStopIndex = (tree: HTMLElement) =>
  [...tree.querySelectorAll('[data-path]')].findIndex((row) => row.contains(document.activeElement));

export const FileTree = memo(function FileTree(props: Props) {
  const tree = useMemo(() => buildTree(props.files), [props.files]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextState | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadDirRef = useRef<string | null>(null);

  const selectedEntry = props.files.find((f) => f.path === selected);
  const dirOfEntry = (entry: FileEntry | null | undefined) =>
    !entry
      ? ''
      : entry.type === 'folder'
        ? entry.path
        : entry.path.includes('/')
          ? entry.path.slice(0, entry.path.lastIndexOf('/'))
          : '';
  const targetDir = dirOfEntry(selectedEntry);

  const toggle = (path: string) =>
    setCollapsed((s) => {
      const next = new Set(s);
      next.has(path) ? next.delete(path) : next.add(path);
      return next;
    });

  const onDrop = (e: React.DragEvent, dir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    const moved = e.dataTransfer.getData('application/x-latex-studio-path');
    if (moved) {
      const currentDir = moved.includes('/') ? moved.slice(0, moved.lastIndexOf('/')) : '';
      if (currentDir !== dir && moved !== dir) props.onMove(moved, dir);
      return;
    }
    const files = [...e.dataTransfer.files];
    if (files.length) props.onUpload(dir, files);
  };

  const dropProps = (dir: string) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(dir);
    },
    onDragLeave: (e: React.DragEvent) => {
      e.stopPropagation();
      setDropTarget((t) => (t === dir ? null : t));
    },
    onDrop: (e: React.DragEvent) => onDrop(e, dir),
  });

  const usersOn = (path: string) => props.presence.filter((u) => u.file === path);

  const visible = useMemo(() => {
    const out: { node: Node; parent: string | null }[] = [];
    const walk = (nodes: Node[], parent: string | null) => {
      for (const n of nodes) {
        out.push({ node: n, parent });
        if (n.type === 'folder' && !collapsed.has(n.path)) walk(n.children, n.path);
      }
    };
    walk(tree, null);
    return out;
  }, [tree, collapsed]);
  const [focused, setFocused] = useState<string | null>(null);
  const tabStop = visible.some((v) => v.node.path === focused)
    ? focused
    : visible.some((v) => v.node.path === props.activeFile)
      ? props.activeFile
      : (visible[0]?.node.path ?? null);
  const treeRef = useRef<HTMLUListElement>(null);
  const focusRow = (path: string) => {
    setFocused(path);
    treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  // When the row that has the focus goes (its file was deleted, here or by someone else), the row that
  // takes its place gets it; otherwise the keyboard would be back at the top of the page.
  const heldFocus = treeRef.current?.contains(document.activeElement) ? tabStopIndex(treeRef.current) : -1;
  useLayoutEffect(() => {
    if (heldFocus === -1 || treeRef.current?.contains(document.activeElement) || !visible.length) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    focusRow(visible[Math.min(heldFocus, visible.length - 1)].node.path);
  }, [visible]);

  const menuRef = useRef<HTMLDivElement>(null);
  /** Where focus goes back to: the row the menu is for, else the tree's tab stop. */
  const menuRow = () => {
    const path = ctxMenu?.entry?.path ?? tabStop;
    return path === null ? null : treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
  };
  const closeMenu = () => setCtxMenu(null);
  // Focusing must not scroll: any scroll closes the menu.
  useMenuKeys(ctxMenu, {
    menu: () => menuRef.current,
    opener: menuRow,
    close: closeMenu,
    focus: { preventScroll: true },
    // Only a pointer opens the menu on the empty area, where no ring is wanted on the first item.
    openFocus: ctxMenu && !ctxMenu.entry ? ({ preventScroll: true, focusVisible: false } as FocusOptions) : undefined,
  });
  /** Before an item runs: a dialog gives focus back to what had it, and the item is about to be gone. */
  const leaveMenu = () => {
    menuRow()?.focus({ preventScroll: true });
    closeMenu();
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const onScroll = () => {
      if (menuRef.current?.contains(document.activeElement)) menuRow()?.focus({ preventScroll: true });
      closeMenu();
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [ctxMenu]);

  const activate = (node: Node) => {
    setSelected(node.path);
    setFocused(node.path);
    node.type === 'folder' ? toggle(node.path) : props.onOpen(node.path);
  };

  const openContext = (e: React.MouseEvent, entry: FileEntry | null) => {
    // Someone who can only view can still download a file.
    if (props.readOnly && entry?.type !== 'file') return;
    e.preventDefault();
    e.stopPropagation();
    if (entry) setSelected(entry.path);
    const height = matchMedia('(pointer: coarse)').matches ? 340 : 250;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 216));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - height));
    setCtxMenu({ x, y, entry });
  };

  const triggerUpload = (dir: string) => {
    uploadDirRef.current = dir;
    uploadInput.current?.click();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const current = (e.target as HTMLElement).dataset.path ?? tabStop;
    const i = visible.findIndex((v) => v.node.path === current);
    if (i === -1) return;
    const { node, parent } = visible[i];
    const isOpen = node.type === 'folder' && !collapsed.has(node.path);
    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
        if (i < visible.length - 1) focusRow(visible[i + 1].node.path);
        break;
      case 'ArrowUp':
        if (i > 0) focusRow(visible[i - 1].node.path);
        break;
      case 'Home':
        focusRow(visible[0].node.path);
        break;
      case 'End':
        focusRow(visible[visible.length - 1].node.path);
        break;
      case 'ArrowRight':
        if (node.type === 'folder' && !isOpen) toggle(node.path);
        else if (isOpen && node.children.length) focusRow(node.children[0].path);
        break;
      case 'ArrowLeft':
        if (isOpen) toggle(node.path);
        else if (parent !== null) focusRow(parent);
        break;
      case 'Enter':
      case ' ':
        activate(node);
        break;
      case 'F2':
        if (!props.readOnly) props.onRename(node.path);
        break;
      case 'Delete':
        if (!props.readOnly) props.onDelete(node.path);
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const renderNode = (node: Node, depth: number) => {
    const isOpen = !collapsed.has(node.path);
    const isActive = node.path === props.activeFile;
    const rowClass = [
      'tree-row',
      isActive && 'active',
      selected === node.path && 'selected',
      node.type === 'folder' && dropTarget === node.path && 'drop',
    ]
      .filter(Boolean)
      .join(' ');
    const here = usersOn(node.path);
    return (
      <li key={node.path} role="none">
        <div
          className={rowClass}
          role="treeitem"
          data-path={node.path}
          tabIndex={node.path === tabStop ? 0 : -1}
          aria-level={depth + 1}
          aria-selected={isActive}
          aria-expanded={node.type === 'folder' ? isOpen : undefined}
          style={{ paddingLeft: 8 + depth * 14 }}
          draggable={!props.readOnly}
          onDragStart={(e) => e.dataTransfer.setData('application/x-latex-studio-path', node.path)}
          onClick={() => activate(node)}
          onFocus={() => setFocused(node.path)}
          onDoubleClick={() => !props.readOnly && props.onRename(node.path)}
          onContextMenu={(e) => openContext(e, { path: node.path, type: node.type })}
          {...(node.type === 'folder' && !props.readOnly ? dropProps(node.path) : {})}
          title={node.path}
        >
          {node.type === 'folder' ? (
            <span className="tree-caret" aria-hidden="true">
              <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} />
            </span>
          ) : props.notes && /\.md$/i.test(node.name) ? null : (() => {
            const meta = fileIconMeta(node.name);
            return (
              <span className={`tree-icon icon-${meta.kind}`} aria-hidden="true">
                <Icon name={meta.icon} size={15} />
              </span>
            );
          })()}
          <span className="tree-name">{props.notes ? node.name.replace(/\.md$/i, '') : node.name}</span>
          {props.issues?.[node.path] && (
            <span className="tree-issue" title={props.issues[node.path] === 'error' ? 'Has errors' : 'Has warnings'}>
              <Slug level={props.issues[node.path]} />
            </span>
          )}
          {node.path === props.mainFile && (
            <span className="tree-main" role="img" aria-label="Default main file" title="Default main file">
              <Icon name="star" size={13} />
            </span>
          )}
          {here.length > 0 && (
            <span className="tree-presence" aria-label={`Open by ${here.map((u) => u.name).join(', ')}`}>
              {here.map((u) => (
                <span key={u.email ? u.email.toLowerCase() : u.clientId} className="presence-dot" style={{ background: u.color }} title={u.email ? `${u.name} (${u.email})` : u.name} />
              ))}
            </span>
          )}
          {(!props.readOnly || node.type === 'file') && (
            // Touch screens only: Safari on iPhone and iPad has no long-press context menu.
            <button
              type="button"
              className="tree-more"
              tabIndex={-1}
              aria-label={`Actions for ${node.name}`}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => openContext(e, { path: node.path, type: node.type })}
            >
              <Icon name="more" />
            </button>
          )}
        </div>
        {node.type === 'folder' && isOpen && node.children.length > 0 && (
          <ul role="group">{node.children.map((c) => renderNode(c, depth + 1))}</ul>
        )}
      </li>
    );
  };

  const inSuffix = targetDir ? ` in ${targetDir}/` : '';

  return (
    <div className="file-tree">
      <div className="panel-header">
        <span className="panel-title">{props.title ?? 'Files'}</span>
        <span className="spacer" />
        {!props.readOnly && (
          <>
            <button
              className="icon-btn"
              aria-label={props.notes ? `New note${inSuffix}` : `New file${inSuffix}`}
              title={props.notes ? `New note${inSuffix}` : `New file${inSuffix}`}
              onClick={() => props.onCreate('file', targetDir)}
            >
              <Icon name="filePlus" />
            </button>
            <button
              className="icon-btn"
              aria-label={`New folder${inSuffix}`}
              title={`New folder${inSuffix}`}
              onClick={() => props.onCreate('folder', targetDir)}
            >
              <Icon name="folderPlus" />
            </button>
            <button
              className="icon-btn"
              aria-label={`Upload files${inSuffix}`}
              title={`Upload files${inSuffix}`}
              onClick={() => triggerUpload(targetDir)}
            >
              <Icon name="upload" />
            </button>
            <input
              ref={uploadInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                const dest = uploadDirRef.current ?? targetDir;
                uploadDirRef.current = null;
                if (files.length) props.onUpload(dest, files);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      <div
        className={`tree-scroll ${dropTarget === '' ? 'drop' : ''}`}
        {...(props.readOnly ? {} : dropProps(''))}
        onClick={(e) => e.target === e.currentTarget && setSelected(null)}
        onContextMenu={(e) => openContext(e, null)}
      >
        <ul className="tree-root" role="tree" aria-label={props.notes ? 'Notes' : 'Project files'} ref={treeRef} onKeyDown={onKeyDown}>
          {tree.map((n) => renderNode(n, 0))}
        </ul>
        {!props.readOnly && <div className="tree-hint" onClick={() => setSelected(null)}>Drop files here to upload</div>}
      </div>
      {ctxMenu && (
        <div
          ref={menuRef}
          className="ctx-menu"
          role="menu"
          aria-label={`Actions for ${ctxMenu.entry ? ctxMenu.entry.path.slice(ctxMenu.entry.path.lastIndexOf('/') + 1) : props.notes ? 'notes' : 'project files'}`}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
        >
          {!props.readOnly && (
            <>
              <button
                className="menu-item"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  const dir = dirOfEntry(ctxMenu.entry);
                  leaveMenu();
                  props.onCreate('file', dir);
                }}
              >
                <span className="menu-item-lead">
                  <Icon name="filePlus" size={14} />
                  {props.notes ? 'New note' : 'New file'}
                </span>
              </button>
              <button
                className="menu-item"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  const dir = dirOfEntry(ctxMenu.entry);
                  leaveMenu();
                  props.onCreate('folder', dir);
                }}
              >
                <span className="menu-item-lead">
                  <Icon name="folderPlus" size={14} />
                  New folder
                </span>
              </button>
              <button
                className="menu-item"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  const dir = dirOfEntry(ctxMenu.entry);
                  leaveMenu();
                  triggerUpload(dir);
                }}
              >
                <span className="menu-item-lead">
                  <Icon name="upload" size={14} />
                  Upload files…
                </span>
              </button>
              {ctxMenu.entry && <div className="ctx-sep" role="separator" />}
            </>
          )}
          {ctxMenu.entry?.type === 'file' && (
            <a className="menu-item" role="menuitem" tabIndex={-1} href={rawDownloadUrl(props.projectId, ctxMenu.entry.path)} download onClick={leaveMenu}>
              <span className="menu-item-lead">
                <Icon name="download" size={14} />
                Download
              </span>
            </a>
          )}
          {ctxMenu.entry && !props.readOnly && (
            <>
              <button
                className="menu-item"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  const p = ctxMenu.entry!.path;
                  leaveMenu();
                  props.onRename(p);
                }}
              >
                <span className="menu-item-lead">
                  <Icon name="pencil" size={14} />
                  Rename
                </span>
                <span className="menu-hint">F2</span>
              </button>
              {!props.notes && ctxMenu.entry.type === 'file' && /\.tex$/i.test(ctxMenu.entry.path) && ctxMenu.entry.path !== props.mainFile && (
                <button
                  className="menu-item"
                  role="menuitem"
                tabIndex={-1}
                  onClick={() => {
                    const p = ctxMenu.entry!.path;
                    leaveMenu();
                    props.onSetMain(p);
                  }}
                >
                  <span className="menu-item-lead">
                    <Icon name="star" size={14} />
                    Set as default main
                  </span>
                </button>
              )}
              <button
                className="menu-item danger"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  const p = ctxMenu.entry!.path;
                  leaveMenu();
                  props.onDelete(p);
                }}
              >
                <span className="menu-item-lead">
                  <Icon name="trash" size={14} />
                  Delete
                </span>
                <span className="menu-hint">Del</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
});
