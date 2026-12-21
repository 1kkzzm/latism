/**
 * Fast, context-aware live linter for LaTeX (.tex) and BibTeX (.bib) sources.
 *
 * Runs purely in-memory on the active file so structural errors, math delimiter mismatches,
 * unescaped specials outside math/tables, command/env typos, missing project files/packages,
 * and undefined/duplicate labels or citations show up immediately while editing.
 *
 * It must stay quiet about documents TeX accepts: macros defined in the project are read (texdefs.ts) so
 * their arguments are checked in the mode TeX sets them in, and arguments of commands it does not know
 * are not checked at all.
 */
import type { CompileEntry } from '../api';
import type { ProjectSymbols } from './latex';
import {
  ALIGNMENT_ENVS,
  DISPLAY_MATH_ENVS,
  INLINE_MATH_ENVS,
  MATH_ONLY_CMDS,
  RAW_ARG_COUNTS,
  TEXTBOX_ARGS,
  TEXTBOX_CMDS,
  TIKZ_ENVS,
  URL_RAW_CMDS,
  VERBATIM_ENVS,
  analyzeDefs,
  extractDefs,
  matchBrace,
  type MacroSig,
  type TexDefs,
} from './texdefs';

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
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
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

const isLetter = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 64;
const isExplLetter = (c: number) => isLetter(c) || c === 95 || c === 58;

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
    const pct = line.indexOf('%');
    if (pct === -1) continue;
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

const PROSE_NON_ALIGN_ENVS = new Set([
  'document', 'itemize', 'enumerate', 'description',
  'figure', 'figure*', 'table', 'table*', 'center', 'flushleft', 'flushright',
  'minipage', 'quote', 'quotation', 'verse', 'abstract', 'titlepage',
  'frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column',
  'theorem', 'proof', 'lemma', 'proposition', 'corollary', 'definition', 'remark',
  'example', 'tcolorbox', 'subfigure', 'equation', 'equation*', 'gather', 'gather*',
  'multline', 'multline*',
]);

/** Environments where a bare `\item` is an error, unless a list is open around them. */
const NO_ITEM_ENVS = new Set(['document', 'abstract', 'figure', 'figure*', 'table', 'table*', 'center', 'titlepage']);

const BOOKTABS_CMDS = new Set(['toprule', 'midrule', 'bottomrule', 'cmidrule']);
const AMSMATH_ENVS = new Set(['align', 'align*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'gather', 'gather*', 'multline', 'multline*']);
const FRAC_LIKE_CMDS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom']);

const DEF_CMDS_1_BODY = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'DeclareMathOperator',
  'newrobustcmd', 'renewrobustcmd', 'providerobustcmd', 'algnewcommand', 'algrenewcommand',
]);
const XPARSE_CMDS = new Set([
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'NewExpandableDocumentCommand', 'DeclareExpandableDocumentCommand',
]);
const DEF_CMDS_2_BODY = new Set(['newenvironment', 'renewenvironment', 'lstnewenvironment']);
const XPARSE_ENVS = new Set([
  'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'ProvideDocumentEnvironment', 'DeclareDocumentEnvironment',
]);
const DELIM_DEF_CMDS = new Set(['DeclarePairedDelimiter', 'DeclarePairedDelimiterX']);
const PLAIN_DEF_CMDS = new Set(['def', 'gdef', 'edef', 'xdef']);
/** Definers whose arguments are all definition code (options with `#1`, environment names, ...). */
const DEF_ALL_ARGS = new Set([
  'newtcolorbox', 'renewtcolorbox', 'NewTColorBox', 'DeclareTColorBox', 'RenewTColorBox', 'newtcbtheorem',
  'newtcblisting', 'renewtcblisting', 'NewTCBListing', 'DeclareTCBListing', 'NewTotalTCBox', 'DeclareTotalTCBox',
  'DefineVerbatimEnvironment', 'RecustomVerbatimEnvironment', 'CustomVerbatimEnvironment', 'newmdenv',
  'declaretheorem', 'newfloat', 'newtheoremstyle', 'NewCommandCopy', 'RenewCommandCopy', 'DeclareCommandCopy',
  'newmintinline', 'newmint', 'pretocmd', 'apptocmd', 'patchcmd', 'xpatchcmd', 'AtBeginEnvironment',
  'AtEndEnvironment', 'AtBeginDocument', 'AtEndDocument', 'AtEndPreamble', 'BeforeBeginEnvironment',
  'AfterEndEnvironment', 'renewbibmacro', 'newbibmacro', 'DeclareFieldFormat', 'DeclareNameAlias',
  'addtokomafont', 'setkomafont', 'titleformat', 'titlespacing', 'SetKwFunction', 'SetKwProg', 'SetKw',
]);

/** Commands inside whose `{...}` arguments `&` separates cells. */
const AMP_OK_CMDS = new Set([
  'xymatrix', 'matrix', 'pmatrix', 'bordermatrix', 'cases', 'halign', 'valign', 'ialign', 'csvreader',
  'csvloop', 'DTLforeach', 'tikz', 'diagram', 'xy', 'shortstack', 'tabular', 'array',
]);

const KNOWN_ENVS = new Set([
  ...VERBATIM_ENVS, ...DISPLAY_MATH_ENVS, ...INLINE_MATH_ENVS, ...ALIGNMENT_ENVS, ...TIKZ_ENVS,
  'itemize', 'enumerate', 'description', 'figure', 'figure*', 'table', 'table*', 'gathered', 'lgathered',
  'rgathered', 'multlined', 'subequations', 'center', 'flushleft', 'flushright', 'Center', 'FlushLeft',
  'FlushRight', 'minipage', 'quote', 'quotation', 'verse', 'abstract', 'titlepage', 'document',
  'frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column', 'onlyenv', 'overlayarea', 'overprint',
  'theorem', 'proof', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'example', 'exercise',
  'solution', 'problem', 'claim', 'conjecture', 'notation', 'note', 'fact', 'observation', 'assumption',
  'subfigure', 'subtable', 'wrapfigure', 'wraptable', 'sidewaysfigure', 'sidewaystable', 'landscape',
  'appendices', 'SCfigure', 'SCtable', 'multicols', 'multicols*', 'adjustbox', 'framed', 'shaded', 'mdframed',
  'tcolorbox', 'tcbraster', 'tcbitemize', 'algorithm', 'algorithm*', 'algorithmic', 'algorithm2e',
  'procedure', 'function', 'thebibliography', 'list', 'trivlist', 'enumerate*', 'itemize*', 'description*',
  'compactitem', 'compactenum', 'compactdesc', 'inparaenum', 'inparaitem', 'asparaenum', 'asparaitem',
  'tasks', 'questions', 'parts', 'choices', 'checkboxes', 'oneparchoices', 'solution', 'letter', 'otherlanguage',
  'otherlanguage*', 'hyphenrules', 'preview', 'standalone', 'cvitems', 'cventries', 'spacing', 'singlespace',
  'onehalfspace', 'doublespace', 'singlespacing', 'small', 'footnotesize', 'scriptsize', 'tiny', 'large',
  'Large', 'normalsize', 'bfseries', 'itshape', 'sloppypar', 'minted', 'savenotes', 'threeparttable',
  'tablenotes', 'refsection', 'refsegment', 'keywords', 'acknowledgments', 'acknowledgements', 'IEEEkeywords',
  'IEEEbiography', 'biography', 'CCSXML', 'figure', 'picture', 'lrbox', 'boxedminipage', 'fullwidth',
  'marginfigure', 'margintable', 'textblock', 'textblock*', 'turn', 'rotate', 'sideways', 'pgfonlayer',
  'Proof', 'proof*', 'theorem*', 'lemma*', 'definition*', 'remark*', 'example*', 'corollary*', 'proposition*',
]);

/**
 * Commands the typo check suggests, and whose arguments are checked like normal text. Everything here is a
 * real LaTeX command, so it is never reported as unknown.
 */
const CORE_COMMANDS = new Set([
  ...MATH_ONLY_CMDS,
  ...TEXTBOX_CMDS,
  ...Object.keys(RAW_ARG_COUNTS),
  ...DEF_CMDS_1_BODY,
  ...XPARSE_CMDS,
  ...DEF_CMDS_2_BODY,
  ...XPARSE_ENVS,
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
  'underline', 'bfseries', 'itshape', 'ttfamily', 'rmfamily', 'sffamily', 'scshape', 'upshape', 'slshape', 'mdseries', 'normalfont',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'centering', 'raggedright', 'raggedleft', 'noindent', 'indent', 'newline', 'linebreak', 'nolinebreak', 'pagebreak', 'nopagebreak', 'newpage', 'clearpage', 'cleardoublepage', 'enlargethispage',
  'hspace', 'vspace', 'hfill', 'vfill', 'hfil', 'vfil', 'smallskip', 'medskip', 'bigskip', 'quad', 'qquad', 'enspace', 'thinspace',
  'linewidth', 'textwidth', 'textheight', 'columnwidth', 'thepage', 'newblock', 'subitem',
  'enquote', 'textbackslash', 'textasciitilde', 'textasciicircum',
  'textquotedblleft', 'textquotedblright', 'textquoteleft', 'textquoteright', 'textendash', 'textemdash', 'textbullet',
  'textregistered', 'textcopyright', 'texttrademark', 'MakeUppercase', 'MakeLowercase', 'today', 'TeX', 'LaTeX', 'LaTeXe', 'BibTeX',
  'marginpar', 'footnotemark', 'phantomsection', 'restoregeometry',
  // Figures, tables, floats, lists, boxes
  'caption', 'captionof', 'subcaption', 'multicolumn', 'multirow', 'hline', 'cline',
  'addlinespace', 'scalebox', 'resizebox', 'rotatebox',
  'arraystretch', 'extrarowheight', 'tabcolsep', 'item', 'printbibliography',
  'raisebox', 'rule',
  // Beamer
  'frametitle', 'framesubtitle', 'titlepage', 'alert', 'pause', 'only', 'uncover', 'visible', 'onslide', 'column',
  'usebeamertemplate',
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
  'top', 'bot', 'operatorname', 'ensuremath', 'xspace', 'allowdisplaybreaks',
  // Macros, counters, internals, packages
  'theoremstyle', 'newtheoremstyle', 'newlength', 'setlength', 'addtolength',
  'let', 'makeatletter', 'makeatother', 'AtBeginDocument', 'protect', 'relax', 'expandafter', 'ignorespaces', 'par',
  'draw', 'fill', 'filldraw', 'node', 'coordinate', 'foreach', 'addplot',
  'verb', 'lstinline', 'makeindex', 'printindex',
]);

/**
 * Real commands that sit one typo away from a command above (or are commonly used), so they are never
 * reported as typos and their arguments are checked like text.
 */
const KNOWN_COMMANDS = new Set([
  'colon', 'langle', 'rangle', 'lbrace', 'rbrace', 'lbrack', 'rbrack', 'lvert', 'rvert', 'lVert', 'rVert', 'vert', 'Vert',
  'lfloor', 'rfloor', 'lceil', 'rceil', 'backslash', 'space', 'vline', 'hdashline', 'Square', 'vDash', 'Vdash', 'VDash',
  'nvdash', 'nvDash', 'nVdash', 'subsetneq', 'supsetneq', 'subsetneqq', 'supsetneqq', 'varsubsetneq', 'varsupsetneq',
  'subseteqq', 'supseteqq', 'nsupseteq', 'nsubseteqq', 'nsupseteqq', 'sqsupset', 'sqsupseteq', 'Subset', 'Supset',
  'sslash', 'nrightarrow', 'nleftarrow', 'nRightarrow', 'nLeftarrow', 'nleftrightarrow', 'nLeftrightarrow',
  'xmapsto', 'xRightarrow', 'xLeftarrow', 'xLeftrightarrow', 'xleftrightarrow', 'xhookrightarrow', 'xhookleftarrow',
  'xrightleftharpoons', 'xlongequal', 'nsucceq', 'npreceq', 'nsucc', 'nprec', 'oiint', 'oiiint', 'iiiint', 'idotsint',
  'textls', 'parencites', 'rtimes', 'ltimes', 'triangleq', 'trianglelefteq', 'trianglerighteq', 'triangleleft',
  'triangleright', 'vartriangle', 'blacktriangle', 'triangledown', 'leqq', 'geqq', 'leqslant', 'geqslant', 'lneq',
  'gneq', 'lneqq', 'gneqq', 'nleq', 'ngeq', 'nless', 'ngtr', 'nleqslant', 'ngeqslant', 'ncong', 'nsim', 'nparallel',
  'eqsim', 'backsim', 'thicksim', 'thickapprox', 'approxeq', 'Tilde', 'Bar', 'Hat', 'Vec', 'Dot', 'Ddot', 'Breve',
  'Check', 'Acute', 'Grave', 'dot', 'ddot', 'dddot', 'ddddot', 'check', 'breve', 'acute', 'grave', 'mathring',
  'Autoref', 'larger', 'smaller', 'Centering', 'RaggedRight', 'RaggedLeft', 'justifying', 'rowcolors', 'definecolors',
  'mathbbm', 'mathds', 'mathbfit', 'iddots', 'adots', 'reflectbox', 'colorbox', 'textls', 'lsstyle', 'textsw',
  'Leftrightarrow', 'leftrightarrows', 'rightleftarrows', 'rightrightarrows', 'leftleftarrows', 'twoheadrightarrow',
  'twoheadleftarrow', 'rightarrowtail', 'leftarrowtail', 'looparrowright', 'curvearrowright', 'circlearrowright',
  'rightsquigarrow', 'leadsto', 'Lsh', 'Rsh', 'upharpoonright', 'downharpoonright', 'rightleftharpoons',
  'leftrightharpoons', 'longleftarrow', 'Longmapsto', 'Mapsto', 'mapsfrom', 'hookuparrow', 'bigcup', 'bigcap',
  'bigoplus', 'bigotimes', 'bigodot', 'biguplus', 'bigsqcup', 'bigvee', 'bigwedge', 'coprod', 'smallint',
  'varlimsup', 'varliminf', 'varinjlim', 'varprojlim', 'injlim', 'projlim', 'argmax', 'argmin', 'lcm', 'tr', 'Tr',
  'rank', 'diag', 'sgn', 'erf', 'Var', 'Cov', 'E', 'cosec', 'arccot', 'arcsec', 'arccsc', 'sech', 'csch',
  'mathop', 'mathbin', 'mathrel', 'mathord', 'mathopen', 'mathclose', 'mathpunct', 'mathinner', 'mathstrut',
  'mathchoice', 'mathpalette', 'boldmath', 'unboldmath', 'pmb', 'mathnormal', 'mathbold', 'mathup', 'symbf',
  'symit', 'symrm', 'symsf', 'symtt', 'symcal', 'symscr', 'symbb', 'symfrak', 'symup', 'mathellipsis',
  'lnapprox', 'gnapprox', 'lesssim', 'gtrsim', 'lessapprox', 'gtrapprox', 'lessgtr', 'gtrless', 'll', 'gg', 'lll',
  'ggg', 'prec', 'succ', 'precsim', 'succsim', 'smile', 'frown', 'propto', 'varpropto', 'therefore', 'because',
  'between', 'pitchfork', 'backepsilon', 'complement', 'Finv', 'Game', 'mho', 'eth', 'beth', 'gimel', 'daleth',
  'imath', 'jmath', 'hslash', 'Bbbk', 'nabla', 'surd', 'flat', 'natural', 'sharp', 'clubsuit', 'diamondsuit',
  'heartsuit', 'spadesuit', 'diamond', 'Diamond', 'Box', 'checkmark', 'maltese', 'circledR', 'circledS', 'yen',
  'measuredangle', 'sphericalangle', 'varkappa', 'digamma', 'varGamma', 'varDelta', 'varTheta', 'varLambda',
  'varXi', 'varPi', 'varSigma', 'varUpsilon', 'varPhi', 'varPsi', 'varOmega', 'upalpha', 'upbeta', 'upmu', 'uppi',
  'lhd', 'rhd', 'unlhd', 'unrhd', 'divideontimes', 'dotplus', 'smallsetminus', 'Cap', 'Cup', 'barwedge',
  'veebar', 'curlywedge', 'curlyvee', 'boxplus', 'boxminus', 'boxtimes', 'boxdot', 'circledast', 'circledcirc',
  'circleddash', 'intercal', 'leftthreetimes', 'rightthreetimes', 'centerdot', 'wr', 'setminus', 'emptyset',
  'varnothing', 'infty', 'aleph', 'neq', 'notin', 'ldots', 'cdotp', 'ldotp', 'vdots', 'ddots', 'hdots',
  'overleftarrow', 'overrightarrow', 'overleftrightarrow', 'underleftarrow', 'underrightarrow',
  'underleftrightarrow', 'overline', 'underline', 'overbracket', 'underbracket', 'widecheck', 'wideparen',
  'xleftharpoonup', 'substack', 'sideset', 'tbinom', 'genfrac', 'above', 'atop', 'over', 'choose', 'brace', 'brack',
  'tag', 'notag', 'nonumber', 'label', 'eqref', 'intertext', 'qed', 'qedsymbol', 'square', 'lefteqn', 'mathllap',
  'mathrlap', 'mathclap', 'llap', 'rlap', 'clap', 'cramped', 'adjustlimits', 'prescript', 'shortintertext',
  'coloneqq', 'eqqcolon', 'coloneq', 'eqcolon', 'Coloneqq', 'vcentcolon', 'dblcolon', 'abs', 'norm', 'set',
  'bf', 'it', 'rm', 'sf', 'tt', 'sc', 'sl', 'em', 'cal', 'mit', 'selectfont', 'fontsize', 'fontfamily', 'fontseries',
  'fontshape', 'usefont', 'normalcolor', 'leavevmode', 'null', 'break', 'nobreak', 'allowbreak', 'displaybreak',
  'S', 'P', 'dag', 'ddag', 'copyright', 'pounds', 'ss', 'ae', 'AE', 'oe', 'OE', 'aa', 'AA', 'o', 'O', 'l', 'L', 'i',
  'j', 'textellipsis', 'textperiodcentered', 'textdegree', 'degree', 'cmark', 'xmark', 'ding', 'textunderscore',
  'textbar', 'textless', 'textgreater', 'textdollar', 'textsection', 'textparagraph', 'textdagger',
  'textdaggerdbl', 'guillemotleft', 'guillemotright', 'quotedblbase', 'quotesinglbase', 'textquotesingle',
  'textquotedbl', 'textordfeminine', 'textordmasculine', 'textonehalf', 'textonequarter', 'textthreequarters',
  'texteuro', 'euro', 'EUR', 'textcelsius', 'textmu', 'textohm', 'textminus', 'textpm', 'texttimes', 'textdiv',
  'hyphen', 'slash', 'textvisiblespace', 'nobreakspace', 'nobreakdash', 'enskip', 'negthinspace', 'negmedspace',
  'negthickspace', 'medspace', 'thickspace', 'hskip', 'vskip', 'kern', 'mkern', 'mskip', 'hrule', 'vrule',
  'hrulefill', 'dotfill', 'strut', 'baselineskip', 'baselinestretch', 'parskip', 'parindent', 'linespread',
  'lineskip', 'topmargin', 'oddsidemargin', 'evensidemargin', 'headheight', 'headsep', 'footskip', 'paperwidth',
  'paperheight', 'hsize', 'vsize', 'unitlength', 'fboxsep', 'fboxrule', 'arrayrulewidth', 'doublerulesep',
  'labelsep', 'labelwidth', 'leftmargin', 'itemsep', 'topsep', 'partopsep', 'itemindent', 'listparindent',
  'abovedisplayskip', 'belowdisplayskip', 'abovecaptionskip', 'belowcaptionskip', 'floatsep', 'textfloatsep',
  'intextsep', 'dbltextfloatsep', 'textfraction', 'topfraction', 'bottomfraction', 'floatpagefraction',
  'thesection', 'thesubsection', 'thechapter', 'thefigure', 'thetable', 'theequation', 'thefootnote', 'theenumi',
  'theenumii', 'labelenumi', 'labelenumii', 'labelitemi', 'labelitemii', 'contentsname', 'refname', 'bibname',
  'figurename', 'tablename', 'abstractname', 'appendixname', 'chaptername', 'partname', 'indexname', 'listfigurename',
  'listtablename', 'proofname', 'leftmark', 'rightmark', 'chaptermark', 'sectionmark', 'subsectionmark',
  'lhead', 'chead', 'rhead', 'lfoot', 'cfoot', 'rfoot', 'headrule', 'footrule', 'headrulewidth', 'footrulewidth',
  'centerline', 'leftline', 'rightline', 'framebox', 'makebox', 'savebox', 'sbox', 'usebox', 'newsavebox',
  'parbox', 'minipage', 'adjustbox', 'clipbox', 'trimbox', 'includegraphics', 'subfloat', 'subref', 'subfigure',
  'wrapfigure', 'FloatBarrier', 'suppressfloats', 'raggedbottom', 'flushbottom', 'clearpage', 'samepage',
  'vspace', 'addvspace', 'addpenalty', 'penalty', 'hyphenation', 'sloppy', 'fussy', 'emergencystretch',
  'tolerance', 'pretolerance', 'widowpenalty', 'clubpenalty', 'looseness', 'columnsep', 'columnseprule',
  'twocolumn', 'onecolumn', 'columnbreak', 'newcolumn', 'vfilneq', 'hbox', 'vbox', 'vtop', 'vcenter', 'setbox',
  'box', 'copy', 'unhbox', 'unvbox', 'wd', 'ht', 'dp', 'the', 'number', 'romannumeral', 'string', 'csname',
  'endcsname', 'noexpand', 'unexpanded', 'detokenize', 'global', 'long', 'outer', 'protected', 'edef', 'xdef',
  'futurelet', 'aftergroup', 'afterassignment', 'begingroup', 'endgroup', 'bgroup', 'egroup', 'ifx', 'ifnum',
  'ifdim', 'ifodd', 'ifcase', 'ifmmode', 'ifvmode', 'ifhmode', 'ifinner', 'ifdefined', 'ifcsname', 'iftrue',
  'iffalse', 'fi', 'else', 'or', 'ifthenelse', 'equal', 'isodd', 'whiledo', 'newboolean', 'setboolean',
  'boolean', 'newtoggle', 'toggletrue', 'togglefalse', 'iftoggle', 'ifbool', 'booltrue', 'boolfalse', 'ifdef',
  'ifundef', 'ifdefempty', 'ifstrequal', 'ifstrempty', 'ifblank', 'ifnumcomp', 'csdef', 'csgdef', 'csedef',
  'csxdef', 'csuse', 'csletcs', 'cslet', 'letcs', 'newrobustcmd', 'robustify', 'appto', 'gappto', 'preto',
  'gpreto', 'eappto', 'xappto', 'numexpr', 'dimexpr', 'glueexpr', 'muexpr', 'advance', 'multiply', 'divide',
  'count', 'dimen', 'skip', 'toks', 'newcount', 'newdimen', 'newskip', 'newtoks', 'newif', 'message', 'typeout',
  'immediate', 'write', 'openout', 'closeout', 'jobname', 'endinput', 'input', 'show', 'showthe', 'tracingall',
  'errmessage', 'PackageError', 'PackageWarning', 'ClassError', 'ClassWarning', 'GenericError', 'GenericWarning',
  'ExplSyntaxOn', 'ExplSyntaxOff', 'NeedsTeXFormat', 'ProcessOptions', 'DeclareOption', 'ExecuteOptions',
  'CurrentOption', 'OptionNotUsed', 'IfPackageLoadedTF', 'IfClassLoadedTF', 'IfFormatAtLeastTF', 'AddToHook',
  'RemoveFromHook', 'UseHook', 'DeclareTextFontCommand', 'DeclareOldFontCommand', 'DeclareFontFamily',
  'DeclareFontShape', 'DeclareSymbolFont', 'DeclareMathSymbol', 'DeclareMathAlphabet', 'SetSymbolFont',
  'DeclareMathVersion', 'DeclareUnicodeCharacter', 'newunicodechar', 'DeclareCaptionFormat', 'DeclareCaptionFont',
  'DeclareCaptionLabelFormat', 'DeclareCaptionStyle', 'url', 'urlstyle', 'hyperref', 'hyperlink', 'hypertarget',
  'texorpdfstring', 'pdfbookmark', 'currentpdfbookmark', 'belowpdfbookmark', 'subpdfbookmark', 'bookmarksetup',
  'nolinkurl', 'footref', 'footnotemark', 'tablefootnote', 'tnote', 'endnote', 'endnotes', 'theendnotes',
  'printglossaries', 'printglossary', 'printacronyms', 'makeglossaries', 'makenoidxglossaries', 'printnoidxglossaries',
  'glsaddall', 'glsresetall', 'acresetall', 'printunsrtglossaries', 'cite', 'footfullcite', 'printbibheading',
  'defbibheading', 'bibbysection', 'nocite', 'citeauthor', 'bibliography', 'bibliographystyle', 'newrefcontext',
  'endrefcontext', 'AtEveryBibitem', 'clearfield', 'clearname', 'clearlist', 'ExecuteBibliographyOptions',
  'hl', 'ul', 'so', 'st', 'caps', 'uline', 'uuline', 'uwave', 'sout', 'xout', 'dashuline', 'dotuline', 'lettrine',
  'textls', 'textsw', 'textsuperscript', 'textsubscript', 'textcircled', 'textfrak', 'textswab', 'textgoth',
  'oldstylenums', 'liningnums', 'textlf', 'textosf', 'texttlf', 'texttosf', 'textsu', 'textinf', 'textde', 'textnu',
  'foreignlanguage', 'selectlanguage', 'otherlanguage', 'iflanguage', 'useshorthands', 'shorthandon',
  'shorthandoff', 'addto', 'captionsenglish', 'datevietnamese', 'captionsvietnamese', 'AtBeginShipout',
  'AtBeginShipoutNext', 'AddToShipoutPictureBG', 'AddToShipoutPictureFG', 'ClearShipoutPictureBG', 'put',
  'multiput', 'qbezier', 'line', 'vector', 'circle', 'oval', 'framebox', 'dashbox', 'tikz', 'tikzstyle',
  'tikzset', 'pgfmathresult', 'pgfmathparse', 'pgfmathsetmacro', 'pgfmathprintnumber', 'pgfplotsset', 'nextgroupplot',
  'addplot', 'addlegendentry', 'legend', 'path', 'clip', 'shade', 'shadedraw', 'pattern', 'matrix', 'pic',
  'graph', 'datavisualization', 'useasboundingbox', 'pgfdeclarelayer', 'pgfsetlayers', 'pgfutil', 'tikzmath',
  'usetikzlibrary', 'tikzexternalize', 'tikzsetnextfilename', 'circuitikz', 'ctikzset', 'smartdiagram',
  'SmartDiagram', 'chemfig', 'setchemfig', 'ce', 'cee', 'pu', 'si', 'SI', 'num', 'qty', 'unit', 'ang', 'per',
  'square', 'cubic', 'squared', 'cubed', 'metre', 'meter', 'second', 'kilogram', 'gram', 'kelvin', 'mole',
  'ampere', 'candela', 'newton', 'joule', 'watt', 'pascal', 'hertz', 'coulomb', 'volt', 'ohm', 'farad',
  'kilo', 'mega', 'giga', 'milli', 'micro', 'nano', 'pico', 'centi', 'deci', 'percent', 'celsius', 'degreeCelsius',
  'litre', 'liter', 'minute', 'hour', 'day', 'electronvolt', 'tablenum', 'sisetup', 'DeclareSIUnit',
  'State', 'Statex', 'Require', 'Ensure', 'Return', 'If', 'ElsIf', 'Else', 'EndIf', 'For', 'ForAll', 'EndFor',
  'While', 'EndWhile', 'Repeat', 'Until', 'Loop', 'EndLoop', 'Procedure', 'EndProcedure', 'Function',
  'EndFunction', 'Call', 'Comment', 'algorithmicrequire', 'algorithmicensure', 'algrenewcommand', 'algnewcommand',
  'algdef', 'algtext', 'STATE', 'REQUIRE', 'ENSURE', 'RETURN', 'IF', 'ELSIF', 'ELSE', 'ENDIF', 'FOR', 'FORALL',
  'ENDFOR', 'WHILE', 'ENDWHILE', 'COMMENT', 'KwData', 'KwResult', 'KwIn', 'KwOut', 'KwTo', 'KwRet', 'Return',
  'eIf', 'uIf', 'uElseIf', 'ElseIf', 'tcp', 'tcc', 'caption', 'SetAlgoLined', 'DontPrintSemicolon', 'SetKwInOut',
  'LinesNumbered', 'SetAlgoNoLine', 'SetKwFunction', 'SetKwProg', 'SetKw', 'SetKwData', 'SetKwInput',
  'titlegraphic', 'logo', 'insertframenumber', 'inserttotalframenumber', 'insertsection', 'insertsubsection',
  'insertframetitle', 'insertshorttitle', 'insertshortauthor', 'insertdate', 'insertpagenumber', 'framebreak',
  'againframe', 'note', 'transduration', 'transfade', 'animate', 'setbeamersize', 'setbeameroption', 'beamertemplatenavigationsymbolsempty',
  'AtBeginSection', 'AtBeginSubsection', 'AtBeginPart', 'lecture', 'invisible', 'alt', 'temporal', 'action',
  'structure', 'usebeamercolor', 'usebeamerfont', 'mode', 'appendixgraphic', 'framezoom', 'hyperlinkslidenext',
  'beamerbutton', 'beamergotobutton', 'beamerskipbutton', 'beamerreturnbutton', 'inserttitle', 'insertauthor',
  'insertinstitute', 'insertsubtitle', 'pgfuseimage', 'includeslide', 'movie', 'sound', 'hyperlinkmovie',
  'todo', 'missingfigure', 'listoftodos', 'blindtext', 'Blindtext', 'lipsum', 'kant', 'ifpdf', 'ifxetex',
  'ifluatex', 'iftutex', 'faIcon', 'faicon', 'fa', 'FontAwesome', 'href', 'email', 'phone', 'homepage', 'github',
  'linkedin', 'cventry', 'cvitem', 'cvsection', 'cvsubsection', 'firstname', 'familyname', 'makecvtitle',
  'moderncvstyle', 'moderncvcolor', 'cvlistitem', 'cvdoubleitem', 'cvcomputer', 'cvlanguage', 'cvline',
  'name', 'position', 'quote', 'photo', 'extrainfo', 'social', 'mobile', 'columnratio', 'switchcolumn',
  'newcounter', 'setcounter', 'refstepcounter', 'stepcounter', 'addtocounter', 'theHsection', 'thepart',
  'arabic', 'roman', 'Roman', 'alph', 'Alph', 'fnsymbol', 'value', 'ensuremath', 'mathversion', 'smash', 'lap',
  'hphantom', 'vphantom', 'phantom', 'mathstrut', 'protect', 'unskip', 'unpenalty', 'unkern', 'leaders',
  'cleaders', 'xleaders', 'xspace', 'xdef', 'gdef', 'def', 'DeclareMathOperator', 'operatorname', 'operatornamewithlimits',
  'ncline', 'ncarc', 'nccurve', 'ncangle', 'ncangles', 'ncbar', 'ncloop', 'nput', 'naput', 'nbput', 'ncput', 'pnode',
  'rnode', 'cnode', 'Cnode', 'psline', 'pscircle', 'psframe', 'psdot', 'psdots', 'pspolygon', 'psplot', 'rput', 'uput',
  'pstree', 'TR', 'Tcircle', 'Toval', 'Tr', 'psset', 'newpsstyle',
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
const REF_CMDS = new Set([
  'ref', 'eqref', 'autoref', 'Autoref', 'cref', 'Cref', 'pageref', 'nameref', 'Nameref', 'vref', 'Vref',
  'cpageref', 'Cpageref', 'labelcref', 'namecref', 'nameCref', 'lcnamecref', 'subref',
]);
/** Reference commands that take a comma-separated list. */
const MULTI_REF_CMDS = new Set(['cref', 'Cref', 'cpageref', 'Cpageref', 'labelcref', 'vref', 'Vref']);
const CITE_CMDS = new Set([
  'cite', 'citep', 'citet', 'Citep', 'Citet', 'parencite', 'Parencite', 'textcite', 'Textcite', 'autocite',
  'Autocite', 'nocite', 'citealp', 'citealt', 'footcite', 'fullcite', 'citeauthor', 'Citeauthor', 'citeyear',
  'citeyearpar', 'citetitle', 'smartcite', 'supercite', 'footcitetext',
]);
/** Packages that load graphicx themselves. */
const GRAPHICX_LOADERS = new Set([
  'graphicx', 'graphics', 'tikz', 'pgf', 'pgfplots', 'pgfplotstable', 'tcolorbox', 'pdfpages', 'overpic', 'mwe',
  'adjustbox', 'graphbox', 'epstopdf', 'svg', 'hvfloat', 'todonotes', 'circuitikz', 'tkz-euclide', 'forest',
  'smartdiagram', 'chemfig', 'standalone', 'beamerposter', 'wallpaper', 'eso-pic', 'tikzpagenodes', 'animate',
]);
const AMSMATH_LOADERS = new Set(['amsmath', 'mathtools', 'empheq', 'physics', 'nccmath', 'breqn', 'witharrows']);
/** Files TeX distributions ship that documents `\input`. */
const DISTRO_INPUTS = new Set(['kvmacros', 'epsf', 'xy', 'pictex', 'texdraw', 'picins', 'eplain', 'btxmac', 'mathtime', 'tcilatex', 'glyphtounicode', 'pdfglyphlist']);

// TeX's default category codes for the characters a document may switch off with \catcode.
const DEFAULT_CATCODE: Record<number, number> = { 35: 6, 36: 3, 37: 14, 38: 4, 94: 7, 95: 8 };

/** `\if...` tokens that are not TeX conditionals (they take arguments and need no `\fi`). */
const NON_PRIMITIVE_IFS = new Set([
  'ifthenelse', 'iftoggle', 'ifbool', 'ifdef', 'ifundef', 'ifcsdef', 'ifcsundef', 'ifdefempty', 'ifdefvoid',
  'ifdefstring', 'ifstrequal', 'ifstrempty', 'ifblank', 'ifnumcomp', 'ifdimcomp', 'ifnumequal', 'ifnumgreater',
  'ifnumless', 'ifboolexpr', 'ifboolexpe', 'ifcsstring', 'ifdefstrequal', 'ifcsvoid', 'ifcsempty', 'ifinlist',
  'iflanguage', 'ifpackageloaded', 'ifclassloaded', 'ifcsmacro', 'ifdefmacro', 'ifltxcounter', 'ifdeflength',
  'ifcslength', 'ifdefdimen', 'ifcsdimen', 'ifdefcounter', 'ifcscounter', 'ifdefparam', 'ifcsparam',
  'ifdefprefix', 'ifcsprefix', 'ifdefprotected', 'ifcsprotected', 'ifdefltxprotect', 'ifcsltxprotect',
  'ifpdf', 'ifxetex', 'ifluatex', 'iftutex', 'ifPDFTeX', 'ifXeTeX', 'ifLuaTeX', 'ifoddpage', 'iflistentry',
]);

// ------------------------------------------------------------------ pre-scan & helpers

interface PrescanResult {
  hasDocStructure: boolean;
  /** Only preamble material (packages, definitions), e.g. a preamble.tex that main.tex inputs. */
  preambleOnly: boolean;
  docClass: string | null;
  hasPreambleIncludes: boolean;
  packages: Set<string>;
  graphicsPaths: string[];
  hasBibCommand: boolean;
  externalDocs: boolean;
  localLabels: Map<string, number>;
  localBibitems: Set<string>;
  localCommands: Set<string>;
  localEnvs: Set<string>;
  defs: TexDefs;
}

const LABEL_OPTION_RE = /(?:^|[[,\s])label\s*=\s*\{?([^,\]}\s]+)/g;

function prescanLatex(text: string, base: TexDefs | undefined): PrescanResult {
  const clean = stripComments(text);
  const docClassMatch = clean.match(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}\s]+)\}/);
  const beginDocIdx = clean.indexOf('\\begin{document}');
  const preambleText = beginDocIdx !== -1 ? clean.slice(0, beginDocIdx) : clean;

  const packages = new Set<string>();
  for (const m of clean.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
    for (const p of m[1].split(',')) {
      const name = p.trim();
      if (name) packages.add(name);
    }
  }

  const graphicsPaths: string[] = [];
  for (const m of clean.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\}\s*)+)\}/g)) {
    for (const sub of m[1].matchAll(/\{([^{}]+)\}/g)) {
      const p = sub[1].trim();
      if (p) graphicsPaths.push(p.endsWith('/') ? p : `${p}/`);
    }
  }

  const localLabels = new Map<string, number>();
  const lineStarts = buildLineStarts(clean);
  for (const m of clean.matchAll(/\\label\s*(?:\[[^\]]*\])?\{([^}\s]+)\}/g)) {
    if (!localLabels.has(m[1])) localLabels.set(m[1], lineAt(lineStarts, m.index ?? 0));
  }
  for (const m of clean.matchAll(LABEL_OPTION_RE)) {
    if (!localLabels.has(m[1])) localLabels.set(m[1], lineAt(lineStarts, m.index ?? 0));
  }

  const localBibitems = new Set<string>();
  for (const m of clean.matchAll(/\\bibitem\s*(?:\[[^\]]*\])?\{([^}\s]+)\}/g)) {
    localBibitems.add(m[1]);
  }

  const raw = extractDefs(clean);
  const defs = analyzeDefs(raw, base);
  const localCommands = new Set(raw.macros.map((m) => m.name));
  const localEnvs = new Set(raw.envs.map((e) => e.name));
  for (const m of clean.matchAll(/\\(?:newtheorem|newenvironment|renewenvironment)\*?\s*\{([^}\s]+)\}/g)) localEnvs.add(m[1]);

  const hasDocStructure = docClassMatch !== null || beginDocIdx !== -1;
  return {
    hasDocStructure,
    preambleOnly: !hasDocStructure && /\\(?:usepackage|RequirePackage|ProvidesPackage|ProvidesFile)\b/.test(clean),
    docClass: docClassMatch ? docClassMatch[1] : null,
    hasPreambleIncludes: /\\(?:input|include)\s*\{/.test(preambleText),
    packages,
    graphicsPaths,
    hasBibCommand: /\\(?:bibliography|addbibresource|printbibliography)\b|\\begin\{thebibliography\}/.test(clean),
    externalDocs: /\\z?externaldocument\b/.test(clean),
    localLabels,
    localBibitems,
    localCommands,
    localEnvs,
    defs,
  };
}

const suggestionCache = new Map<string, string | null>();

function suggestCommand(name: string): string | null {
  if (COMMON_CMD_TYPOS[name]) return COMMON_CMD_TYPOS[name];
  if (name.length < 5) return null;
  const cached = suggestionCache.get(name);
  if (cached !== undefined) return cached;
  let found: string | null = null;
  for (const c of CORE_CMD_LONG) {
    // Commands that differ only in case are usually both real (\vdash, \vDash).
    if (damerau1(name, c) && c.toLowerCase() !== name.toLowerCase()) {
      found = c;
      break;
    }
  }
  if (suggestionCache.size > 5000) suggestionCache.clear();
  suggestionCache.set(name, found);
  return found;
}

function suggestEnv(name: string): string | null {
  if (COMMON_ENV_TYPOS[name]) return COMMON_ENV_TYPOS[name];
  if (name.length < 5) return null;
  // A starred or differently-cased form of a known environment is a real variant, not a typo.
  if (name.endsWith('*') && KNOWN_ENVS.has(name.slice(0, -1))) return null;
  for (const e of KNOWN_ENV_LONG) {
    if (damerau1(name, e) && e.toLowerCase() !== name.toLowerCase() && `${e}*` !== name) return e;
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

/** The folders a relative path may start from: TeX resolves it from the main file's folder, which may be any parent. */
function baseDirs(fileDir: string): string[] {
  const dirs = [''];
  if (!fileDir) return dirs;
  const parts = fileDir.split('/');
  for (let k = parts.length; k > 0; k--) dirs.push(`${parts.slice(0, k).join('/')}/`);
  return dirs;
}

/** A file name argument as TeX reads it: `"my file"`, `{name.with.dots}.png`. */
function cleanFileArg(arg: string): string {
  return arg.trim().replace(/^"(.*)"$/, '$1').replace(/[{}]/g, '').replace(/^\.\//, '').trim();
}

function resolveWithExts(arg: string, fileDir: string, fileSet: Set<string>, exts: string[]): boolean {
  const clean = cleanFileArg(arg);
  if (!clean || clean.includes('://')) return true;
  for (const dir of baseDirs(fileDir)) {
    const b = normalizeProjectPath(dir + clean);
    for (const ext of exts) if (fileSet.has(b + ext)) return true;
  }
  return false;
}

const IMAGE_EXTS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'];

function resolveImageTarget(
  arg: string,
  fileDir: string,
  graphicsPaths: string[],
  fileSetLower: Set<string>,
  imageBasenames: Set<string>,
): boolean {
  const clean = cleanFileArg(arg);
  if (!clean || clean.includes('://')) return true;
  const prefixes = ['', ...graphicsPaths, 'images/', 'figures/', 'img/', 'figs/'];
  for (const dir of baseDirs(fileDir)) {
    for (const prefix of prefixes) {
      const target = normalizeProjectPath(dir + prefix + clean).toLowerCase();
      for (const ext of IMAGE_EXTS) {
        if (fileSetLower.has(target + ext)) return true;
      }
    }
  }
  if (!clean.includes('/')) {
    const base = clean.toLowerCase();
    return imageBasenames.has(base) || imageBasenames.has(base.replace(/\.[^.]+$/, ''));
  }
  return false;
}

/** Checks if `\frac`/`\binom` at `afterCmd` (index right after `\cmd`) has two valid TeX arguments. */
function hasTwoFracArgs(text: string, afterCmd: number, optional: boolean): boolean {
  const len = text.length;
  const skip = (pos: number): number => {
    let p = pos;
    while (p < len) {
      const c = text[p];
      if (c === '%') {
        const nl = text.indexOf('\n', p);
        if (nl === -1) return len;
        p = nl;
        continue;
      }
      if (c === '\n') {
        // A blank line (\n\s*\n) breaks math/argument parsing.
        let q = p + 1;
        while (q < len && (text[q] === ' ' || text[q] === '\t' || text[q] === '\r')) q++;
        if (text[q] === '\n') return -1;
      } else if (c !== ' ' && c !== '\t' && c !== '\r') break;
      p++;
    }
    return p;
  };
  const readArg = (pos: number): number => {
    const p = skip(pos);
    if (p === -1 || p >= len) return -1;
    const ch = text[p];
    if (ch === '{') return matchBrace(text, p);
    if (ch === '\\') {
      let q = p + 1;
      if (q < len && isLetter(text.charCodeAt(q))) {
        while (q < len && isLetter(text.charCodeAt(q))) q++;
        const sub = text.slice(p + 1, q);
        if (sub === 'end' || sub === 'right' || sub === 'left') return -1;
        return q;
      }
      return q < len ? q + 1 : -1;
    }
    if (/[a-zA-Z0-9]/.test(ch)) return p + 1;
    return -1;
  };
  let start = afterCmd;
  if (optional) {
    const p = skip(start);
    if (p !== -1 && text[p] === '[') {
      const close = text.indexOf(']', p);
      if (close !== -1) start = close + 1;
    }
  }
  const end1 = readArg(start);
  if (end1 === -1) return false;
  return readArg(end1) !== -1;
}

/** `\iffalse` at `pos` (just after it): the index after its matching `\fi`, or -1. */
function skipIffalse(text: string, pos: number): number {
  let depth = 1;
  for (let i = pos; i < text.length; i++) {
    const c = text[i];
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (c !== '\\') continue;
    let j = i + 1;
    while (j < text.length && isLetter(text.charCodeAt(j))) j++;
    if (j === i + 1) {
      i++;
      continue;
    }
    const name = text.slice(i + 1, j);
    if (name === 'fi' && --depth === 0) return j;
    if (name.startsWith('if') && !NON_PRIMITIVE_IFS.has(name)) depth++;
    i = j - 1;
  }
  return -1;
}

// ------------------------------------------------------------------ LaTeX Linter

type MathMode = 'text' | 'inline-math' | 'display-math';
type FrameKind = 'normal' | 'raw' | 'url-raw' | 'textbox' | 'mathbox' | 'def' | 'opaque';

interface BraceFrame {
  pos: number;
  envDepth: number;
  kind: FrameKind;
  /** The command this is an argument of. */
  cmd?: string;
  /** The command's arguments still to come after this one, resumed when this brace closes. */
  rest?: FrameKind[];
  restAllowOpt?: boolean;
  restCmd?: string;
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
  /** The environment opened a math scope (equation, align, a custom math environment). */
  math: boolean;
  mathBefore: MathMode;
  mathDelimBefore: string | null;
  mathOpenPosBefore: number;
  mathOpenEnvDepthBefore: number;
  scopeIdBefore: number;
}

const SIG_KIND: Record<string, FrameKind> = { m: 'mathbox', t: 'textbox', r: 'raw', v: 'raw', n: 'normal' };

export function lintLatex(text: string, opts: LintLatexOptions): LiveDiagnostic[] {
  const { filePath, symbols, symbolsLoaded, cursorPos } = opts;
  const lineStarts = buildLineStarts(text);
  const diags: LiveDiagnostic[] = [];
  const prescan = prescanLatex(text, symbols.defs);
  const { defs } = prescan;
  const fragment = !prescan.hasDocStructure;
  const fileDir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
  const fileSet = new Set(symbols.files);
  const fileSetLower = new Set(symbols.files.map((f) => f.toLowerCase()));
  const imageBasenames = new Set<string>();
  const localSty = new Set<string>();
  for (const f of symbols.files) {
    const base = f.slice(f.lastIndexOf('/') + 1).toLowerCase();
    if (/\.(png|jpe?g|pdf|eps|svg)$/.test(base)) {
      imageBasenames.add(base);
      imageBasenames.add(base.replace(/\.[^.]+$/, ''));
    } else if (base.endsWith('.sty')) localSty.add(base.slice(0, -4));
  }
  const knownLabels = new Set([...symbols.labels, ...prescan.localLabels.keys()]);
  const knownCitations = new Set([...symbols.citations, ...prescan.localBibitems]);
  const knownCustomCmds = new Set([...(symbols.commands ?? []), ...prescan.localCommands]);
  const knownEnvs = new Set([...prescan.localEnvs, ...Object.keys(defs.envs)]);
  const macroSig = (cmd: string): MacroSig | undefined => (Object.hasOwn(defs.macros, cmd) ? defs.macros[cmd] : undefined);

  const checkPackages =
    prescan.docClass !== null &&
    STANDALONE_CLASSES.has(prescan.docClass) &&
    !prescan.hasPreambleIncludes &&
    ![...prescan.packages].some((p) => localSty.has(p.toLowerCase()));
  const hasBooktabs = prescan.packages.has('booktabs');
  const hasGraphicx = [...prescan.packages].some((p) => GRAPHICX_LOADERS.has(p));
  const hasAmsmath = [...prescan.packages].some((p) => AMSMATH_LOADERS.has(p));
  // The underscore package makes "_" print as itself in text.
  let underscoreOk = prescan.packages.has('underscore');
  let caretOk = false;
  let ampOk = false;
  let hashOk = false;
  let dollarOk = false;
  let percentOk = false;
  let explOn = false;

  // Infer path and figure key arguments for custom macros, keeping captions as prose.
  const macroArg = /\s*(?:\*\s*)?(?:\[[^\]]*\]\s*)?\{([^{}\n]+)\}/y;
  const delimitedUrl = /[ \t]*([^\s{\\a-zA-Z])[^\n]*?\1/y;
  const catcodeRe = /\s*(?:`\\?(.)|(\d+))\s*=?\s*(\d+)/y;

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

  const isKnownCmd = (cmd: string) =>
    CORE_COMMANDS.has(cmd) || KNOWN_COMMANDS.has(cmd) || knownCustomCmds.has(cmd) || macroSig(cmd) !== undefined;

  const isPrefixOfKnown = (name: string): boolean => {
    for (const c of CORE_COMMANDS) if (c.startsWith(name)) return true;
    for (const c of KNOWN_COMMANDS) if (c.startsWith(name)) return true;
    for (const c of knownCustomCmds) if (c.startsWith(name)) return true;
    return false;
  };

  const isDisplayEnv = (n: string) => DISPLAY_MATH_ENVS.has(n) || defs.envs[n]?.kind === 'display';
  const isInlineEnv = (n: string) => INLINE_MATH_ENVS.has(n) || defs.envs[n]?.kind === 'math';
  const isAlignEnv = (n: string) => ALIGNMENT_ENVS.has(n) || !!defs.envs[n]?.align;
  const isTikzEnv = (n: string) => TIKZ_ENVS.has(n) || defs.envs[n]?.kind === 'tikz';
  const isVerbatimEnv = (n: string) => VERBATIM_ENVS.has(n) || defs.envs[n]?.kind === 'verbatim';

  let inPreamble = prescan.hasDocStructure || prescan.preambleOnly;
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
  let opaqueDepth = 0;

  // Pending arguments from the most recent command (e.g. \href{raw}{normal}, \newcommand{\foo}[1]{def})
  let pendingArgQueue: FrameKind[] = [];
  let pendingAllowOpt = false;
  let pendingCmd: string | undefined;
  let pendingSkipNextCmdForDef = false;
  let pendingPlainDefParams = false;

  const queue = (kinds: FrameKind[], cmd: string, allowOpt = true) => {
    pendingArgQueue = kinds;
    pendingAllowOpt = allowOpt;
    pendingCmd = cmd;
  };

  const closeMathScope = (scopeId: number) => {
    for (let k = leftStack.length - 1; k >= 0; k--) {
      if (leftStack[k].scopeId === scopeId) {
        const unclosed = leftStack.splice(k, 1)[0];
        pushDiag('error', unclosed.pos, unclosed.pos + 5, 'Unclosed "\\left" (missing "\\right")');
      }
    }
  };

  const reportUnclosedMath = () => {
    const delim = mathDelim ?? '$';
    if (mode === 'inline-math') {
      pushDiag('error', mathOpenPos, mathOpenPos + delim.length, `Unclosed inline math "${delim}"`);
    } else {
      pushDiag('error', mathOpenPos, mathOpenPos + delim.length, `Unclosed math delimiter "${delim}"`);
    }
    closeMathScope(currentScopeId);
    mode = 'text';
    mathDelim = null;
    mathOpenPos = -1;
  };

  const restoreMode = (f: BraceFrame) => {
    mode = f.prevMode!;
    mathDelim = f.prevMathDelim ?? null;
    mathOpenPos = f.prevMathOpenPos ?? -1;
    mathOpenEnvDepth = f.prevMathOpenEnvDepth ?? 0;
    currentScopeId = f.prevScopeId ?? 0;
  };

  /** Undoes what opening `f` did. `closed` is false when the brace was never closed. */
  const unwindBrace = (f: BraceFrame, closed: boolean) => {
    if (f.kind === 'raw') rawDepth--;
    else if (f.kind === 'url-raw') {
      rawDepth--;
      urlRawDepth--;
    } else if (f.kind === 'def') defDepth--;
    else if (f.kind === 'opaque') opaqueDepth--;
    if (f.prevMode === undefined) return;
    if (f.kind === 'mathbox') closeMathScope(currentScopeId);
    else if (closed && mode === 'inline-math' && mathOpenPos > f.pos) reportUnclosedMath();
    restoreMode(f);
  };

  const isInAlignmentEnv = (): boolean => envStack.some((e) => isAlignEnv(e.name));
  // `&` in a group opened inside math is a matrix-like macro's cell (\xymatrix{a & b}, \Qcircuit{...}).
  const inAmpCmd = (): boolean =>
    braceStack.some((f) => (f.cmd !== undefined && AMP_OK_CMDS.has(f.cmd)) || (mode !== 'text' && mathOpenPos !== -1 && f.pos > mathOpenPos));
  const innermostEnv = (): string | null => (envStack.length ? envStack[envStack.length - 1].name : null);

  const inRawOrDef = () => rawDepth > 0 || defDepth > 0;
  const skipModeChecks = () => inPreamble || rawDepth > 0 || defDepth > 0 || tikzDepth > 0 || opaqueDepth > 0 || explOn;

  /** Closes environment `closed`, the innermost one (`depth` = its position + 1). */
  const closeEnv = (closed: EnvFrame, depth: number) => {
    while (braceStack.length > 0 && braceStack[braceStack.length - 1].envDepth >= depth) {
      const unclosed = braceStack.pop()!;
      unwindBrace(unclosed, false);
      pushDiag('error', unclosed.pos, unclosed.pos + 1, 'Unclosed brace "{"');
    }
    if (isTikzEnv(closed.name)) tikzDepth = Math.max(0, tikzDepth - 1);
    if (closed.math) {
      closeMathScope(currentScopeId);
      mode = closed.mathBefore;
      mathDelim = closed.mathDelimBefore;
      mathOpenPos = closed.mathOpenPosBefore;
      mathOpenEnvDepth = closed.mathOpenEnvDepthBefore;
      currentScopeId = closed.scopeIdBefore;
    } else if (mode !== 'text' && mathOpenEnvDepth >= depth) {
      reportUnclosedMath();
    }
  };

  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];

    // 1. Comments (outside \url / \href URL argument)
    if (ch === '%' && urlRawDepth === 0 && !percentOk) {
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
        if (mode === 'inline-math' && !inRawOrDef() && opaqueDepth === 0) reportUnclosedMath();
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
        if (text[j] === '{') {
          const e = matchBrace(text, j);
          if (e === -1) break;
          j = e;
          continue;
        }
        if (text[j] === '\n') {
          let k = j + 1;
          while (k < len && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k++;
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
      const letter = explOn ? isExplLetter : isLetter;
      if (j < len && letter(text.charCodeAt(j))) {
        while (j < len && letter(text.charCodeAt(j))) j++;
      } else if (j < len) {
        j++;
      }
      pendingSkipNextCmdForDef = false;
      i = j;
      continue;
    }
    // \xymatrix@C=3pc{...}, \Qcircuit @C=1em @R=.7em {...}: settings between an unknown command and its argument.
    if (ch === '@' && pendingArgQueue[0] === 'opaque') {
      let j = i + 1;
      while (j < len && !/[\s{\\]/.test(text[j])) j++;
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
        pendingCmd = undefined;
      }
    }

    // 4. Braces `{` and `}`
    if (ch === '{') {
      pendingPlainDefParams = false;
      const fromQueue = pendingArgQueue.length > 0;
      const nextKind = pendingArgQueue.shift() ?? 'normal';
      const frame: BraceFrame = { pos: i, envDepth: envStack.length, kind: nextKind, cmd: fromQueue ? pendingCmd : undefined };
      if (pendingArgQueue.length === 0) {
        pendingAllowOpt = false;
        pendingCmd = undefined;
      }
      // Whatever is inside this argument must not use up the command's later arguments (\inputminted{lang}{file}).
      if (pendingArgQueue.length > 0 && !pendingSkipNextCmdForDef) {
        frame.rest = pendingArgQueue;
        frame.restAllowOpt = pendingAllowOpt;
        frame.restCmd = pendingCmd;
        pendingArgQueue = [];
        pendingAllowOpt = false;
        pendingCmd = undefined;
      }
      if (nextKind === 'raw') rawDepth++;
      else if (nextKind === 'url-raw') {
        rawDepth++;
        urlRawDepth++;
      } else if (nextKind === 'def') {
        defDepth++;
      } else if ((nextKind === 'textbox' || nextKind === 'opaque') && (mode !== 'text' || nextKind === 'opaque')) {
        // Text inside: `$` opens math again. An unknown command's argument starts afresh the same way.
        if (nextKind === 'opaque') opaqueDepth++;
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
        // In a file \input into another, it may close a brace that file opened.
        pushDiag(fragment && envStack.length === 0 ? 'warning' : 'error', i, i + 1, 'Extra closing brace "}"');
        i++;
        continue;
      }
      const top = braceStack.pop()!;
      if (top.rest) {
        pendingArgQueue = top.rest;
        pendingAllowOpt = top.restAllowOpt ?? false;
        pendingCmd = top.restCmd;
      }
      unwindBrace(top, true);
      i++;
      continue;
    }

    // 5. Math dollars `$` and `$$`
    if (ch === '$') {
      if (inRawOrDef() || tikzDepth > 0 || dollarOk) {
        i += text[i + 1] === '$' ? 2 : 1;
        continue;
      }
      if (text[i + 1] === '$') {
        if (mode === 'inline-math') {
          reportUnclosedMath();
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

    // 6. Unescaped special characters outside math mode (`_`, `^`, `&`, `#`)
    if (((ch === '^' && !caretOk) || (ch === '_' && !underscoreOk)) && mode === 'text' && !skipModeChecks()) {
      pushDiag('error', i, i + 1, `Unescaped "${ch}" outside math mode (wrap in $...$ or write "\\${ch}")`, true, {
        label: `Escape as "\\${ch}"`,
        from: i,
        to: i + 1,
        insert: `\\${ch}`,
      });
      i++;
      continue;
    }

    if (ch === '&') {
      if (!ampOk && !skipModeChecks() && !isInAlignmentEnv() && !inAmpCmd()) {
        const env = innermostEnv();
        if (env === null || PROSE_NON_ALIGN_ENVS.has(env)) {
          pushDiag('error', i, i + 1, 'Unescaped "&" outside table or alignment (write "\\&" for a literal ampersand)', true, {
            label: 'Escape as "\\&"',
            from: i,
            to: i + 1,
            insert: '\\&',
          });
        }
      }
      i++;
      continue;
    }

    if (ch === '#') {
      const nx = text.charCodeAt(i + 1);
      // `#1` and `##` belong to definitions TeX reads elsewhere.
      if (!hashOk && !skipModeChecks() && !(nx >= 49 && nx <= 57) && nx !== 35) {
        pushDiag('error', i, i + 1, 'Unescaped "#" (write "\\#" for a literal hash sign)', true, {
          label: 'Escape as "\\#"',
          from: i,
          to: i + 1,
          insert: '\\#',
        });
      }
      i += nx === 35 ? 2 : 1;
      continue;
    }

    // 7. Backslash sequences (`\\`, `\(`, `\)`, `\[`, `\]`, escaped chars, or `\command`)
    if (ch === '\\') {
      if (i + 1 >= len) {
        i++;
        continue;
      }
      const nextCode = text.charCodeAt(i + 1);
      const letter = explOn ? isExplLetter : isLetter;

      // Non-alpha command or escaped symbol
      if (!letter(nextCode)) {
        const next = text[i + 1];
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
      while (j < len && letter(text.charCodeAt(j))) j++;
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

      // Category code changes: \catcode`\_=12 makes "_" an ordinary character from here on.
      if (cmd === 'catcode') {
        catcodeRe.lastIndex = cmdEnd;
        const m = catcodeRe.exec(text);
        if (m) {
          const code = m[1] ? m[1].charCodeAt(0) : Number(m[2]);
          const literal = Number(m[3]) !== DEFAULT_CATCODE[code];
          if (code === 37) percentOk = literal;
          else if (code === 95) underscoreOk = literal;
          else if (code === 94) caretOk = literal;
          else if (code === 38) ampOk = literal;
          else if (code === 35) hashOk = literal;
          else if (code === 36) dollarOk = literal;
          i = catcodeRe.lastIndex;
          continue;
        }
      }
      if (cmd === 'ExplSyntaxOn' || cmd === 'ExplSyntaxOff') {
        explOn = cmd === 'ExplSyntaxOn';
        i = cmdEnd;
        continue;
      }

      // Code switched off with \iffalse ... \fi is never read.
      if (cmd === 'iffalse' && !inRawOrDef()) {
        const end = skipIffalse(text, cmdEnd);
        if (end !== -1) {
          i = end;
          continue;
        }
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

      const sig = macroSig(cmd);

      // Inline \lstinline[...]delim...delim or \lstinline[...]{...}, \mintinline[...]{lang}delim...delim, and
      // macros with a verbatim argument (\NewDocumentCommand{\code}{v}{...}).
      if (cmd === 'lstinline' || cmd === 'mintinline' || cmd === 'mint' || (sig && !sig.opaque && sig.args.startsWith('v'))) {
        let p = cmdEnd;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        while (p < len && (text[p] === '[' || text[p] === '*')) {
          if (text[p] === '*') {
            p++;
            continue;
          }
          const endOpt = text.indexOf(']', p + 1);
          if (endOpt === -1) break;
          p = endOpt + 1;
          while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        }
        if ((cmd === 'mintinline' || cmd === 'mint') && p < len && text[p] === '{') {
          const endLang = text.indexOf('}', p + 1);
          if (endLang !== -1) p = endLang + 1;
          while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        }
        if (p < len && text[p] === '{') {
          const e = matchBrace(text, p);
          i = e === -1 ? len : e;
        } else if (p < len && text[p] !== '\n') {
          const delim = text[p];
          const closeIdx = text.indexOf(delim, p + 1);
          const nl = text.indexOf('\n', p + 1);
          i = closeIdx !== -1 && (nl === -1 || closeIdx < nl) ? closeIdx + 1 : nl === -1 ? len : nl;
        } else {
          i = cmdEnd;
        }
        continue;
      }

      // Check unknown command typos (skip internal `@` macros, definitions, raw args, and active prefix typing)
      if (
        !inRawOrDef() &&
        !explOn &&
        // TikZ code names its own variables (\foreach \x in ...).
        tikzDepth === 0 &&
        !cmd.includes('@') &&
        !isKnownCmd(cmd) &&
        !(cursorPos === cmdEnd && isPrefixOfKnown(cmd))
      ) {
        const suggestion = suggestCommand(cmd);
        if (suggestion) {
          pushDiag(COMMON_CMD_TYPOS[cmd] ? 'error' : 'warning', cmdStart, cmdEnd, `Unknown command "\\${cmd}" — did you mean "\\${suggestion}"?`, true, {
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
              if (!KNOWN_ENVS.has(envName) && !knownEnvs.has(envName) && !symbols.defs?.envs[envName]) {
                const envSugg = suggestEnv(envName);
                if (envSugg) {
                  pushDiag(COMMON_ENV_TYPOS[envName] ? 'error' : 'warning', p + 1, closeBrace, `Unknown environment "${envName}" — did you mean "${envSugg}"?`, true, {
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

              if (isVerbatimEnv(envName)) {
                const endRe = new RegExp(`\\\\end\\s*\\{${escapeRe(envName)}\\}`, 'g');
                endRe.lastIndex = envTokenEnd;
                const endM = endRe.exec(text);
                if (!endM) {
                  pushDiag(fragment ? 'warning' : 'error', cmdStart, envTokenEnd, `Unclosed environment "\\begin{${envName}}"`);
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
                const skipGroup = (open: number): number => {
                  let d = 1;
                  let r = open + 1;
                  while (r < len && d > 0) {
                    if (text[r] === '\\') { r += 2; continue; }
                    if (text[r] === '%') {
                      const nlc = text.indexOf('\n', r);
                      r = nlc === -1 ? len : nlc + 1;
                      continue;
                    }
                    if (text[r] === '{') d++;
                    else if (text[r] === '}') d--;
                    r++;
                  }
                  return d === 0 ? r : -1;
                };
                skipWs();
                if (envName === 'tabular*' || envName === 'tabularx') {
                  if (q < len && text[q] === '{') {
                    const widthOpen = q;
                    const e = skipGroup(q);
                    if (e !== -1) {
                      q = e;
                      skipWs();
                    } else {
                      pushDiag('error', widthOpen, widthOpen + 1, 'Unclosed brace "{"');
                      nextPos = len;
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
                    const e = skipGroup(q);
                    if (e !== -1) nextPos = e;
                    else {
                      pushDiag('error', colsOpen, colsOpen + 1, 'Unclosed brace "{"');
                      nextPos = len;
                    }
                  } else {
                    pushDiag('error', cmdStart, envTokenEnd, `Missing column specification "{...}" after "\\begin{${envName}}"`);
                  }
                }
              }

              const display = isDisplayEnv(envName);
              const inline = !display && isInlineEnv(envName);
              envStack.push({
                name: envName,
                from: cmdStart,
                to: envTokenEnd,
                line: lineAt(lineStarts, cmdStart),
                math: display || inline,
                mathBefore: mode,
                mathDelimBefore: mathDelim,
                mathOpenPosBefore: mathOpenPos,
                mathOpenEnvDepthBefore: mathOpenEnvDepth,
                scopeIdBefore: currentScopeId,
              });
              if (isTikzEnv(envName)) tikzDepth++;
              if (display || inline) {
                mode = display ? 'display-math' : 'inline-math';
                mathDelim = envName;
                mathOpenPos = cmdStart;
                mathOpenEnvDepth = envStack.length;
                currentScopeId = ++scopeSeq;
              }
              const envSig = defs.envs[envName];
              if (envName === 'overpic' || envName === 'Overpic') queue(['raw'], envName);
              else if (envSig && envSig.args) queue([...envSig.args].map((a) => SIG_KIND[a] ?? 'normal'), envName);
              else if (!display && !inline && nextPos === envTokenEnd) {
                // Options right after \begin{env}: \begin{figure}[htbp], \begin{tcolorbox}[title=...]
                let q = envTokenEnd;
                while (q < len && (text[q] === ' ' || text[q] === '\t')) q++;
                if (text[q] === '[') queue(['normal'], envName);
              }
              i = nextPos;
              continue;
            }

            // cmd === 'end'
            let matchIdx = -1;
            for (let k = envStack.length - 1; k >= 0; k--) {
              if (envStack[k].name === envName) {
                matchIdx = k;
                break;
              }
            }

            if (matchIdx !== -1) {
              while (envStack.length - 1 > matchIdx) {
                const unclosedEnv = envStack[envStack.length - 1];
                closeEnv(unclosedEnv, envStack.length);
                envStack.pop();
                pushDiag('error', unclosedEnv.from, unclosedEnv.to, `Unclosed environment "\\begin{${unclosedEnv.name}}"`, true, {
                  label: `Insert "\\end{${unclosedEnv.name}}"`,
                  from: cmdStart,
                  to: cmdStart,
                  insert: `\\end{${unclosedEnv.name}}\n`,
                });
              }
              closeEnv(envStack[envStack.length - 1], envStack.length);
              envStack.pop();
              // TeX stops reading at \end{document}.
              if (envName === 'document') {
                i = len;
                continue;
              }
            } else if (envStack.length > 0 && envStack[envStack.length - 1].name !== 'document') {
              const topEnv = envStack[envStack.length - 1];
              closeEnv(topEnv, envStack.length);
              envStack.pop();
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
            } else if (fragment) {
              // A file \input into another may close an environment that file opened.
              if (envStack.length === 0 && braceStack.length > 0) {
                // ...but not while one of its own braces is open.
                pushDiag('error', cmdStart, envTokenEnd, `Unmatched "\\end{${envName}}"`);
              } else if (envName !== 'document') {
                pushDiag('warning', cmdStart, envTokenEnd, `"\\end{${envName}}" has no "\\begin{${envName}}" in this file`);
              }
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
        if (!matched && opaqueDepth === 0) {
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
        if (cmd === 'item' && envStack.length > 0 && envStack.every((e) => NO_ITEM_ENVS.has(e.name))) {
          pushDiag('error', cmdStart, cmdEnd, '"\\item" outside a list environment (itemize, enumerate, description)');
        }

        if (mode === 'text' && ((MATH_ONLY_CMDS.has(cmd) && !sig) || sig?.math)) {
          pushDiag('error', cmdStart, cmdEnd, `"\\${cmd}" requires math mode ($...$)`);
        }

        if (mode !== 'text' && FRAC_LIKE_CMDS.has(cmd) && !sig) {
          if (!hasTwoFracArgs(text, cmdEnd, cmd === 'cfrac')) {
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
      if (!inRawOrDef() && !explOn && !sig) {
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
              } else if (REF_CMDS.has(cmd) && symbolsLoaded && !cursorInside && !prescan.externalDocs) {
                const keys = MULTI_REF_CMDS.has(cmd) ? arg.split(',') : [arg];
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
                  const name = cleanFileArg(arg);
                  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
                  // \input{main.labels} and friends are written by the build; distributions ship a few inputs.
                  const generated = ext !== undefined && ext !== 'tex';
                  if (!generated && !DISTRO_INPUTS.has(name) && !resolveWithExts(arg, fileDir, fileSet, ['', '.tex'])) {
                    pushDiag('error', argFrom, argTo, `File "${arg.trim()}" not found in project`);
                  }
                } else if (cmd === 'bibliography' || cmd === 'addbibresource') {
                  for (const rawBib of arg.split(',')) {
                    const b = rawBib.trim();
                    if (b && !resolveWithExts(b, fileDir, fileSet, ['', '.bib'])) {
                      pushDiag('error', argFrom, argTo, `Bibliography file "${b}" not found in project`);
                    }
                  }
                } else if (cmd === 'includegraphics') {
                  if (!resolveImageTarget(arg, fileDir, prescan.graphicsPaths, fileSetLower, imageBasenames)) {
                    pushDiag('error', argFrom, argTo, `Image "${arg.trim()}" not found in project`);
                  }
                }
              }
            }
          }
        }
      }

      // Queue special brace scopes for upcoming `{...}` arguments
      if (DEF_CMDS_1_BODY.has(cmd) || XPARSE_CMDS.has(cmd)) {
        let p = cmdEnd;
        if (p < len && text[p] === '*') p++;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        pendingSkipNextCmdForDef = p < len && text[p] === '\\';
        // \NewDocumentCommand{\foo}{m o}{body}: the name, the argument specification, then the body.
        const head: FrameKind[] = XPARSE_CMDS.has(cmd) ? ['raw'] : [];
        queue(pendingSkipNextCmdForDef ? [...head, 'def'] : ['raw', ...head, 'def'], cmd);
      } else if (DEF_CMDS_2_BODY.has(cmd)) {
        queue(['raw', 'def', 'def'], cmd);
      } else if (XPARSE_ENVS.has(cmd)) {
        queue(['raw', 'raw', 'def', 'def'], cmd);
      } else if (DELIM_DEF_CMDS.has(cmd)) {
        let p = cmdEnd;
        if (p < len && text[p] === '*') p++;
        while (p < len && (text[p] === ' ' || text[p] === '\t')) p++;
        pendingSkipNextCmdForDef = p < len && text[p] === '\\';
        queue(pendingSkipNextCmdForDef ? ['def', 'def', 'def'] : ['raw', 'def', 'def', 'def'], cmd);
      } else if (PLAIN_DEF_CMDS.has(cmd) || cmd.startsWith('cs_')) {
        pendingSkipNextCmdForDef = true;
        pendingPlainDefParams = true;
        queue(['def'], cmd, false);
      } else if (DEF_ALL_ARGS.has(cmd)) {
        queue(['def', 'def', 'def', 'def', 'def', 'def'], cmd);
      } else if (cmd === 'newtheorem') {
        queue(['raw', 'raw'], cmd);
      } else if (cmd === 'let') {
        // \let\new\old, \let\new=\old: both names are read, not run.
        let p = cmdEnd;
        for (let k = 0; k < 2; k++) {
          while (p < len && (text[p] === ' ' || text[p] === '\t' || text[p] === '=')) p++;
          if (text[p] === '\\') {
            p++;
            if (p < len && isLetter(text.charCodeAt(p))) while (p < len && isLetter(text.charCodeAt(p))) p++;
            else p++;
          } else if (p < len) p++;
        }
        i = p;
        continue;
      } else if (sig) {
        if (!sig.opaque) queue([...sig.args].map((a) => SIG_KIND[a] ?? 'normal'), cmd, !!sig.opt || sig.args.length > 0);
        else if (!skipModeChecks()) queue(Array.from({ length: 9 }, () => 'opaque' as const), cmd);
      } else if (TEXTBOX_CMDS.has(cmd)) {
        const layout = TEXTBOX_ARGS[cmd] ?? 't';
        queue([...layout].map((a) => (a === 'r' ? 'raw' : mode !== 'text' ? 'textbox' : 'normal')), cmd);
      } else if (Object.hasOwn(RAW_ARG_COUNTS, cmd)) {
        const kind: FrameKind = URL_RAW_CMDS.has(cmd) ? 'url-raw' : 'raw';
        queue(Array.from({ length: RAW_ARG_COUNTS[cmd] }, () => kind), cmd);
        if (cmd === 'href' || cmd === 'hyperlink' || cmd === 'hypertarget') pendingArgQueue.push('normal');
      } else if (cmd === 'ensuremath' && mode === 'text') {
        queue(['mathbox'], cmd);
      } else if (!isKnownCmd(cmd) && !inRawOrDef() && !explOn) {
        macroArg.lastIndex = cmdEnd;
        const arg = macroArg.exec(text)?.[1].trim();
        if (arg && /^(?:fig(?:ure)?:\S+|\S+\/\S+|.+\.(?:png|jpe?g|pdf|svg|eps|tex|bib))$/i.test(arg)) {
          queue(['raw'], cmd);
        } else if (!skipModeChecks()) {
          // A command from a package we do not know: its arguments may be math, code or keys.
          queue(Array.from({ length: 9 }, () => 'opaque' as const), cmd);
        }
      } else if (isKnownCmd(cmd)) {
        // Arguments of known commands (\section{...}) hold text in the current mode.
        queue([], cmd);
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
    if (fragment) {
      // The file that \input this one may close it.
      pushDiag('warning', unclosed.from, unclosed.to, `Environment "${unclosed.name}" is not closed in this file`);
      continue;
    }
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
  // A "quoted" field value: braces inside it still nest, and only a `"` at its own depth ends it.
  let quoteDepth = -1;
  let quotePos = -1;
  let expectingKeyHeader = false;
  let headerStart = -1;
  let commentEntry = false;
  // After a field value ends, the next field needs a comma first: the end of that value.
  let valueEnd = -1;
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

    if (quoteDepth !== -1) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '{') stack.push({ ch: '{', pos: i });
      else if (ch === '}') {
        if (stack.length > quoteDepth) stack.pop();
        else {
          // A `}` that would close the entry: the quote was never closed.
          pushDiag('error', quotePos, quotePos + 1, 'Unclosed quote \'"\' in field value');
          quoteDepth = -1;
          continue;
        }
      } else if (ch === '"' && stack.length === quoteDepth) {
        quoteDepth = -1;
        valueEnd = i + 1;
      }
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
        commentEntry = entryType === 'comment';
        valueEnd = -1;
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
          expectingKeyHeader = false;
        } else if (ch !== '\n') {
          expectingKeyHeader = false;
        }
      }
    }

    // Field level: `name = value, name = value`
    if (stack.length === 1 && !expectingKeyHeader && !commentEntry) {
      if (valueEnd !== -1 && !/\s/.test(ch)) {
        if (/[a-zA-Z]/.test(ch)) {
          // Only a new field (`name =`) counts; a bare value continues with `#`.
          const m = /^[a-zA-Z][\w:.+-]*\s*=/.exec(text.slice(i, i + 64));
          if (m) {
            pushDiag('error', valueEnd, valueEnd, 'Missing "," between fields', {
              label: 'Insert ","',
              from: valueEnd,
              to: valueEnd,
              insert: ',',
            });
          }
        }
        valueEnd = -1;
      }
      if (ch === '"') {
        quoteDepth = stack.length;
        quotePos = i;
        i++;
        continue;
      }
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
        if (stack.length === 1) valueEnd = i + 1;
      }
      if (stack.length === 0) {
        expectingKeyHeader = false;
        valueEnd = -1;
      }
      i++;
      continue;
    }

    if (ch === ')' && stack.length === 1 && stack[0].ch === '(') {
      stack.pop();
      expectingKeyHeader = false;
      valueEnd = -1;
      i++;
      continue;
    }

    i++;
  }

  if (quoteDepth !== -1) pushDiag('error', quotePos, quotePos + 1, 'Unclosed quote \'"\' in field value');
  while (stack.length > 0) {
    const unclosed = stack.pop()!;
    pushDiag('error', unclosed.pos, unclosed.pos + 1, `Unclosed "${unclosed.ch}"`);
  }

  return diags;
}
