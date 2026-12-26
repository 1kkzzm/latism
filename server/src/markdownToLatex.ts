/**
 * Converts a Markdown note from a Vault into a clean, self-contained LaTeX project
 * (`main.tex` + copied image assets) ready for pdfLaTeX compilation.
 */
import path from 'node:path';
import { splitTikz, TIKZ_PREAMBLE } from './tikz.js';

export interface ExportToLatexInput {
  title: string;
  markdown: string;
  notePath: string;
  vaultFiles: string[];
  readVaultFile: (rel: string) => Promise<Buffer | null>;
}

export interface ExportToLatexResult {
  mainTex: string;
  assets: { path: string; data: Buffer }[];
}

const VIETNAMESE_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
/** ==highlight==, as the vault reads it: exactly two "=", with text on their inner side. */
const HIGHLIGHT_RE = /(?<!=)==(?=[^\s=])((?:(?!==)[^])*[^\s=])==(?!=)/g;
const PDF_IMAGE_RE = /\.(png|jpe?g|pdf)$/i;

function stripFrontmatter(md: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(md);
  return m ? md.slice(m[0].length) : md;
}

function escapeLatexText(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([{}&$#%])/g, '\\$1')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/_/g, '\\_')
    .replace(/~/g, '\\textasciitilde{}');
}

function escapeUrl(url: string): string {
  return url.replace(/\\/g, '/').replace(/([#%{}])/g, '\\$1');
}

function sanitizeImageName(rawPath: string, used: Set<string>): string {
  const ext = path.posix.extname(rawPath).toLowerCase() || '.png';
  const stem = path.posix
    .basename(rawPath, path.posix.extname(rawPath))
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'image';
  for (let i = 0; ; i++) {
    const candidate = `images/${stem}${i ? `-${i}` : ''}${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

function resolveVaultAsset(target: string, notePath: string, vaultFiles: string[]): string | null {
  const clean = target.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const exact = vaultFiles.find((f) => f.toLowerCase() === lower);
  if (exact) return exact;
  const dir = path.posix.dirname(notePath);
  if (dir !== '.') {
    const rel = path.posix.normalize(path.posix.join(dir, clean)).toLowerCase();
    const inDir = vaultFiles.find((f) => f.toLowerCase() === rel);
    if (inDir) return inDir;
  }
  const base = path.posix.basename(lower);
  const byBase = vaultFiles.filter((f) => path.posix.basename(f).toLowerCase() === base);
  return byBase.sort((a, b) => a.length - b.length)[0] ?? null;
}

export async function convertNoteToLatex(input: ExportToLatexInput): Promise<ExportToLatexResult> {
  const rawMd = stripFrontmatter(input.markdown).replace(/\r\n/g, '\n');
  const vietnamese = VIETNAMESE_RE.test(input.title) || VIETNAMESE_RE.test(rawMd);

  let usesListings = false;
  let usesUlem = false;
  let usesHighlight = false;
  const tikzPreamble = new Set<string>();
  const assets: { path: string; data: Buffer }[] = [];
  const copiedByVaultPath = new Map<string, string>();
  const usedNames = new Set<string>();

  async function importImage(rawTarget: string): Promise<string | null> {
    if (/^[a-z]+:/i.test(rawTarget)) return null;
    const clean = rawTarget.split(/[|#]/)[0].trim();
    const resolved = resolveVaultAsset(clean, input.notePath, input.vaultFiles);
    if (!resolved || !PDF_IMAGE_RE.test(resolved)) return null;
    const existing = copiedByVaultPath.get(resolved);
    if (existing) return existing;
    const data = await input.readVaultFile(resolved);
    if (!data) return null;
    const dest = sanitizeImageName(resolved, usedNames);
    copiedByVaultPath.set(resolved, dest);
    assets.push({ path: dest, data });
    return dest;
  }

  function convertInline(text: string): string {
    const protectedTokens: string[] = [];
    const hold = (latex: string) => {
      const idx = protectedTokens.length;
      protectedTokens.push(latex);
      return `\0LATEX${idx}\0`;
    };

    let s = text;
    // Inline code (`...`)
    s = s.replace(/`([^`\n]+)`/g, (_m, code: string) => hold(`\\texttt{${escapeLatexText(code)}}`));
    // Inline math ($...$, avoiding escaped \$, leading/trailing space currency like $5 and $10, and empty $$)
    s = s.replace(/(?<!\\)\$(?!\$)(?!\s)(?:[^$\n]*?(?<!\s)|[^\s$])(?<!\\)\$(?!\d)/g, (_m, _g, _o) => hold(`$${_m.slice(1, -1)}$`));
    // Wikilink embeds and inline image references -> compact text note when inline inside a paragraph
    s = s.replace(/!\[\[([^\]\n]+)\]\]/g, (_m, inner: string) => {
      const name = path.posix.basename(inner.split('|')[0].trim());
      return hold(`\\emph{[Image: ${escapeLatexText(name)}]}`);
    });
    // Markdown links [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, href: string) => {
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        return hold(`\\href{${escapeUrl(href)}}{${convertInline(label)}}`);
      }
      return hold(convertInline(label));
    });
    // Wikilinks [[target#heading|alias]]
    s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
      const [left, alias] = inner.split('|');
      const [target] = (left ?? '').split('#');
      const label = (alias ?? target ?? '').trim().replace(/\.md$/i, '');
      return label;
    });

    // Preserve bold/italic/strikethrough markers with placeholders around escaped text.
    const BOLD_S = '\0BS\0';
    const BOLD_E = '\0BE\0';
    const EM_S = '\0ES\0';
    const EM_E = '\0EE\0';
    const DEL_S = '\0DS\0';
    const DEL_E = '\0DE\0';
    const MARK_S = '\0MS\0';
    const MARK_E = '\0ME\0';

    s = s.replace(HIGHLIGHT_RE, (_m, inner: string) => {
      usesHighlight = true;
      return `${MARK_S}${inner}${MARK_E}`;
    });
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, `${BOLD_S}$1${BOLD_E}`);
    s = s.replace(/~~([^~\n]+?)~~/g, (_m, inner: string) => {
      usesUlem = true;
      return `${DEL_S}${inner}${DEL_E}`;
    });
    s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, `$1${EM_S}$2${EM_E}`);

    s = escapeLatexText(s);
    s = s
      .replaceAll(BOLD_S, '\\textbf{')
      .replaceAll(BOLD_E, '}')
      .replaceAll(EM_S, '\\emph{')
      .replaceAll(EM_E, '}')
      .replaceAll(DEL_S, '\\sout{')
      .replaceAll(DEL_E, '}')
      .replaceAll(MARK_S, '\\notemark{')
      .replaceAll(MARK_E, '}')
      .replace(/\0LATEX(\d+)\0/g, (_m, idx: string) => protectedTokens[Number(idx)] ?? '');

    return s;
  }

  const lines = rawMd.split('\n');
  // Avoid repeating the top `# Title` when it matches the document title shown by `\maketitle`.
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length) {
    const firstHeading = /^#\s+(.+?)\s*$/.exec(lines[i]);
    if (firstHeading && firstHeading[1].trim().toLowerCase() === input.title.trim().toLowerCase()) {
      i++;
    }
  }

  const body: string[] = [];

  const isTableSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  const splitCells = (row: string) => {
    let r = row.trim();
    if (r.startsWith('|')) r = r.slice(1);
    if (r.endsWith('|')) r = r.slice(0, -1);
    return r.split('|').map((c) => c.trim());
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      if (body.length && body[body.length - 1] !== '') body.push('');
      i++;
      continue;
    }

    // Fenced code blocks
    const fence = /^```([^\n`]*)$/.exec(trimmed);
    if (fence) {
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const code = codeLines.join('\n');
      if (fence[1].trim().split(/\s+/)[0]?.toLowerCase() === 'tikz') {
        const pic = splitTikz(code);
        for (const line of [...TIKZ_PREAMBLE, ...pic.preamble.split('\n')]) if (line.trim()) tikzPreamble.add(line.trim());
        body.push('\\begin{center}', pic.body, '\\end{center}', '');
        continue;
      }
      const asciiOnly = /^[\x00-\x7f]*$/.test(code);
      if (asciiOnly && !code.includes('\\end{lstlisting}')) {
        usesListings = true;
        body.push('\\begin{lstlisting}', code, '\\end{lstlisting}', '');
      } else {
        body.push('\\begin{verbatim}', code.replaceAll('\\end{verbatim}', '\\end {verbatim}'), '\\end{verbatim}', '');
      }
      continue;
    }

    // Display math blocks $$...$$
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2).trim();
      if (rest.endsWith('$$') && rest.length > 2) {
        body.push('\\[', rest.slice(0, -2).trim(), '\\]', '');
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (rest) mathLines.push(rest);
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        const closeIdx = cur.indexOf('$$');
        if (closeIdx !== -1) {
          const before = cur.slice(0, closeIdx).trim();
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(cur);
        i++;
      }
      body.push('\\[', ...mathLines, '\\]', '');
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      body.push('\\bigskip\\noindent\\rule{\\linewidth}{0.4pt}\\bigskip', '');
      i++;
      continue;
    }

    // Standalone image line: ![[target|caption]] or ![caption](href)
    const wikiImg = /^!\[\[([^\]\n]+)\]\]$/.exec(trimmed);
    const mdImg = !wikiImg ? /^!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(trimmed) : null;
    if (wikiImg || mdImg) {
      const rawTarget = wikiImg ? wikiImg[1].split('|')[0].trim() : mdImg![2].trim();
      const rawCaption = wikiImg ? (wikiImg[1].split('|')[1]?.trim() ?? '') : mdImg![1].trim();
      const imgPath = await importImage(rawTarget);
      if (imgPath) {
        body.push('\\begin{figure}[htbp]', '  \\centering', `  \\includegraphics[width=0.8\\linewidth]{${imgPath}}`);
        if (rawCaption && !/^\d+(?:x\d+)?$/.test(rawCaption)) {
          body.push(`  \\caption{${convertInline(rawCaption)}}`);
        }
        body.push('\\end{figure}', '');
      } else {
        body.push(`% Unresolved or unsupported image for pdfLaTeX: ${rawTarget}`, `\\emph{[Image: ${escapeLatexText(rawTarget)}]}`, '');
      }
      i++;
      continue;
    }

    // ATX Heading
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      // Titles go into the bookmarks too, where a colour cannot.
      const titleText = convertInline(heading[2].replace(HIGHLIGHT_RE, '$1'));
      const cmd = level === 1 ? 'section' : level === 2 ? 'subsection' : level === 3 ? 'subsubsection' : 'paragraph';
      body.push(`\\${cmd}{${titleText}}`, '');
      i++;
      continue;
    }

    // Pipe Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitCells(line);
      const sepCells = splitCells(lines[i + 1]);
      const cols = headers.length;
      const spec = Array.from({ length: cols }, (_, c) => {
        const s = sepCells[c] ?? '';
        if (s.startsWith(':') && s.endsWith(':')) return 'c';
        if (s.endsWith(':')) return 'r';
        return 'l';
      }).join('');
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitCells(lines[i]));
        i++;
      }
      const pad = (cells: string[]) =>
        Array.from({ length: cols }, (_, c) => convertInline(cells[c] ?? '')).join(' & ') + ' \\\\';
      body.push(
        '\\begin{table}[htbp]',
        '  \\centering',
        `  \\begin{tabular}{${spec}}`,
        '    \\toprule',
        `    ${pad(headers.map((h) => { const t = h.replace(/\*\*/g, '').trim(); return t ? `**${t}**` : ''; }))}`,
        '    \\midrule',
        ...rows.map((r) => `    ${pad(r)}`),
        '    \\bottomrule',
        '  \\end{tabular}',
        '\\end{table}',
        '',
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const q = lines[i].trim().replace(/^>\s?/, '');
        if (/^\[![A-Z]+\]/i.test(q)) {
          const cleanCallout = q.replace(/^\[!([A-Z]+)\]\s*/i, '**$1:** ');
          quoteLines.push(cleanCallout);
        } else {
          quoteLines.push(q);
        }
        i++;
      }
      body.push('\\begin{quote}', convertInline(quoteLines.join('\n')), '\\end{quote}', '');
      continue;
    }

    // Unordered / Task list
    if (/^\s*[-*+]\s+/.test(line)) {
      body.push('\\begin{itemize}');
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const item = lines[i].replace(/^\s*[-*+]\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(item);
        if (task) {
          const box = task[1] === ' ' ? '$\\square$~' : '$\\boxtimes$~';
          body.push(`  \\item ${box}${convertInline(task[2])}`);
        } else {
          body.push(`  \\item ${convertInline(item)}`);
        }
        i++;
      }
      body.push('\\end{itemize}', '');
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      body.push('\\begin{enumerate}');
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const item = lines[i].replace(/^\s*\d+[.)]\s+/, '');
        body.push(`  \\item ${convertInline(item)}`);
        i++;
      }
      body.push('\\end{enumerate}', '');
      continue;
    }

    // Plain paragraph
    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        cur.startsWith('$$') ||
        cur.startsWith('#') ||
        cur.startsWith('>') ||
        /^\s*[-*+]\s+/.test(lines[i]) ||
        /^\s*\d+[.)]\s+/.test(lines[i]) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^!\[\[[^\]\n]+\]\]$/.test(cur) ||
        /^!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"]*")?\)$/.test(cur)
      ) {
        break;
      }
      para.push(lines[i].trim());
      i++;
    }
    // As one text: a highlight may run over several lines.
    if (para.length) body.push(convertInline(para.join('\n')), '');
  }

  const preamble = [
    '\\documentclass[12pt,a4paper]{article}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    `\\usepackage[${vietnamese ? 'vietnamese' : 'english'}]{babel}`,
    '\\usepackage{lmodern}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{booktabs}',
    '\\usepackage{graphicx}',
    ...(usesUlem || usesHighlight ? ['\\usepackage[normalem]{ulem}'] : []),
    ...tikzPreamble,
    ...(usesHighlight
      ? [
          '\\usepackage{xcolor}',
          '% Highlighted text that still breaks across lines.',
          '\\DeclareRobustCommand{\\notemark}{\\bgroup\\markoverwith{\\textcolor{yellow!55}{\\rule[-0.6ex]{2pt}{2.6ex}}}\\ULon}',
        ]
      : []),
    ...(usesListings
      ? ['\\usepackage{listings}', '\\lstset{basicstyle=\\ttfamily\\small,breaklines=true,frame=single}']
      : []),
    '\\usepackage[margin=2.5cm]{geometry}',
    '\\usepackage[hidelinks]{hyperref}',
    '',
    `\\title{${escapeLatexText(input.title)}}`,
    '\\date{\\today}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
  ];

  const mainTex = [...preamble, ...body, '\\end{document}', ''].join('\n').replace(/\n{3,}/g, '\n\n');
  return { mainTex, assets };
}
