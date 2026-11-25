import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type SnapshotDetail, type SnapshotDiff, type SnapshotMeta } from '../api';
import { diffLines } from '../diff';
import { Modal, useDialog } from './Dialog';
import { Icon } from './Icon';

interface Props {
  projectId: string;
  editable: boolean;
  by: string;
  onRestored: () => void;
  onClose: () => void;
}

const STATUS_LABEL = {
  modified: 'Modified',
  added: 'Added since snapshot',
  deleted: 'Deleted since snapshot',
  unchanged: 'Unchanged',
} as const;

function when(iso: string): string {
  const diff = Date.now() - Date.parse(iso);
  if (diff < 60_000) return 'just now';
  const min = Math.floor(diff / 60_000);
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function SnapshotsDialog({ projectId, editable, by, onRestored, onClose }: Props) {
  const dialog = useDialog();
  const [list, setList] = useState<SnapshotMeta[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SnapshotDetail | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = useCallback(async (pickId?: string) => {
    try {
      const snaps = await api.snapshots(projectId);
      setList(snaps);
      setSelectedId((prev) => {
        if (pickId && snaps.some((s) => s.id === pickId)) return pickId;
        if (prev && snaps.some((s) => s.id === prev)) return prev;
        return snaps[0]?.id ?? null;
      });
    } catch (err) {
      setError((err as Error).message);
    }
  }, [projectId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setSelectedFile(null);
      setDiff(null);
      return;
    }
    let alive = true;
    setDetail(null);
    setDiff(null);
    api
      .snapshot(projectId, selectedId)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        const firstChanged = d.files.find((f) => f.status !== 'unchanged' && f.isText) ?? d.files.find((f) => f.isText);
        setSelectedFile(firstChanged?.path ?? null);
      })
      .catch((err) => alive && setError((err as Error).message));
    return () => {
      alive = false;
    };
  }, [projectId, selectedId]);

  useEffect(() => {
    if (!selectedId || !selectedFile) {
      setDiff(null);
      return;
    }
    let alive = true;
    api
      .snapshotDiff(projectId, selectedId, selectedFile)
      .then((d) => alive && setDiff(d))
      .catch((err) => alive && setError((err as Error).message));
    return () => {
      alive = false;
    };
  }, [projectId, selectedId, selectedFile]);

  const saveSnapshot = async () => {
    if (!editable || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.createSnapshot(projectId, label.trim() || 'Manual snapshot', by);
      setLabel('');
      setNotice(`Saved "${created.label}".`);
      await loadList(created.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (filePath?: string) => {
    if (!editable || !selectedId || busy) return;
    const snap = list?.find((s) => s.id === selectedId);
    const ok = await dialog.confirm({
      title: filePath ? `Restore ${filePath}?` : 'Restore entire snapshot?',
      message: filePath
        ? `Replace "${filePath}" with its version from "${snap?.label ?? 'snapshot'}"? A safety snapshot will be saved automatically first.`
        : `Restore all files from "${snap?.label ?? 'snapshot'}"? A safety snapshot will be saved automatically first.`,
      confirmLabel: 'Restore',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api.restoreSnapshot(projectId, selectedId, by, filePath);
      setNotice(filePath ? `Restored ${filePath}.` : `Restored ${r.restored} file(s).`);
      onRestored();
      const snaps = await api.snapshots(projectId);
      setList(snaps);
      const stillPresent = selectedId && snaps.some((s) => s.id === selectedId);
      if (stillPresent && selectedId) {
        const d = await api.snapshot(projectId, selectedId);
        setDetail(d);
        const keepFile = selectedFile && d.files.some((f) => f.path === selectedFile && f.isText);
        if (keepFile && selectedFile) {
          setDiff(await api.snapshotDiff(projectId, selectedId, selectedFile));
        } else {
          const fallbackFile = d.files.find((f) => f.status !== 'unchanged' && f.isText) ?? d.files.find((f) => f.isText);
          setSelectedFile(fallbackFile?.path ?? null);
          setDiff(fallbackFile ? await api.snapshotDiff(projectId, selectedId, fallbackFile.path) : null);
        }
      } else {
        setSelectedId(snaps[0]?.id ?? null);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (snap: SnapshotMeta) => {
    if (!editable || busy) return;
    const ok = await dialog.confirm({
      title: `Delete "${snap.label}"?`,
      message: 'This snapshot archive will be removed.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSnapshot(projectId, snap.id);
      await loadList();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const diffRows = useMemo(() => {
    if (!diff?.isText) return null;
    // Compare snapshot as "new" or current->snapshot? Show snapshot vs current:
    // + green = lines in snapshot that restore will bring back; - del = lines currently present that restore removes.
    return diffLines(diff.currentText, diff.snapshotText);
  }, [diff]);

  const changedFiles = useMemo(() => (detail ? detail.files.filter((f) => f.status !== 'unchanged') : []), [detail]);

  return (
    <Modal title="Version history" onClose={onClose} wide>
      {editable && (
        <div className="snap-create">
          <input
            className="text-input"
            placeholder="Snapshot label (optional, e.g. Before rewriting intro)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveSnapshot()}
          />
          <button className="btn btn-primary" onClick={() => void saveSnapshot()} disabled={busy}>
            <Icon name="history" size={15} />
            Save snapshot
          </button>
        </div>
      )}

      {error && <p className="error-text small" role="alert">{error}</p>}
      {notice && <p className="snap-notice small" role="status">{notice}</p>}

      {list === null ? (
        <p className="muted">Loading history…</p>
      ) : list.length === 0 ? (
        <p className="muted">
          No snapshots yet. Click <b>Save snapshot</b> to bookmark the current state; Latism also saves automatic
          snapshots every 20 minutes after a compile when files change.
        </p>
      ) : (
        <div className="snap-layout">
          <div className="snap-list" role="listbox" aria-label="Saved snapshots">
            {list.map((s) => (
              <div
                key={s.id}
                role="option"
                aria-selected={s.id === selectedId}
                tabIndex={0}
                className={`snap-item ${s.id === selectedId ? 'selected' : ''}`}
                onClick={() => setSelectedId(s.id)}
                onKeyDown={(e) => e.key === 'Enter' && setSelectedId(s.id)}
              >
                <div className="snap-item-top">
                  <span className="snap-label">{s.label}</span>
                  {s.auto && <span className="badge">Auto</span>}
                </div>
                <div className="snap-item-meta muted small">
                  <span title={new Date(s.createdAt).toLocaleString()}>{when(s.createdAt)}</span>
                  {s.by && <span> · {s.by}</span>}
                  <span> · {s.fileCount} {s.fileCount === 1 ? 'file' : 'files'}</span>
                </div>
                {editable && (
                  <button
                    type="button"
                    className="icon-btn snap-del"
                    aria-label={`Delete snapshot ${s.label}`}
                    title="Delete snapshot"
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(s);
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="snap-detail">
            {detail ? (
              <>
                <div className="snap-detail-head">
                  <div className="small muted">
                    {changedFiles.length === 0
                      ? 'Matches current files (no differences).'
                      : `${changedFiles.length} ${changedFiles.length === 1 ? 'file differs' : 'files differ'} from current`}
                  </div>
                  {editable && changedFiles.length > 0 && (
                    <button className="btn-small btn-primary" onClick={() => void restore()} disabled={busy}>
                      Restore project
                    </button>
                  )}
                </div>

                {detail.files.length > 0 && (
                  <div className="snap-files">
                    {(changedFiles.length > 0 ? changedFiles : detail.files).map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        className={`snap-file-chip ${selectedFile === f.path ? 'active' : ''}`}
                        onClick={() => setSelectedFile(f.path)}
                      >
                        <span className={`snap-dot snap-dot-${f.status}`} title={STATUS_LABEL[f.status]} />
                        <span className="mono">{f.path}</span>
                      </button>
                    ))}
                  </div>
                )}

                {selectedFile && diff && (
                  <div className="snap-diff-wrap">
                    <div className="snap-diff-bar">
                      <span className="mono small">{selectedFile}</span>
                      {editable && detail.files.find((f) => f.path === selectedFile)?.status !== 'unchanged' && (
                        <button className="btn-small" onClick={() => void restore(selectedFile)} disabled={busy}>
                          Restore this file
                        </button>
                      )}
                    </div>
                    {!diff.isText ? (
                      <p className="muted small">Binary or large file — use Restore to revert it.</p>
                    ) : diffRows && diffRows.every((r) => r.kind === 'same') ? (
                      <p className="muted small">No text differences in this file.</p>
                    ) : (
                      <div className="diff snap-diff">
                        {diffRows?.map((r, i) => (
                          <div key={i} className={`diff-row diff-${r.kind}`}>
                            <span className="diff-no">{i + 1}</span>
                            <span className="diff-sign" aria-hidden="true">
                              {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''}
                            </span>
                            <span className="diff-text">{r.text.replace(/\n$/, '') || ' '}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="muted small">Select a snapshot to compare against current files.</p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
