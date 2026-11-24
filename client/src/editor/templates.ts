/**
 * "/" templates: typing "/" at the start of a line (or after a space) lists blocks to insert, in the
 * LaTeX editor and in vault notes. Templates use CodeMirror snippet fields: Tab moves between them.
 */
import { snippet, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';

export interface Template {
  label: string;
  /** Shown next to the label: what it needs or what it makes. */
  detail?: string;
  body: string;
  /** LaTeX packages the template needs; added to the preamble when missing. */
  packages?: string[];
}

export const latexTemplates: Template[] = [
  {
    label: 'Table',
    body: '\\begin{table}[htbp]\n\t\\centering\n\t\\caption{${Caption}}\n\t\\label{tab:${label}}\n\t\\begin{tabular}{lcc}\n\t\t\\hline\n\t\t${Header} & Header & Header \\\\\n\t\t\\hline\n\t\t & & \\\\\n\t\t & & \\\\\n\t\t\\hline\n\t\\end{tabular}\n\\end{table}\n',
  },
  {
    label: 'Figure',
    body: '\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=0.8\\linewidth]{${file}}\n\t\\caption{${Caption}}\n\t\\label{fig:${label}}\n\\end{figure}\n',
    packages: ['graphicx'],
  },
  { label: 'Equation', detail: 'numbered', body: '\\begin{equation}\n\t${}\n\t\\label{eq:${label}}\n\\end{equation}\n' },
  { label: 'Equation, unnumbered', body: '\\[\n\t${}\n\\]\n' },
  {
    label: 'Aligned equations',
    body: '\\begin{align}\n\t${a} &= ${b} \\\\\n\t &= ${c}\n\\end{align}\n',
    packages: ['amsmath'],
  },
  {
    label: 'Cases',
    body: '\\begin{equation}\n\t${f(x)} = \\begin{cases}\n\t\t${a} & \\text{if } ${x > 0} \\\\\n\t\t${b} & \\text{otherwise}\n\t\\end{cases}\n\\end{equation}\n',
    packages: ['amsmath'],
  },
  {
    label: 'Matrix',
    body: '\\begin{equation}\n\t${A} = \\begin{pmatrix}\n\t\t${a} & ${b} \\\\\n\t\t${c} & ${d}\n\t\\end{pmatrix}\n\\end{equation}\n',
    packages: ['amsmath'],
  },
  {
    label: 'Header & footer',
    body: '\\pagestyle{fancy}\n\\fancyhf{}\n\\fancyhead[L]{${Left header}}\n\\fancyhead[R]{${Right header}}\n\\fancyfoot[C]{\\thepage}\n',
    packages: ['fancyhdr'],
  },
  { label: 'Title block', body: '\\title{${Title}}\n\\author{${Author}}\n\\date{\\today}\n\\maketitle\n' },
  { label: 'Abstract', body: '\\begin{abstract}\n\t${}\n\\end{abstract}\n' },
  { label: 'Bulleted list', body: '\\begin{itemize}\n\t\\item ${}\n\t\\item \n\\end{itemize}\n' },
  { label: 'Numbered list', body: '\\begin{enumerate}\n\t\\item ${}\n\t\\item \n\\end{enumerate}\n' },
  {
    label: 'Two columns',
    body: '\\noindent\n\\begin{minipage}[t]{0.48\\linewidth}\n\t${Left}\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.48\\linewidth}\n\t${Right}\n\\end{minipage}\n',
  },
  {
    label: 'Code listing',
    body: '\\begin{lstlisting}[language=${Python}]\n${}\n\\end{lstlisting}\n',
    packages: ['listings'],
  },
  { label: 'Footnote', body: '\\footnote{${}}' },
  { label: 'Link', body: '\\href{${https://}}{${text}}', packages: ['hyperref'] },
];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const noteTemplates = (): Template[] => [
  { label: 'Table', body: '| ${Column} | Column | Column |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n' },
  { label: 'Equation', detail: 'math block', body: '$$\n${}\n$$\n' },
  { label: 'Aligned equations', body: '$$\n\\begin{aligned}\n${a} &= ${b} \\\\\n &= ${c}\n\\end{aligned}\n$$\n' },
  { label: 'Code block', body: '```${python}\n${}\n```\n' },
  { label: 'Task list', body: '- [ ] ${}\n- [ ] \n' },
  { label: 'Quote', body: '> ${}' },
  { label: 'Divider', body: '---\n' },
  { label: 'Image', body: '![[${}]]' },
  { label: "Today's date", detail: today(), body: today() },
];

/** True when the document loads `pkg` already. */
const hasPackage = (doc: string, pkg: string) =>
  new RegExp(`\\\\(usepackage|RequirePackage)(\\[[^\\]]*\\])?\\{[^}]*\\b${pkg}\\b[^}]*\\}`).test(doc);

/**
 * Adds the missing \usepackage lines after the last one (or after \documentclass) and returns how
 * many characters went in before `pos`. Files without a \documentclass are left alone: their
 * preamble is in the main file.
 */
function addPackages(view: EditorView, packages: string[], pos: number): number {
  const doc = view.state.doc.toString();
  const missing = packages.filter((p) => !hasPackage(doc, p));
  if (!missing.length) return 0;
  const lastUse = [...doc.matchAll(/^\\usepackage.*$/gm)].pop();
  const cls = /^\\documentclass.*$/m.exec(doc);
  const anchor = lastUse ?? cls;
  if (!anchor) return 0;
  const at = anchor.index + anchor[0].length;
  if (at > pos) return 0;
  const insert = missing.map((p) => `\n\\usepackage{${p}}`).join('');
  view.dispatch({ changes: { from: at, insert } });
  return insert.length;
}

/** A completion source for "/name" that inserts templates. */
export function slashTemplates(templates: Template[] | (() => Template[])) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/(?:^|\s)\/[\w' &,-]*$/);
    if (!m) return null;
    const slash = m.from + m.text.indexOf('/');
    // "/" on its own opens the list; inside a word ("and/or") it does not.
    if (slash > ctx.state.doc.lineAt(ctx.pos).from && !/\s/.test(ctx.state.sliceDoc(slash - 1, slash))) return null;
    const list = typeof templates === 'function' ? templates() : templates;
    return {
      from: slash + 1,
      validFor: /^[\w' &,-]*$/,
      options: list.map(
        (t, i): Completion => ({
          label: t.label,
          // Keep the list in its written order (most used first) rather than alphabetical.
          boost: 50 - i,
          detail: t.detail ?? (t.packages?.length ? t.packages.join(', ') : undefined),
          type: 'text',
          apply: (view, completion, from, to) => {
            const shift = t.packages ? addPackages(view, t.packages, from) : 0;
            // Replace the "/" too.
            snippet(t.body)(view, completion, from - 1 + shift, to + shift);
          },
        }),
      ),
    };
  };
}
