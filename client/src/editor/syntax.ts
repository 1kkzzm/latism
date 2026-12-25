/**
 * Context-aware syntax highlighting for LaTeX (.tex/.sty/.cls), BibTeX (.bib), and Markdown (.md):
 * separates commands from arguments (\text{...}, \section{...}, \begin{...}, \ref{...}),
 * distinguishes math commands/variables/numbers/operators, and provides Prism/Overleaf-grade
 * token coloring for both Light and Dark themes.
 */
import {
  HighlightStyle,
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
  StringStream,
  syntaxTree,
  type StreamParser,
} from '@codemirror/language';
import { StateField, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { Tag, tags } from '@lezer/highlight';

export const texTags = {
  command: Tag.define('texCommand', tags.tagName),
  keyword: Tag.define('texKeyword', tags.keyword),
  envName: Tag.define('texEnvName', tags.typeName),
  sectionText: Tag.define('texSectionText', tags.heading),
  refArg: Tag.define('texRefArg', tags.labelName),
  optionKey: Tag.define('texOptionKey', tags.attributeName),
  textArg: Tag.define('texTextArg', tags.string),
  boldText: Tag.define('texBoldText', tags.strong),
  italicText: Tag.define('texItalicText', tags.emphasis),
  mathDelim: Tag.define('texMathDelim', tags.keyword),
  mathCmd: Tag.define('texMathCmd', tags.macroName),
  mathVar: Tag.define('texMathVar', tags.variableName),
  number: Tag.define('texNumber', tags.number),
  operator: Tag.define('texOperator', tags.operator),
  paren: Tag.define('texParen', tags.bracket),
  square: Tag.define('texSquare', tags.bracket),
  curly: Tag.define('texCurly', tags.bracket),
  curly2: Tag.define('texCurly2', tags.bracket),
  curly3: Tag.define('texCurly3', tags.bracket),
  bracket: Tag.define('texBracket', tags.bracket),
  comment: Tag.define('texComment', tags.comment),
  verbatim: Tag.define('texVerbatim', tags.monospace),
  invalid: Tag.define('texInvalid', tags.invalid),
} as const;

const TEX_TOKEN_TABLE = {
  texCommand: texTags.command,
  texKeyword: texTags.keyword,
  texEnvName: texTags.envName,
  texSectionText: texTags.sectionText,
  texRefArg: texTags.refArg,
  texOptionKey: texTags.optionKey,
  texTextArg: texTags.textArg,
  texBoldText: texTags.boldText,
  texItalicText: texTags.italicText,
  texMathDelim: texTags.mathDelim,
  texMathCmd: texTags.mathCmd,
  texMathVar: texTags.mathVar,
  texNumber: texTags.number,
  texOperator: texTags.operator,
  texParen: texTags.paren,
  texSquare: texTags.square,
  texCurly: texTags.curly,
  texCurly2: texTags.curly2,
  texCurly3: texTags.curly3,
  texBracket: texTags.bracket,
  texComment: texTags.comment,
  texVerbatim: texTags.verbatim,
  texInvalid: texTags.invalid,
};

type ArgKind =
  | 'env-begin'
  | 'env-end'
  | 'env'
  | 'section'
  | 'ref'
  | 'text'
  | 'bold'
  | 'italic'
  | 'command'
  | 'opt'
  | 'normal';

type MathContext =
  | { kind: 'delim'; end: '$' | '$$' | '\\]' | '\\)' }
  | { kind: 'env'; name: string };

interface PendingCmd {
  name: string;
  argSpec: ArgKind[];
  braceIndex: number;
}

interface BraceFrame {
  open: '{' | '[';
  kind: ArgKind;
  savedMath?: MathContext | null;
  savedPending?: PendingCmd | null;
}

export interface LatexState {
  math: MathContext | null;
  verbatimEnv: string | null;
  pendingCmd: PendingCmd | null;
  envBuf: string;
  stack: BraceFrame[];
}

const KEYWORD_CMDS = new Set([
  'begin', 'end', 'documentclass', 'usepackage', 'RequirePackage', 'ProvidesPackage', 'ProvidesClass',
  'LoadClass', 'newcommand', 'renewcommand', 'providecommand', 'DeclareMathOperator', 'newenvironment',
  'renewenvironment', 'newtheorem', 'def', 'edef', 'gdef', 'xdef', 'let', 'input', 'include',
  'includeonly', 'subfile', 'bibliography', 'bibliographystyle', 'addbibresource', 'printbibliography',
  'makeatletter', 'makeatother', 'pagestyle', 'thispagestyle', 'geometry', 'hypersetup', 'lstset',
  'graphicspath', 'part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph',
  'subparagraph', 'title', 'subtitle', 'author', 'date', 'frametitle', 'framesubtitle',
  'maketitle', 'tableofcontents', 'appendix',
]);

const ARG_SPECS: Record<string, ArgKind[]> = {
  begin: ['env-begin'],
  end: ['env-end'],
  documentclass: ['env'],
  usepackage: ['env'],
  RequirePackage: ['env'],
  LoadClass: ['env'],
  ProvidesPackage: ['env'],
  ProvidesClass: ['env'],
  bibliographystyle: ['env'],
  pagestyle: ['env'],
  thispagestyle: ['env'],
  mathbb: ['env'],
  mathcal: ['env'],
  mathfrak: ['env'],
  mathscr: ['env'],
  mathsf: ['env'],
  color: ['env', 'text'],
  textcolor: ['env', 'text'],
  definecolor: ['env', 'env', 'normal'],
  part: ['section'],
  chapter: ['section'],
  section: ['section'],
  subsection: ['section'],
  subsubsection: ['section'],
  paragraph: ['section'],
  subparagraph: ['section'],
  title: ['section'],
  subtitle: ['section'],
  frametitle: ['section'],
  framesubtitle: ['section'],
  label: ['ref'],
  ref: ['ref'],
  eqref: ['ref'],
  autoref: ['ref'],
  cref: ['ref'],
  Cref: ['ref'],
  pageref: ['ref'],
  nameref: ['ref'],
  vref: ['ref'],
  cite: ['ref'],
  citep: ['ref'],
  citet: ['ref'],
  parencite: ['ref'],
  textcite: ['ref'],
  autocite: ['ref'],
  nocite: ['ref'],
  footcite: ['ref'],
  fullcite: ['ref'],
  includegraphics: ['ref'],
  input: ['ref'],
  include: ['ref'],
  subfile: ['ref'],
  bibliography: ['ref'],
  addbibresource: ['ref'],
  url: ['ref'],
  graphicspath: ['ref'],
  bibitem: ['ref'],
  href: ['ref', 'text'],
  text: ['text'],
  textrm: ['text'],
  textsf: ['text'],
  texttt: ['text'],
  textup: ['text'],
  textsc: ['text'],
  textnormal: ['text'],
  mathrm: ['text'],
  mathtt: ['text'],
  mbox: ['text'],
  hbox: ['text'],
  operatorname: ['text'],
  intertext: ['text'],
  shortintertext: ['text'],
  textbf: ['bold'],
  mathbf: ['bold'],
  boldsymbol: ['bold'],
  bm: ['bold'],
  textit: ['italic'],
  mathit: ['italic'],
  emph: ['italic'],
  textsl: ['italic'],
  caption: ['text'],
  footnote: ['text'],
  underline: ['text'],
  author: ['text'],
  date: ['text'],
  sqrt: ['normal'],
  newcommand: ['command', 'normal'],
  renewcommand: ['command', 'normal'],
  providecommand: ['command', 'normal'],
  DeclareMathOperator: ['command', 'normal'],
};

const MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*',
  'flalign', 'flalign*', 'alignat', 'alignat*', 'eqnarray', 'eqnarray*', 'math', 'displaymath',
]);

const VERBATIM_ENVS = new Set([
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*',
  'luacode', 'luacode*', 'pycode',
]);

const TEXT_IN_MATH_CMDS = new Set([
  'text', 'textrm', 'textsf', 'texttt', 'textup', 'textsc', 'textnormal',
  'textbf', 'textit', 'emph', 'mbox', 'hbox', 'operatorname', 'intertext', 'shortintertext',
]);

const INHERITABLE_KINDS = new Set<ArgKind>(['text', 'section', 'bold', 'italic', 'normal']);

function createLatexState(math: MathContext | null = null): LatexState {
  return { math, verbatimEnv: null, pendingCmd: null, envBuf: '', stack: [] };
}

function copyLatexState(s: LatexState): LatexState {
  return {
    math: s.math ? { ...s.math } : null,
    verbatimEnv: s.verbatimEnv,
    pendingCmd: s.pendingCmd ? { ...s.pendingCmd } : null,
    envBuf: s.envBuf,
    stack: s.stack.map((f) => ({
      ...f,
      savedMath: f.savedMath ? { ...f.savedMath } : f.savedMath,
      savedPending: f.savedPending ? { ...f.savedPending } : f.savedPending,
    })),
  };
}

function topFrame(state: LatexState): BraceFrame | undefined {
  return state.stack[state.stack.length - 1];
}

function curlyToken(stack: BraceFrame[]): string {
  let depth = 0;
  for (const f of stack) if (f.open === '{') depth++;
  const m = depth % 3;
  return m === 0 ? 'texCurly' : m === 1 ? 'texCurly2' : 'texCurly3';
}

function latexToken(stream: StringStream, state: LatexState): string | null {
  if (state.verbatimEnv !== null) {
    const endMarker = `\\end{${state.verbatimEnv}}`;
    if (stream.match(endMarker, false)) {
      state.verbatimEnv = null;
    } else {
      const rest = stream.string.slice(stream.pos);
      const idx = rest.indexOf(endMarker);
      if (idx > 0) {
        stream.pos += idx;
      } else {
        stream.skipToEnd();
      }
      return 'texVerbatim';
    }
  }

  if (stream.eatSpace()) return null;

  const ch = stream.peek();
  if (ch === '%') {
    state.pendingCmd = null;
    stream.skipToEnd();
    return 'texComment';
  }

  // Inline \verb|...| / \verb*|...|
  const verbMatch = stream.match(/^\\verb\*?(.)/);
  if (verbMatch && Array.isArray(verbMatch)) {
    state.pendingCmd = null;
    const delim = verbMatch[1];
    while (!stream.eol()) {
      if (stream.next() === delim) break;
    }
    return 'texVerbatim';
  }

  // Explicit line break `\\` before `\[` / `\]` / escaped chars so `\\[6pt]` stays `\\` + `[6pt]`
  if (stream.match('\\\\')) {
    state.pendingCmd = null;
    return 'texOperator';
  }

  // Escaped curly braces `\{` and `\}` get curly-brace highlighting
  if (stream.match(/^\\[{}]/)) {
    state.pendingCmd = null;
    return 'texCurly';
  }

  // Escaped punctuation and spacing commands
  if (stream.match(/^\\[$&%#_,;!: ]/)) {
    state.pendingCmd = null;
    return 'texCommand';
  }

  // Math delimiters: closing an active delimiter comes first
  if (state.math?.kind === 'delim') {
    if (stream.match(state.math.end)) {
      state.math = null;
      state.pendingCmd = null;
      return 'texMathDelim';
    }
  }

  if (stream.match('\\[') || stream.match('\\(')) {
    const open = stream.current();
    state.pendingCmd = null;
    if (!state.math) {
      state.math = { kind: 'delim', end: open === '\\[' ? '\\]' : '\\)' };
    }
    return 'texMathDelim';
  }

  if (stream.match('$$')) {
    state.pendingCmd = null;
    if (!state.math) {
      state.math = { kind: 'delim', end: '$$' };
    }
    return 'texMathDelim';
  }

  if (stream.match('$')) {
    state.pendingCmd = null;
    if (!state.math) {
      state.math = { kind: 'delim', end: '$' };
    }
    return 'texMathDelim';
  }

  // Closing delimiter `\]` / `\)` even if outer math had unbalanced state
  if (stream.match('\\]') || stream.match('\\)')) {
    state.pendingCmd = null;
    if (state.math?.kind === 'delim' && (state.math.end === '\\]' || state.math.end === '\\)')) {
      state.math = null;
    }
    return 'texMathDelim';
  }

  // Commands `\name` or `\name*`
  if (stream.match(/^\\[a-zA-Z@]+\*?/)) {
    const raw = stream.current().slice(1);
    const base = raw.endsWith('*') ? raw.slice(0, -1) : raw;
    const spec = ARG_SPECS[base];
    state.pendingCmd = spec ? { name: base, argSpec: spec, braceIndex: 0 } : null;

    if (KEYWORD_CMDS.has(base)) return 'texKeyword';
    if (state.math && !TEXT_IN_MATH_CMDS.has(base)) return 'texMathCmd';
    return 'texCommand';
  }

  // Single-character backslash fallback
  if (ch === '\\') {
    stream.next();
    state.pendingCmd = null;
    return 'texCommand';
  }

  // Opening brace `{`
  if (ch === '{') {
    stream.next();
    const tok = curlyToken(state.stack);
    let kind: ArgKind = 'normal';
    let savedPending: PendingCmd | null | undefined;
    if (state.pendingCmd && state.pendingCmd.braceIndex < state.pendingCmd.argSpec.length) {
      kind = state.pendingCmd.argSpec[state.pendingCmd.braceIndex++];
      if (state.pendingCmd.braceIndex < state.pendingCmd.argSpec.length) {
        savedPending = { ...state.pendingCmd };
      }
      state.pendingCmd = null;
    } else {
      state.pendingCmd = null;
      const curTop = topFrame(state);
      if (curTop && INHERITABLE_KINDS.has(curTop.kind)) {
        kind = curTop.kind;
      }
    }

    let savedMath: MathContext | null | undefined;
    if (state.math && (kind === 'text' || kind === 'bold' || kind === 'italic' || kind === 'ref' || kind === 'section')) {
      savedMath = state.math;
      state.math = null;
    }
    if (kind === 'env-begin' || kind === 'env-end') {
      state.envBuf = '';
    }
    state.stack.push({ open: '{', kind, savedMath, savedPending });
    return tok;
  }

  // Opening bracket `[` (preserves outer pendingCmd across optional arguments; stays math inside bare `$[0,1]$`)
  if (ch === '[') {
    stream.next();
    const curTop = topFrame(state);
    if (!state.math || state.pendingCmd !== null) {
      const savedPending = state.pendingCmd ? { ...state.pendingCmd } : null;
      state.pendingCmd = null;
      const inherited =
        curTop && INHERITABLE_KINDS.has(curTop.kind) && curTop.kind !== 'normal' && savedPending === null
          ? curTop.kind
          : 'opt';
      state.stack.push({ open: '[', kind: inherited, savedPending });
    } else {
      state.stack.push({ open: '[', kind: 'normal' });
    }
    return 'texSquare';
  }

  // Closing `}` or `]`
  if (ch === '}' || ch === ']') {
    stream.next();
    state.pendingCmd = null;
    const expectedOpen = ch === '}' ? '{' : '[';
    let frame: BraceFrame | undefined;
    while (state.stack.length > 0) {
      const popped = state.stack.pop()!;
      if (popped.open === expectedOpen) {
        frame = popped;
        break;
      }
      if (popped.savedMath !== undefined) state.math = popped.savedMath;
    }
    if (!frame) return 'texInvalid';

    if (frame.kind === 'env-begin') {
      const envName = state.envBuf.trim();
      state.envBuf = '';
      if (MATH_ENVS.has(envName) && !state.math) {
        state.math = { kind: 'env', name: envName };
      } else if (VERBATIM_ENVS.has(envName)) {
        state.verbatimEnv = envName;
      }
    } else if (frame.kind === 'env-end') {
      const envName = state.envBuf.trim();
      state.envBuf = '';
      if (state.math?.kind === 'env' && (state.math.name === envName || MATH_ENVS.has(envName))) {
        state.math = null;
      }
    }
    if (frame.savedMath !== undefined) state.math = frame.savedMath;
    if (frame.savedPending !== undefined) {
      state.pendingCmd = frame.savedPending ? { ...frame.savedPending } : null;
    }
    return ch === '}' ? curlyToken(state.stack) : 'texSquare';
  }

  state.pendingCmd = null;

  const frame = topFrame(state);

  // Specialized argument bodies must be parsed BEFORE math mode so `\end{equation}`, `\mathbb{R}`,
  // `\label{eq:1}`, `\newcommand{\foo}` work inside math environments without leaking state.
  if (frame?.kind === 'env-begin' || frame?.kind === 'env-end') {
    if (stream.match(/^[a-zA-Z0-9*._-]+/)) {
      state.envBuf += stream.current();
      return 'texEnvName';
    }
    stream.next();
    return 'texEnvName';
  }

  if (frame?.kind === 'env') {
    if (stream.match(/^[^%{}\[\]\\,\s]+/)) return 'texEnvName';
    if (ch === ',') {
      stream.next();
      return 'texBracket';
    }
    stream.next();
    return null;
  }

  if (frame?.kind === 'ref') {
    if (stream.match(/^[^%{}\[\]\\,\s]+/)) return 'texRefArg';
    if (ch === ',') {
      stream.next();
      return 'texBracket';
    }
    stream.next();
    return null;
  }

  if (frame?.kind === 'command') {
    if (stream.match(/^[^\\{}\[\]$%\s]+/)) return 'texCommand';
  }

  // Math mode tokens
  if (state.math) {
    if (stream.match(/^(?:\d+(?:\.\d+)?|\.\d+)/)) return 'texNumber';
    if (stream.match(/^[\^_&+\-=<>|!~*/,.;:'"`?]/)) return 'texOperator';
    if (ch === '(' || ch === ')') {
      stream.next();
      return 'texParen';
    }
    if (stream.match(/^[a-zA-Z]+/)) return 'texMathVar';
    stream.next();
    return null;
  }

  // Optional [...] argument tokens (key=value options, units, numbers)
  if (frame?.kind === 'opt') {
    if (stream.match(/^[a-zA-Z0-9_.-]+(?=[ \t]*=)/)) return 'texOptionKey';
    if (ch === '=') {
      stream.next();
      return 'texOperator';
    }
    if (ch === ',') {
      stream.next();
      return 'texBracket';
    }
    if (stream.match(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|em|ex|cm|mm|in|bp|pc|dd|cc|sp|px|%)?/)) {
      return 'texNumber';
    }
    if (stream.match(/^[a-zA-Z0-9_.-]+/)) return 'texOptionKey';
    stream.next();
    return null;
  }

  if (frame?.kind === 'section') {
    if (stream.match(/^[^\\{}\[\]$%]+/)) return 'texSectionText';
  }
  if (frame?.kind === 'text') {
    if (stream.match(/^[^\\{}\[\]$%]+/)) return 'texTextArg';
  }
  if (frame?.kind === 'bold') {
    if (stream.match(/^[^\\{}\[\]$%]+/)) return 'texBoldText';
  }
  if (frame?.kind === 'italic') {
    if (stream.match(/^[^\\{}\[\]$%]+/)) return 'texItalicText';
  }

  // Normal prose mode
  if (ch === '&' || ch === '~') {
    stream.next();
    return 'texOperator';
  }
  if (stream.match(/^\d+(?:\.\d+)?(?:pt|em|ex|cm|mm|in|bp|pc|dd|cc|sp|px|%)/)) {
    return 'texNumber';
  }
  if (stream.match(/^[^\\{}\[\]$%&~\s0-9]+/) || stream.match(/^\d+(?:\.\d+)?/)) {
    return null;
  }
  stream.next();
  return null;
}

const latexParser: StreamParser<LatexState> = {
  name: 'latex',
  tokenTable: TEX_TOKEN_TABLE,
  startState: () => createLatexState(null),
  copyState: copyLatexState,
  token: latexToken,
  blankLine(state) {
    state.pendingCmd = null;
    if (state.math?.kind === 'delim' && state.math.end === '$') {
      state.math = null;
    }
  },
  languageData: {
    commentTokens: { line: '%' },
  },
};

export const latexLanguage = StreamLanguage.define(latexParser);

// ------------------------------------------------------------------ BibTeX parser

interface BibState {
  phase: 'top' | 'after-type' | 'key' | 'fields' | 'value';
  depth: number;
  inQuote: boolean;
}

const bibParser: StreamParser<BibState> = {
  name: 'bibtex',
  tokenTable: TEX_TOKEN_TABLE,
  startState: (): BibState => ({ phase: 'top', depth: 0, inQuote: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.eatSpace()) return null;
    const ch = stream.peek();

    if (ch === '%' && !state.inQuote) {
      stream.skipToEnd();
      return 'texComment';
    }

    if (state.phase === 'top') {
      if (stream.match(/^@[a-zA-Z]+/)) {
        const entry = stream.current().slice(1).toLowerCase();
        state.phase = entry === 'comment' || entry === 'preamble' || entry === 'string' ? 'fields' : 'after-type';
        return 'texKeyword';
      }
      stream.next();
      return null;
    }

    if (state.phase === 'after-type') {
      if (ch === '{' || ch === '(') {
        stream.next();
        state.depth = 1;
        state.phase = 'key';
        return 'texBracket';
      }
      stream.next();
      return null;
    }

    if (state.phase === 'key') {
      if (ch === ',') {
        stream.next();
        state.phase = 'fields';
        return 'texBracket';
      }
      if (ch === '}' || ch === ')') {
        stream.next();
        state.depth = 0;
        state.phase = 'top';
        return 'texBracket';
      }
      if (stream.match(/^[^,})\s]+/)) return 'texRefArg';
      stream.next();
      return null;
    }

    if (state.phase === 'fields') {
      if (ch === '{' || ch === '(') {
        stream.next();
        state.depth++;
        return 'texBracket';
      }
      if (ch === '}' || ch === ')') {
        stream.next();
        state.depth = Math.max(0, state.depth - 1);
        if (state.depth <= 0) state.phase = 'top';
        return 'texBracket';
      }
      if (ch === '=') {
        stream.next();
        state.phase = 'value';
        return 'texOperator';
      }
      if (ch === ',') {
        stream.next();
        return 'texBracket';
      }
      if (stream.match(/^[a-zA-Z_][a-zA-Z0-9_-]*(?=[ \t]*=)/)) return 'texOptionKey';
      if (stream.match(/^[a-zA-Z_][a-zA-Z0-9_-]*/)) return 'texOptionKey';
      stream.next();
      return null;
    }

    // Field value phase
    if (state.inQuote) {
      if (stream.match(/^\\["a-zA-Z@]+/)) return 'texCommand';
      if (ch === '"') {
        stream.next();
        state.inQuote = false;
        if (state.depth <= 1) state.phase = 'fields';
        return 'texBracket';
      }
      if (stream.match(/^[^"\\]+/)) return 'texTextArg';
      stream.next();
      return 'texTextArg';
    }

    if (ch === '"') {
      stream.next();
      state.inQuote = true;
      return 'texBracket';
    }
    if (ch === '{') {
      stream.next();
      state.depth++;
      return 'texBracket';
    }
    if (ch === '}') {
      stream.next();
      state.depth = Math.max(0, state.depth - 1);
      if (state.depth <= 1) state.phase = state.depth === 0 ? 'top' : 'fields';
      return 'texBracket';
    }
    if (ch === ',' && state.depth <= 1) {
      stream.next();
      state.phase = 'fields';
      return 'texBracket';
    }
    if (ch === '#' && state.depth <= 1) {
      stream.next();
      return 'texOperator';
    }
    if (stream.match(/^\\[a-zA-Z@]+/)) return 'texCommand';
    if (state.depth <= 1 && stream.match(/^\d+(?=[ \t]*(?:[,}\n#]|$))/)) return 'texNumber';
    if (stream.match(/^[^\\{}"#,}\n]+/)) {
      return state.depth > 1 ? 'texTextArg' : 'texEnvName';
    }
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '%' },
  },
};

export const bibLanguage = StreamLanguage.define(bibParser);

// ------------------------------------------------------------------ HighlightStyles

const TEX_HIGHLIGHT_SPECS = [
  { tag: texTags.command, color: 'var(--syn-command)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: texTags.keyword, color: 'var(--syn-keyword)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: texTags.envName, color: 'var(--syn-env)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: texTags.sectionText, color: 'var(--syn-heading)', fontWeight: '700' },
  { tag: texTags.refArg, color: 'var(--syn-ref)', fontWeight: '400' },
  { tag: texTags.optionKey, color: 'var(--syn-arg)' },
  { tag: texTags.textArg, color: 'var(--syn-string)', backgroundColor: 'var(--syn-text-arg-bg)', borderRadius: '2px' },
  { tag: texTags.boldText, color: 'var(--syn-bold)', fontWeight: '700' },
  { tag: texTags.italicText, color: 'var(--syn-italic)', fontStyle: 'italic' },
  { tag: texTags.mathDelim, color: 'var(--syn-math-delim)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.mathCmd, color: 'var(--syn-math-cmd)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: texTags.mathVar, color: 'var(--syn-math)', fontWeight: '400' },
  { tag: texTags.number, color: 'var(--syn-number)', fontWeight: '400' },
  { tag: texTags.operator, color: 'var(--syn-operator)', fontWeight: '400' },
  { tag: texTags.paren, color: 'var(--syn-paren)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.square, color: 'var(--syn-square)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.curly, color: 'var(--syn-curly)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.curly2, color: 'var(--syn-curly-2)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.curly3, color: 'var(--syn-curly-3)', fontWeight: 'var(--syn-brace-weight, 600)' },
  { tag: texTags.bracket, color: 'var(--syn-bracket)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: texTags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: texTags.verbatim, color: 'var(--syn-string)', backgroundColor: 'var(--syn-code-bg)', borderRadius: '2px' },
  { tag: texTags.invalid, color: 'var(--danger)', fontWeight: '600' },
];

export const latexHighlight = HighlightStyle.define([
  ...TEX_HIGHLIGHT_SPECS,
  { tag: tags.tagName, color: 'var(--syn-command)' },
  { tag: tags.keyword, color: 'var(--syn-keyword)' },
  { tag: tags.atom, color: 'var(--syn-env)' },
  { tag: [tags.special(tags.variableName), tags.variableName], color: 'var(--syn-arg)' },
  { tag: [tags.number, tags.string], color: 'var(--syn-math)' },
  { tag: tags.bracket, color: 'var(--syn-bracket)' },
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--danger)' },
]);

export const noteHighlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--syn-heading)', fontWeight: '700' },
  { tag: tags.strong, color: 'var(--syn-bold)', fontWeight: '700' },
  { tag: tags.emphasis, color: 'var(--syn-italic)', fontStyle: 'italic' },
  { tag: tags.strikethrough, color: 'var(--text-2)', textDecoration: 'line-through' },
  { tag: tags.quote, color: 'var(--text-2)', fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--syn-command)' },
  { tag: tags.url, color: 'var(--syn-arg)', textDecoration: 'none' },
  { tag: tags.monospace, color: 'var(--syn-string)' },
  {
    tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword, tags.operatorKeyword],
    color: 'var(--syn-keyword)',
    fontWeight: 'var(--syn-weight, 500)',
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)],
    color: 'var(--syn-command)',
    fontWeight: 'var(--syn-weight, 500)',
  },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: 'var(--syn-env)', fontWeight: 'var(--syn-weight, 500)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--syn-string)' },
  { tag: [tags.number, tags.bool, tags.atom, tags.null], color: 'var(--syn-number)', fontWeight: '400' },
  {
    tag: [tags.operator, tags.logicOperator, tags.compareOperator, tags.arithmeticOperator],
    color: 'var(--syn-operator)',
    fontWeight: '400',
  },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--syn-arg)' },
  { tag: [tags.meta, tags.annotation], color: 'var(--syn-ref)' },
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [tags.bracket, tags.punctuation, tags.separator], color: 'var(--syn-bracket)', fontWeight: '400' },
  // Listed after headings, emphasis, links, and inline code so `#`, `**`, `` ` ``, `[` stay distinct markers.
  {
    tag: [tags.processingInstruction, tags.contentSeparator],
    color: 'var(--syn-md-mark)',
    fontWeight: 'var(--syn-brace-weight, 600)',
    fontStyle: 'normal',
    textDecoration: 'none',
  },
  ...TEX_HIGHLIGHT_SPECS,
]);

export const latexCodeLanguages: LanguageDescription[] = [
  LanguageDescription.of({
    name: 'LaTeX',
    alias: ['latex', 'tex', 'stex', 'tikz'],
    extensions: ['tex', 'sty', 'cls'],
    load: async () => new LanguageSupport(latexLanguage),
    support: new LanguageSupport(latexLanguage),
  }),
  LanguageDescription.of({
    name: 'BibTeX',
    alias: ['bibtex', 'bib'],
    extensions: ['bib'],
    load: async () => new LanguageSupport(bibLanguage),
    support: new LanguageSupport(bibLanguage),
  }),
];

// ------------------------------------------------------------------ Math & Wikilink tokenizers for Markdown

const TOKEN_TO_CLASS: Record<string, string> = {
  texCommand: 'cm-syn-cmd',
  texKeyword: 'cm-syn-keyword',
  texEnvName: 'cm-syn-env',
  texSectionText: 'cm-syn-heading',
  texRefArg: 'cm-syn-ref',
  texOptionKey: 'cm-syn-arg',
  texTextArg: 'cm-syn-string',
  texBoldText: 'cm-syn-bold',
  texItalicText: 'cm-syn-italic',
  texMathDelim: 'cm-syn-math-delim',
  texMathCmd: 'cm-syn-math-cmd',
  texMathVar: 'cm-syn-math',
  texNumber: 'cm-syn-number',
  texOperator: 'cm-syn-operator',
  texParen: 'cm-syn-paren',
  texSquare: 'cm-syn-square',
  texCurly: 'cm-syn-curly',
  texCurly2: 'cm-syn-curly-2',
  texCurly3: 'cm-syn-curly-3',
  texBracket: 'cm-syn-bracket',
  texComment: 'cm-syn-comment',
  texVerbatim: 'cm-syn-verbatim',
  texInvalid: 'cm-syn-math-delim',
};

export interface TokenSpan {
  from: number;
  to: number;
  cls: string;
}

/**
 * Tokenizes a Markdown inline (`$...$`) or display (`$$...$$`) LaTeX math span into `.cm-syn-*`
 * class spans. Every returned span stays strictly within a single line.
 */
export function tokenizeLatexMath(source: string): TokenSpan[] {
  const out: TokenSpan[] = [];
  const state = createLatexState(null);
  const lines = source.split('\n');
  let offset = 0;

  for (const line of lines) {
    const stream = new StringStream(line, 2, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const tok = latexToken(stream, state);
      if (stream.pos === stream.start) {
        stream.next();
      }
      if (tok) {
        const cls = TOKEN_TO_CLASS[tok];
        if (cls) {
          out.push({ from: offset + stream.start, to: offset + stream.pos, cls });
        }
      }
    }
    offset += line.length + 1;
  }
  return out;
}

/**
 * Tokenizes the inside of a `[[Target#Heading|Alias]]` or `![[...]]` wikilink into distinct color spans.
 * `outerFrom` is the start offset of `[[` or `![[`, and `outerTo` is the end offset after `]]`.
 */
export function tokenizeWikilink(outerFrom: number, outerTo: number, embed: boolean, inner: string): TokenSpan[] {
  const out: TokenSpan[] = [];
  const openLen = embed ? 3 : 2;
  const innerStart = outerFrom + openLen;
  out.push({ from: outerFrom, to: innerStart, cls: 'cm-md-bracket' });

  const pipeIdx = inner.indexOf('|');
  const left = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx);
  const hashIdx = left.indexOf('#');

  if (hashIdx === -1) {
    if (left.length > 0) {
      out.push({ from: innerStart, to: innerStart + left.length, cls: 'cm-wikilink-target' });
    }
  } else {
    if (hashIdx > 0) {
      out.push({ from: innerStart, to: innerStart + hashIdx, cls: 'cm-wikilink-target' });
    }
    if (left.length > hashIdx) {
      out.push({ from: innerStart + hashIdx, to: innerStart + left.length, cls: 'cm-wikilink-heading' });
    }
  }

  if (pipeIdx !== -1) {
    const pipePos = innerStart + pipeIdx;
    out.push({ from: pipePos, to: pipePos + 1, cls: 'cm-md-op' });
    if (inner.length > pipeIdx + 1) {
      out.push({ from: pipePos + 1, to: innerStart + inner.length, cls: 'cm-wikilink-alias' });
    }
  }

  out.push({ from: outerTo - 2, to: outerTo, cls: 'cm-md-bracket' });
  return out;
}

export function scanLatexMathRegions(doc: Text): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const emittedLines = new Set<number>();

  type ActiveMath =
    | { kind: 'delim'; open: '$$' | '$' | '\\[' | '\\('; end: '$$' | '$' | '\\]' | '\\)'; from: number; startLine: number }
    | { kind: 'env'; name: string; from: number; startLine: number };

  let active: ActiveMath | null = null;
  let verbatimEnv: string | null = null;
  const savedStack: { braceDepth: number; math: ActiveMath }[] = [];
  let braceDepth = 0;

  const emitLineBlock = (startLine: number, endLine: number) => {
    for (let l = startLine; l <= endLine; l++) {
      if (emittedLines.has(l)) continue;
      emittedLines.add(l);
      ranges.push(Decoration.line({ class: 'cm-tex-math-line' }).range(doc.line(l).from));
    }
  };

  for (let lineNum = 1; lineNum <= doc.lines; lineNum++) {
    const line = doc.line(lineNum);
    const text = line.text;

    if (text.trim().length === 0 && active?.kind === 'delim' && active.end === '$') {
      active = null;
      savedStack.length = 0;
    }

    let i = 0;
    while (i < text.length) {
      if (verbatimEnv !== null) {
        const endMarker = `\\end{${verbatimEnv}}`;
        const idx = text.indexOf(endMarker, i);
        if (idx === -1) break;
        i = idx + endMarker.length;
        verbatimEnv = null;
        continue;
      }

      const ch = text[i];
      if (ch === '%') break;

      if (ch === '{') {
        braceDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
        while (savedStack.length > 0 && savedStack[savedStack.length - 1].braceDepth > braceDepth) {
          savedStack.pop();
        }
        if (savedStack.length > 0 && savedStack[savedStack.length - 1].braceDepth === braceDepth) {
          active = savedStack.pop()!.math;
        }
        i++;
        continue;
      }

      if (ch === '\\') {
        const rest = text.slice(i);
        const verbM = /^\\verb\*?(.)/.exec(rest);
        if (verbM) {
          const closeIdx = text.indexOf(verbM[1], i + verbM[0].length);
          if (closeIdx === -1) break;
          i = closeIdx + 1;
          continue;
        }
        if (rest.startsWith('\\\\')) {
          i += 2;
          continue;
        }
        if (rest.startsWith('\\[') || rest.startsWith('\\(')) {
          const open = rest.slice(0, 2) as '\\[' | '\\(';
          if (!active) {
            active = { kind: 'delim', open, end: open === '\\[' ? '\\]' : '\\)', from: line.from + i, startLine: lineNum };
          }
          i += 2;
          continue;
        }
        if (rest.startsWith('\\]') || rest.startsWith('\\)')) {
          const close = rest.slice(0, 2) as '\\]' | '\\)';
          if (active?.kind === 'delim' && active.end === close) {
            if (savedStack.length === 0) {
              if (lineNum === active.startLine) {
                ranges.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(active.from, line.from + i + 2));
              } else {
                emitLineBlock(active.startLine, lineNum);
              }
            }
            active = null;
          }
          i += 2;
          continue;
        }
        const envM = /^\\(begin|end)\{([a-zA-Z0-9*._-]+)\}/.exec(rest);
        if (envM) {
          const kind = envM[1];
          const envName = envM[2];
          if (kind === 'begin') {
            if (VERBATIM_ENVS.has(envName)) {
              verbatimEnv = envName;
            } else if (MATH_ENVS.has(envName) && !active) {
              active = { kind: 'env', name: envName, from: line.from + i, startLine: lineNum };
            }
          } else if (active?.kind === 'env' && (active.name === envName || MATH_ENVS.has(envName))) {
            if (savedStack.length === 0) {
              if (lineNum === active.startLine) {
                ranges.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(active.from, line.from + i + envM[0].length));
              } else {
                emitLineBlock(active.startLine, lineNum);
              }
            }
            active = null;
          }
          i += envM[0].length;
          continue;
        }
        const cmdM = /^\\([a-zA-Z@]+)\*?/.exec(rest);
        if (cmdM) {
          if (active && TEXT_IN_MATH_CMDS.has(cmdM[1])) {
            let k = i + cmdM[0].length;
            while (k < text.length && (text[k] === ' ' || text[k] === '\t')) k++;
            if (text[k] === '{') {
              savedStack.push({ braceDepth, math: active });
              active = null;
              braceDepth++;
              i = k + 1;
              continue;
            }
          }
          i += cmdM[0].length;
          continue;
        }
        i += 2;
        continue;
      }

      if (ch === '$') {
        const delim: '$$' | '$' = text[i + 1] === '$' ? '$$' : '$';
        if (active?.kind === 'delim' && active.end === delim) {
          const endPos = line.from + i + delim.length;
          if (savedStack.length === 0) {
            if (lineNum > active.startLine && delim === '$$') {
              emitLineBlock(active.startLine, lineNum);
            } else {
              ranges.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(active.from, endPos));
            }
          }
          active = null;
        } else if (!active) {
          active = { kind: 'delim', open: delim, end: delim, from: line.from + i, startLine: lineNum };
        }
        i += delim.length;
        continue;
      }

      i++;
    }
  }

  return Decoration.set(ranges, true);
}

const latexMathField = StateField.define<DecorationSet>({
  create: (state) => scanLatexMathRegions(state.doc),
  update: (prev, tr) => (tr.docChanged ? scanLatexMathRegions(tr.state.doc) : prev),
  provide: (f) => EditorView.decorations.from(f),
});

/** Adds subtle translucent math-region backgrounds for `$...$`, `\[...\]`, and math environments in LaTeX source. */
export function latexMathDecorations(): Extension {
  return latexMathField;
}

const INLINE_DISPLAY_MATH_RE = /(?<!\\)\$\$((?:\\.|[^$\n]|\$(?!\$))+?)(?<!\\)\$\$/g;
const INLINE_MATH_RE = /(?<![\\$])\$(?!\s|\$)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
const WIKILINK_RE = /(!?)\[\[([^[\]\n]+)\]\]/g;
const CODE_NODE_NAMES = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

function buildMarkdownSourceDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const tree = syntaxTree(view.state);
  const codeRanges: { from: number; to: number }[] = [];
  const inlineCodeSpans: { from: number; to: number }[] = [];
  const markSpans: { from: number; to: number }[] = [];
  const codeInfoSpans: { from: number; to: number }[] = [];
  const bracketSpans: { from: number; to: number }[] = [];
  const linkTextSpans: { from: number; to: number }[] = [];
  const urlSpans: { from: number; to: number }[] = [];
  const calloutTokens: { from: number; to: number }[] = [];

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (CODE_NODE_NAMES.has(node.name)) {
          codeRanges.push({ from: node.from, to: node.to });
          if (node.name === 'InlineCode') {
            if (node.from >= from && node.to <= to) {
              inlineCodeSpans.push({ from: node.from, to: node.to });
            }
            for (let ch = node.node.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name === 'CodeMark' && ch.from >= from && ch.to <= to) {
                markSpans.push({ from: ch.from, to: ch.to });
              }
            }
          } else if (node.name === 'FencedCode') {
            for (let ch = node.node.firstChild; ch; ch = ch.nextSibling) {
              if (ch.from < from || ch.to > to) continue;
              if (ch.name === 'CodeMark') {
                markSpans.push({ from: ch.from, to: ch.to });
              } else if (ch.name === 'CodeInfo') {
                codeInfoSpans.push({ from: ch.from, to: ch.to });
              }
            }
          }
          return false;
        }
        if (node.name === 'Link') {
          const url = node.node.getChild('URL');
          if (url) {
            const marks = node.node.getChildren('LinkMark');
            for (const mk of marks) {
              if (mk.from >= from && mk.to <= to) {
                bracketSpans.push({ from: mk.from, to: mk.to });
              }
            }
            if (marks.length >= 2) {
              const tFrom = marks[0].to;
              const tTo = marks[1].from;
              if (tTo > tFrom && tFrom >= from && tTo <= to) {
                linkTextSpans.push({ from: tFrom, to: tTo });
              }
            }
            if (url.from >= from && url.to <= to) {
              urlSpans.push({ from: url.from, to: url.to });
            }
          }
        }
        if (node.name === 'Blockquote') {
          const line = doc.lineAt(node.from);
          const m = /^(\s*>\s*)(\[![A-Za-z]+\])/.exec(line.text);
          if (m) {
            const cFrom = line.from + m[1].length;
            const cTo = cFrom + m[2].length;
            if (cFrom >= from && cTo <= to) {
              calloutTokens.push({ from: cFrom, to: cTo });
            }
          }
        }
      },
    });
  }

  const overlapsCode = (a: number, b: number) => codeRanges.some((r) => a < r.to && b > r.from);
  const spans: Range<Decoration>[] = [];
  const taken: { from: number; to: number }[] = [...codeRanges];
  const overlapsTaken = (a: number, b: number) => taken.some((r) => a < r.to && b > r.from);

  for (const s of inlineCodeSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-code-src' }).range(s.from, s.to));
  }
  for (const s of markSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-mark' }).range(s.from, s.to));
  }
  for (const s of codeInfoSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-codeinfo' }).range(s.from, s.to));
  }
  for (const s of bracketSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-bracket' }).range(s.from, s.to));
  }
  for (const s of linkTextSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-link-text' }).range(s.from, s.to));
  }
  for (const s of urlSpans) {
    spans.push(Decoration.mark({ class: 'cm-md-url' }).range(s.from, s.to));
  }
  for (const ct of calloutTokens) {
    spans.push(Decoration.mark({ class: 'cm-md-callout-tag' }).range(ct.from, ct.to));
  }

  // Scan visible lines for $$...$$ blocks, $...$ inline math, and [[wikilinks]]
  const seenBlocks = new Set<number>();
  const emittedMathLines = new Set<number>();
  for (const { from: visFrom, to: visTo } of view.visibleRanges) {
    const startLine = doc.lineAt(visFrom).number;
    const endLine = doc.lineAt(visTo).number;
    for (let n = startLine; n <= endLine; n++) {
      const line = doc.line(n);
      const trimmedStart = line.text.trimStart();
      if (trimmedStart.startsWith('$$') && !overlapsCode(line.from, line.to)) {
        const blockFrom = line.from + (line.text.length - trimmedStart.length);
        const rest = line.text.trim().slice(2);
        const singleBlockEnd = rest.endsWith('$$') && !/(?<!\\)\$\$/.test(rest.slice(0, -2));
        let endBlockLine: typeof line | null = singleBlockEnd ? line : null;
        if (!endBlockLine && !/(?<!\\)\$\$/.test(rest)) {
          for (let m = n + 1; m <= doc.lines; m++) {
            const nextText = doc.line(m).text;
            const trimmed = nextText.trim();
            if (!trimmed || overlapsCode(doc.line(m).from, doc.line(m).to) || /^ {0,3}(?:#{1,6}(?:\s|$)|>|```|~~~)/.test(nextText)) {
              break;
            }
            if (trimmed.endsWith('$$')) {
              endBlockLine = doc.line(m);
              break;
            }
          }
        }
        if (endBlockLine && !seenBlocks.has(blockFrom)) {
          seenBlocks.add(blockFrom);
          const blockTo = endBlockLine.from + endBlockLine.text.trimEnd().length;
          taken.push({ from: blockFrom, to: blockTo });
          if (endBlockLine.number === line.number) {
            if (blockTo > visFrom && blockFrom < visTo) {
              spans.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(blockFrom, blockTo));
            }
          } else {
            for (let ml = line.number; ml <= endBlockLine.number; ml++) {
              if (emittedMathLines.has(ml)) continue;
              emittedMathLines.add(ml);
              spans.push(Decoration.line({ class: 'cm-tex-math-line' }).range(doc.line(ml).from));
            }
          }
          const tokens = tokenizeLatexMath(doc.sliceString(blockFrom, blockTo));
          for (const t of tokens) {
            const absFrom = blockFrom + t.from;
            const absTo = blockFrom + t.to;
            if (absTo > visFrom && absFrom < visTo) {
              spans.push(Decoration.mark({ class: t.cls }).range(absFrom, absTo));
            }
          }
          n = endBlockLine.number;
          continue;
        }
        if (!endBlockLine && !/(?<!\\)\$\$/.test(rest) && !seenBlocks.has(blockFrom)) {
          seenBlocks.add(blockFrom);
          taken.push({ from: blockFrom, to: line.to });
          spans.push(Decoration.line({ class: 'cm-tex-math-line' }).range(line.from));
          for (const t of tokenizeLatexMath(doc.sliceString(blockFrom, line.to))) {
            const absFrom = blockFrom + t.from;
            const absTo = blockFrom + t.to;
            if (absTo > visFrom && absFrom < visTo && t.to > t.from) {
              spans.push(Decoration.mark({ class: t.cls }).range(absFrom, absTo));
            }
          }
          continue;
        }
      }

      if (line.text.includes('[[')) {
        for (const m of line.text.matchAll(WIKILINK_RE)) {
          const wFrom = line.from + m.index!;
          const wTo = wFrom + m[0].length;
          if (overlapsTaken(wFrom, wTo)) continue;
          taken.push({ from: wFrom, to: wTo });
          for (const t of tokenizeWikilink(wFrom, wTo, m[1] === '!', m[2])) {
            if (t.to > t.from) spans.push(Decoration.mark({ class: t.cls }).range(t.from, t.to));
          }
        }
      }

      if (line.text.includes('$$')) {
        for (const m of line.text.matchAll(INLINE_DISPLAY_MATH_RE)) {
          const mFrom = line.from + m.index!;
          const mTo = mFrom + m[0].length;
          if (overlapsTaken(mFrom, mTo)) continue;
          taken.push({ from: mFrom, to: mTo });
          spans.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(mFrom, mTo));
          for (const t of tokenizeLatexMath(m[0])) {
            if (t.to > t.from) spans.push(Decoration.mark({ class: t.cls }).range(mFrom + t.from, mFrom + t.to));
          }
        }
      }

      if (line.text.includes('$')) {
        for (const m of line.text.matchAll(INLINE_MATH_RE)) {
          const mFrom = line.from + m.index!;
          const mTo = mFrom + m[0].length;
          if (overlapsTaken(mFrom, mTo)) continue;
          taken.push({ from: mFrom, to: mTo });
          spans.push(Decoration.mark({ class: 'cm-tex-math-region' }).range(mFrom, mTo));
          for (const t of tokenizeLatexMath(m[0])) {
            if (t.to > t.from) spans.push(Decoration.mark({ class: t.cls }).range(mFrom + t.from, mFrom + t.to));
          }
        }
      }
    }
  }

  return Decoration.set(spans, true);
}

/**
 * Adds fine-grained LaTeX math, wikilink, and callout coloring in raw Markdown Source mode.
 */
export function markdownSourceDecorations(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildMarkdownSourceDecorations(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
          this.decorations = buildMarkdownSourceDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}
