import markdownit, { type MarkdownIt, type StateBlock, type StateCore, type StateInline } from 'markdown-it';
import DOMPurify from 'dompurify';
import katex from 'katex';
import hljs from 'highlight.js/lib/common';
import 'katex/dist/katex.min.css';
import { calloutPlugin } from './callouts';
import { highlightPlugin } from './inlineSyntax';
import { isImage, isPdf, linkLabel, noteName, parsePdfPageHeading, parseWikilink, resolveRelative } from './links';

/**
 * The reading view. Markdown is parsed with raw HTML turned off (any HTML in a note is shown as
 * text), and the result still goes through DOMPurify before it reaches the page.
 */

export interface RenderContext {
  /** The note being rendered. */
  path: string;
  /** Finds the file a [[link]] points to. */
  resolve: (target: string) => string | null;
  /** All files in the vault, for relative Markdown links and images. */
  files: Set<string>;
  /** The authenticated URL of a vault file. */
  assetUrl: (path: string) => string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderMath(tex: string, display: boolean): string {
  // trust stays off: no \href, \url or HTML commands from a note.
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml', trust: false });
}

// ------------------------------------------------------------ markdown-it rules

function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const embed = state.src.charCodeAt(start) === 0x21; /* ! */
  const open = embed ? start + 1 : start;
  if (!state.src.startsWith('[[', open)) return false;
  const close = state.src.indexOf(']]', open + 2);
  if (close === -1) return false;
  const inner = state.src.slice(open + 2, close);
  if (!inner.trim() || /[[\]\n]/.test(inner)) return false;
  if (!silent) {
    const token = state.push('wikilink', '', 0);
    token.content = inner;
    token.meta = { embed };
  }
  state.pos = close + 2;
  return true;
}

function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false;
  const display = src.charCodeAt(start + 1) === 0x24;
  const open = display ? 2 : 1;
  const first = src.charAt(start + open);
  if (!first || (!display && /\s/.test(first))) return false;
  let end = start + open;
  for (;;) {
    end = src.indexOf(display ? '$$' : '$', end);
    if (end === -1) return false;
    if (src.charCodeAt(end - 1) === 0x5c /* \ */) {
      end++;
      continue;
    }
    break;
  }
  const tex = src.slice(start + open, end);
  // "$5 and $6" is money, not math: inline math may not end on a space or before a digit.
  if (!display && (/\s$/.test(tex) || /\d/.test(src.charAt(end + 1)))) return false;
  if (!tex.trim()) return false;
  if (!silent) {
    const token = state.push('math', '', 0);
    token.content = tex;
    token.meta = { display };
  }
  state.pos = end + open;
  return true;
}

function mathBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const lineText = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const first = lineText(startLine);
  if (!first.startsWith('$$')) return false;
  let body: string;
  let last = startLine;
  const rest = first.slice(2);
  if (rest.trim().endsWith('$$') && rest.trim().length >= 2) {
    body = rest.trim().slice(0, -2);
  } else {
    const lines = [rest];
    let found = false;
    for (let n = startLine + 1; n < endLine; n++) {
      const text = lineText(n);
      if (text.trim().endsWith('$$')) {
        lines.push(text.trim().slice(0, -2));
        last = n;
        found = true;
        break;
      }
      lines.push(text);
    }
    if (!found) return false;
    body = lines.join('\n');
  }
  if (silent) return true;
  const token = state.push('math', '', 0);
  token.block = true;
  token.content = body;
  token.meta = { display: true };
  token.map = [startLine, last + 1];
  state.line = last + 1;
  return true;
}

/** "- [ ] item" and "- [x] item" become checkboxes (read-only in the reading view). */
function taskListRule(state: StateCore) {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i];
    if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const m = /^\[([ xX])\]\s/.exec(inline.content);
    const first = inline.children?.[0];
    if (!m || !first || first.type !== 'text' || !first.content.startsWith(m[0].trimEnd())) continue;
    first.content = first.content.slice(m[0].trimEnd().length).replace(/^\s/, '');
    const box = new state.Token('html_inline', '', 0);
    box.content = `<input type="checkbox" disabled${m[1] === ' ' ? '' : ' checked'}> `;
    inline.children!.unshift(box);
    tokens[i - 2].attrJoin('class', 'task');
  }
}

/**
 * Every block of text says which lines it comes from (data-src="3-4"), so that text selected in the
 * reading view can be found in the note.
 */
function sourceLinesRule(state: StateCore) {
  const { tokens } = state;
  let row: [number, number] | null = null;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'tr_open') row = token.map;
    if (token.type !== 'inline' || !token.children) continue;
    const cell = /^t[hd]_open$/.test(tokens[i - 1].type);
    const map = cell ? row : token.map;
    if (!map) continue;
    const lines = `${map[0] + 1}-${map[1]}`;
    // The paragraph of a tight list item has no tag of its own: the item has it, or else a <span>.
    const holder = tokens[i - 1].hidden ? tokens[i - 2] : tokens[i - 1];
    if (cell || /^(?:paragraph|heading|list_item)_open$/.test(holder?.type ?? '')) holder.attrSet('data-src', lines);
    else if (tokens[i - 1].hidden) {
      const tag = (content: string) => Object.assign(new state.Token('html_inline', '', 0), { content });
      token.children = [tag(`<span data-src="${lines}">`), ...token.children, tag('</span>')];
    }
  }
}

function createParser(ctx: RenderContext): MarkdownIt {
  const md = markdownit({
    html: false,
    linkify: true,
    breaks: true,
    highlight: (code, lang) => {
      const language = lang && hljs.getLanguage(lang) ? lang : null;
      if (!language) return '';
      try {
        return hljs.highlight(code, { language, ignoreIllegals: true }).value;
      } catch {
        return '';
      }
    },
  });
  md.inline.ruler.before('link', 'wikilink', wikilinkRule);
  md.inline.ruler.after('escape', 'math_inline', mathInlineRule);
  md.block.ruler.before('fence', 'math_block', mathBlockRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.core.ruler.after('inline', 'task_list', taskListRule);
  md.core.ruler.after('task_list', 'source_lines', sourceLinesRule);
  md.use(calloutPlugin);
  md.use(highlightPlugin);

  md.renderer.rules.math = (tokens, idx) => {
    const t = tokens[idx];
    const html = renderMath(t.content, !!t.meta?.display);
    return t.block ? `<div class="math-block">${html}</div>\n` : html;
  };

  const defaultFence =
    md.renderer.rules.fence ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const lang = token.info.trim().split(/\s+/)[0]?.toLowerCase();
    if (lang === 'mermaid') {
      const lineAttr = token.map ? ` data-line="${token.map[0] + 1}"` : '';
      return `<div class="mermaid-block"${lineAttr}><pre class="mermaid-source"><code>${escapeHtml(token.content)}</code></pre></div>\n`;
    }
    if (lang === 'tikz') {
      const lineAttr = token.map ? ` data-line="${token.map[0] + 1}"` : '';
      return `<div class="tikz-block"${lineAttr}><pre class="tikz-source"><code>${escapeHtml(token.content)}</code></pre></div>\n`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };

  md.renderer.rules.wikilink = (tokens, idx) => {
    const { content, meta } = tokens[idx];
    const link = parseWikilink(content);
    const target = link.target ? ctx.resolve(link.target) : ctx.path;
    if (meta?.embed && target && isImage(target)) {
      const width = link.alias && /^\d+$/.test(link.alias) ? ` width="${link.alias}"` : '';
      return `<img src="${escapeHtml(ctx.assetUrl(target))}" alt="${escapeHtml(link.target)}"${width}>`;
    }
    if (meta?.embed && target && isPdf(target)) {
      const page = parsePdfPageHeading(link.heading);
      const heading = link.heading ? ` data-heading="${escapeHtml(link.heading)}"` : '';
      return `<a href="#" class="wikilink pdf-embed-card" data-note="${escapeHtml(target)}"${heading}><span class="pdf-embed-badge">PDF</span><span class="pdf-embed-name">${escapeHtml(link.alias ?? noteName(target))}</span>${page ? `<span class="pdf-embed-meta">Page ${page}</span>` : ''}<span class="pdf-embed-action">Open PDF</span></a>`;
    }
    const cls = target ? 'wikilink' : 'wikilink unresolved';
    const data = target ?? link.target;
    const heading = link.heading ? ` data-heading="${escapeHtml(link.heading)}"` : '';
    return `<a href="#" class="${cls}" data-note="${escapeHtml(data)}"${target ? '' : ' data-missing="1"'}${heading}>${escapeHtml(linkLabel(link))}</a>`;
  };

  // Relative images and links point at files in the vault.
  const image = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = String(token.attrGet('src') ?? '');
    const rel = resolveRelative(src, ctx.path);
    if (rel && ctx.files.has(rel)) token.attrSet('src', ctx.assetUrl(rel));
    return image(tokens, idx, options, env, self);
  };
  const linkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    // An address written as it is, not a link with a text of its own.
    if (token.info === 'auto') token.attrSet('data-auto', '');
    const href = String(token.attrGet('href') ?? '');
    const rel = resolveRelative(href, ctx.path);
    if (rel && (ctx.files.has(rel) || ctx.files.has(`${rel}.md`))) {
      token.attrSet('href', '#');
      token.attrSet('class', 'wikilink');
      token.attrSet('data-note', ctx.files.has(rel) ? rel : `${rel}.md`);
    }
    return linkOpen(tokens, idx, options, env, self);
  };
  // Headings carry their source line so the outline can scroll to them.
  md.renderer.rules.heading_open = (tokens, idx, options, _env, self) => {
    const map = tokens[idx].map;
    if (map) tokens[idx].attrSet('data-line', String(map[0] + 1));
    return self.renderToken(tokens, idx, options);
  };
  return md;
}

let hooked = false;
function purifier() {
  if (!hooked) {
    hooked = true;
    // Links to other sites open in a new tab, without access to this page.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && /^(https?:|mailto:)/i.test(node.getAttribute('href') ?? '')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
  return DOMPurify;
}

export function renderNote(source: string, ctx: RenderContext): string {
  const html = createParser(ctx).render(source);
  return purifier().sanitize(html, {
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'video', 'audio'],
  });
}
