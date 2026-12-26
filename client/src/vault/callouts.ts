import type { MarkdownIt, StateCore } from 'markdown-it';

/**
 * Obsidian callouts: a quote whose first line is "[!type] Title". "[!type]-" starts folded and
 * "[!type]+" open; without a title the type is the title. The same types, other names and colours
 * as Obsidian; a type it does not know looks like a note.
 */

/** The icons are Lucide's (ISC licence), the set Obsidian uses. */
const ICONS = {
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  clipboard:
    '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  flame:
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  cross: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  quote:
    '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};

type Look = { color: string; icon: keyof typeof ICONS };

const LOOKS: Record<string, Look> = {};
const look = (names: string, color: string, icon: keyof typeof ICONS) => {
  for (const name of names.split(' ')) LOOKS[name] = { color, icon };
};
look('note', 'blue', 'pencil');
look('abstract summary tldr', 'cyan', 'clipboard');
look('info', 'blue', 'info');
look('todo', 'blue', 'checkCircle');
look('tip hint important', 'cyan', 'flame');
look('success check done', 'green', 'check');
look('question help faq', 'orange', 'help');
look('warning caution attention', 'orange', 'alert');
look('failure fail missing', 'red', 'cross');
look('danger error', 'red', 'zap');
look('bug', 'red', 'bug');
look('example', 'purple', 'list');
look('quote cite', 'gray', 'quote');

export interface CalloutHeader {
  /** As written, in lower case. */
  type: string;
  /** A colour name the styles know (vault.css: .callout[data-color]). */
  color: string;
  icon: string;
  /** "-" starts folded, "+" starts open; null cannot be folded. */
  fold: '+' | '-' | null;
  /** Markdown; the type itself when the note gives no title. */
  title: string;
  /** How much of the line "[!type]" (with its "+" or "-") takes up. */
  tagLength: number;
}

/** Reads the first line of a quote, without its ">" mark; null when it does not start a callout. */
export function parseCallout(line: string): CalloutHeader | null {
  const m = /^\[!([^[\]\n]+)\]([+-]?)(?=\s|$)/.exec(line);
  if (!m) return null;
  // "[!note|wide]": what follows the bar is for Obsidian themes.
  const type = m[1].split('|')[0].trim().toLowerCase();
  if (!type) return null;
  const { color, icon } = Object.hasOwn(LOOKS, type) ? LOOKS[type] : LOOKS.note;
  const words = type.replace(/[-_]+/g, ' ');
  return {
    type,
    color,
    icon: ICONS[icon],
    fold: (m[2] || null) as CalloutHeader['fold'],
    title: line.slice(m[0].length).trim() || words.charAt(0).toUpperCase() + words.slice(1),
    tagLength: m[0].length,
  };
}

const svg = (paths: string, cls: string) =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

/** Turns quotes that start with "[!type]" into callouts. Runs before inline parsing, so titles are Markdown too. */
function calloutRule(state: StateCore) {
  const out: typeof state.tokens = [];
  /** For each quote that is open: the tag that closes it, or null for an ordinary quote. */
  const open: (string | null)[] = [];
  const html = (content: string) => {
    const t = new state.Token('html_block', '', 0);
    t.content = content;
    return t;
  };
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'blockquote_close') {
      const closing = open.pop();
      out.push(closing ? html(closing) : token);
      continue;
    }
    if (token.type !== 'blockquote_open') {
      out.push(token);
      continue;
    }
    const inline = tokens[i + 1]?.type === 'paragraph_open' ? tokens[i + 2] : undefined;
    const [first, ...rest] = (inline?.content ?? '').split('\n');
    const callout = inline ? parseCallout(first) : null;
    if (!inline || !callout) {
      open.push(null);
      out.push(token);
      continue;
    }
    const title = new state.Token('inline', '', 0);
    title.content = callout.title;
    title.map = inline.map;
    title.children = [];
    const [box, head] = callout.fold ? ['details', 'summary'] : ['div', 'div'];
    out.push(
      html(
        `<${box} class="callout" data-color="${callout.color}"${callout.fold === '+' ? ' open' : ''}>` +
          `<${head} class="callout-title">${svg(callout.icon, 'callout-icon')}<span class="callout-name"${inline.map ? ` data-src="${inline.map[0] + 1}-${inline.map[0] + 1}"` : ''}>`,
      ),
      title,
      html(`</span>${callout.fold ? svg(ICONS.chevron, 'callout-fold') : ''}</${head}>`),
    );
    const body = rest.join('\n');
    // Without anything under the title there is no body, so no empty space either.
    const empty = !body.trim() && tokens[i + 4]?.type === 'blockquote_close';
    if (!empty) out.push(html('<div class="callout-body">\n'));
    if (body.trim()) {
      inline.content = body;
      if (inline.map) inline.map = tokens[i + 1].map = [inline.map[0] + 1, inline.map[1]];
      out.push(tokens[i + 1], inline, tokens[i + 3]);
    }
    open.push(`${empty ? '' : '</div>'}</${box}>\n`);
    i += 3;
  }
  state.tokens = out;
}

/** Adds callouts to a Markdown parser. */
export function calloutPlugin(md: MarkdownIt) {
  md.core.ruler.before('inline', 'callout', calloutRule);
}
