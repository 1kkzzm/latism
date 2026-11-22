import { useMemo, useRef, useState } from 'react';
import type { FileEntry } from '../api';
import type { PresenceUser } from '../useProjectEvents';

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

function fileIcon(name: string): string {
  if (/\.tex$/i.test(name)) return 'TeX';
  if (/\.bib$/i.test(name)) return 'Bib';
  if (/\.(png|jpe?g|gif|svg|webp|bmp|eps)$/i.test(name)) return 'Img';
  if (/\.pdf$/i.test(name)) return 'PDF';
  if (/\.(sty|cls)$/i.test(name)) return 'Sty';
  return 'Txt';
}

interface Props {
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
}

export function FileTree(props: Props) {
  const tree = useMemo(() => buildTree(props.files), [props.files]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);

  const selectedEntry = props.files.find((f) => f.path === selected);
  // New files go into the selected folder (or the folder of the selected file).
  const targetDir = !selectedEntry
    ? ''
    : selectedEntry.type === 'folder'
      ? selectedEntry.path
      : selectedEntry.path.includes('/')
        ? selectedEntry.path.slice(0, selectedEntry.path.lastIndexOf('/'))
        : '';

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
    return (
      <li key={node.path}>
        <div
          className={rowClass}
          style={{ paddingLeft: 8 + depth * 14 }}
          draggable
          onDragStart={(e) => e.dataTransfer.setData('application/x-latex-studio-path', node.path)}
          onClick={() => {
            setSelected(node.path);
            node.type === 'folder' ? toggle(node.path) : props.onOpen(node.path);
          }}
          onDoubleClick={() => props.onRename(node.path)}
          {...(node.type === 'folder' ? dropProps(node.path) : {})}
          title={node.path}
        >
          {node.type === 'folder' ? (
            <span className={`tree-caret ${isOpen ? 'open' : ''}`} aria-hidden />
          ) : (
            <span className={`tree-icon icon-${fileIcon(node.name).toLowerCase()}`}>{fileIcon(node.name)}</span>
          )}
          <span className="tree-name">{node.name}</span>
          {node.path === props.mainFile && <span className="tree-main" title="Main file">★</span>}
          <span className="tree-presence">
            {usersOn(node.path).map((u) => (
              <span key={u.clientId} className="presence-dot" style={{ background: u.color }} title={u.name} />
            ))}
          </span>
        </div>
        {node.type === 'folder' && isOpen && node.children.length > 0 && (
          <ul>{node.children.map((c) => renderNode(c, depth + 1))}</ul>
        )}
      </li>
    );
  };

  return (
    <div className="file-tree">
      <div className="panel-header">
        <span>Files</span>
        <span className="spacer" />
        <button className="icon-btn" title="New file" onClick={() => props.onCreate('file', targetDir)}>＋</button>
        <button className="icon-btn" title="New folder" onClick={() => props.onCreate('folder', targetDir)}>▤</button>
        <button className="icon-btn" title="Upload files" onClick={() => uploadInput.current?.click()}>⇪</button>
        <input
          ref={uploadInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) props.onUpload(targetDir, files);
            e.target.value = '';
          }}
        />
      </div>
      <div className={`tree-scroll ${dropTarget === '' ? 'drop' : ''}`} {...dropProps('')} onClick={(e) => e.target === e.currentTarget && setSelected(null)}>
        <ul className="tree-root">{tree.map((n) => renderNode(n, 0))}</ul>
        <div className="tree-hint">Drop files here to upload</div>
      </div>
      {selectedEntry && (
        <div className="tree-actions">
          <span className="tree-actions-name" title={selectedEntry.path}>{selectedEntry.path}</span>
          <div className="tree-actions-buttons">
            <button className="btn-small" onClick={() => props.onRename(selectedEntry.path)}>Rename</button>
            {selectedEntry.type === 'file' && /\.tex$/i.test(selectedEntry.path) && selectedEntry.path !== props.mainFile && (
              <button className="btn-small" onClick={() => props.onSetMain(selectedEntry.path)}>Set as main file</button>
            )}
            <button className="btn-small danger" onClick={() => props.onDelete(selectedEntry.path)}>Delete</button>
          </div>
        </div>
      )}
    </div>
  );
}
