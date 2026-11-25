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

function escapeLatexCell(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([{}&$#%])/g, '\\$1')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/_/g, '\\_')
    .replace(/~/g, '\\textasciitilde{}');
}

function rowsFromHtmlTable(html: string): string[][] | null {
  if (!/<table\b/i.test(html) || typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  if (!table) return null;
  const rows: string[][] = [];
  for (const tr of Array.from(table.querySelectorAll('tr'))) {
    const cells = Array.from(tr.children)
      .filter((el) => el.tagName === 'TD' || el.tagName === 'TH')
      .map((el) => (el.textContent ?? '').replace(/\u00a0/g, ' ').trim());
    if (cells.length) rows.push(cells);
  }
  if (rows.length === 0) return null;
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols < 2 && rows.length < 2) return null;
  return maxCols >= 2 ? rows : null;
}

function rowsFromTsv(plain: string): string[][] | null {
  if (!plain.includes('\t')) return null;
  const lines = plain.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
  if (lines.length < 2 || lines.length > 100) return null;
  if (lines.some((l) => /^\s*[\\{}]/.test(l))) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim()));
  const cols = rows[0].length;
  if (cols < 2 || !rows.every((r) => r.length === cols)) return null;
  return rows;
}

/**
 * Extracts spreadsheet/Word table data (HTML `<table>` or strict multi-row TSV) from clipboard
 * and converts it into a clean `booktabs` LaTeX table. Returns `null` for ordinary text/code.
 */
export function extractPastedTableLatex(e: ClipboardEvent): string | null {
  const dt = e.clipboardData;
  if (!dt) return null;
  const html = dt.getData('text/html');
  const plain = dt.getData('text/plain');
  const rows = (html ? rowsFromHtmlTable(html) : null) ?? (plain ? rowsFromTsv(plain) : null);
  if (!rows || rows.length === 0) return null;

  const cols = Math.max(...rows.map((r) => r.length));
  const normalized = rows.map((r) => Array.from({ length: cols }, (_, c) => escapeLatexCell(r[c] ?? '')));
  const isNumericCol = (c: number) =>
    normalized.slice(1).length > 0 &&
    normalized.slice(1).every((r) => !r[c] || /^[-+]?[\d.,]+%?$/.test(r[c]));
  const spec = Array.from({ length: cols }, (_, c) => (isNumericCol(c) ? 'r' : 'l')).join('');

  const [header, ...body] = normalized;
  const formatRow = (cells: string[]) => `    ${cells.join(' & ')} \\\\`;
  const lines = [
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\begin{tabular}{${spec}}`,
    '    \\toprule',
    formatRow(header),
    ...(body.length ? ['    \\midrule', ...body.map(formatRow)] : []),
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ];
  return lines.join('\n') + '\n';
}
