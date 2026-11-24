/** Shared helpers for pasting screenshots / clipboard images into the LaTeX or Vault editor. */
import { api, type FileEntry } from '../api';

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

/**
 * Extracts image files from a clipboard paste event. Skips when plain text is also on the
 * clipboard (e.g. Word/Excel rich selections put both text and an image preview on the clipboard).
 */
export function extractPastedImages(e: ClipboardEvent): File[] {
  const dt = e.clipboardData;
  if (!dt || dt.getData('text/plain').trim()) return [];
  const out: File[] = [];
  for (const item of Array.from(dt.items)) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  if (!out.length && dt.files.length) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith('image/')) out.push(f);
    }
  }
  return out;
}

/** Uploads pasted image blobs into `images/paste-YYYYMMDD-HHmmss.ext`, avoiding name collisions. */
export async function uploadPastedImages(
  projectId: string,
  blobs: File[],
  existingFiles: FileEntry[],
): Promise<string[]> {
  const d = new Date();
  const stamp =
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}` +
    `-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  const taken = new Set(existingFiles.map((f) => f.path.toLowerCase()));
  const named = blobs.map((blob) => {
    const ext = MIME_EXT[blob.type.toLowerCase()] ?? (blob.name.split('.').pop()?.toLowerCase() || 'png');
    for (let i = 0; ; i++) {
      const name = `paste-${stamp}${i ? `-${i}` : ''}.${ext}`;
      const rel = `images/${name}`;
      if (!taken.has(rel.toLowerCase())) {
        taken.add(rel.toLowerCase());
        return new File([blob], name, { type: blob.type || 'image/png' });
      }
    }
  });
  const { paths } = await api.upload(projectId, 'images', named);
  return paths;
}
