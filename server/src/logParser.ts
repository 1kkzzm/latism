/**
 * Turns a TeX .log file into a list of errors / warnings / bad boxes.
 * Expects the log to be produced with -file-line-error and a large max_print_line.
 */

export type LogLevel = 'error' | 'warning' | 'typesetting';

export interface LogEntry {
  level: LogLevel;
  message: string;
  /** Raw path as written in the log (e.g. "./chapters/intro.tex"). */
  file: string | null;
  line: number | null;
  /** A few lines of log context following the message. */
  content: string;
}

const FILE_LINE_ERROR = /^(.*\.(?:tex|sty|cls|bbl|aux|def|cfg|clo|ltx|toc|lof|lot|ind|tikz|bib)):(\d+): (.*)$/i;
const LATEX_WARNING = /^((?:La|Pdf|Xe|Lua)?TeX(?: Font)? Warning|Package (\S+) Warning|Class (\S+) Warning): (.*)$/;
const BADBOX = /^(Over|Under)full \\[hv]box /;
const BADBOX_LINE = /at lines? (\d+)/;
const INPUT_LINE = /on input line (\d+)/;

/**
 * Tracks which file TeX is reading by following "(file" and ")" in the log.
 * Every "(" is pushed, file or not, so a parenthesised remark such as "(size option)" closes
 * itself instead of popping the file that is really open.
 */
class FileStack {
  private stack: string[] = [];
  feed(line: string) {
    const re = /\(([^()\s]*)|\)/g;
    for (const m of line.matchAll(re)) {
      if (m[0] === ')') this.stack.pop();
      else this.stack.push(m[1]);
    }
  }
  /** The innermost open file when it is a document source; null while inside a package or class. */
  current(): string | null {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const entry = this.stack[i];
      if (!/\.\w+$/.test(entry)) continue; // a parenthesised remark, not a file
      return /\.(tex|ltx|bbl)$/i.test(entry) ? entry : null;
    }
    return null;
  }
}

export function parseLog(log: string): LogEntry[] {
  const lines = log.split(/\r?\n/);
  const entries: LogEntry[] = [];
  const files = new FileStack();
  const seen = new Set<string>();

  const push = (e: LogEntry) => {
    const key = `${e.level}|${e.file}|${e.line}|${e.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(e);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    let m = line.match(FILE_LINE_ERROR);
    if (m) {
      // Context lines: up to the "l.<n>" line that shows the offending source.
      const ctx: string[] = [];
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        ctx.push(lines[j]);
        if (/^l\.\d+/.test(lines[j])) {
          if (lines[j + 1]?.trim()) ctx.push(lines[j + 1]);
          break;
        }
      }
      push({ level: 'error', message: m[3].replace(/^LaTeX Error: /, ''), file: m[1], line: Number(m[2]), content: ctx.join('\n') });
      continue;
    }

    if (line.startsWith('! ')) {
      const ctx: string[] = [];
      let srcLine: number | null = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        ctx.push(lines[j]);
        const l = lines[j].match(/^l\.(\d+)/);
        if (l) {
          srcLine = Number(l[1]);
          break;
        }
      }
      const message = line.slice(2).replace(/^LaTeX Error: /, '');
      // "! Emergency stop." just repeats an earlier error.
      const isFollowUp = /^(Emergency stop|==> Fatal error occurred)/.test(message);
      if (!isFollowUp || !entries.some((e) => e.level === 'error')) {
        push({ level: 'error', message, file: files.current(), line: srcLine, content: ctx.join('\n') });
      }
      continue;
    }

    m = line.match(LATEX_WARNING);
    if (m) {
      const pkg = m[2] ?? m[3];
      let message = m[4];
      // Package warnings continue on lines prefixed with "(pkgname)".
      let j = i + 1;
      while (j < lines.length && pkg && lines[j].startsWith(`(${pkg})`)) {
        message += ' ' + lines[j].slice(pkg.length + 2).trim();
        j++;
      }
      i = j - 1;
      if (/Font Warning/.test(m[1]) && !/not available|undefined/.test(message)) continue;
      const ln = message.match(INPUT_LINE);
      push({
        level: 'warning',
        message: pkg ? `${pkg}: ${message}` : message,
        file: files.current(),
        line: ln ? Number(ln[1]) : null,
        content: '',
      });
      continue;
    }

    m = line.match(BADBOX);
    if (m) {
      const ln = line.match(BADBOX_LINE);
      push({
        level: 'typesetting',
        message: line.trim(),
        file: files.current(),
        line: ln ? Number(ln[1]) : null,
        content: lines[i + 1] ?? '',
      });
      continue;
    }

    files.feed(line);
  }
  return entries;
}
