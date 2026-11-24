/**
 * LaTeX support for CodeMirror: syntax highlighting, autocompletion
 * (commands, environments, \ref labels, \cite keys) and formatting shortcuts.
 */
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import {
  autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete';
import { latexTemplates, slashTemplates } from './templates';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';

export const latexLanguage = StreamLanguage.define(stex);

export const latexLanguageData = EditorState.languageData.of(() => [
  { commentTokens: { line: '%' }, closeBrackets: { brackets: ['(', '[', '{', '$'] } },
]);

// ------------------------------------------------------------------ commands

const snippets: [string, string, string?][] = [
  // [label, snippet template, detail]
  ['\\section', '\\section{${title}}', 'Section'],
  ['\\subsection', '\\subsection{${title}}', 'Subsection'],
  ['\\subsubsection', '\\subsubsection{${title}}', 'Subsubsection'],
  ['\\chapter', '\\chapter{${title}}', 'Chapter'],
  ['\\paragraph', '\\paragraph{${title}}'],
  ['\\textbf', '\\textbf{${}}', 'Bold'],
  ['\\textit', '\\textit{${}}', 'Italic'],
  ['\\underline', '\\underline{${}}', 'Underline'],
  ['\\emph', '\\emph{${}}', 'Emphasis'],
  ['\\texttt', '\\texttt{${}}', 'Monospace'],
  ['\\textsc', '\\textsc{${}}'],
  ['\\label', '\\label{${}}', 'Label'],
  ['\\ref', '\\ref{${}}', 'Reference'],
  ['\\eqref', '\\eqref{${}}', 'Equation reference'],
  ['\\pageref', '\\pageref{${}}'],
  ['\\autoref', '\\autoref{${}}'],
  ['\\cite', '\\cite{${}}', 'Citation'],
  ['\\footnote', '\\footnote{${}}', 'Footnote'],
  ['\\url', '\\url{${}}'],
  ['\\href', '\\href{${url}}{${text}}'],
  ['\\includegraphics', '\\includegraphics[width=${0.8}\\linewidth]{${file}}', 'Insert image'],
  ['\\input', '\\input{${file}}'],
  ['\\include', '\\include{${file}}'],
  ['\\usepackage', '\\usepackage{${package}}'],
  ['\\documentclass', '\\documentclass{${article}}'],
  ['\\caption', '\\caption{${}}', 'Figure/table caption'],
  ['\\frac', '\\frac{${a}}{${b}}', 'Fraction'],
  ['\\sqrt', '\\sqrt{${}}', 'Square root'],
  ['\\sum', '\\sum_{${i=1}}^{${n}}'],
  ['\\int', '\\int_{${a}}^{${b}}'],
  ['\\lim', '\\lim_{${x \\to \\infty}}'],
  ['\\mathbb', '\\mathbb{${R}}'],
  ['\\mathcal', '\\mathcal{${}}'],
  ['\\mathrm', '\\mathrm{${}}'],
  ['\\left(', '\\left( ${} \\right)'],
  ['\\left[', '\\left[ ${} \\right]'],
  ['\\hspace', '\\hspace{${1cm}}'],
  ['\\vspace', '\\vspace{${1cm}}'],
  ['\\newcommand', '\\newcommand{\\${name}}{${definition}}'],
  ['\\item', '\\item ${}'],
  ['\\multicolumn', '\\multicolumn{${2}}{${c}}{${text}}'],
  ['\\textcolor', '\\textcolor{${red}}{${text}}'],
];

const plainCommands = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'lambda', 'mu', 'nu', 'xi',
  'pi', 'rho', 'sigma', 'tau', 'phi', 'varphi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Pi',
  'Sigma', 'Phi', 'Psi', 'Omega', 'infty', 'partial', 'nabla', 'cdot', 'cdots', 'ldots', 'times', 'div', 'pm',
  'leq', 'geq', 'neq', 'approx', 'equiv', 'sim', 'in', 'notin', 'subset', 'subseteq', 'cup', 'cap', 'forall',
  'exists', 'rightarrow', 'leftarrow', 'Rightarrow', 'Leftrightarrow', 'to', 'mapsto', 'quad', 'qquad',
  'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'newpage', 'clearpage', 'centering',
  'noindent', 'today', 'hline', 'toprule', 'midrule', 'bottomrule', 'linewidth', 'textwidth', 'small', 'large',
  'Large', 'footnotesize', 'tiny', 'huge', 'bfseries', 'itshape', 'appendix', 'bibliography', 'bibliographystyle',
  'printbibliography', 'addbibresource', 'author', 'title', 'date', 'LaTeX', 'TeX',
];

const environments = [
  'itemize', 'enumerate', 'description', 'figure', 'table', 'tabular', 'equation', 'equation*', 'align',
  'align*', 'gather', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'center', 'flushleft', 'flushright', 'minipage',
  'quote', 'abstract', 'verbatim', 'lstlisting', 'frame', 'block', 'columns', 'theorem', 'proof', 'lemma',
  'definition', 'document', 'subfigure', 'tikzpicture', 'array', 'tabularx', 'longtable', 'thebibliography',
];

const envBodies: Record<string, string> = {
  itemize: '\t\\item ${}',
  enumerate: '\t\\item ${}',
  figure: '\t\\centering\n\t\\includegraphics[width=0.8\\linewidth]{${file}}\n\t\\caption{${caption}}\n\t\\label{fig:${label}}',
  table:
    '\t\\centering\n\t\\caption{${caption}}\n\t\\label{tab:${label}}\n\t\\begin{tabular}{${lcc}}\n\t\t\\hline\n\t\t${} \\\\\n\t\t\\hline\n\t\\end{tabular}',
  tabular: '\t${} \\\\',
  frame: '\t\\frametitle{${title}}\n\t${}',
};

const envOptions: Record<string, string> = { figure: '[htbp]', table: '[htbp]', tabular: '{${lcc}}' };

function envSnippet(env: string): string {
  const opt = envOptions[env] ?? '';
  const body = envBodies[env] ?? '\t${}';
  return `\\begin{${env}}${opt}\n${body}\n\\end{${env}}`;
}

const commandCompletions: Completion[] = [
  ...snippets.map(([label, tpl, detail]) => snippetCompletion(tpl, { label, detail, type: 'function', boost: 2 })),
  ...plainCommands.map((c) => ({ label: `\\${c}`, type: 'keyword' })),
  ...environments.map((env) =>
    snippetCompletion(envSnippet(env), { label: `\\begin{${env}}`, detail: 'environment', type: 'class' }),
  ),
];

// ------------------------------------------------------------------ completion sources

export interface ProjectSymbols {
  labels: string[];
  citations: string[];
  files: string[];
}

function collectLocalLabels(state: EditorState): string[] {
  const out = new Set<string>();
  for (const m of state.doc.toString().matchAll(/\\label\{([^}]+)\}/g)) out.add(m[1]);
  return [...out];
}

export function latexCompletion(getSymbols: () => ProjectSymbols): Extension {
  const source = (ctx: CompletionContext): CompletionResult | null => {
    const symbols = getSymbols();

    // \ref{..., \eqref{..., \autoref{..., \cref{...
    const ref = ctx.matchBefore(/\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref)\{[^}]*/);
    if (ref) {
      const from = ref.from + ref.text.indexOf('{') + 1;
      const labels = new Set([...symbols.labels, ...collectLocalLabels(ctx.state)]);
      return { from, options: [...labels].map((l) => ({ label: l, type: 'variable' })), validFor: /^[^}]*$/ };
    }

    // \cite{a, b...
    const cite = ctx.matchBefore(/\\(?:cite|citep|citet|parencite|textcite|autocite|nocite)(?:\[[^\]]*\])*\{[^}]*/);
    if (cite) {
      const lastSep = Math.max(cite.text.lastIndexOf('{'), cite.text.lastIndexOf(','));
      const from = cite.from + lastSep + 1 + (cite.text.slice(lastSep + 1).match(/^\s*/)?.[0].length ?? 0);
      return { from, options: symbols.citations.map((c) => ({ label: c, type: 'text' })), validFor: /^[^},\s]*$/ };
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
        // \input and \bibliography conventionally omit the extension.
        .map((f) => (cmd === 'input' || cmd === 'include' || cmd === 'bibliography' ? f.replace(/\.(tex|bib)$/i, '') : f));
      return { from, options: files.map((f) => ({ label: f, type: 'namespace' })), validFor: /^[^}]*$/ };
    }

    // \begin{env
    const begin = ctx.matchBefore(/\\begin\{[^}]*/);
    if (begin) {
      return {
        from: begin.from,
        options: environments.map((env) =>
          snippetCompletion(envSnippet(env), { label: `\\begin{${env}}`, type: 'class' }),
        ),
      };
    }

    const cmd = ctx.matchBefore(/\\[a-zA-Z]*/);
    if (!cmd || (cmd.from === cmd.to && !ctx.explicit)) return null;
    return { from: cmd.from, options: commandCompletions, validFor: /^\\[a-zA-Z]*$/ };
  };

  return autocompletion({ override: [source, slashTemplates(latexTemplates)], activateOnTyping: true, icons: true });
}

// ------------------------------------------------------------------ formatting commands

/** Wraps each selection in \cmd{...}, or unwraps it if it is already wrapped. */
export function wrapWith(cmd: string) {
  return (view: EditorView): boolean => {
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
