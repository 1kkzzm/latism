// Run with node --import tsx --test scripts/lint-test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { lintBib, lintLatex } from '../client/src/editor/lint.ts';
import { analyzeDefs, extractDefs } from '../client/src/editor/texdefs.ts';

const FILES = ['main.tex', 'fig_dir/plot_1.png', 'parts/part_a.tex', 'refs.bib', 'mystyle.sty'];

/** Diagnostics for `text`; `project` is the source of the project's other files (their definitions). */
function lint(text, { file = 'chapters/ch_1.tex', project = '', labels = ['fig:plot_1'], citations = [] } = {}) {
  const defs = project ? analyzeDefs(extractDefs(project)) : undefined;
  return lintLatex(text, {
    filePath: file,
    symbolsLoaded: true,
    symbols: { files: FILES, labels, citations, ...(defs ? { defs } : {}) },
  });
}
const messages = (text, opts) => lint(text, opts).map((d) => d.message);
const errors = (text, opts) => lint(text, opts).filter((d) => d.level === 'error').map((d) => d.message);
const doc = (body, preamble = '') => `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
const mainErrors = (body, preamble, opts) => errors(doc(body, preamble), { file: 'main.tex', ...opts });

// ------------------------------------------------------------------ structure

test('unmatched ends: errors in a main file, warnings in a file another one inputs', () => {
  assert.deepEqual(mainErrors(String.raw`\end{figure}\begin{table}\end{table}`), ['Unmatched "\\end{figure}"']);
  assert.deepEqual(messages(String.raw`\end{figure}\begin{table}\end{table}\end{document}`), [
    '"\\end{figure}" has no "\\begin{figure}" in this file',
  ]);
  assert.deepEqual(errors(String.raw`\begin{figure}\begin{center}\end{figure}`), ['Unclosed environment "\\begin{center}"']);
});

test('an \\end with nothing open does not throw', () => {
  assert.deepEqual(mainErrors(String.raw`\end{multicols} text`), ['Unmatched "\\end{multicols}"']);
  assert.doesNotThrow(() => lint(String.raw`\end{a}\end{b}}}\end{c}`));
});

test('an environment opened in one file and closed in the next is only a warning', () => {
  const ds = lint(String.raw`\begin{colu}[6.2]{7} text \end{colu} \begin{colu}[6]{7} more`);
  assert.deepEqual(ds.map((d) => [d.level, d.message]), [['warning', 'Environment "colu" is not closed in this file']]);
});

test('a math environment closes without reporting its own math', () => {
  assert.deepEqual(errors(String.raw`\begin{math} a_1 := \sqrt[3]{6}\text{ (x)} \end{math}`), []);
  assert.deepEqual(errors(String.raw`\begin{center} $x \end{center}`), ['Unclosed inline math "$"']);
});

test('TeX stops reading at \\end{document}', () => {
  assert.deepEqual(errors(`${doc('ok')}\nafter_end & stuff`, { file: 'main.tex' }), []);
});

// ------------------------------------------------------------------ paths, labels, citations

test('image paths, figure keys and escaped text', () => {
  assert.deepEqual(messages(String.raw`\begin{figure}
    \includegraphics[width=.8\linewidth]{../fig_dir/plot_1.png}
    \caption{Plot\_1}\label{fig:plot_1}
  \end{figure}
  \subref{fig:plot_1} \crefrange{fig:plot_1}{fig:plot_2}
  \input{../parts/part_a} \path{fig_dir/plot_1.png}`), []);
});

test('paths resolve from the main file folder, quoted and braced names too', () => {
  assert.deepEqual(messages(String.raw`\input{parts/part_a} \includegraphics{"fig_dir/plot_1"} \includegraphics{{plot_1}.png}`, { file: 'chapters/sub/x.tex' }), []);
  assert.deepEqual(messages(String.raw`\input{main.labels} \input{kvmacros} \includegraphics{https://a.b/c.png}`), []);
});

test('delimited paths and URLs end before ordinary text', () => {
  const es = messages(String.raw`\path|fig_dir/a_b.png| \url!https://a.b/c_d! text_a`);
  assert.equal(es.length, 1);
  assert.match(es[0], /Unescaped "_"/);
});

test('custom macros taking paths and figure keys', () => {
  assert.deepEqual(messages(String.raw`\myfigure[ht]{fig_dir/plot_1.png} \figref{fig:plot_1}`), []);
});

test('still warn for prose, captions and missing images', () => {
  const es = messages(String.raw`text_a \caption{Plot_1} \includegraphics{../fig_dir/missing_2.png}`);
  assert.equal(es.filter((m) => m.includes('Unescaped "_"')).length, 2);
  assert.ok(es.some((m) => m.includes('missing_2.png') && m.includes('not found')));
});

test('labels given as options count as defined', () => {
  assert.deepEqual(messages(String.raw`\begin{lstlisting}[caption=X, label=lst:code]
x_1
\end{lstlisting}
See \ref{lst:code}.`), []);
  assert.deepEqual(messages(String.raw`\ref{nope}`), ['Undefined reference "nope"']);
  assert.deepEqual(messages(String.raw`\externaldocument{other} \ref{nope}`), []);
});

// ------------------------------------------------------------------ the project's own macros

test('arguments of a project macro are checked in the mode it sets them in', () => {
  const project = String.raw`\gdef\raop#1#2#3#4{\muc{#1\rapar{\selectfont$#2$}}{#3\rapar{$#4$}}}`;
  assert.deepEqual(errors(String.raw`\raop{Selection}{\sigma_P(R)}{Lọc $P$}{\sigma_{P\land Q}(R)}`, { project }), []);
  // ...but text arguments are still text.
  assert.deepEqual(errors(String.raw`\raop{Sel_ection}{x}{y}{z}`, { project }), ['Unescaped "_" outside math mode (wrap in $...$ or write "\\_")']);
});

test('definitions in the file being edited count too, through other macros', () => {
  const src = String.raw`\ExplSyntaxOn
\cs_gset_protected:Npn \sqlColorCode #1 { \tl_set:Nx \l_tmpa_tl { \tl_to_str:n {#1} } }
\ExplSyntaxOff
\newcommand\q[1]{{\small\sqlColorCode{#1}}}
\newcommand\sql[1]{\par\q{#1}\par}
\sql{SELECT a_b FROM t WHERE x LIKE '[^0-9]'} \q{_}`;
  assert.deepEqual(errors(src), []);
});

test('\\catcode changes are followed', () => {
  assert.deepEqual(errors(String.raw`\catcode37=12\relax \sql{LIKE '%a%'} {x}`), []);
  assert.deepEqual(errors(String.raw`\catcode` + '`' + String.raw`\_=12 a_b`), []);
});

test('a macro that only works in math is reported in text', () => {
  const project = String.raw`\newcommand{\R}{\mathbb{R}} \DeclareMathOperator{\argmax}{arg\,max} \newcommand{\inl}{\ensuremath\mathsf{inl}}`;
  assert.deepEqual(errors(String.raw`$x \in \R$, $\argmax_x$ \inl`, { project }), []);
  assert.deepEqual(errors(String.raw`all of \R`, { project }), ['"\\R" requires math mode ($...$)']);
});

test('custom environments: math, alignment and verbatim bodies', () => {
  const project = String.raw`
\newenvironment{narrowmultline*}{\csname equation*\endcsname}{\csname endequation*\endcsname}
\newenvironment{tbl}[1]{\begin{tabular}{#1}}{\end{tabular}}
\lstnewenvironment{code}{}{}
\DefineVerbatimEnvironment{Code}{Verbatim}{}
\newtheorem{Theorem}{Theorem}`;
  assert.deepEqual(errors(String.raw`\begin{narrowmultline*} x_\epsilon - \epsilon \to y \end{narrowmultline*}
\begin{tbl}{cc} a & b \end{tbl}
\begin{code} a_b & $ \end{code}
\begin{Code} 50% #x \end{Code}
\begin{Theorem} ok \end{Theorem}`, { project }), []);
});

test('unknown commands: their arguments are not checked, but dollars still pair up', () => {
  assert.deepEqual(errors(String.raw`\hlfancy{x_1 & \alpha} \SI{3}{m.s^{-1}} \ce{SO4^2-}`), []);
  assert.deepEqual(errors(String.raw`$\begin{array}{c} \tikzmark{1}{$\lambda_i$} \end{array}$`), []);
});

// ------------------------------------------------------------------ math & specials

test('ampersands in matrix-like macros inside math', () => {
  assert.deepEqual(errors(String.raw`\[ \xymatrix@C=3pc{a \ar[r] & b} \] \[ \Qcircuit @C=1em @R=.7em { \lstick{0} & \qw } \]`), []);
  assert.deepEqual(errors(String.raw`Tom & Jerry`), ['Unescaped "&" outside table or alignment (write "\\&" for a literal ampersand)']);
});

test('a bare # in text is an error, macro parameters are not', () => {
  assert.deepEqual(errors(String.raw`C# and #include`), [
    'Unescaped "#" (write "\\#" for a literal hash sign)',
    'Unescaped "#" (write "\\#" for a literal hash sign)',
  ]);
  assert.deepEqual(errors(String.raw`\newtcolorbox{mybox}[1]{title=#1} \# \href{a.html#top}{x}`), []);
});

test('\\iffalse blocks and the preamble are not read as text', () => {
  assert.deepEqual(errors(String.raw`\iffalse a_b & $ \ifx\a\b \fi c^d \fi ok`), []);
  assert.deepEqual(errors(String.raw`\usepackage{x}\lstdefinestyle{s}{morekeywords={a_b}}\newcommand{\x}{y}`, { file: 'preamble.tex' }), []);
});

test('text boxes in math: \\multirow, \\resizebox and friends', () => {
  assert.deepEqual(errors(String.raw`\[ \begin{array}{cc} \multirow{2}{*}{$W_1$} & \resizebox{1cm}{!}{$x$} \end{array} \]`), []);
  assert.deepEqual(errors(String.raw`\vdots and \ldots in text`), []);
});

test('fractions: comments between arguments and \\cfrac options', () => {
  assert.deepEqual(errors(String.raw`$\frac{a}% num
{b} + \cfrac[l]{1}{2}$`), []);
  assert.deepEqual(errors(String.raw`$\frac{a}$`), ['"\\frac" requires two arguments: \\frac{num}{den}']);
});

test('typos: real neighbours of known commands are not typos', () => {
  assert.deepEqual(messages(String.raw`$a \colon b \subsetneq c \vDash d \langle x \rangle \ltimes \triangleq$ \Autoref{fig:plot_1}`), []);
  const ds = lint(String.raw`\sectoin{A} \textbff{B}`);
  assert.deepEqual(ds.map((d) => d.level), ['error', 'warning']);
});

test('environment typos: starred and differently-cased variants are real', () => {
  assert.deepEqual(messages(String.raw`\begin{enumerate*} \item a \end{enumerate*} \begin{pmatrix*} \end{pmatrix*}`), []);
  assert.deepEqual(errors(String.raw`\begin{itmeize} \end{itmeize}`), ['Unknown environment "itmeize" — did you mean "itemize"?']);
});

test('package checks: a local .sty may load the package', () => {
  assert.deepEqual(mainErrors(String.raw`\includegraphics{fig_dir/plot_1}`, String.raw`\usepackage{mystyle}`), []);
  assert.deepEqual(mainErrors(String.raw`\includegraphics{fig_dir/plot_1}`, String.raw`\usepackage{tikz}`), []);
  assert.deepEqual(mainErrors(String.raw`\includegraphics{fig_dir/plot_1}`), ['"\\includegraphics" requires \\usepackage{graphicx}']);
});

test('\\item outside a list, but not inside one', () => {
  assert.deepEqual(mainErrors(String.raw`\begin{itemize}\begin{center}\item a\end{center}\end{itemize}`), []);
  assert.deepEqual(mainErrors(String.raw`\begin{figure}\item a\end{figure}`), ['"\\item" outside a list environment (itemize, enumerate, description)']);
});

// ------------------------------------------------------------------ BibTeX

test('bib: accents with quotes inside braces', () => {
  assert.deepEqual(lintBib(String.raw`@inproceedings{a, author = {Max Sch{\"a}fer and J{\"o}rg}, title = "A {"}quoted{"} title"}
@string{ mar = {M{\"a}rz} }`, 'refs.bib').map((d) => d.message), []);
});

test('bib: missing key, missing comma between fields, unclosed quote', () => {
  assert.deepEqual(lintBib(`@book{,\n  title = {A},\n}`, 'r.bib').map((d) => d.message), ['Missing citation key before ","']);
  assert.deepEqual(lintBib(`@book{k,\n  isbn = {1}\n  address = "W",\n}`, 'r.bib').map((d) => d.message), ['Missing "," between fields']);
  assert.deepEqual(lintBib(`@book{k,\n  title = "A,\n}`, 'r.bib').map((d) => d.message), ['Unclosed quote \'"\' in field value']);
});

// ------------------------------------------------------------------ robustness

test('never throws or hangs on mangled input', () => {
  const seed = String.raw`\documentclass{article}\usepackage{amsmath}\newcommand{\x}[2]{$#1$ #2}
\begin{document}\section{A_b} $\frac{a}{b}$ \left( x \right) \begin{align} a &= b \\ \end{align}
\begin{itemize}\item \x{a_1}{b} \verb|x| \href{u#v}{w} \iffalse x \fi \catcode` + '`' + String.raw`\%=12 % \end{itemize}
\begin{tabular}{|c|} a & b \\ \end{tabular} \[ \xymatrix{a & b} \] \end{document}`;
  let state = 12345;
  const rand = (n) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % n;
  };
  const pieces = ['{', '}', '$', '\\', '\\begin{', '\\end{', '[', ']', '#', '%', '\n\n', '\\left', '\\right', '&', '_', '^', '\\verb', '\\iffalse', '\\fi', '\\catcode', '`', '\\def\\y#1{', '\\newcommand'];
  for (let k = 0; k < 3000; k++) {
    let s = seed;
    for (let m = 0; m < 1 + rand(6); m++) {
      const at = rand(s.length + 1);
      s = rand(2) ? s.slice(0, at) + pieces[rand(pieces.length)] + s.slice(at) : s.slice(0, at) + s.slice(at + 1 + rand(8));
    }
    const t0 = performance.now();
    assert.doesNotThrow(() => lint(s, { file: k % 2 ? 'main.tex' : 'ch.tex', project: s }), s);
    assert.ok(performance.now() - t0 < 200, `slow on: ${s}`);
  }
});
