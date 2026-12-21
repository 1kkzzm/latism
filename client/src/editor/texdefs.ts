/**
 * TeX vocabulary shared by the live linter (client) and the project symbol scan (server), and a reader for
 * macro and environment definitions (\newcommand, \def, \NewDocumentCommand, \newenvironment, ...) that works
 * out what each definition does with its arguments: sets them in math, as text, verbatim, or in whatever mode
 * the caller is in. The linter uses that to check `\mymacro{x_1}` the way TeX will read it.
 *
 * No imports: the server loads this file directly.
 */

// ------------------------------------------------------------------ vocabulary

export const VERBATIM_ENVS = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'SaveVerbatim', 'VerbatimOut',
  'lstlisting', 'minted', 'comment', 'alltt', 'filecontents', 'filecontents*', 'luacode', 'luacode*', 'pycode',
  'pyblock', 'pyconsole', 'pyverbatim', 'sageblock', 'sagesilent', 'sagecommandline', 'asy', 'asydef',
  'gnuplot', 'tcblisting', 'tcboutputlisting', 'dot2tex',
]);

export const DISPLAY_MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'flalign', 'flalign*', 'alignat', 'alignat*',
  'xalignat', 'xalignat*', 'xxalignat', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'displaymath', 'dmath', 'dmath*', 'dgroup', 'dgroup*', 'darray', 'darray*',
  'empheq', 'IEEEeqnarray', 'IEEEeqnarray*', 'mathpar', 'mathparpagebreakable', 'numcases', 'subnumcases',
]);

export const INLINE_MATH_ENVS = new Set(['math']);

export const ALIGNMENT_ENVS = new Set([
  'tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'longtable*', 'array', 'xtabular', 'xtabular*',
  'mpxtabular', 'supertabular', 'supertabular*', 'mpsupertabular', 'tabu', 'longtabu', 'xltabular', 'ltablex',
  'tblr', 'longtblr', 'talltblr', 'NiceTabular', 'NiceTabular*', 'NiceTabularX', 'NiceArray', 'NiceMatrix',
  'pNiceMatrix', 'bNiceMatrix', 'vNiceMatrix', 'VNiceMatrix', 'BNiceMatrix', 'blockarray', 'block', 'tabbing',
  'align', 'align*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'xalignat', 'xalignat*', 'xxalignat',
  'aligned', 'alignedat', 'split', 'eqnarray', 'eqnarray*', 'IEEEeqnarray', 'IEEEeqnarray*', 'IEEEeqnarraybox',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'matrix*', 'pmatrix*',
  'bmatrix*', 'Bmatrix*', 'vmatrix*', 'Vmatrix*', 'psmallmatrix', 'bsmallmatrix', 'Bsmallmatrix', 'vsmallmatrix',
  'Vsmallmatrix', 'cases', 'cases*', 'dcases', 'dcases*', 'rcases', 'rcases*', 'drcases', 'drcases*',
  'numcases', 'subnumcases', 'empheq', 'subarray', 'darray', 'CD', 'tikzcd', 'spreadtab', 'tabularew',
]);

export const TIKZ_ENVS = new Set([
  'tikzpicture', 'pgfpicture', 'tikzcd', 'axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'polaraxis',
  'ternaryaxis', 'smithchart', 'groupplot', 'circuitikz', 'forest', 'pspicture', 'dependency', 'scope',
  'pgfonlayer', 'tikzfigure', 'feynman', 'feynhand', 'chemfig', 'scheme', 'tikztimingtable', 'quantikz',
  'karnaugh-map', 'ganttchart',
]);

/** Commands whose `{...}` argument is set as text even inside math. */
export const TEXTBOX_CMDS = new Set([
  'text', 'textbf', 'textit', 'textrm', 'textsf', 'texttt', 'textsc', 'textup', 'textsl', 'textmd',
  'textnormal', 'emph', 'mbox', 'hbox', 'fbox', 'framebox', 'makebox', 'parbox', 'intertext', 'shortintertext',
  'tag', 'footnote', 'footnotetext', 'colorbox', 'fcolorbox', 'textsuperscript', 'textsubscript', 'shortstack', 'multirow', 'resizebox', 'scalebox', 'rotatebox', 'raisebox', 'reflectbox',
]);

/** Text-box commands whose leading arguments are options (`r`) before the text (`t`); the rest take `t`. */
export const TEXTBOX_ARGS: Record<string, string> = {
  colorbox: 'rt', fcolorbox: 'rrt', parbox: 'rt', multirow: 'rrt', resizebox: 'rrt', scalebox: 'rt',
  rotatebox: 'rt', raisebox: 'rt',
};

/** Commands whose leading N `{...}` arguments hold URLs, keys, paths, options or code (no mode checks inside). */
export const RAW_ARG_COUNTS: Record<string, number> = {
  url: 1, nolinkurl: 1, path: 1, href: 1, hyperlink: 1, hypertarget: 1, hyperref: 0,
  label: 1, ref: 1, eqref: 1, autoref: 1, Autoref: 1, cref: 1, Cref: 1, pageref: 1, nameref: 1, Nameref: 1,
  subref: 1, vref: 1, Vref: 1, vpageref: 1, cpageref: 1, Cpageref: 1, labelcref: 1, namecref: 1, nameCref: 1,
  lcnamecref: 1, crefrange: 2, Crefrange: 2, cpagerefrange: 2, Cpagerefrange: 2, zcref: 1, zref: 1, multicolumn: 2,
  cite: 1, citep: 1, citet: 1, Citep: 1, Citet: 1, parencite: 1, Parencite: 1, textcite: 1, Textcite: 1,
  autocite: 1, Autocite: 1, nocite: 1, citeauthor: 1, Citeauthor: 1, citeyear: 1, citeyearpar: 1, citetitle: 1,
  citealp: 1, citealt: 1, footcite: 1, footcitetext: 1, fullcite: 1, smartcite: 1, supercite: 1, cites: 1,
  parencites: 1, textcites: 1, autocites: 1, citeurl: 1, bibitem: 1, bibentry: 1,
  includegraphics: 1, graphicspath: 1, input: 1, include: 1, includeonly: 1, subfile: 1, InputIfFileExists: 1,
  IfFileExists: 1, lstinputlisting: 1, includepdf: 1, inputminted: 2, detokenize: 1, scantokens: 1,
  import: 2, subimport: 2, inputfrom: 2, subinputfrom: 2, includefrom: 2, subincludefrom: 2, excludeonly: 1,
  includesvg: 1, includestandalone: 1, includemedia: 2, pgfimage: 1, pgfdeclareimage: 2, externaldocument: 1,
  zexternaldocument: 1, csvautotabular: 1, csvautobooktabular: 1, csvreader: 3, csvloop: 1, csvstyle: 2, DTLforeach: 3,
  DTLloaddb: 2, DTLloadrawdb: 2, pgfplotstableread: 1, pgfplotstabletypeset: 1, newminted: 2, setminted: 1,
  usemintedstyle: 1, mint: 1, newmintinline: 2, newmint: 2,
  usepackage: 1, RequirePackage: 1, documentclass: 1, LoadClass: 1, PassOptionsToPackage: 2,
  PassOptionsToClass: 2, ProvidesPackage: 1, ProvidesFile: 1, ProvidesClass: 1,
  bibliography: 1, bibliographystyle: 1, addbibresource: 1, addglobalbib: 1, nobibliography: 1,
  begin: 1, end: 1,
  definecolor: 3, providecolor: 3, colorlet: 2, color: 1, textcolor: 1, colorbox: 1, fcolorbox: 2, pagecolor: 1,
  rowcolors: 3, rowcolor: 1, cellcolor: 1, columncolor: 1, arrayrulecolor: 1,
  hypersetup: 1, lstset: 1, lstdefinestyle: 2, lstdefinelanguage: 2, lstloadlanguages: 1, captionsetup: 1,
  pgfplotsset: 1, tikzset: 1, pgfkeys: 1, tikzstyle: 1, tcbset: 1, tcbuselibrary: 1, usetikzlibrary: 1,
  usepgfplotslibrary: 1, usepgflibrary: 1, pgfmathparse: 1, pgfmathsetmacro: 2, pgfmathtruncatemacro: 2,
  pgfmathsetlengthmacro: 2, pgfmathsetlength: 2, pgfmathsetcounter: 2, setlist: 1, sisetup: 1, geometry: 1,
  newgeometry: 1, counterwithin: 2, counterwithout: 2, numberwithin: 2, selectlanguage: 1, foreignlanguage: 1,
  setmainfont: 1, setsansfont: 1, setmonofont: 1, newfontfamily: 2, setmathfont: 1, setCJKmainfont: 1,
  fontspec: 1, newcolumntype: 2, setbeamertemplate: 1, setbeamercolor: 2, setbeamerfont: 2, usetheme: 1,
  usecolortheme: 1, usefonttheme: 1, useinnertheme: 1, useoutertheme: 1, mode: 0,
  SI: 2, si: 1, qty: 2, unit: 1, num: 1, ang: 1, SIrange: 3, numrange: 2, qtyrange: 3, SIlist: 2, numlist: 1,
  qtylist: 2, qtyproduct: 2, numproduct: 1, complexnum: 1, complexqty: 2, DeclareSIUnit: 2, tablenum: 1,
  ce: 1, cee: 1, cf: 1, pu: 1, ch: 1, chemfig: 1, schemestart: 0, chemname: 1, chemformula: 1,
  newglossaryentry: 1, newacronym: 1, gls: 1, Gls: 1, glspl: 1, Glspl: 1, GLS: 1, glsentrytext: 1,
  acrshort: 1, acrlong: 1, acrfull: 1, ac: 1, Ac: 1, acs: 1, acl: 1, acf: 1, acp: 1, acrodef: 1, DeclareAcronym: 1,
  directlua: 1, luaexec: 1, pythontex: 0, py: 1, pyc: 1, sympy: 1, sage: 1, sagestr: 1,
  qrcode: 1, barcode: 1, ean: 1, includeinkscape: 1, svgpath: 1, todo: 0, index: 1, glossary: 1,
  newcounter: 1, setcounter: 1, addtocounter: 1, stepcounter: 1, refstepcounter: 1, value: 1, arabic: 1,
  roman: 1, Roman: 1, alph: 1, Alph: 1, fnsymbol: 1, newtheorem: 1, theoremstyle: 1, pdfbookmark: 0,
  bookmark: 0, filename: 1, DeclareGraphicsExtensions: 1, DeclareGraphicsRule: 4,
  pgfdeclarelayer: 1, pgfsetlayers: 1, tikz: 1, tikzexternalize: 0, tikzsetnextfilename: 1, tikzexternalenable: 0,
};

/** Arguments that are URLs (a `%` there is not a comment). */
export const URL_RAW_CMDS = new Set(['url', 'nolinkurl', 'path', 'href']);

export const MATH_ONLY_CMDS = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'sqrt',
  'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'lim', 'limsup', 'liminf',
  'infty', 'partial', 'nabla', 'emptyset', 'varnothing',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto',
  'cdot', 'cdots', 'ddots', 'times', 'div', 'pm', 'mp', 'oplus', 'otimes',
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

// ------------------------------------------------------------------ definitions

/**
 * What a macro does with each brace argument: `m` math, `t` text (even inside math), `r` raw (never typeset,
 * or typeset verbatim: no checks), `v` verbatim (also accepts `|...|`), `n` whatever mode the caller is in.
 */
export interface MacroSig {
  args: string;
  /** Takes optional `[...]` or `*` arguments. */
  opt?: boolean;
  /** Its body only works in math mode (`\newcommand{\R}{\mathbb{R}}`). */
  math?: boolean;
  /** The definition could not be read: say nothing about its arguments. */
  opaque?: boolean;
}

export type EnvKind = 'plain' | 'math' | 'display' | 'tikz' | 'verbatim';

export interface EnvSig {
  kind: EnvKind;
  /** Its body is an alignment (tabular, align...), so `&` is fine. */
  align?: boolean;
  args: string;
  opt?: boolean;
}

export interface TexDefs {
  macros: Record<string, MacroSig>;
  envs: Record<string, EnvSig>;
}

interface RawMacro {
  name: string;
  /** One letter per parameter: `m` brace, `v` verbatim, `o` optional/star (not a brace), `x` unreadable. */
  params: string;
  body: string;
  expl: boolean;
  fixed?: MacroSig;
}

interface RawEnv {
  name: string;
  params: string;
  begin: string;
  end: string;
  expl: boolean;
  fixed?: EnvKind;
  fixedArgs?: string;
}

export interface RawDefs {
  macros: RawMacro[];
  envs: RawEnv[];
}

const isLetter = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 64;
const isExplLetter = (c: number) => isLetter(c) || c === 95 || c === 58;
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

function skipSpace(t: string, p: number): number {
  while (p < t.length && isSpace(t.charCodeAt(p))) p++;
  return p;
}

/** `t[p]` is `{`: the index just past its matching `}`, or -1. */
export function matchBrace(t: string, p: number): number {
  let depth = 0;
  for (let i = p; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 92) i++;
    else if (c === 123) depth++;
    else if (c === 125 && --depth === 0) return i + 1;
  }
  return -1;
}

/** `t[p]` is `[`: the index just past its matching `]` (braces protect `]`), or -1. */
function matchBracket(t: string, p: number): number {
  let depth = 0;
  for (let i = p; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 92) i++;
    else if (c === 123) {
      const e = matchBrace(t, i);
      if (e === -1) return -1;
      i = e - 1;
    } else if (c === 91) depth++;
    else if (c === 93 && --depth === 0) return i + 1;
  }
  return -1;
}

/** A control sequence name at `t[p] === '\\'`. */
function readCs(t: string, p: number, expl: boolean): [string, number] | null {
  if (t.charCodeAt(p) !== 92 || p + 1 >= t.length) return null;
  let q = p + 1;
  const letter = expl ? isExplLetter : isLetter;
  while (q < t.length && letter(t.charCodeAt(q))) q++;
  if (q === p + 1) q++;
  return [t.slice(p + 1, q), q];
}

/** `{\name}` or `\name`. */
function readNameArg(t: string, p: number, expl: boolean): [string, number] | null {
  p = skipSpace(t, p);
  if (t[p] === '{') {
    const inner = skipSpace(t, p + 1);
    const cs = readCs(t, inner, expl);
    if (!cs) return null;
    const close = skipSpace(t, cs[1]);
    return t[close] === '}' ? [cs[0], close + 1] : null;
  }
  return readCs(t, p, expl);
}

/** `{text}`: its trimmed content. */
function readTextArg(t: string, p: number): [string, number] | null {
  p = skipSpace(t, p);
  if (t[p] !== '{') return null;
  const e = matchBrace(t, p);
  return e === -1 ? null : [t.slice(p + 1, e - 1).trim(), e];
}

function readBody(t: string, p: number): [string, number] | null {
  p = skipSpace(t, p);
  if (t[p] !== '{') return null;
  const e = matchBrace(t, p);
  return e === -1 ? null : [t.slice(p + 1, e - 1), e];
}

function skipOpts(t: string, p: number): number {
  for (;;) {
    const q = skipSpace(t, p);
    if (t[q] !== '[') return p;
    const e = matchBracket(t, q);
    if (e === -1) return p;
    p = e;
  }
}

/** `[n][default]` after \newcommand{\x}: the parameter letters. */
function readArity(t: string, p: number): [string, number] {
  let q = skipSpace(t, p);
  let n = 0;
  let hasDefault = false;
  if (t[q] === '[') {
    const e = matchBracket(t, q);
    if (e !== -1) {
      n = Math.min(9, parseInt(t.slice(q + 1, e - 1), 10) || 0);
      p = e;
      q = skipSpace(t, p);
      if (t[q] === '[') {
        const e2 = matchBracket(t, q);
        if (e2 !== -1) {
          hasDefault = true;
          p = e2;
        }
      }
    }
  }
  const params = n === 0 ? '' : (hasDefault ? 'o' : 'm') + 'm'.repeat(n - 1);
  return [params, p];
}

/** An xparse argument specification as parameter letters. */
function readSpec(spec: string): string {
  let out = '';
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i];
    if (c === ' ' || c === '+' || c === '!') continue;
    if (c === '>') {
      // An argument processor: >{\SplitList{,}}
      const q = skipSpace(spec, i + 1);
      const e = spec[q] === '{' ? matchBrace(spec, q) : -1;
      if (e === -1) return out + 'x';
      i = e - 1;
      continue;
    }
    if (c === 'm' || c === 'g') out += 'm';
    else if (c === 'v') out += 'v';
    else if (c === 'o' || c === 's') out += 'o';
    else if (c === 'O' || c === 'G') {
      out += c === 'O' ? 'o' : 'm';
      const q = skipSpace(spec, i + 1);
      const e = spec[q] === '{' ? matchBrace(spec, q) : -1;
      if (e !== -1) i = e - 1;
    } else if (c === 't') {
      out += 'o';
      i++;
    } else if (c === 'd') {
      out += 'o';
      i += 2;
    } else if (c === 'D') {
      out += 'o';
      i += 2;
      const q = skipSpace(spec, i + 1);
      const e = spec[q] === '{' ? matchBrace(spec, q) : -1;
      if (e !== -1) i = e - 1;
    } else if (c === 'b') {
      // An environment body: not a parameter of \begin.
    } else return out + 'x';
  }
  return out;
}

/** `#1#2` after \def\name: the parameter letters, or `x` for delimited parameters. */
function readDefParams(t: string, p: number): [string, number] {
  let q = p;
  let n = 0;
  while (q < t.length && t[q] !== '{') {
    if (t[q] === '#' && /[1-9]/.test(t[q + 1] ?? '')) {
      n++;
      q += 2;
    } else if (isSpace(t.charCodeAt(q))) q++;
    else return ['x', q];
  }
  return ['m'.repeat(n), q];
}

const DEFINER_RE = new RegExp(
  '\\\\(' +
    [
      'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newrobustcmd', 'renewrobustcmd',
      'providerobustcmd', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
      'DeclareDocumentCommand', 'NewExpandableDocumentCommand', 'DeclareExpandableDocumentCommand',
      'NewTotalTCBox', 'DeclareTotalTCBox', 'RenewTotalTCBox', 'ProvideTotalTCBox', 'def', 'gdef', 'edef',
      'xdef', 'DeclareMathOperator', 'DeclarePairedDelimiterX', 'DeclarePairedDelimiter', 'newenvironment',
      'renewenvironment', 'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'ProvideDocumentEnvironment',
      'DeclareDocumentEnvironment', 'lstnewenvironment', 'DefineVerbatimEnvironment',
      'RecustomVerbatimEnvironment', 'CustomVerbatimEnvironment', 'newminted', 'newtcblisting',
      'renewtcblisting', 'NewTCBListing', 'DeclareTCBListing', 'newtheorem', 'declaretheorem', 'newtcolorbox',
      'renewtcolorbox', 'NewTColorBox', 'DeclareTColorBox', 'newtcbtheorem', 'newmdenv', 'newfloat',
      'newlength', 'newsavebox', 'newcount', 'newdimen', 'newskip', 'newtoks', 'newbox', 'newif', 'let',
      'pgfmathsetmacro', 'pgfmathtruncatemacro', 'newcounter', 'SetKwFunction', 'SetKwProg', 'SetKwInOut',
      'SetKwInput', 'SetKwData', 'SetKwBlock', 'SetKwIF', 'SetKwFor', 'SetKwRepeat', 'SetKwSwitch', 'SetKw',
      'algnewcommand', 'algrenewcommand', 'newacronym', 'ExplSyntaxOn', 'ExplSyntaxOff',
      'cs_(?:new|set|gset)(?:_protected)?(?:_nopar)?:Np[nxe]',
    ].join('|') +
    ')(?![a-zA-Z@])',
  'g',
);

const NEWCOMMAND_LIKE = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newrobustcmd', 'renewrobustcmd',
  'providerobustcmd', 'algnewcommand', 'algrenewcommand',
]);
const XPARSE_CMD = new Set([
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'NewExpandableDocumentCommand', 'DeclareExpandableDocumentCommand',
]);
const TOTAL_TCBOX = new Set(['NewTotalTCBox', 'DeclareTotalTCBox', 'RenewTotalTCBox', 'ProvideTotalTCBox']);
const XPARSE_ENV = new Set([
  'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'ProvideDocumentEnvironment', 'DeclareDocumentEnvironment',
]);
const VERB_ENV_DEFINERS = new Set([
  'DefineVerbatimEnvironment', 'RecustomVerbatimEnvironment', 'CustomVerbatimEnvironment',
  'newtcblisting', 'renewtcblisting', 'NewTCBListing', 'DeclareTCBListing',
]);
const PLAIN_ENV_DEFINERS = new Set([
  'newtheorem', 'declaretheorem', 'newtcolorbox', 'renewtcolorbox', 'NewTColorBox', 'DeclareTColorBox',
  'newmdenv', 'newfloat',
]);
const NAME_ONLY_DEFINERS = new Set([
  'newlength', 'newsavebox', 'newcount', 'newdimen', 'newskip', 'newtoks', 'newbox', 'pgfmathsetmacro',
  'pgfmathtruncatemacro',
]);

/**
 * Finds the definitions in `text` (comments already removed). Unreadable ones are kept as `opaque`, so the
 * linter still knows the name and stays quiet about its arguments.
 */
export function extractDefs(text: string): RawDefs {
  const macros: RawMacro[] = [];
  const envs: RawEnv[] = [];
  let expl = false;
  const opaque = (name: string) => macros.push({ name, params: '', body: '', expl, fixed: { args: '', opaque: true } });
  DEFINER_RE.lastIndex = 0;
  for (let m = DEFINER_RE.exec(text); m; m = DEFINER_RE.exec(text)) {
    const kind = m[1];
    let p = m.index + m[0].length;
    if (kind === 'ExplSyntaxOn' || kind === 'ExplSyntaxOff') {
      expl = kind === 'ExplSyntaxOn';
      continue;
    }
    if (text[p] === '*') p++;
    if (NEWCOMMAND_LIKE.has(kind)) {
      const name = readNameArg(text, p, expl);
      if (!name) continue;
      const [params, q] = readArity(text, name[1]);
      const body = readBody(text, q);
      if (!body) opaque(name[0]);
      else macros.push({ name: name[0], params, body: body[0], expl });
    } else if (XPARSE_CMD.has(kind) || TOTAL_TCBOX.has(kind)) {
      const name = readNameArg(text, p, expl);
      const spec = name && readTextArg(text, name[1]);
      if (!name || !spec) continue;
      let q = spec[1];
      if (TOTAL_TCBOX.has(kind)) {
        const opts = readBody(text, q);
        if (!opts) continue;
        q = opts[1];
      }
      const body = readBody(text, q);
      if (!body) opaque(name[0]);
      else macros.push({ name: name[0], params: readSpec(spec[0]), body: body[0], expl });
    } else if (kind === 'def' || kind === 'gdef' || kind === 'edef' || kind === 'xdef' || kind.startsWith('cs_')) {
      const isExpl = expl || kind.startsWith('cs_');
      const cs = readCs(text, skipSpace(text, p), isExpl);
      if (!cs) continue;
      const [params, q] = readDefParams(text, cs[1]);
      const body = params === 'x' ? null : readBody(text, q);
      if (!body) opaque(cs[0]);
      else macros.push({ name: cs[0], params, body: body[0], expl: isExpl });
    } else if (kind === 'DeclareMathOperator') {
      const name = readNameArg(text, p, expl);
      if (name) macros.push({ name: name[0], params: '', body: '', expl, fixed: { args: '', math: true } });
    } else if (kind === 'DeclarePairedDelimiter' || kind === 'DeclarePairedDelimiterX') {
      const name = readNameArg(text, p, expl);
      if (!name) continue;
      const [params] = kind === 'DeclarePairedDelimiterX' ? readArity(text, name[1]) : ['m'];
      macros.push({ name: name[0], params: '', body: '', expl, fixed: { args: 'm'.repeat(params.length || 1), opt: true, math: true } });
    } else if (kind === 'newenvironment' || kind === 'renewenvironment' || kind === 'lstnewenvironment') {
      const name = readTextArg(text, p);
      if (!name) continue;
      const [params, q] = readArity(text, name[1]);
      const begin = readBody(text, q);
      const end = begin && readBody(text, begin[1]);
      envs.push({
        name: name[0],
        params,
        begin: begin?.[0] ?? '',
        end: end?.[0] ?? '',
        expl,
        ...(kind === 'lstnewenvironment' ? { fixed: 'verbatim' as const } : !end ? { fixed: 'plain' as const } : {}),
      });
    } else if (XPARSE_ENV.has(kind)) {
      const name = readTextArg(text, p);
      const spec = name && readTextArg(text, name[1]);
      if (!name || !spec) continue;
      const begin = readBody(text, spec[1]);
      const end = begin && readBody(text, begin[1]);
      const params = readSpec(spec[0]);
      envs.push({ name: name[0], params, begin: begin?.[0] ?? '', end: end?.[0] ?? '', expl, ...(end ? {} : { fixed: 'plain' as const }) });
    } else if (VERB_ENV_DEFINERS.has(kind) || PLAIN_ENV_DEFINERS.has(kind)) {
      const name = readTextArg(text, skipOpts(text, p));
      if (!name) continue;
      for (const n of name[0].split(',')) {
        const env = n.trim();
        if (env) envs.push({ name: env, params: '', begin: '', end: '', expl, fixed: VERB_ENV_DEFINERS.has(kind) ? 'verbatim' : 'plain' });
      }
    } else if (kind === 'newtcbtheorem') {
      // \begin{name}{title}{label}
      const name = readTextArg(text, skipOpts(text, p));
      if (name) envs.push({ name: name[0], params: '', begin: '', end: '', expl, fixed: 'plain', fixedArgs: 'nr' });
    } else if (kind === 'newminted') {
      const q = skipSpace(text, p);
      let envName: string | null = null;
      let r = q;
      if (text[q] === '[') {
        const e = matchBracket(text, q);
        if (e === -1) continue;
        envName = text.slice(q + 1, e - 1).trim();
        r = e;
      }
      const lang = readTextArg(text, r);
      if (!lang) continue;
      envs.push({ name: envName || `${lang[0]}code`, params: '', begin: '', end: '', expl, fixed: 'verbatim' });
      if (!envName) macros.push({ name: `${lang[0]}inline`, params: '', body: '', expl, fixed: { args: 'v', opt: true } });
    } else if (NAME_ONLY_DEFINERS.has(kind)) {
      const name = readNameArg(text, p, expl);
      if (name) macros.push({ name: name[0], params: '', body: '', expl, fixed: { args: '' } });
    } else if (kind === 'let') {
      const name = readCs(text, skipSpace(text, p), expl);
      if (name) opaque(name[0]);
    } else if (kind === 'newif') {
      const name = readCs(text, skipSpace(text, p), expl);
      if (name && name[0].startsWith('if')) {
        const base = name[0].slice(2);
        for (const n of [name[0], `${base}true`, `${base}false`]) macros.push({ name: n, params: '', body: '', expl, fixed: { args: '' } });
      }
    } else if (kind === 'newcounter') {
      const name = readTextArg(text, p);
      if (name && /^[a-zA-Z]+$/.test(name[0])) macros.push({ name: `the${name[0]}`, params: '', body: '', expl, fixed: { args: '' } });
    } else if (kind.startsWith('SetKw')) {
      const name = readNameArg(text, p, expl) ?? (() => {
        const t = readTextArg(text, p);
        return t && /^[a-zA-Z]+$/.test(t[0]) ? ([t[0], t[1]] as [string, number]) : null;
      })();
      if (name) opaque(name[0]);
    } else if (kind === 'newacronym') {
      // Keys, not commands.
    }
  }
  return { macros, envs };
}

// ------------------------------------------------------------------ analysis

const STR_FUNCS = /^(?:tl_to_str|str_|detokenize|string|meaning|url|path|nolinkurl)/;

interface BodyScan {
  uses: Map<number, Set<string>>;
  mathOnly: boolean;
  adaptive: boolean;
  /** Still in math at the end (a `$` or `\[` or math environment left open). */
  endMath: 'inline' | 'display' | null;
  /** Environments opened and not closed, outermost first. */
  openEnvs: string[];
  /** Commands seen (to spot `\verbatim`, `\tabular`, `\tikzpicture` in environment code). */
  cmds: Set<string>;
}

function scanBody(body: string, expl: boolean, macros: Record<string, MacroSig>): BodyScan {
  const uses = new Map<number, Set<string>>();
  const cmds = new Set<string>();
  // math: true in math, false in text, null in whatever the caller is in
  type Ctx = { math: boolean | null; raw: boolean };
  const stack: Ctx[] = [];
  let cur: Ctx = { math: null, raw: false };
  let pending: string[] = [];
  const mathOpen: { kind: 'inline' | 'display'; prev: boolean | null; env?: string }[] = [];
  const openEnvs: string[] = [];
  let mathOnly = false;
  let adaptive = false;
  let csRaw = 0;
  // After \tikz or \begin{tikzpicture} the rest is TikZ code: parameters used there are not ours to check.
  let tikz = false;
  const letter = expl ? isExplLetter : isLetter;
  const hit = () => {
    if (cur.math === null && !cur.raw && csRaw === 0) mathOnly = true;
  };
  const openMath = (kind: 'inline' | 'display', env?: string) => {
    mathOpen.push({ kind, prev: cur.math, env });
    cur.math = true;
  };
  const closeMath = () => {
    const top = mathOpen.pop();
    if (top) cur.math = top.prev;
  };
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (c === 92) {
      const next = body.charCodeAt(i + 1);
      if (!letter(next)) {
        if (!cur.raw) {
          if (next === 40 || next === 91) openMath(next === 40 ? 'inline' : 'display');
          else if (next === 41 || next === 93) closeMath();
        }
        i++;
        if (pending.length) pending = [];
        continue;
      }
      let j = i + 1;
      while (j < body.length && letter(body.charCodeAt(j))) j++;
      const name = body.slice(i + 1, j);
      i = j - 1;
      cmds.add(name);
      if (cur.raw) continue;
      if (name === 'csname') {
        // \csname equation*\endcsname: an environment's code run by name.
        const e = body.indexOf('\\endcsname', j);
        if (e !== -1 && !body.slice(j, e).includes('#')) {
          cmds.add(body.slice(j, e).trim());
          i = e + 9;
          continue;
        }
        csRaw++;
      }
      else if (name === 'endcsname') csRaw = Math.max(0, csRaw - 1);
      else if (name === 'ifmmode' || (name === 'ensuremath' && body.charCodeAt(skipSpace(body, j)) !== 123)) adaptive = true;
      else if (name === 'tikz' || name === 'tikzpicture') tikz = true;
      else if (name === 'ensuremath') pending = ['m'];
      else if (name === 'begin' || name === 'end') {
        const q = skipSpace(body, j);
        if (body[q] === '{') {
          const e = body.indexOf('}', q);
          if (e !== -1) {
            const env = body.slice(q + 1, e).trim();
            i = e;
            if (name === 'begin') {
              openEnvs.push(env);
              if (TIKZ_ENVS.has(env)) tikz = true;
              if (DISPLAY_MATH_ENVS.has(env)) openMath('display', env);
              else if (INLINE_MATH_ENVS.has(env)) openMath('inline', env);
            } else {
              const k = openEnvs.lastIndexOf(env);
              if (k !== -1) openEnvs.length = k;
              if (mathOpen.length && mathOpen[mathOpen.length - 1].env === env) closeMath();
            }
          }
        }
        pending = [];
      } else if (TEXTBOX_CMDS.has(name)) pending = name === 'textcolor' || name === 'colorbox' ? ['r', 't'] : name === 'fcolorbox' ? ['r', 'r', 't'] : name === 'parbox' ? ['r', 't'] : ['t'];
      else if (Object.hasOwn(RAW_ARG_COUNTS, name)) pending = Array.from({ length: RAW_ARG_COUNTS[name] }, () => 'r');
      else if (STR_FUNCS.test(name)) pending = ['r', 'r'];
      else if (Object.hasOwn(macros, name)) {
        const sig = macros[name];
        if (sig.math) hit();
        pending = sig.opaque ? [] : [...sig.args].map((a) => (a === 'v' ? 'r' : a));
      } else {
        if (MATH_ONLY_CMDS.has(name)) hit();
        pending = [];
      }
      continue;
    }
    if (c === 123) {
      stack.push(cur);
      const k = pending.shift();
      cur = k === 'm' ? { math: true, raw: cur.raw } : k === 't' ? { math: false, raw: cur.raw } : k === 'r' ? { math: cur.math, raw: true } : { ...cur };
      continue;
    }
    if (c === 125) {
      cur = stack.pop() ?? { math: null, raw: false };
      continue;
    }
    if (c === 91 && pending.length) {
      const e = matchBracket(body, i);
      if (e !== -1) {
        i = e - 1;
        continue;
      }
    }
    if (c === 35) {
      const d = body.charCodeAt(i + 1);
      if (d === 35) {
        // ##1: a parameter of a definition inside this one.
        i += 2;
        continue;
      }
      if (d >= 49 && d <= 57) {
        const k = d - 48;
        const kind = cur.raw || csRaw > 0 || tikz ? 'r' : cur.math === true ? 'm' : cur.math === false ? 't' : 'n';
        if (!uses.has(k)) uses.set(k, new Set());
        uses.get(k)!.add(kind);
        i++;
        continue;
      }
    }
    if (!cur.raw && c === 36) {
      if (body.charCodeAt(i + 1) === 36) {
        i++;
        if (mathOpen.length && mathOpen[mathOpen.length - 1].kind === 'display' && !mathOpen[mathOpen.length - 1].env) closeMath();
        else openMath('display');
      } else if (mathOpen.length && mathOpen[mathOpen.length - 1].kind === 'inline' && !mathOpen[mathOpen.length - 1].env) closeMath();
      else openMath('inline');
    } else if (!expl && (c === 94 || c === 95)) hit();
    if (pending.length && !isSpace(c)) pending = [];
  }
  const top = mathOpen.length ? mathOpen[mathOpen.length - 1] : null;
  return { uses, mathOnly, adaptive, endMath: top ? top.kind : null, openEnvs, cmds };
}

function argKinds(params: string, uses: Map<number, Set<string>>): { args: string; opt: boolean } {
  let args = '';
  for (let k = 1; k <= params.length; k++) {
    const p = params[k - 1];
    if (p === 'v') args += 'v';
    if (p !== 'm') continue;
    const u = uses.get(k);
    if (!u || u.has('r')) args += 'r';
    else if (u.size === 1) args += [...u][0];
    else args += 'n';
  }
  return { args, opt: params.includes('o') };
}

function sameSig(a: MacroSig | undefined, b: MacroSig): boolean {
  return !!a && a.args === b.args && !!a.opt === !!b.opt && !!a.math === !!b.math && !!a.opaque === !!b.opaque;
}

/**
 * Works out each definition's signature. `base` holds signatures already known (from other files); the
 * definitions here win over it. Definitions refer to each other, so this repeats until nothing changes.
 */
export function analyzeDefs(raw: RawDefs, base?: TexDefs): TexDefs {
  const macros: Record<string, MacroSig> = { ...(base?.macros ?? {}) };
  const envs: Record<string, EnvSig> = { ...(base?.envs ?? {}) };
  for (const def of raw.macros) if (def.fixed) macros[def.name] = def.fixed;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const def of raw.macros) {
      if (def.fixed) continue;
      let sig: MacroSig;
      if (def.params.includes('x')) sig = { args: '', opaque: true };
      else {
        const scan = scanBody(def.body, def.expl, macros);
        const { args, opt } = argKinds(def.params, scan.uses);
        sig = { args, ...(opt ? { opt } : {}), ...(scan.mathOnly && !scan.adaptive ? { math: true } : {}) };
      }
      if (!sameSig(macros[def.name], sig)) {
        macros[def.name] = sig;
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const env of raw.envs) {
    if (env.fixed) {
      // Brace parameters of environments whose code we did not read: assume the caller's mode.
      const args = env.fixedArgs ?? env.params.replace(/[ox]/g, '').replace(/m/g, 'n').replace(/v/g, 'r');
      envs[env.name] = { kind: env.fixed, args, ...(env.params.includes('o') ? { opt: true } : {}) };
      continue;
    }
    const scan = scanBody(env.begin, env.expl, macros);
    const { args, opt } = argKinds(env.params.replace(/x/g, ''), scan.uses);
    const inner = scan.openEnvs[scan.openEnvs.length - 1];
    const cmdIn = (set: Set<string>) => [...scan.cmds].some((n) => set.has(n));
    let kind: EnvKind = 'plain';
    let align = false;
    // Environment code is often the environment's internal command: \verbatim, \equation, \csname align*\endcsname.
    if ((inner && VERBATIM_ENVS.has(inner)) || cmdIn(VERBATIM_ENVS) || scan.cmds.has('VerbatimEnvironment')) kind = 'verbatim';
    else if ((inner && TIKZ_ENVS.has(inner)) || scan.cmds.has('tikzpicture') || scan.cmds.has('pgfpicture')) kind = 'tikz';
    else if (scan.endMath) kind = scan.endMath === 'inline' ? 'math' : 'display';
    else if (cmdIn(DISPLAY_MATH_ENVS)) kind = 'display';
    if ((inner && ALIGNMENT_ENVS.has(inner)) || cmdIn(ALIGNMENT_ENVS) || scan.cmds.has('halign')) align = true;
    envs[env.name] = { kind, ...(align ? { align } : {}), args, ...(opt ? { opt } : {}) };
  }
  return { macros, envs };
}
