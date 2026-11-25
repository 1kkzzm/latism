/**
 * LaTeX support for CodeMirror: syntax highlighting, autocompletion
 * (commands, project macros, environments, smart \end, \usepackage, \ref labels, \cite keys)
 * and formatting shortcuts.
 */
import type { CitationDetail, LabelDetail, OutlineItem } from '../api';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import {
  autocompletion, snippet, snippetCompletion, type Completion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete';
import { latexTemplates, slashTemplates } from './templates';
import { withUsageBoost } from './usage';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';

export const latexLanguage = StreamLanguage.define(stex);

export const latexLanguageData = EditorState.languageData.of(() => [
  { commentTokens: { line: '%' }, closeBrackets: { brackets: ['(', '[', '{', '$'] } },
]);

// ------------------------------------------------------------------ commands & packages

const snippets: [string, string, string?][] = [
  ['\\section', '\\section{${title}}', 'Section'],
  ['\\subsection', '\\subsection{${title}}', 'Subsection'],
  ['\\subsubsection', '\\subsubsection{${title}}', 'Subsubsection'],
  ['\\chapter', '\\chapter{${title}}', 'Chapter'],
  ['\\paragraph', '\\paragraph{${title}}', 'Paragraph'],
  ['\\textbf', '\\textbf{${}}', 'Bold (Ctrl+B)'],
  ['\\textit', '\\textit{${}}', 'Italic (Ctrl+I)'],
  ['\\underline', '\\underline{${}}', 'Underline (Ctrl+U)'],
  ['\\emph', '\\emph{${}}', 'Emphasis'],
  ['\\texttt', '\\texttt{${}}', 'Monospace'],
  ['\\textsc', '\\textsc{${}}', 'Small caps'],
  ['\\text', '\\text{${}}', 'Text inside math'],
  ['\\mathbf', '\\mathbf{${}}', 'Bold math'],
  ['\\boldsymbol', '\\boldsymbol{${}}', 'Bold Greek/symbol'],
  ['\\mathbb', '\\mathbb{${R}}', 'Blackboard bold'],
  ['\\mathcal', '\\mathcal{${}}', 'Calligraphic'],
  ['\\mathrm', '\\mathrm{${}}', 'Upright math'],
  ['\\label', '\\label{${}}', 'Label'],
  ['\\ref', '\\ref{${}}', 'Reference'],
  ['\\eqref', '\\eqref{${}}', 'Equation reference'],
  ['\\autoref', '\\autoref{${}}', 'Auto-named reference'],
  ['\\cref', '\\cref{${}}', 'Clever reference'],
  ['\\Cref', '\\Cref{${}}', 'Capitalized reference'],
  ['\\pageref', '\\pageref{${}}', 'Page reference'],
  ['\\cite', '\\cite{${}}', 'Citation'],
  ['\\parencite', '\\parencite{${}}', 'Parenthetical cite'],
  ['\\textcite', '\\textcite{${}}', 'Narrative cite'],
  ['\\footnote', '\\footnote{${}}', 'Footnote'],
  ['\\url', '\\url{${}}', 'URL'],
  ['\\href', '\\href{${https://}}{${text}}', 'Hyperlink'],
  ['\\enquote', '\\enquote{${}}', 'Quoted text'],
  ['\\includegraphics', '\\includegraphics[width=${0.8}\\linewidth]{${file}}', 'Insert image'],
  ['\\input', '\\input{${file}}', 'Include .tex file'],
  ['\\include', '\\include{${file}}', 'Include chapter on new page'],
  ['\\usepackage', '\\usepackage{${package}}', 'Load package'],
  ['\\documentclass', '\\documentclass[${12pt,a4paper}]{${article}}', 'Document class'],
  ['\\caption', '\\caption{${}}', 'Figure/table caption'],
  ['\\frac', '\\frac{${a}}{${b}}', 'Fraction'],
  ['\\dfrac', '\\dfrac{${a}}{${b}}', 'Display fraction'],
  ['\\binom', '\\binom{${n}}{${k}}', 'Binomial'],
  ['\\sqrt', '\\sqrt{${}}', 'Square root'],
  ['\\sum', '\\sum_{${i=1}}^{${n}}', 'Summation'],
  ['\\prod', '\\prod_{${i=1}}^{${n}}', 'Product'],
  ['\\int', '\\int_{${a}}^{${b}}', 'Integral'],
  ['\\lim', '\\lim_{${x \\to \\infty}}', 'Limit'],
  ['\\hat', '\\hat{${}}', 'Hat accent'],
  ['\\vec', '\\vec{${}}', 'Vector arrow'],
  ['\\bar', '\\bar{${}}', 'Bar accent'],
  ['\\tilde', '\\tilde{${}}', 'Tilde accent'],
  ['\\overline', '\\overline{${}}', 'Overline'],
  ['\\underbrace', '\\underbrace{${expr}}_{${note}}', 'Underbrace'],
  ['\\left(', '\\left( ${} \\right)', 'Auto-sized ( )'],
  ['\\left[', '\\left[ ${} \\right]', 'Auto-sized [ ]'],
  ['\\left\\{', '\\left\\{ ${} \\right\\}', 'Auto-sized { }'],
  ['\\hspace', '\\hspace{${1cm}}'],
  ['\\vspace', '\\vspace{${1cm}}'],
  ['\\newcommand', '\\newcommand{\\${name}}{${definition}}', 'Define macro'],
  ['\\item', '\\item ${}'],
  ['\\multicolumn', '\\multicolumn{${2}}{${c}}{${text}}'],
  ['\\textcolor', '\\textcolor{${red}}{${text}}'],
];

const plainCommands = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'lambda', 'mu', 'nu',
  'xi', 'pi', 'rho', 'sigma', 'tau', 'phi', 'varphi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi',
  'Pi', 'Sigma', 'Phi', 'Psi', 'Omega', 'infty', 'partial', 'nabla', 'emptyset', 'varnothing', 'ell', 'hbar',
  'cdot', 'cdots', 'ldots', 'vdots', 'ddots', 'times', 'div', 'pm', 'mp', 'oplus', 'otimes',
  'leq', 'geq', 'neq', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto', 'll', 'gg',
  'in', 'notin', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap', 'setminus', 'forall', 'exists', 'neg',
  'land', 'lor', 'rightarrow', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow', 'to', 'mapsto',
  'implies', 'iff', 'quad', 'qquad', 'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'newpage',
  'clearpage', 'centering', 'raggedright', 'raggedleft', 'noindent', 'today', 'hline', 'toprule', 'midrule',
  'bottomrule', 'linewidth', 'textwidth', 'small', 'large', 'Large', 'LARGE', 'footnotesize', 'scriptsize', 'tiny',
  'huge', 'bfseries', 'itshape', 'appendix', 'bibliography', 'bibliographystyle', 'printbibliography',
  'addbibresource', 'author', 'title', 'date', 'LaTeX', 'TeX', 'sin', 'cos', 'tan', 'log', 'ln', 'exp', 'min', 'max',
  'sup', 'inf', 'det', 'dim', 'ker', 'arg',
];

const commonPackages: [string, string][] = [
  ['amsmath', 'Math environments & align'],
  ['amssymb', 'Extra math symbols'],
  ['amsthm', 'Theorem & proof environments'],
  ['mathtools', 'Extended amsmath tools'],
  ['bm', 'Bold math symbols'],
  ['siunitx', 'SI units & numbers'],
  ['graphicx', 'Include images'],
  ['subcaption', 'Side-by-side subfigures'],
  ['caption', 'Custom figure/table captions'],
  ['float', 'Exact [H] float placement'],
  ['wrapfig', 'Text-wrapped figures'],
  ['booktabs', 'Clean \\toprule / \\midrule tables'],
  ['tabularx', 'Auto-width table columns'],
  ['longtable', 'Multi-page tables'],
  ['multirow', 'Merged table rows'],
  ['array', 'Custom table column formats'],
  ['enumitem', 'Custom list spacing & labels'],
  ['xcolor', 'Colors & tinted boxes'],
  ['tikz', 'Vector diagrams & drawings'],
  ['pgfplots', 'Scientific plots'],
  ['tcolorbox', 'Styled callout & theorem boxes'],
  ['listings', 'Source code blocks'],
  ['algorithm2e', 'Algorithm pseudocode'],
  ['algpseudocode', 'Algorithmicx pseudocode'],
  ['hyperref', 'Clickable links & PDF bookmarks'],
  ['cleveref', 'Smart \\cref cross-references'],
  ['url', 'Formatted URLs'],
  ['geometry', 'Page margins & paper size'],
  ['fancyhdr', 'Custom headers & footers'],
  ['setspace', 'Line spacing (\\onehalfspacing)'],
  ['microtype', 'Refined typography & kerning'],
  ['babel', 'Language hyphenation & labels'],
  ['fontspec', 'System fonts (XeLaTeX / LuaLaTeX)'],
  ['lmodern', 'Scalable Latin Modern fonts'],
  ['csquotes', 'Context-sensitive quotation marks'],
  ['biblatex', 'Modern bibliography engine'],
  ['natbib', 'Author-year citations (\\citep, \\citet)'],
];

const environments = [
  'itemize', 'enumerate', 'description', 'figure', 'table', 'tabular', 'equation', 'equation*', 'align',
  'align*', 'gather', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'center', 'flushleft', 'flushright',
  'minipage', 'quote', 'abstract', 'verbatim', 'lstlisting', 'frame', 'block', 'alertblock', 'exampleblock',
  'columns', 'theorem', 'proof', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'document',
  'subfigure', 'tikzpicture', 'array', 'tabularx', 'longtable', 'thebibliography',
];

const envBodies: Record<string, string> = {
  itemize: '  \\item ${}',
  enumerate: '  \\item ${}',
  figure: '  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${file}}\n  \\caption{${caption}}\n  \\label{fig:${label}}',
  table:
    '  \\centering\n  \\caption{${caption}}\n  \\label{tab:${label}}\n  \\begin{tabular}{${lcc}}\n    \\toprule\n    ${} \\\\\n    \\bottomrule\n  \\end{tabular}',
  tabular: '  ${} \\\\',
  frame: '  \\frametitle{${title}}\n  ${}',
};

const envOptions: Record<string, string> = { figure: '[htbp]', table: '[htbp]', tabular: '{${lcc}}' };

function envSnippet(env: string): string {
  const opt = envOptions[env] ?? '';
  const body = envBodies[env] ?? '  ${}';
  return `\\begin{${env}}${opt}\n${body}\n\\end{${env}}`;
}

/** Consumes an auto-inserted closing `}` right after `to` so `\begin{item|}` never leaves `\end{itemize}}`. */
function applyEnvironment(env: string) {
  const body = envSnippet(env);
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    const end = view.state.sliceDoc(to, to + 1) === '}' ? to + 1 : to;
    snippet(body)(view, completion, from, end);
  };
}

/** Inserts a brace argument (`\ref{fig:1}`) and steps past an existing `}` (or adds `}` when missing). */
function applyBraceArg(value: string, allowList = false) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const nextChar = view.state.sliceDoc(to, to + 1);
    if (nextChar === '}') {
      view.dispatch({
        changes: { from, to, insert: value },
        selection: { anchor: from + value.length + 1 },
        userEvent: 'input.complete',
      });
      return;
    }
    const suffix = allowList && nextChar === ',' ? '' : '}';
    view.dispatch({
      changes: { from, to, insert: value + suffix },
      selection: { anchor: from + value.length + suffix.length },
      userEvent: 'input.complete',
    });
  };
}

const commandCompletions: Completion[] = [
  ...snippets.map(([label, tpl, detail]) => snippetCompletion(tpl, { label, detail, type: 'function', boost: 2 })),
  ...plainCommands.map((c) => ({ label: `\\${c}`, type: 'keyword' })),
  ...environments.map((env) => ({
    label: `\\begin{${env}}`,
    detail: 'environment',
    type: 'class',
    apply: applyEnvironment(env),
  })),
];

// ------------------------------------------------------------------ completion sources

export interface ProjectSymbols {
  labels: string[];
  citations: string[];
  commands?: string[];
  labelDetails?: Record<string, LabelDetail>;
  citationDetails?: Record<string, CitationDetail>;
  outline?: OutlineItem[];
  files: string[];
}

const BUILTIN_CMD_SET = new Set([
  ...snippets.map(([l]) => l.slice(1)),
  ...plainCommands,
  'begin',
  'end',
]);

function collectLocalSymbols(state: EditorState): { labels: string[]; commands: string[] } {
  const text = state.doc.toString();
  const labels = new Set<string>();
  const commands = new Set<string>();
  for (const m of text.matchAll(/\\label\{([^}]+)\}/g)) labels.add(m[1]);
  for (const m of text.matchAll(/\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator)\*?\{\\([a-zA-Z]+)\}/g)) {
    commands.add(m[1]);
  }
  return { labels: [...labels], commands: [...commands] };
}

/** Finds the innermost unclosed `\begin{env}` before `pos` so `\end{` offers to close it first. */
function findUnclosedEnvironment(doc: string, pos: number): string | null {
  const before = doc.slice(0, pos);
  const stack: string[] = [];
  const tokenRe = /\\(begin|end)\{([^}\s]+)\}/g;
  for (const m of before.matchAll(tokenRe)) {
    const lineStart = before.lastIndexOf('\n', m.index) + 1;
    const linePrefix = before.slice(lineStart, m.index);
    if (/(^|[^\\])%/.test(linePrefix)) continue;
    if (m[1] === 'begin') stack.push(m[2]);
    else {
      const idx = stack.lastIndexOf(m[2]);
      if (idx !== -1) stack.splice(idx, 1);
    }
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i] !== 'document') return stack[i];
  }
  return stack[stack.length - 1] ?? null;
}

export function latexCompletion(getSymbols: () => ProjectSymbols): Extension {
  const source = (ctx: CompletionContext): CompletionResult | null => {
    const symbols = getSymbols();
    const local = collectLocalSymbols(ctx.state);

    // \ref{..., \eqref{..., \autoref{..., \cref{...
    const ref = ctx.matchBefore(/\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref)\{[^}]*/);
    if (ref) {
      const from = ref.from + ref.text.indexOf('{') + 1;
      const labels = new Set([...symbols.labels, ...local.labels]);
      return {
        from,
        options: [...labels].map((l) => withUsageBoost('ref', { label: l, type: 'variable', apply: applyBraceArg(l) })),
        validFor: /^[^}]*$/,
      };
    }

    // \cite{a, b...
    const cite = ctx.matchBefore(/\\(?:cite|citep|citet|parencite|textcite|autocite|nocite)(?:\[[^\]]*\])*\{[^}]*/);
    if (cite) {
      const lastSep = Math.max(cite.text.lastIndexOf('{'), cite.text.lastIndexOf(','));
      const from = cite.from + lastSep + 1 + (cite.text.slice(lastSep + 1).match(/^\s*/)?.[0].length ?? 0);
      return {
        from,
        options: symbols.citations.map((c) => withUsageBoost('cite', { label: c, type: 'text', apply: applyBraceArg(c, true) })),
        validFor: /^[^},\s]*$/,
      };
    }

    // \usepackage{amsmath, ...
    const pkg = ctx.matchBefore(/\\usepackage(?:\[[^\]]*\])?\{[^}]*/);
    if (pkg) {
      const lastSep = Math.max(pkg.text.lastIndexOf('{'), pkg.text.lastIndexOf(','));
      const from = pkg.from + lastSep + 1 + (pkg.text.slice(lastSep + 1).match(/^\s*/)?.[0].length ?? 0);
      return {
        from,
        options: commonPackages.map(([name, detail]) =>
          withUsageBoost('pkg', {
            label: name,
            detail,
            type: 'namespace',
            apply: applyBraceArg(name, true),
          }),
        ),
        validFor: /^[a-zA-Z0-9_-]*$/,
      };
    }

    // \includegraphics{..., \input{..., \include{...
    const file = ctx.matchBefore(/\\(?:includegraphics(?:\[[^\]]*\])?|input|include|bibliography|addbibresource)\{[^}]*/);
    if (file) {
      const cmd = file.text.match(/^\\(\w+)/)![1];
      const from = file.from + file.text.indexOf('{') + 1;
      const files = symbols.files
        .filter((f) =>
          cmd === 'includegraphics'
            ? /\.(png|jpe?g|pdf|eps|svg)$/i.test(f)
            : cmd === 'bibliography' || cmd === 'addbibresource'
              ? /\.bib$/i.test(f)
              : /\.tex$/i.test(f),
        )
        .map((f) => (cmd === 'input' || cmd === 'include' || cmd === 'bibliography' ? f.replace(/\.(tex|bib)$/i, '') : f));
      return {
        from,
        options: files.map((f) => withUsageBoost('file', { label: f, type: 'namespace', apply: applyBraceArg(f) })),
        validFor: /^[^}]*$/,
      };
    }

    // \begin{env — consumes trailing auto-closed `}` when present!
    const begin = ctx.matchBefore(/\\begin\{[^}]*/);
    if (begin) {
      return {
        from: begin.from,
        options: environments.map((env) =>
          withUsageBoost(
            'env',
            {
              label: `\\begin{${env}}`,
              detail: 'environment',
              type: 'class',
              apply: applyEnvironment(env),
            },
            0,
            40,
            env,
          ),
        ),
        validFor: /^\\begin\{[a-zA-Z*]*$/,
      };
    }

    // \end{env — prioritizes closing the nearest open \begin{...} above the cursor!
    const endMatch = ctx.matchBefore(/\\end\{[^}]*/);
    if (endMatch) {
      const from = endMatch.from + endMatch.text.indexOf('{') + 1;
      const openEnv = findUnclosedEnvironment(ctx.state.doc.toString(), endMatch.from);
      const allEnvs = openEnv ? [openEnv, ...environments.filter((e) => e !== openEnv)] : environments;
      return {
        from,
        options: allEnvs.map((env) =>
          env === openEnv
            ? {
                label: env,
                detail: 'close open block',
                boost: 99,
                type: 'class',
                apply: applyBraceArg(env),
              }
            : withUsageBoost(
                'env',
                {
                  label: env,
                  detail: 'environment',
                  type: 'class',
                  apply: applyBraceArg(env),
                },
                0,
                40,
                env,
              ),
        ),
        validFor: /^[a-zA-Z*]*$/,
      };
    }

    const cmd = ctx.matchBefore(/\\[a-zA-Z]*/);
    if (!cmd || (cmd.from === cmd.to && !ctx.explicit)) return null;
    const openEnv = cmd.text.startsWith('\\e') ? findUnclosedEnvironment(ctx.state.doc.toString(), cmd.from) : null;
    const customMacros = [...new Set([...(symbols.commands ?? []), ...local.commands])]
      .filter((c) => !BUILTIN_CMD_SET.has(c))
      .map((c): Completion =>
        withUsageBoost('cmd', { label: `\\${c}`, detail: 'project macro', type: 'function' }, 3),
      );
    const rankedCommands = commandCompletions.map((c) =>
      c.label.startsWith('\\begin{')
        ? withUsageBoost('env', c, c.boost ?? 0, 40, c.label.slice(7, -1))
        : withUsageBoost('cmd', c, c.boost ?? 0),
    );
    const closeCompletion: Completion[] = openEnv
      ? [{ label: `\\end{${openEnv}}`, detail: 'close open block', type: 'class', boost: 99 }]
      : [];
    return {
      from: cmd.from,
      options: [...closeCompletion, ...customMacros, ...rankedCommands],
      validFor: /^\\[a-zA-Z]*$/,
    };
  };

  return autocompletion({ override: [source, slashTemplates(latexTemplates)], activateOnTyping: true, icons: true });
}

// ------------------------------------------------------------------ formatting commands

/** Wraps each selection in \cmd{...}, or unwraps it if it is already wrapped. */
export function wrapWith(cmd: string) {
  return (view: EditorView): boolean => {
    if (view.state.readOnly) return false;
    const prefix = `\\${cmd}{`;
    const changes = view.state.changeByRange((range) => {
      const doc = view.state.doc;
      const before = doc.sliceString(range.from - prefix.length, range.from);
      const after = doc.sliceString(range.to, range.to + 1);
      if (before === prefix && after === '}') {
        return {
          changes: [
            { from: range.from - prefix.length, to: range.from },
            { from: range.to, to: range.to + 1 },
          ],
          range: EditorSelection.range(range.from - prefix.length, range.to - prefix.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: prefix },
          { from: range.to, insert: '}' },
        ],
        range: EditorSelection.range(range.from + prefix.length, range.to + prefix.length),
      };
    });
    view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

export const formattingKeymap = keymap.of([
  { key: 'Mod-b', run: wrapWith('textbf') },
  { key: 'Mod-i', run: wrapWith('textit') },
  { key: 'Mod-u', run: wrapWith('underline') },
]);
