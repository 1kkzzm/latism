/**
 * Fast, context-aware live linter for LaTeX (.tex) and BibTeX (.bib) sources.
 *
 * Runs purely in-memory on the active file so structural errors, math delimiter mismatches,
 * unescaped specials outside math/tables, command/env typos, missing project files/packages,
 * and undefined/duplicate labels or citations show up immediately while editing.
 */
import type { CompileEntry } from '../api';
import type { ProjectSymbols } from './latex';

export interface QuickFix {
  label: string;
  from?: number;
  to?: number;
  insert?: string;
  addPackage?: string;
}

export interface LiveDiagnostic extends CompileEntry {
  from: number;
  to: number;
  exact: boolean;
  fix?: QuickFix;
}

export interface LintLatexOptions {
  filePath: string;
  symbols: ProjectSymbols;
  symbolsLoaded: boolean;
  cursorPos?: number;
}

// ------------------------------------------------------------------ line & edit helpers

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineAt(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= pos) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi + 1;
}

function damerau1(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1 || a === b) return false;
  if (la === lb) {
    let diff = -1;
    for (let i = 0; i < la; i++) {
      if (a[i] === b[i]) continue;
      if (diff !== -1) return false;
      if (i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i]) {
        diff = i;
        i++;
      } else {
        diff = i;
      }
    }
    return diff !== -1;
  }
  const [short, long] = la < lb ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

/** Strips `%` line comments (preserving `\%` while honoring `\\` before `%`). */
function stripComments(text: string): string {
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] === '%') {
        lines[li] = line.slice(0, i);
        break;
      }
    }
  }
  return lines.join('\n');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ------------------------------------------------------------------ LaTeX vocabularies

const VERBATIM_ENVS = new Set([
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment',
  'filecontents', 'filecontents*', 'luacode', 'luacode*', 'pycode',
]);

const DISPLAY_MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'flalign', 'flalign*',
  'alignat', 'alignat*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'displaymath', 'dmath', 'dmath*', 'empheq',
]);

const INLINE_MATH_ENVS = new Set(['math']);

const ALIGNMENT_ENVS = new Set([
  'tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'array',
  'align', 'align*', 'flalign', 'flalign*', 'alignat', 'alignat*',
  'aligned', 'alignedat', 'split', 'eqnarray', 'eqnarray*',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'cases', 'dcases', 'rcases', 'empheq', 'subarray',
]);

const PROSE_NON_ALIGN_ENVS = new Set([
  'document', 'itemize', 'enumerate', 'description',
  'figure', 'figure*', 'table', 'table*', 'center', 'flushleft', 'flushright',
  'minipage', 'quote', 'quotation', 'verse', 'abstract', 'titlepage',
  'frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column',
  'theorem', 'proof', 'lemma', 'proposition', 'corollary', 'definition', 'remark',
  'example', 'tcolorbox', 'subfigure', 'equation', 'equation*', 'gather', 'gather*',
  'multline', 'multline*',
]);

const NO_ITEM_ENVS = new Set(['document', 'abstract', 'figure', 'figure*', 'table', 'table*', 'center', 'titlepage']);

const TIKZ_ENVS = new Set(['tikzpicture', 'pgfpicture', 'tikzcd', 'axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis']);

const TEXTBOX_CMDS = new Set([
  'text', 'textbf', 'textit', 'textrm', 'textsf', 'texttt', 'textsc', 'textup',
  'textsl', 'textnormal', 'emph', 'mbox', 'hbox', 'fbox', 'intertext', 'shortintertext',
  'tag', 'footnote', 'footnotetext',
]);

/** Commands whose leading N `{...}` arguments hold URLs, keys, paths, or options (skip mode checks inside). */
const RAW_ARG_COUNTS: Record<string, number> = {
  url: 1, nolinkurl: 1, path: 1, href: 1,
  label: 1, ref: 1, eqref: 1, autoref: 1, cref: 1, Cref: 1, pageref: 1, nameref: 1, hyperref: 1,
  subref: 1, vref: 1, Vref: 1, vpageref: 1, cpageref: 1, Cpageref: 1,
  crefrange: 2, Crefrange: 2, cpagerefrange: 2, Cpagerefrange: 2,
  cite: 1, citep: 1, citet: 1, parencite: 1, textcite: 1, autocite: 1, nocite: 1, citeauthor: 1, citeyear: 1,
  citealp: 1, citealt: 1, footcite: 1, fullcite: 1,
  includegraphics: 1, graphicspath: 1, input: 1, include: 1, includeonly: 1, subfile: 1,
  lstinputlisting: 1, includepdf: 1, inputminted: 2, detokenize: 1,
  import: 2, subimport: 2, inputfrom: 2, subinputfrom: 2, includefrom: 2, subincludefrom: 2, excludeonly: 1,
  includesvg: 1, includestandalone: 1, includemedia: 2, pgfimage: 1, pgfdeclareimage: 2, externaldocument: 1,
  InputIfFileExists: 1, IfFileExists: 1, csvautotabular: 1, csvautobooktabular: 1, csvreader: 1,
  DTLloaddb: 2, DTLloadrawdb: 2, pgfplotstableread: 1, newminted: 1, setminted: 1,
  usepackage: 1, RequirePackage: 1, documentclass: 1, LoadClass: 1, PassOptionsToPackage: 2,
  bibliography: 1, bibliographystyle: 1, addbibresource: 1,
  begin: 1, end: 1,
  definecolor: 3, color: 1, textcolor: 1, colorbox: 1, fcolorbox: 2,
  hypersetup: 1, lstset: 1, captionsetup: 1, pgfplotsset: 1, tikzset: 1,
  usetikzlibrary: 1, usepgfplotslibrary: 1, tcbuselibrary: 1, tcbset: 1, setlist: 1, sisetup: 1,
  geometry: 1, counterwithin: 2, numberwithin: 2, selectlanguage: 1, foreignlanguage: 1,
  setmainfont: 1, setsansfont: 1, setmonofont: 1, newfontfamily: 2, setmathfont: 1,
  newcolumntype: 2,
};

/** Environments whose leading N `{...}` arguments after `\begin{env}` are file names. */
const ENV_RAW_ARG_COUNTS: Record<string, number> = { overpic: 1, Overpic: 1 };

const URL_RAW_CMDS = new Set(['url', 'nolinkurl', 'path', 'href']);

const DEF_CMDS_1_BODY = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'DeclareMathOperator',
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
]);
const DEF_CMDS_2_BODY = new Set([
  'newenvironment', 'renewenvironment',
  'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'ProvideDocumentEnvironment', 'DeclareDocumentEnvironment',
]);
const DELIM_DEF_CMDS = new Set(['DeclarePairedDelimiter', 'DeclarePairedDelimiterX']);
const PLAIN_DEF_CMDS = new Set(['def', 'gdef', 'edef', 'xdef']);

const MATH_ONLY_CMDS = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'sqrt',
  'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'lim', 'limsup', 'liminf',
  'infty', 'partial', 'nabla', 'emptyset', 'varnothing',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto',
  'cdot', 'cdots', 'vdots', 'ddots', 'times', 'div', 'pm', 'mp', 'oplus', 'otimes',
  'in', 'notin', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap', 'setminus',
  'forall', 'exists', 'nexists', 'neg', 'lnot', 'land', 'lor',
  'rightarrow', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow',
  'to', 'mapsto', 'implies', 'iff', 'longrightarrow', 'longleftarrow',
  'mathbf', 'mathbb', 'mathcal', 'mathrm', 'mathfrak', 'mathscr', 'mathit', 'mathsf', 'mathtt', 'boldsymbol', 'bm',
  'hat', 'widehat', 'tilde', 'widetilde', 'vec', 'bar', 'overline', 'overbrace', 'underbrace',
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
  'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho',
  'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
]);

const FRAC_LIKE_CMDS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom']);

const BOOKTABS_CMDS = new Set(['toprule', 'midrule', 'bottomrule', 'cmidrule']);
const AMSMATH_ENVS = new Set(['align', 'align*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'gather', 'gather*', 'multline', 'multline*']);

const KNOWN_ENVS = new Set([
  'itemize', 'enumerate', 'description', 'figure', 'figure*', 'table', 'table*',
  'tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'array',
  'equation', 'equation*', 'align', 'align*', 'flalign', 'flalign*',
  'alignat', 'alignat*', 'aligned', 'alignedat', 'gather', 'gather*', 'gathered',
  'multline', 'multline*', 'eqnarray', 'eqnarray*', 'split', 'subequations',
  'cases', 'dcases', 'rcases', 'empheq', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix',
  'vmatrix', 'Vmatrix', 'smallmatrix', 'center', 'flushleft', 'flushright',
  'minipage', 'quote', 'quotation', 'verse', 'abstract', 'titlepage', 'document',
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*',
  'frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column',
  'theorem', 'proof', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'example',
  'subfigure', 'wrapfigure', 'sidewaysfigure', 'sidewaystable', 'landscape', 'appendices',
  'tikzpicture', 'pgfpicture', 'tikzcd', 'axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis',
  'tcolorbox', 'algorithm', 'algorithmic', 'algorithm2e', 'thebibliography', 'math', 'displaymath',
]);

const CORE_COMMANDS = new Set([
  ...MATH_ONLY_CMDS,
  ...TEXTBOX_CMDS,
  ...Object.keys(RAW_ARG_COUNTS),
  ...DEF_CMDS_1_BODY,
  ...DEF_CMDS_2_BODY,
  ...DELIM_DEF_CMDS,
  ...PLAIN_DEF_CMDS,
  ...BOOKTABS_CMDS,
  // Document structure & metadata
  'part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph',
  'title', 'subtitle', 'shorttitle', 'author', 'date', 'institute', 'thanks', 'and',
  'email', 'orcid', 'affiliation', 'address', 'keywords', 'maketitle', 'tableofcontents',
  'listoffigures', 'listoftables', 'listofalgorithms', 'appendix', 'frontmatter', 'mainmatter', 'backmatter',
  'pagestyle', 'thispagestyle', 'pagenumbering', 'markboth', 'markright',
  'fancyhead', 'fancyfoot', 'fancyhf', 'onehalfspacing', 'doublespacing', 'singlespacing', 'addcontentsline',
  // Text & formatting
  'textbf', 'textit', 'texttt', 'textrm', 'textsf', 'textsc', 'textup', 'textsl', 'textmd', 'textnormal',
  'underline', 'emph', 'bfseries', 'itshape', 'ttfamily', 'rmfamily', 'sffamily', 'scshape', 'upshape', 'slshape', 'mdseries', 'normalfont',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'centering', 'raggedright', 'raggedleft', 'noindent', 'indent', 'newline', 'linebreak', 'nolinebreak', 'pagebreak', 'nopagebreak', 'newpage', 'clearpage', 'cleardoublepage', 'enlargethispage',
  'hspace', 'vspace', 'hfill', 'vfill', 'hfil', 'vfil', 'smallskip', 'medskip', 'bigskip', 'quad', 'qquad', 'enspace', 'thinspace',
  'linewidth', 'textwidth', 'textheight', 'columnwidth', 'thepage', 'newblock', 'subitem',
  'enquote', 'textsuperscript', 'textsubscript', 'textbackslash', 'textasciitilde', 'textasciicircum',
  'textquotedblleft', 'textquotedblright', 'textquoteleft', 'textquoteright', 'textendash', 'textemdash', 'textbullet',
  'textregistered', 'textcopyright', 'texttrademark', 'MakeUppercase', 'MakeLowercase', 'today', 'TeX', 'LaTeX', 'LaTeXe', 'BibTeX',
  'marginpar', 'footnotemark', 'phantomsection', 'hypertarget', 'hyperlink', 'newgeometry', 'restoregeometry',
  // Figures, tables, floats, lists, boxes
  'caption', 'captionof', 'subcaption', 'includegraphics', 'multicolumn', 'multirow', 'hline', 'cline',
  'rowcolor', 'cellcolor', 'addlinespace', 'scalebox', 'resizebox', 'rotatebox',
  'arraystretch', 'extrarowheight', 'tabcolsep', 'item', 'bibitem', 'printbibliography',
  'parbox', 'raisebox', 'makebox', 'rule', 'lstinputlisting', 'includepdf',
  // Beamer
  'usetheme', 'usefonttheme', 'usecolortheme', 'useinnertheme', 'useoutertheme',
  'setbeamertemplate', 'setbeamercolor', 'setbeamerfont', 'usebeamertemplate',
  'frametitle', 'framesubtitle', 'titlepage', 'alert', 'pause', 'only', 'uncover', 'visible', 'onslide', 'column',
  // Math helpers & operators
  'left', 'right', 'middle', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
  'overset', 'underset', 'stackrel', 'xrightarrow', 'xleftarrow', 'boxed', 'cancel', 'bcancel', 'xcancel', 'cancelto',
  'phantom', 'hphantom', 'vphantom', 'smash', 'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle',
  'limits', 'nolimits', 'displaylimits', 'dots', 'ldots', 'dotsc', 'dotsb', 'dotsm', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth', 'exp', 'log', 'ln', 'lg',
  'max', 'min', 'sup', 'inf', 'arg', 'det', 'dim', 'ker', 'hom', 'deg', 'gcd', 'Pr', 'mod', 'bmod', 'pmod', 'pod', 'qedhere',
  'aleph', 'hbar', 'ell', 'wp', 'Re', 'Im', 'prime', 'angle', 'triangle', 'square', 'blacksquare', 'lozenge',
  'star', 'bullet', 'circ', 'ast', 'ominus', 'odot', 'oslash', 'bigcirc', 'dagger', 'ddagger', 'amalg',
  'wedge', 'vee', 'uplus', 'sqcap', 'sqcup', 'prec', 'succ', 'preceq', 'succeq', 'nsubseteq', 'sqsubset', 'sqsubseteq',
  'ni', 'models', 'vdash', 'dashv', 'perp', 'parallel', 'mid', 'nmid', 'asymp', 'doteq', 'bowtie',
  'gets', 'Longleftrightarrow', 'Longrightarrow', 'Longleftarrow', 'longleftrightarrow', 'impliedby', 'longmapsto',
  'uparrow', 'downarrow', 'updownarrow', 'Uparrow', 'Downarrow', 'Updownarrow',
  'nearrow', 'searrow', 'swarrow', 'nwarrow', 'hookrightarrow', 'hookleftarrow', 'rightharpoonup', 'rightharpoondown',
  'top', 'bot', 'operatorname', 'mathcal', 'boldsymbol', 'ensuremath', 'xspace', 'allowdisplaybreaks',
  // Macros, counters, internals, packages
  'newtheorem', 'theoremstyle', 'newtheoremstyle', 'newcounter', 'newlength', 'setlength', 'addtolength',
  'setcounter', 'addtocounter', 'stepcounter', 'refstepcounter', 'value', 'arabic', 'roman', 'Roman', 'alph', 'Alph', 'fnsymbol',
  'let', 'makeatletter', 'makeatother', 'AtBeginDocument', 'protect', 'relax', 'expandafter', 'ignorespaces', 'par',
  'si', 'SI', 'num', 'ang', 'qty', 'unit', 'draw', 'fill', 'filldraw', 'node', 'coordinate', 'foreach', 'addplot',
  'verb', 'lstinline', 'makeindex', 'printindex', 'listoffigures', 'listoftables',
]);

const COMMON_CMD_TYPOS: Record<string, string> = {
  sectoin: 'section',
  seciton: 'section',
  secton: 'section',
  subsectoin: 'subsection',
  subseciton: 'subsection',
  subsubsectoin: 'subsubsection',
  begni: 'begin',
  bgein: 'begin',
  edn: 'end',
  usepakcage: 'usepackage',
  usepackagee: 'usepackage',
  usepackge: 'usepackage',
  documnetclass: 'documentclass',
  documetclass: 'documentclass',
  incudegraphics: 'includegraphics',
  includegrahpics: 'includegraphics',
  includegrpahics: 'includegraphics',
  captino: 'caption',
  captoin: 'caption',
  lable: 'label',
  laebl: 'label',
  textbfs: 'textbf',
  texbf: 'textbf',
  textti: 'textit',
  texit: 'textit',
  emphh: 'emph',
  centeringg: 'centering',
  centerign: 'centering',
  noindnet: 'noindent',
  bfserie: 'bfseries',
  itshpae: 'itshape',
  alpa: 'alpha',
  lamda: 'lambda',
  epslion: 'epsilon',
  varepslion: 'varepsilon',
  infitny: 'infty',
  infinty: 'infty',
  fracc: 'frac',
  farc: 'frac',
  sqrtt: 'sqrt',
  rigth: 'right',
  leff: 'left',
  itemm: 'item',
  bibligraphy: 'bibliography',
  bibliogaphy: 'bibliography',
  tableofcontent: 'tableofcontents',
  maketitel: 'maketitle',
  maketitl: 'maketitle',
  footnot: 'footnote',
  hspcae: 'hspace',
  vspcae: 'vspace',
  newcomand: 'newcommand',
  renewcomand: 'renewcommand',
};

const COMMON_ENV_TYPOS: Record<string, string> = {
  itemizee: 'itemize',
  itmeize: 'itemize',
  enumrate: 'enumerate',
  enumarate: 'enumerate',
  equaiton: 'equation',
  equaton: 'equation',
  algin: 'align',
  alignn: 'align',
  figrue: 'figure',
  fiugre: 'figure',
  tabluar: 'tabular',
  tabuar: 'tabular',
  centerr: 'center',
  documnet: 'document',
  documet: 'document',
  abstact: 'abstract',
  theorm: 'theorem',
};

const CORE_CMD_LONG = [...CORE_COMMANDS].filter((c) => c.length >= 5);
const KNOWN_ENV_LONG = [...KNOWN_ENVS].filter((e) => e.length >= 5);

const STANDALONE_CLASSES = new Set(['article', 'report', 'book', 'letter']);
const REF_CMDS = new Set(['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref']);
const CITE_CMDS = new Set(['cite', 'citep', 'citet', 'parencite', 'textcite', 'autocite', 'nocite', 'citealp', 'citealt', 'footcite', 'fullcite']);

// ------------------------------------------------------------------ pre-scan & helpers

interface PrescanResult {
  hasDocStructure: boolean;
  docClass: string | null;
  hasPreambleIncludes: boolean;
  packages: Set<string>;
  graphicsPaths: string[];
  hasBibCommand: boolean;
  localLabels: Map<string, number>;
  localBibitems: Set<string>;
  localCommands: Set<string>;
  localEnvs: Set<string>;
}

function prescanLatex(text: string): PrescanResult {
  const clean = stripComments(text);
  const docClassMatch = clean.match(/\\documentclass(?:\[[^\]]*\])?\{([^}\s]+)\}/);
  const beginDocIdx = clean.indexOf('\\begin{document}');
  const preambleText = beginDocIdx !== -1 ? clean.slice(0, beginDocIdx) : clean;

  const packages = new Set<string>();
  for (const m of clean.matchAll(/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
    for (const p of m[1].split(',')) {
      const name = p.trim();
      if (name) packages.add(name);
    }
  }

  const graphicsPaths: string[] = [];
  for (const m of clean.matchAll(/\\graphicspath\{((?:\{[^{}]*\}\s*)+)\}/g)) {
    for (const sub of m[1].matchAll(/\{([^{}]+)\}/g)) {
      const p = sub[1].trim();
      if (p) graphicsPaths.push(p.endsWith('/') ? p : `${p}/`);
    }
  }

  const localLabels = new Map<string, number>();
  const cleanLines = clean.split('\n');
  let offset = 0;
  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i];
    for (const m of line.matchAll(/\\label\{([^}\s]+)\}/g)) {
      if (!localLabels.has(m[1])) localLabels.set(m[1], i + 1);
    }
    offset += line.length + 1;
  }
  void offset;

  const localBibitems = new Set<string>();
  for (const m of clean.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}\s]+)\}/g)) {
    localBibitems.add(m[1]);
  }

  const localCommands = new Set<string>();
  for (const m of clean.matchAll(/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|DeclarePairedDelimiterX?)\*?\{\\([a-zA-Z@]+)\}/g)) {
    localCommands.add(m[1]);
  }
  for (const m of clean.matchAll(/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|DeclarePairedDelimiterX?)\*?\\([a-zA-Z@]+)/g)) {
    localCommands.add(m[1]);
  }
  for (const m of clean.matchAll(/\\(?:def|gdef|edef|xdef|let)\\([a-zA-Z@]+)/g)) {
    localCommands.add(m[1]);
  }

  const localEnvs = new Set<string>();
  for (const m of clean.matchAll(/\\(?:newenvironment|renewenvironment|NewDocumentEnvironment|RenewDocumentEnvironment|ProvideDocumentEnvironment|DeclareDocumentEnvironment|newtheorem)\*?\{([^}\s]+)\}/g)) {
    localEnvs.add(m[1]);
  }

  return {
    hasDocStructure: docClassMatch !== null || beginDocIdx !== -1,
    docClass: docClassMatch ? docClassMatch[1] : null,
    hasPreambleIncludes: /\\(?:input|include)\s*\{/.test(preambleText),
    packages,
    graphicsPaths,
    hasBibCommand: /\\(?:bibliography|addbibresource|printbibliography)\b|\\begin\{thebibliography\}/.test(clean),
    localLabels,
    localBibitems,
    localCommands,
    localEnvs,
  };
}

function suggestCommand(name: string): string | null {
  if (COMMON_CMD_TYPOS[name]) return COMMON_CMD_TYPOS[name];
  if (name.length < 5) return null;
  for (const c of CORE_CMD_LONG) {
    if (damerau1(name, c)) return c;
  }
  return null;
}

function suggestEnv(name: string): string | null {
  if (COMMON_ENV_TYPOS[name]) return COMMON_ENV_TYPOS[name];
  if (name.length < 5) return null;
  for (const e of KNOWN_ENV_LONG) {
    if (damerau1(name, e)) return e;
  }
  return null;
}

function normalizeProjectPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function resolveTexInput(arg: string, fileDir: string, fileSet: Set<string>): boolean {
  const clean = arg.trim().replace(/^\.\//, '');
  if (!clean) return true;
  const bases = [clean, ...(fileDir ? [`${fileDir}/${clean}`] : [])];
  for (const b of bases.map(normalizeProjectPath)) {
    if (fileSet.has(b) || fileSet.has(`${b}.tex`)) return true;
  }
  return false;
}

function resolveBibFile(arg: string, fileDir: string, fileSet: Set<string>): boolean {
  const clean = arg.trim().replace(/^\.\//, '');
  if (!clean) return true;
  const bases = [clean, ...(fileDir ? [`${fileDir}/${clean}`] : [])];
  for (const b of bases.map(normalizeProjectPath)) {
    if (fileSet.has(b) || fileSet.has(`${b}.bib`)) return true;
  }
  return false;
}

const IMAGE_EXTS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'];

function resolveImageTarget(
  arg: string,
  fileDir: string,
  graphicsPaths: string[],
  fileSetLower: Set<string>,
  allFiles: string[],
): boolean {
  const clean = arg.trim().replace(/^\.\//, '');
  if (!clean) return true;
  const prefixes = ['', ...(fileDir ? [`${fileDir}/`] : []), ...graphicsPaths, 'images/', 'figures/'];
  for (const prefix of prefixes) {
    const target = normalizeProjectPath(prefix + clean).toLowerCase();
    for (const ext of IMAGE_EXTS) {
      if (fileSetLower.has(target + ext)) return true;
    }
  }
  const base = clean.split('/').pop()!.toLowerCase();
  if (!clean.includes('/')) {
    return allFiles.some((f) => {
      const fl = f.toLowerCase();
      return /\.(png|jpe?g|pdf|eps|svg)$/i.test(fl) && (fl === base || fl.endsWith(`/${base}`) || fl.replace(/\.[^.]+$/, '').endsWith(`/${base}`) || fl.replace(/\.[^.]+$/, '') === base);
    });
  }
  return false;
}

/** Checks if `\frac`/`\binom` at `afterCmd` (index right after `\cmd`) has two valid TeX arguments. */
function hasTwoFracArgs(text: string, afterCmd: number): boolean {
  const len = text.length;
  const readArg = (pos: number): number => {
    let p = pos;
    while (p < len && (text[p] === ' ' || text[p] === '\t' || text[p] === '\r' || text[p] === '\n')) {
      // A blank line (\n\s*\n) breaks math/argument parsing.
      if (text[p] === '\n') {
        let q = p + 1;
        while (q < len && (text[q] === ' ' || text[q] === '\t')) q++;
        if (text[q] === '\n') return -1;
      }
      p++;
    }
    if (p >= len) return -1;
    const ch = text[p];
    if (ch === '{') {
      let depth = 1;
      p++;
      while (p < len && depth > 0) {
        if (text[p] === '\\') {
          p += 2;
          continue;
        }
        if (text[p] === '{') depth++;
        else if (text[p] === '}') depth--;
        p++;
      }
      return depth === 0 ? p : -1;
    }
    if (ch === '\\') {
      let q = p + 1;
      if (q < len && /[a-zA-Z@]/.test(text[q])) {
        while (q < len && /[a-zA-Z@]/.test(text[q])) q++;
        const sub = text.slice(p + 1, q);
        if (sub === 'end' || sub === 'right' || sub === 'left') return -1;
        return q;
      }
      return q < len ? q + 1 : -1;
    }
    if (/[a-zA-Z0-9]/.test(ch)) return p + 1;
    return -1;
  };
  const end1 = readArg(afterCmd);
  if (end1 === -1) return false;
  return readArg(end1) !== -1;
}

// ------------------------------------------------------------------ LaTeX Linter

type MathMode = 'text' | 'inline-math' | 'display-math';
type PendingArg = 'raw' | 'url-raw' | 'textbox' | 'mathbox' | 'def';

interface BraceFrame {
  pos: number;
  envDepth: number;
  kind: 'normal' | 'raw' | 'url-raw' | 'textbox' | 'mathbox' | 'def';
  /** The command's arguments still to come after this one, resumed when this brace closes. */
  rest?: PendingArg[];
  restAllowOpt?: boolean;
  prevMode?: MathMode;
  prevMathDelim?: string | null;
  prevMathOpenPos?: number;
  prevMathOpenEnvDepth?: number;
  prevScopeId?: number;
}

interface EnvFrame {
  name: string;
  from: number;
  to: number;
  line: number;
  mathBefore: MathMode;
  mathDelimBefore: string | null;
  mathOpenPosBefore: number;
  mathOpenEnvDepthBefore: number;
  scopeIdBefore: number;
}

export function lintLatex(text: string, opts: LintLatexOptions): LiveDiagnostic[] {
  const { filePath, symbols, symbolsLoaded, cursorPos } = opts;
  const lineStarts = buildLineStarts(text);
  const diags: LiveDiagnostic[] = [];
  const prescan = prescanLatex(text);
  const fileDir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
  const fileSet = new Set(symbols.files);
  const fileSetLower = new Set(symbols.files.map((f) => f.toLowerCase()));
  const knownLabels = new Set([...symbols.labels, ...prescan.localLabels.keys()]);
  const knownCitations = new Set([...symbols.citations, ...prescan.localBibitems]);
  const knownCustomCmds = new Set([...(symbols.commands ?? []), ...prescan.localCommands]);

  const checkPackages =
    prescan.docClass !== null &&
    STANDALONE_CLASSES.has(prescan.docClass) &&
    !prescan.hasPreambleIncludes;
  const hasBooktabs = prescan.packages.has('booktabs');
  const hasGraphicx =
    prescan.packages.has('graphicx') ||
    prescan.packages.has('graphics') ||
    prescan.packages.has('tikz') ||
    prescan.packages.has('pgfplots') ||
    prescan.packages.has('tcolorbox');
  const hasAmsmath = prescan.packages.has('amsmath') || prescan.packages.has('mathtools');
  // The underscore package makes "_" print as itself in text.
  const textUnderscoreOk = prescan.packages.has('underscore');
  // Infer path and figure key arguments for custom macros, keeping captions as prose.
  const macroArg = /\s*(?:\*\s*)?(?:\[[^\]]*\]\s*)?\{([^{}\n]+)\}/y;
  const delimitedUrl = /[ \t]*([^\s{\\])[^\n]*?\1/y;

  const pushDiag = (
    level: CompileEntry['level'],
    from: number,
    to: number,
    message: string,
    exact = true,
    fix?: QuickFix,
  ) => {
    diags.push({
      level,
      message,
      file: filePath,
      line: lineAt(lineStarts, from),
      content: '',
      from,
      to: Math.max(from, to),
      exact,
      ...(fix ? { fix } : {}),
    });
  };

  const isPrefixOfKnown = (name: string): boolean => {
    for (const c of CORE_COMMANDS) if (c.startsWith(name)) return true;
    for (const c of knownCustomCmds) if (c.startsWith(name)) return true;
    return false;
  };

  let inPreamble = prescan.hasDocStructure;
  let mode: MathMode = 'text';
  let mathDelim: string | null = null;
  let mathOpenPos = -1;
  let mathOpenEnvDepth = 0;
  let scopeSeq = 0;
  let currentScopeId = 0;

  const braceStack: BraceFrame[] = [];
  const envStack: EnvFrame[] = [];
  const leftStack: { pos: number; scopeId: number }[] = [];
  const seenLabels = new Map<string, number>();

  let rawDepth = 0;
  let urlRawDepth = 0;
  let defDepth = 0;
  let tikzDepth = 0;

  // Pending arguments from the most recent command (e.g. \href{raw}{normal}, \newcommand{\foo}[1]{def})
  let pendingArgQueue: PendingArg[] = [];
  let pendingAllowOpt = false;
  let pendingSkipNextCmdForDef = false;
  let pendingPlainDefParams = false;

  const closeMathScope = (scopeId: number) => {
    for (let k = leftStack.length - 1; k >= 0; k--) {
      if (leftStack[k].scopeId === scopeId) {
        const unclosed = leftStack.splice(k, 1)[0];
        pushDiag('error', unclosed.pos, unclosed.pos + 5, 'Unclosed "\\left" (missing "\\right")');
      }
    }
  };

  const isInAlignmentEnv = (): boolean => envStack.some((e) => ALIGNMENT_ENVS.has(e.name));

  const innermostEnv = (): string | null => (envStack.length ? envStack[envStack.length - 1].name : null);

  const inRawOrDef = () => rawDepth > 0 || defDepth > 0;
  const skipModeChecks = () => inPreamble || rawDepth > 0 || defDepth > 0 || tikzDepth > 0;

  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];

    // 1. Comments (outside \url / \href URL argument)
    if (ch === '%' && urlRawDepth === 0) {
      const nl = text.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }

    // 2. Newlines & blank-line reset for inline math
    if (ch === '\n') {
      let j = i + 1;
      while (j < len && (text[j] === ' ' || text[j] === '\t' || text[j] === '\r')) j++;
      if (j < len && text[j] === '\n') {
        pendingPlainDefParams = false;
        if (mode === 'inline-math' && !inRawOrDef()) {
          pushDiag('error', mathOpenPos, mathOpenPos + (mathDelim?.length ?? 1), `Unclosed inline math "${mathDelim ?? '$'}"`);
          closeMathScope(currentScopeId);
          mode = 'text';
          mathDelim = null;
          mathOpenPos = -1;
        }
      }
      i++;
      continue;
    }

    // 3. Whitespace (preserves pendingArgQueue)
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }

    // Optional `*` before pending command arguments (e.g. \newcommand*{\foo}{...}, \DeclareMathOperator*{...}{...})
    if (ch === '*' && pendingAllowOpt && pendingArgQueue.length > 0) {
      i++;
      continue;
    }

    // Optional [...] before pending command arguments (e.g. \includegraphics[width=...]{...}, \newcommand{\f}[1]{...})
    if (ch === '[' && pendingAllowOpt && pendingArgQueue.length > 0) {
      let depth = 1;
      let j = i + 1;
      while (j < len && depth > 0) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === '\n') {
          let k = j + 1;
          while (k < len && (text[k] === ' ' || text[k] === '\t')) k++;
          if (text[k] === '\n') break;
        }
        if (text[j] === '[') depth++;
        else if (text[j] === ']') depth--;
        j++;
      }
      if (depth === 0) {
        i = j;
        continue;
      }
    }

    // Skip single \cmd token immediately following \newcommand or \def
    if (pendingSkipNextCmdForDef && ch === '\\') {
      let j = i + 1;
      if (j < len && /[a-zA-Z@]/.test(text[j])) {
        while (j < len && /[a-zA-Z@]/.test(text[j])) j++;
      } else if (j < len) {
        j++;
      }
      pendingSkipNextCmdForDef = false;
      i = j;
      continue;
    }
    if (pendingPlainDefParams && ch !== '{') {
      // Consume \def parameter pattern (e.g. #1#2) until `{` begins the body
      i++;
      continue;
    }
    if (ch !== '{' && pendingArgQueue.length > 0 && !pendingSkipNextCmdForDef) {
      if (defDepth === 0) {
        pendingArgQueue = [];
        pendingAllowOpt = false;
      }
    }

    // 4. Braces `{` and `}`
    if (ch === '{') {
      pendingPlainDefParams = false;
      const nextKind = pendingArgQueue.shift() ?? 'normal';
      if (pendingArgQueue.length === 0) pendingAllowOpt = false;
      const frame: BraceFrame = { pos: i, envDepth: envStack.length, kind: nextKind };
      // Whatever is inside this argument must not use up the command's later arguments (\inputminted{lang}{file}).
      if (pendingArgQueue.length > 0 && !pendingSkipNextCmdForDef) {
        frame.rest = pendingArgQueue;
        frame.restAllowOpt = pendingAllowOpt;
        pendingArgQueue = [];
        pendingAllowOpt = false;
      }
      if (nextKind === 'raw') rawDepth++;
      else if (nextKind === 'url-raw') {
        rawDepth++;
        urlRawDepth++;
      } else if (nextKind === 'def') {
        defDepth++;
      } else if (nextKind === 'textbox' && mode !== 'text') {
        frame.prevMode = mode;
        frame.prevMathDelim = mathDelim;
        frame.prevMathOpenPos = mathOpenPos;
        frame.prevMathOpenEnvDepth = mathOpenEnvDepth;
        frame.prevScopeId = currentScopeId;
        mode = 'text';
        mathDelim = null;
        mathOpenPos = -1;
      } else if (nextKind === 'mathbox' && mode === 'text') {
        frame.prevMode = mode;
        frame.prevMathDelim = mathDelim;
        frame.prevMathOpenPos = mathOpenPos;
        frame.prevMathOpenEnvDepth = mathOpenEnvDepth;
        frame.prevScopeId = currentScopeId;
        mode = 'inline-math';
        mathDelim = 'ensuremath';
        mathOpenPos = i;
        mathOpenEnvDepth = envStack.length;
        currentScopeId = ++scopeSeq;
      }
      braceStack.push(frame);
      i++;
      continue;
    }

    if (ch === '}') {
      if (braceStack.length === 0) {
        pushDiag('error', i, i + 1, 'Extra closing brace "}"');
        i++;
        continue;
      }
      const top = braceStack.pop()!;
      if (top.rest) {
        pendingArgQueue = top.rest;
        pendingAllowOpt = top.restAllowOpt ?? false;
      }
      if (top.kind === 'raw') rawDepth--;
      else if (top.kind === 'url-raw') {
        rawDepth--;
        urlRawDepth--;
      } else if (top.kind === 'def') {
        defDepth--;
      } else if ((top.kind === 'textbox' || top.kind === 'mathbox') && top.prevMode !== undefined) {
        if (top.kind === 'mathbox') {
          closeMathScope(currentScopeId);
        } else if (mode === 'inline-math') {
          pushDiag('error', mathOpenPos, mathOpenPos + (mathDelim?.length ?? 1), `Unclosed inline math "${mathDelim ?? '$'}"`);
          closeMathScope(currentScopeId);
        }
        mode = top.prevMode;
        mathDelim = top.prevMathDelim ?? null;
        mathOpenPos = top.prevMathOpenPos ?? -1;
        mathOpenEnvDepth = top.prevMathOpenEnvDepth ?? 0;
        currentScopeId = top.prevScopeId ?? 0;
      }
      i++;
      continue;
    }

    // 5. Math dollars `$` and `$$`
    if (ch === '$') {
      if (inRawOrDef() || tikzDepth > 0) {
        i += text[i + 1] === '$' ? 2 : 1;
        continue;
      }
      if (text[i + 1] === '$') {
        if (mode === 'inline-math') {
          pushDiag('error', mathOpenPos, mathOpenPos + (mathDelim?.length ?? 1), `Unclosed inline math "${mathDelim ?? '$'}"`);
          closeMathScope(currentScopeId);
          mode = 'text';
          mathDelim = null;
          mathOpenPos = -1;
        } else if (mode === 'display-math' && mathDelim === '$$') {
          closeMathScope(currentScopeId);
          mode = 'text';
          mathDelim = null;
          mathOpenPos = -1;
        } else if (mode === 'display-math') {
          pushDiag('error', i, i + 2, 'Display math "$$" inside an existing math block');
        } else if (mode === 'text') {
          mode = 'display-math';
          mathDelim = '$$';
          mathOpenPos = i;
          mathOpenEnvDepth = envStack.length;
          currentScopeId = ++scopeSeq;
        }
        i += 2;
        continue;
      }
      if (mode === 'inline-math' && mathDelim === '$') {
        closeMathScope(currentScopeId);
        mode = 'text';
        mathDelim = null;
        mathOpenPos = -1;
      } else if (mode === 'display-math') {
        pushDiag('error', i, i + 1, '"$" inside display math mode (remove extra "$")');
      } else if (mode === 'inline-math' && mathDelim !== '$') {
        pushDiag('error', i, i + 1, `Mismatched "$" inside "${mathDelim}" math mode`);
      } else if (mode === 'text') {
        mode = 'inline-math';
        mathDelim = '$';
        mathOpenPos = i;
        mathOpenEnvDepth = envStack.length;
        currentScopeId = ++scopeSeq;
      }
      i++;
      continue;
    }

    // 6. Unescaped special characters outside math mode (`_`, `^`, `&`)
    if ((ch === '^' || (ch === '_' && !textUnderscoreOk)) && mode === 'text' && !skipModeChecks()) {
      pushDiag('error', i, i + 1, `Unescaped "${ch}" outside math mode (wrap in $...$ or write "\\${ch}")`, true, {
        label: `Escape as "\\${ch}"`,
        from: i,
        to: i + 1,
        insert: `\\${ch}`,
      });
      i++;
      continue;
    }

    if (ch === '&' && !skipModeChecks() && !isInAlignmentEnv()) {
      const env = innermostEnv();
      if (env === null || PROSE_NON_ALIGN_ENVS.has(env)) {
        pushDiag('error', i, i + 1, 'Unescaped "&" outside table or alignment (write "\\&" for a literal ampersand)', true, {
          label: 'Escape as "\\&"',
          from: i,
          to: i + 1,
          insert: '\\&',
        });
      }
      i++;
      continue;
    }

    // 7. Backslash sequences (`\\`, `\(`, `\)`, `\[`, `\]`, escaped chars, or `\command`)
    if (ch === '\\') {
      if (i + 1 >= len) {
        i++;
        continue;
      }
      const next = text[i + 1];

      // Non-alpha command or escaped symbol
      if (!/[a-zA-Z@]/.test(next)) {
        if (!inRawOrDef() && tikzDepth === 0) {
          if (next === '(') {
            if (mode !== 'text') {
              pushDiag('error', i, i + 2, 'Bad math environment delimiter: "\\(" inside active math mode');
            } else {
              mode = 'inline-math';
              mathDelim = '\\(';
              mathOpenPos = i;
              mathOpenEnvDepth = envStack.length;
              currentScopeId = ++scopeSeq;
            }
          } else if (next === ')') {
            if (mode === 'inline-math' && mathDelim === '\\(') {
              closeMathScope(currentScopeId);
              mode = 'text';
              mathDelim = null;
              mathOpenPos = -1;
            } else if (mode === 'display-math' && mathDelim === '\\[') {
              pushDiag('error', i, i + 2, 'Mismatched math delimiter: "\\[" closed by "\\)"');
              closeMathScope(currentScopeId);
              mode = 'text';
              mathDelim = null;
              mathOpenPos = -1;
            } else {
              pushDiag('error', i, i + 2, 'Extra "\\)" with no matching "\\("');
            }
          } else if (next === '[') {
            if (mode !== 'text') {
              pushDiag('error', i, i + 2, 'Bad math environment delimiter: "\\[" inside active math mode');
            } else {
              mode = 'display-math';
              mathDelim = '\\[';
              mathOpenPos = i;
              mathOpenEnvDepth = envStack.length;
              currentScopeId = ++scopeSeq;
            }
          } else if (next === ']') {
            if (mode === 'display-math' && mathDelim === '\\[') {
              closeMathScope(currentScopeId);
              mode = 'text';
              mathDelim = null;
              mathOpenPos = -1;
            } else if (mode === 'inline-math' && mathDelim === '\\(') {
              pushDiag('error', i, i + 2, 'Mismatched math delimiter: "\\(" closed by "\\]"');
              closeMathScope(currentScopeId);
              mode = 'text';
              mathDelim = null;
              mathOpenPos = -1;
            } else {
              pushDiag('error', i, i + 2, 'Extra "\\]" with no matching "\\["');
            }
          }
        }
        i += 2;
        continue;
      }

      // Named control word `\cmd`
      const cmdStart = i;
      let j = i + 1;
      while (j < len && /[a-zA-Z@]/.test(text[j])) j++;
      const cmd = text.slice(i + 1, j);
      const cmdEnd = j;

      // The url package also accepts delimiters, e.g. \path|fig_dir/plot_1.png|.
      if (cmd === 'path' || cmd === 'url' || cmd === 'nolinkurl') {
        delimitedUrl.lastIndex = cmdEnd;
        if (delimitedUrl.test(text)) {
          i = delimitedUrl.lastIndex;
          continue;
        }
      }

      // Inline \verb / \verb*
      if (cmd === 'verb') {
        let p = cmdEnd;
        if (p < len && text[p] === '*') p++;
        if (p >= len || text[p] === '\n') {
          pushDiag('error', cmdStart, p, '"\\verb" ended by end of line');
          i = p;
          continue;
        }
        const delim = text[p];
        const nl = text.indexOf('\n', p + 1);
        const closeIdx = text.indexOf(delim, p + 1);
        if (closeIdx === -1 || (nl !== -1 && closeIdx > nl)) {
          pushDiag('error', cmdStart, p + 1, '"\\verb" ended by end of line');
          i = nl === -1 ? len : nl;
        } else {
          i = closeIdx + 1;
        }
        continue;
      }

      // TeX's \input without braces: the file name runs to the next space (\input chap_1)
      if (cmd === 'input') {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p > cmdEnd && p < len && !/[{\\\s%]/.test(text[p])) {
          while (p < len && !/[\s%]/.test(text[p])) p++;
          i = p;
          continue;
        }
      }

      // Inline \lstinline[...]delim...delim or \lstinline[...]{...}, and \mintinline[...]{lang}delim...delim
      if (cmd === 'lstinline' || cmd === 'mintinline') {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < len && text[p] === '[') {
          const endOpt = text.indexOf(']', p + 1);
          if (endOpt !== -1) p = endOpt + 1;
          while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        }
        if (cmd === 'mintinline' && p < len && text[p] === '{') {
          const endLang = text.indexOf('}', p + 1);
          if (endLang !== -1) p = endLang + 1;
          while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        }
        if (p < len && text[p] === '{') {
          let depth = 1;
          p++;
          while (p < len && depth > 0) {
            if (text[p] === '\\') { p += 2; continue; }
            if (text[p] === '{') depth++;
            else if (text[p] === '}') depth--;
            p++;
          }
          i = p;
        } else if (p < len && text[p] !== '\n') {
          const delim = text[p];
          const closeIdx = text.indexOf(delim, p + 1);
          const nl = text.indexOf('\n', p + 1);
          i = closeIdx !== -1 && (nl === -1 || closeIdx < nl) ? closeIdx + 1 : (nl === -1 ? len : nl);
        } else {
          i = cmdEnd;
        }
        continue;
      }

      // Check unknown command typos (skip internal `@` macros, definitions, raw args, and active prefix typing)
      if (
        !inRawOrDef() &&
        !cmd.includes('@') &&
        !CORE_COMMANDS.has(cmd) &&
        !Object.hasOwn(RAW_ARG_COUNTS, cmd) &&
        !knownCustomCmds.has(cmd) &&
        !(cursorPos === cmdEnd && isPrefixOfKnown(cmd))
      ) {
        const suggestion = suggestCommand(cmd);
        if (suggestion) {
          pushDiag('error', cmdStart, cmdEnd, `Unknown command "\\${cmd}" — did you mean "\\${suggestion}"?`, true, {
            label: `Change to "\\${suggestion}"`,
            from: cmdStart + 1,
            to: cmdEnd,
            insert: suggestion,
          });
        }
      }

      // `\begin{env}` and `\end{env}`
      if ((cmd === 'begin' || cmd === 'end') && !inRawOrDef()) {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < len && text[p] === '{') {
          const closeBrace = text.indexOf('}', p + 1);
          const nl = text.indexOf('\n', p + 1);
          if (closeBrace !== -1 && (nl === -1 || closeBrace < nl)) {
            const envName = text.slice(p + 1, closeBrace).trim();
            const envTokenEnd = closeBrace + 1;

            if (!envName) {
              pushDiag('error', p, envTokenEnd, 'Empty environment name');
              i = envTokenEnd;
              continue;
            }

            if (cmd === 'begin') {
              if (!KNOWN_ENVS.has(envName) && !prescan.localEnvs.has(envName)) {
                const envSugg = suggestEnv(envName);
                if (envSugg) {
                  pushDiag('error', p + 1, closeBrace, `Unknown environment "${envName}" — did you mean "${envSugg}"?`, true, {
                    label: `Change to "${envSugg}"`,
                    from: p + 1,
                    to: closeBrace,
                    insert: envSugg,
                  });
                }
              }

              if (checkPackages && AMSMATH_ENVS.has(envName) && !hasAmsmath) {
                pushDiag('error', cmdStart, envTokenEnd, `"\\begin{${envName}}" requires \\usepackage{amsmath}`, true, {
                  label: 'Add \\usepackage{amsmath}',
                  addPackage: 'amsmath',
                });
              }

              if (envName === 'document') inPreamble = false;

              if (VERBATIM_ENVS.has(envName)) {
                const endRe = new RegExp(`\\\\end\\s*\\{${escapeRe(envName)}\\}`, 'g');
                endRe.lastIndex = envTokenEnd;
                const endM = endRe.exec(text);
                if (!endM) {
                  pushDiag('error', cmdStart, envTokenEnd, `Unclosed environment "\\begin{${envName}}"`);
                  i = len;
                } else {
                  i = endM.index + endM[0].length;
                }
                continue;
              }

              // Check required `{cols}` argument on tabular/array environments
              let nextPos = envTokenEnd;
              if (envName === 'tabular' || envName === 'array' || envName === 'tabular*' || envName === 'tabularx' || envName === 'longtable') {
                let q = envTokenEnd;
                const skipWs = () => {
                  while (q < len) {
                    const c = text[q];
                    if (c === ' ' || c === '\t' || c === '\r') {
                      q++;
                    } else if (c === '%') {
                      const nlPos = text.indexOf('\n', q);
                      if (nlPos === -1) { q = len; break; }
                      q = nlPos;
                    } else if (c === '\n') {
                      let k = q + 1;
                      while (k < len && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k++;
                      if (k < len && text[k] === '\n') break;
                      q++;
                    } else {
                      break;
                    }
                  }
                };
                skipWs();
                if (envName === 'tabular*' || envName === 'tabularx') {
                  if (q < len && text[q] === '{') {
                    const widthOpen = q;
                    let d = 1;
                    q++;
                    while (q < len && d > 0) {
                      if (text[q] === '\\') { q += 2; continue; }
                      if (text[q] === '%') {
                        const nl = text.indexOf('\n', q);
                        q = nl === -1 ? len : nl + 1;
                        continue;
                      }
                      if (text[q] === '{') d++;
                      else if (text[q] === '}') d--;
                      q++;
                    }
                    if (d === 0) skipWs();
                    else {
                      pushDiag('error', widthOpen, widthOpen + 1, 'Unclosed brace "{"');
                      nextPos = q;
                      q = -1;
                    }
                  } else {
                    pushDiag('error', cmdStart, envTokenEnd, `Missing width and column specification "{...}" after "\\begin{${envName}}"`);
                    q = -1;
                  }
                }
                if (q !== -1) {
                  if (q < len && text[q] === '[') {
                    const endOpt = text.indexOf(']', q + 1);
                    if (endOpt !== -1) {
                      q = endOpt + 1;
                      skipWs();
                    }
                  }
                  if (q < len && text[q] === '{') {
                    // Skip {cols} safely as raw so >{$} / <{$} / @{_} never raise false errors
                    const colsOpen = q;
                    let d = 1;
                    q++;
                    while (q < len && d > 0) {
                      if (text[q] === '\\') { q += 2; continue; }
                      if (text[q] === '%') {
                        const nl = text.indexOf('\n', q);
                        q = nl === -1 ? len : nl + 1;
                        continue;
                      }
                      if (text[q] === '{') d++;
                      else if (text[q] === '}') d--;
                      q++;
                    }
                    if (d === 0) nextPos = q;
                    else {
                      pushDiag('error', colsOpen, colsOpen + 1, 'Unclosed brace "{"');
                      nextPos = q;
                    }
                  } else {
                    pushDiag('error', cmdStart, envTokenEnd, `Missing column specification "{...}" after "\\begin{${envName}}"`);
                  }
                }
              }

              envStack.push({
                name: envName,
                from: cmdStart,
                to: envTokenEnd,
                line: lineAt(lineStarts, cmdStart),
                mathBefore: mode,
                mathDelimBefore: mathDelim,
                mathOpenPosBefore: mathOpenPos,
                mathOpenEnvDepthBefore: mathOpenEnvDepth,
                scopeIdBefore: currentScopeId,
              });
              if (TIKZ_ENVS.has(envName)) tikzDepth++;
              if (DISPLAY_MATH_ENVS.has(envName)) {
                mode = 'display-math';
                mathDelim = envName;
                mathOpenPos = cmdStart;
                mathOpenEnvDepth = envStack.length;
                currentScopeId = ++scopeSeq;
              } else if (INLINE_MATH_ENVS.has(envName)) {
                mode = 'inline-math';
                mathDelim = envName;
                mathOpenPos = cmdStart;
                mathOpenEnvDepth = envStack.length;
                currentScopeId = ++scopeSeq;
              }
              if (ENV_RAW_ARG_COUNTS[envName]) {
                pendingArgQueue = Array.from({ length: ENV_RAW_ARG_COUNTS[envName] }, () => 'raw');
                pendingAllowOpt = true;
              }
              i = nextPos;
              continue;
            }

            // cmd === 'end'
            const popUnclosedInEnv = (closedDepth: number) => {
              while (braceStack.length > 0 && braceStack[braceStack.length - 1].envDepth >= closedDepth) {
                const unclosed = braceStack.pop()!;
                if (unclosed.kind === 'raw') rawDepth--;
                else if (unclosed.kind === 'url-raw') { rawDepth--; urlRawDepth--; }
                else if (unclosed.kind === 'def') defDepth--;
                else if ((unclosed.kind === 'textbox' || unclosed.kind === 'mathbox') && unclosed.prevMode !== undefined) {
                  mode = unclosed.prevMode;
                  mathDelim = unclosed.prevMathDelim ?? null;
                  mathOpenPos = unclosed.prevMathOpenPos ?? -1;
                  mathOpenEnvDepth = unclosed.prevMathOpenEnvDepth ?? 0;
                  currentScopeId = unclosed.prevScopeId ?? 0;
                }
                pushDiag('error', unclosed.pos, unclosed.pos + 1, 'Unclosed brace "{"');
              }
              if (mode === 'inline-math' && mathOpenEnvDepth >= closedDepth) {
                pushDiag('error', mathOpenPos, mathOpenPos + (mathDelim?.length ?? 1), `Unclosed inline math "${mathDelim ?? '$'}"`);
                closeMathScope(currentScopeId);
                mode = 'text';
                mathDelim = null;
                mathOpenPos = -1;
              }
            };

            const closeFrame = (closed: EnvFrame) => {
              popUnclosedInEnv(envStack.length + 1);
              if (TIKZ_ENVS.has(closed.name)) tikzDepth--;
              if (DISPLAY_MATH_ENVS.has(closed.name) || INLINE_MATH_ENVS.has(closed.name)) {
                closeMathScope(currentScopeId);
                mode = closed.mathBefore;
                mathDelim = closed.mathDelimBefore;
                mathOpenPos = closed.mathOpenPosBefore;
                mathOpenEnvDepth = closed.mathOpenEnvDepthBefore;
                currentScopeId = closed.scopeIdBefore;
              }
            };

            const matchIdx = (() => {
              for (let k = envStack.length - 1; k >= 0; k--) {
                if (envStack[k].name === envName) return k;
              }
              return -1;
            })();

            if (matchIdx !== -1) {
              while (envStack.length - 1 > matchIdx) {
                const unclosedEnv = envStack.pop()!;
                closeFrame(unclosedEnv);
                pushDiag('error', unclosedEnv.from, unclosedEnv.to, `Unclosed environment "\\begin{${unclosedEnv.name}}"`, true, {
                  label: `Insert "\\end{${unclosedEnv.name}}"`,
                  from: cmdStart,
                  to: cmdStart,
                  insert: `\\end{${unclosedEnv.name}}\n`,
                });
              }
              closeFrame(envStack.pop()!);
            } else if (envStack.length > 0 && envStack[envStack.length - 1].name !== 'document') {
              const topEnv = envStack.pop()!;
              closeFrame(topEnv);
              pushDiag(
                'error',
                cmdStart,
                envTokenEnd,
                `Environment "\\begin{${topEnv.name}}" (line ${topEnv.line}) ended by "\\end{${envName}}"`,
                true,
                {
                  label: `Change to "\\end{${topEnv.name}}"`,
                  from: p + 1,
                  to: closeBrace,
                  insert: topEnv.name,
                },
              );
            } else {
              pushDiag('error', cmdStart, envTokenEnd, `Unmatched "\\end{${envName}}"`);
            }

            i = envTokenEnd;
            continue;
          }
        }
      }

      // `\left` / `\right` checks
      if (cmd === 'left' && !inRawOrDef() && tikzDepth === 0) {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < len && text[p] === '{') {
          pushDiag('error', cmdStart, p + 1, 'Use "\\left\\{" instead of "\\left{"', true, {
            label: 'Change to "\\left\\{"',
            from: cmdStart,
            to: p + 1,
            insert: '\\left\\{',
          });
          leftStack.push({ pos: cmdStart, scopeId: currentScopeId });
          i = p + 1;
          continue;
        }
        leftStack.push({ pos: cmdStart, scopeId: currentScopeId });
        i = cmdEnd;
        continue;
      }

      if (cmd === 'right' && !inRawOrDef() && tikzDepth === 0) {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        let matched = false;
        for (let k = leftStack.length - 1; k >= 0; k--) {
          if (leftStack[k].scopeId === currentScopeId) {
            leftStack.splice(k, 1);
            matched = true;
            break;
          }
        }
        if (!matched) {
          pushDiag('error', cmdStart, cmdEnd, 'Extra "\\right" with no matching "\\left"');
        }
        if (p < len && text[p] === '}') {
          pushDiag('error', cmdStart, p + 1, 'Use "\\right\\}" instead of "\\right}"', true, {
            label: 'Change to "\\right\\}"',
            from: cmdStart,
            to: p + 1,
            insert: '\\right\\}',
          });
          i = p + 1;
          continue;
        }
        i = cmdEnd;
        continue;
      }

      // Mode-dependent semantic checks
      if (!skipModeChecks()) {
        if (cmd === 'item') {
          const env = innermostEnv();
          if (env !== null && NO_ITEM_ENVS.has(env)) {
            pushDiag('error', cmdStart, cmdEnd, '"\\item" outside a list environment (itemize, enumerate, description)');
          }
        }

        if (mode === 'text' && MATH_ONLY_CMDS.has(cmd)) {
          pushDiag('error', cmdStart, cmdEnd, `"\\${cmd}" requires math mode ($...$)`);
        }

        if (mode !== 'text' && FRAC_LIKE_CMDS.has(cmd)) {
          if (!hasTwoFracArgs(text, cmdEnd)) {
            pushDiag('error', cmdStart, cmdEnd, `"\\${cmd}" requires two arguments: \\${cmd}{num}{den}`);
          }
        }

        if (checkPackages) {
          if (BOOKTABS_CMDS.has(cmd) && !hasBooktabs) {
            pushDiag('error', cmdStart, cmdEnd, `"\\${cmd}" requires \\usepackage{booktabs}`, true, {
              label: 'Add \\usepackage{booktabs}',
              addPackage: 'booktabs',
            });
          } else if (cmd === 'includegraphics' && !hasGraphicx) {
            pushDiag('error', cmdStart, cmdEnd, '"\\includegraphics" requires \\usepackage{graphicx}', true, {
              label: 'Add \\usepackage{graphicx}',
              addPackage: 'graphicx',
            });
          } else if (cmd === 'eqref' && !hasAmsmath) {
            pushDiag('error', cmdStart, cmdEnd, '"\\eqref" requires \\usepackage{amsmath}', true, {
              label: 'Add \\usepackage{amsmath}',
              addPackage: 'amsmath',
            });
          }
        }
      }

      // Single-line brace argument checks (files, labels, refs, citations)
      if (!inRawOrDef() && defDepth === 0) {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < len && text[p] === '*') {
          p++;
          while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        }
        // Optional [...] before single brace argument
        if (p < len && text[p] === '[') {
          const endOpt = text.indexOf(']', p + 1);
          const nl = text.indexOf('\n', p + 1);
          if (endOpt !== -1 && (nl === -1 || endOpt < nl)) {
            p = endOpt + 1;
            while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
          }
        }
        if (p < len && text[p] === '{') {
          const closeBrace = text.indexOf('}', p + 1);
          const nl = text.indexOf('\n', p + 1);
          if (closeBrace !== -1 && (nl === -1 || closeBrace < nl)) {
            const arg = text.slice(p + 1, closeBrace);
            const argFrom = p + 1;
            const argTo = closeBrace;
            const cursorInside = cursorPos !== undefined && cursorPos >= argFrom && cursorPos <= argTo;

            if (!arg.includes('\\') && !arg.includes('#')) {
              if (cmd === 'label') {
                const key = arg.trim();
                if (key) {
                  const lineNo = lineAt(lineStarts, cmdStart);
                  const prevLine = seenLabels.get(key);
                  if (prevLine !== undefined) {
                    pushDiag('warning', argFrom, argTo, `Duplicate label "${key}" (first defined on line ${prevLine})`);
                  } else {
                    seenLabels.set(key, lineNo);
                  }
                }
              } else if (REF_CMDS.has(cmd) && symbolsLoaded && !cursorInside) {
                const keys = cmd === 'cref' || cmd === 'Cref' ? arg.split(',') : [arg];
                for (const rawKey of keys) {
                  const key = rawKey.trim();
                  if (key && !knownLabels.has(key)) {
                    pushDiag('warning', argFrom, argTo, `Undefined reference "${key}"`);
                  }
                }
              } else if (
                CITE_CMDS.has(cmd) &&
                symbolsLoaded &&
                !cursorInside &&
                (symbols.citations.length > 0 || prescan.localBibitems.size > 0 || prescan.hasBibCommand)
              ) {
                for (const rawKey of arg.split(',')) {
                  const key = rawKey.trim();
                  if (key && key !== '*' && !knownCitations.has(key)) {
                    pushDiag('warning', argFrom, argTo, `Citation "${key}" not found in bibliography`);
                  }
                }
              } else if (symbolsLoaded && symbols.files.length > 0 && !cursorInside) {
                if (cmd === 'input' || cmd === 'include' || cmd === 'subfile') {
                  if (!resolveTexInput(arg, fileDir, fileSet)) {
                    pushDiag('error', argFrom, argTo, `File "${arg.trim()}" not found in project`);
                  }
                } else if (cmd === 'bibliography' || cmd === 'addbibresource') {
                  for (const rawBib of arg.split(',')) {
                    const b = rawBib.trim();
                    if (b && !resolveBibFile(b, fileDir, fileSet)) {
                      pushDiag('error', argFrom, argTo, `Bibliography file "${b}" not found in project`);
                    }
                  }
                } else if (cmd === 'includegraphics') {
                  if (!resolveImageTarget(arg, fileDir, prescan.graphicsPaths, fileSetLower, symbols.files)) {
                    pushDiag('error', argFrom, argTo, `Image "${arg.trim()}" not found in project`);
                  }
                }
              }
            }
          }
        }
      }

      // Queue special brace scopes for upcoming `{...}` arguments
      if (DEF_CMDS_1_BODY.has(cmd)) {
        let p = cmdEnd;
        if (p < len && text[p] === '*') p++;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        pendingSkipNextCmdForDef = p < len && text[p] === '\\';
        pendingArgQueue = pendingSkipNextCmdForDef ? ['def'] : ['raw', 'def'];
        pendingAllowOpt = true;
      } else if (DEF_CMDS_2_BODY.has(cmd)) {
        pendingArgQueue = ['raw', 'def', 'def'];
        pendingAllowOpt = true;
      } else if (DELIM_DEF_CMDS.has(cmd)) {
        let p = cmdEnd;
        if (p < len && text[p] === '*') p++;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        pendingSkipNextCmdForDef = p < len && text[p] === '\\';
        pendingArgQueue = pendingSkipNextCmdForDef ? ['def', 'def'] : ['raw', 'def', 'def'];
        pendingAllowOpt = true;
      } else if (PLAIN_DEF_CMDS.has(cmd)) {
        pendingSkipNextCmdForDef = true;
        pendingPlainDefParams = true;
        pendingArgQueue = ['def'];
        pendingAllowOpt = false;
      } else if (cmd === 'newtheorem') {
        pendingArgQueue = ['raw', 'raw'];
        pendingAllowOpt = true;
      } else if (Object.hasOwn(RAW_ARG_COUNTS, cmd)) {
        const kind = URL_RAW_CMDS.has(cmd) ? 'url-raw' : 'raw';
        pendingArgQueue = Array.from({ length: RAW_ARG_COUNTS[cmd] }, () => kind);
        pendingAllowOpt = true;
      } else if (cmd === 'ensuremath' && mode === 'text') {
        pendingArgQueue = ['mathbox'];
        pendingAllowOpt = true;
      } else if (TEXTBOX_CMDS.has(cmd) && mode !== 'text') {
        pendingArgQueue = ['textbox'];
        pendingAllowOpt = true;
      } else if (cmd === 'let') {
        pendingSkipNextCmdForDef = true;
        pendingArgQueue = [];
        pendingAllowOpt = false;
      } else if (!CORE_COMMANDS.has(cmd) && !inRawOrDef()) {
        macroArg.lastIndex = cmdEnd;
        const arg = macroArg.exec(text)?.[1].trim();
        if (arg && /^(?:fig(?:ure)?:\S+|\S+\/\S+|.+\.(?:png|jpe?g|pdf|svg|eps|tex|bib))$/i.test(arg)) {
          pendingArgQueue = ['raw'];
          pendingAllowOpt = true;
        }
      }

      i = cmdEnd;
      continue;
    }

    i++;
  }

  // EOF checks
  if (mode === 'inline-math' || mode === 'display-math') {
    if (mathDelim === '$' || mathDelim === '\\(' || mathDelim === '\\[' || mathDelim === '$$') {
      pushDiag('error', mathOpenPos, mathOpenPos + mathDelim.length, `Unclosed math delimiter "${mathDelim}"`);
      closeMathScope(currentScopeId);
    }
  }
  while (leftStack.length > 0) {
    const unclosed = leftStack.pop()!;
    pushDiag('error', unclosed.pos, unclosed.pos + 5, 'Unclosed "\\left" (missing "\\right")');
  }
  while (braceStack.length > 0) {
    const unclosed = braceStack.pop()!;
    pushDiag('error', unclosed.pos, unclosed.pos + 1, 'Unclosed brace "{"');
  }
  const docEndMatch = /^[^%\n]*\\end\{document\}/m.exec(text);
  const endInsertPos = docEndMatch ? docEndMatch.index : len;
  const prefixNl = endInsertPos > 0 && text[endInsertPos - 1] !== '\n' ? '\n' : '';
  while (envStack.length > 0) {
    const unclosed = envStack.pop()!;
    pushDiag('error', unclosed.from, unclosed.to, `Unclosed environment "\\begin{${unclosed.name}}"`, true, {
      label: `Insert "\\end{${unclosed.name}}"`,
      from: endInsertPos,
      to: endInsertPos,
      insert: `${prefixNl}\\end{${unclosed.name}}\n`,
    });
  }

  return diags;
}

// ------------------------------------------------------------------ BibTeX Linter

const NON_KEY_BIB_TYPES = new Set(['string', 'preamble', 'comment']);

export function lintBib(text: string, filePath: string): LiveDiagnostic[] {
  const lineStarts = buildLineStarts(text);
  const diags: LiveDiagnostic[] = [];
  const pushDiag = (level: CompileEntry['level'], from: number, to: number, message: string, fix?: QuickFix) => {
    diags.push({
      level,
      message,
      file: filePath,
      line: lineAt(lineStarts, from),
      content: '',
      from,
      to: Math.max(from, to),
      exact: true,
      ...(fix ? { fix } : {}),
    });
  };

  const stack: { ch: '{' | '('; pos: number }[] = [];
  const seenKeys = new Map<string, number>();
  let inQuotes = false;
  let expectingKeyHeader = false;
  let headerStart = -1;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Comments outside any entry
    if (ch === '%' && stack.length === 0) {
      const nl = text.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }

    if (inQuotes) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') inQuotes = false;
      i++;
      continue;
    }

    if (ch === '@' && stack.length === 0) {
      let j = i + 1;
      while (j < text.length && /[a-zA-Z]/.test(text[j])) j++;
      const entryType = text.slice(i + 1, j).toLowerCase();
      while (j < text.length && /\s/.test(text[j])) j++;
      if (j < text.length && (text[j] === '{' || text[j] === '(')) {
        const openCh = text[j] as '{' | '(';
        stack.push({ ch: openCh, pos: j });
        if (entryType && !NON_KEY_BIB_TYPES.has(entryType)) {
          expectingKeyHeader = true;
          headerStart = j + 1;
        }
        i = j + 1;
        continue;
      }
    }

    if (expectingKeyHeader && stack.length === 1) {
      const closeExpected = stack[0].ch === '{' ? '}' : ')';
      if (ch === ',') {
        const key = text.slice(headerStart, i).trim();
        if (!key) {
          pushDiag('error', headerStart, i + 1, 'Missing citation key before ","');
        } else {
          const lineNo = lineAt(lineStarts, headerStart);
          const prev = seenKeys.get(key);
          if (prev !== undefined) {
            pushDiag('warning', headerStart, i, `Duplicate citation key "${key}" (first defined on line ${prev})`);
          } else {
            seenKeys.set(key, lineNo);
          }
        }
        expectingKeyHeader = false;
        i++;
        continue;
      }
      if (ch === '\n' || ch === '=' || ch === closeExpected) {
        const raw = text.slice(headerStart, i).trim();
        if (raw) {
          const keyEnd = headerStart + text.slice(headerStart, i).trimEnd().length;
          pushDiag('error', headerStart, i, `Missing comma after citation key "${raw}"`, {
            label: 'Insert ","',
            from: keyEnd,
            to: keyEnd,
            insert: ',',
          });
          if (!seenKeys.has(raw)) seenKeys.set(raw, lineAt(lineStarts, headerStart));
        }
        expectingKeyHeader = false;
      }
    }

    if (ch === '"' && stack.length > 0) {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === '{') {
      stack.push({ ch: '{', pos: i });
      i++;
      continue;
    }

    if (ch === '}') {
      if (stack.length === 0) {
        pushDiag('error', i, i + 1, 'Extra closing brace "}"');
      } else if (stack[stack.length - 1].ch !== '{') {
        pushDiag('error', i, i + 1, 'Mismatched "}" closing "("');
        stack.pop();
      } else {
        stack.pop();
      }
      if (stack.length === 0) expectingKeyHeader = false;
      i++;
      continue;
    }

    if (ch === ')' && stack.length > 0 && stack[stack.length - 1].ch === '(' && stack.length === 1) {
      stack.pop();
      expectingKeyHeader = false;
      i++;
      continue;
    }

    i++;
  }

  while (stack.length > 0) {
    const unclosed = stack.pop()!;
    pushDiag('error', unclosed.pos, unclosed.pos + 1, `Unclosed "${unclosed.ch}"`);
  }

  return diags;
}
