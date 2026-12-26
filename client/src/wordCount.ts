import { stripHighlights } from './vault/links';

/** Lightweight Unicode-aware word counters for LaTeX documents and Markdown notes. */

const WORD_RE = /\p{L}[\p{L}\p{M}\p{N}'’-]*|\p{N}+(?:[.,]\p{N}+)*/gu;

function countUnicodeWords(plain: string): number {
  const matches = plain.match(WORD_RE);
  return matches ? matches.length : 0;
}

export function countLatexWords(source: string): { words: number; chars: number } {
  if (!source) return { words: 0, chars: 0 };
  let text = source;
  const docStart = text.indexOf('\\begin{document}');
  if (docStart !== -1) text = text.slice(docStart + '\\begin{document}'.length);
  const docEnd = text.indexOf('\\end{document}');
  if (docEnd !== -1) text = text.slice(0, docEnd);

  // Strip unescaped % comments line-by-line
  text = text.replace(/(^|[^\\])%.*$/gm, '$1');
  // Strip non-prose blocks (diagrams, code, bibliography keys)
  text = text.replace(/\\begin\{(tikzpicture|lstlisting|verbatim|thebibliography)\}[\s\S]*?\\end\{\1\}/g, ' ');
  // Strip non-prose argument commands (\label, \ref, \cite, \includegraphics, \usepackage, \input, \bibliography...)
  text = text.replace(
    /\\(?:label|ref|eqref|autoref|cref|Cref|pageref|nameref|cite|citep|citet|parencite|textcite|autocite|nocite|includegraphics|input|include|usepackage|documentclass|bibliography|bibliographystyle|addbibresource|graphicspath|url)\*?(?:\[[^\]]*\])*\{[^}]*\}/g,
    ' ',
  );
  // Count display/inline math spans briefly as placeholder tokens rather than individual LaTeX operators
  text = text
    .replace(/\$\$[\s\S]*?\$\$/g, ' math ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' math ')
    .replace(/\\\([\s\S]*?\\\)/g, ' math ')
    .replace(/(?<!\\)\$[^$\n]+\$/g, ' math ');
  // Strip remaining control sequences (`\textbf`, `\\`, `\&`, ...) and braces
  text = text.replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, ' ').replace(/\\[^a-zA-Z\s]/g, ' ').replace(/[{}[\]]/g, ' ');

  const words = countUnicodeWords(text);
  const chars = text.replace(/\s+/g, ' ').trim().length;
  return { words, chars };
}

export function countMarkdownWords(source: string): { words: number; chars: number; minutes: number } {
  if (!source) return { words: 0, chars: 0, minutes: 0 };
  let text = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  text = text
    .replace(/(^|\n)(?:```|~~~)[\s\S]*?\n(?:```|~~~)[^\n]*/g, '\n')
    .replace(/\$\$[\s\S]*?\$\$/g, ' math ')
    .replace(/(?<!\\)\$[^$\n]+\$/g, ' math ')
    .replace(/!\[\[[^\]]+\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias || target)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[#>*_~|-]+/g, ' ');
  text = stripHighlights(text);

  const words = countUnicodeWords(text);
  const chars = text.replace(/\s+/g, ' ').trim().length;
  return { words, chars, minutes: words > 0 ? Math.max(1, Math.ceil(words / 200)) : 0 };
}
