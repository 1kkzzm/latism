/**
 * "/" templates: typing "/" at the start of a line (or after a space) lists blocks to insert, in the
 * LaTeX editor and in vault notes. Templates use CodeMirror snippet fields: Tab moves between them.
 */
import { snippet, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { recordUsage, usageBoost } from './usage';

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
    body: '\\begin{table}[htbp]\n  \\centering\n  \\caption{${Caption}}\n  \\label{tab:${label}}\n  \\begin{tabular}{lcc}\n    \\toprule\n    ${Header} & Header & Header \\\\\n    \\midrule\n     & & \\\\\n     & & \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}\n',
    packages: ['booktabs'],
  },
  {
    label: 'Figure',
    body: '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${file}}\n  \\caption{${Caption}}\n  \\label{fig:${label}}\n\\end{figure}\n',
    packages: ['graphicx'],
  },
  {
    label: 'Subfigures',
    detail: 'side by side',
    body: '\\begin{figure}[htbp]\n  \\centering\n  \\begin{subfigure}[b]{0.48\\linewidth}\n    \\centering\n    \\includegraphics[width=\\linewidth]{${left_file}}\n    \\caption{${First}}\n  \\end{subfigure}\\hfill\n  \\begin{subfigure}[b]{0.48\\linewidth}\n    \\centering\n    \\includegraphics[width=\\linewidth]{${right_file}}\n    \\caption{${Second}}\n  \\end{subfigure}\n  \\caption{${Overall caption}}\n  \\label{fig:${label}}\n\\end{figure}\n',
    packages: ['graphicx', 'subcaption'],
  },
  { label: 'Equation', detail: 'numbered', body: '\\begin{equation}\n  ${}\n  \\label{eq:${label}}\n\\end{equation}\n' },
  { label: 'Equation, unnumbered', body: '\\[\n  ${}\n\\]\n' },
  {
    label: 'Aligned equations',
    body: '\\begin{align}\n  ${a} &= ${b} \\\\\n   &= ${c}\n\\end{align}\n',
    packages: ['amsmath'],
  },
  {
    label: 'Cases',
    body: '\\begin{equation}\n  ${f(x)} = \\begin{cases}\n    ${a} & \\text{if } ${x > 0} \\\\\n    ${b} & \\text{otherwise}\n  \\end{cases}\n\\end{equation}\n',
    packages: ['amsmath'],
  },
  {
    label: 'Matrix',
    body: '\\begin{equation}\n  ${A} = \\begin{pmatrix}\n    ${a} & ${b} \\\\\n    ${c} & ${d}\n  \\end{pmatrix}\n\\end{equation}\n',
    packages: ['amsmath'],
  },
  { label: 'Bulleted list', body: '\\begin{itemize}\n  \\item ${}\n  \\item \n\\end{itemize}\n' },
  { label: 'Numbered list', body: '\\begin{enumerate}\n  \\item ${}\n  \\item \n\\end{enumerate}\n' },
  {
    label: 'Two columns',
    body: '\\noindent\n\\begin{minipage}[t]{0.48\\linewidth}\n  ${Left}\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.48\\linewidth}\n  ${Right}\n\\end{minipage}\n',
  },
  {
    label: 'Theorem',
    body: '\\begin{theorem}[${Name}]\n  ${Statement}\n\\end{theorem}\n',
    packages: ['amsthm'],
  },
  {
    label: 'Definition',
    body: '\\begin{definition}[${Term}]\n  ${Meaning}\n\\end{definition}\n',
    packages: ['amsthm'],
  },
  {
    label: 'Slide frame',
    detail: 'Beamer',
    body: '\\begin{frame}{${Slide title}}\n  \\begin{itemize}\n    \\item ${First point}\n    \\item \n  \\end{itemize}\n\\end{frame}\n',
  },
  {
    label: 'Code listing',
    body: '\\begin{lstlisting}[language=${Python}]\n${}\n\\end{lstlisting}\n',
    packages: ['listings'],
  },
  {
    label: 'Header & footer',
    body: '\\pagestyle{fancy}\n\\fancyhf{}\n\\fancyhead[L]{${Left header}}\n\\fancyhead[R]{${Right header}}\n\\fancyfoot[C]{\\thepage}\n',
    packages: ['fancyhdr'],
  },
  { label: 'Title block', body: '\\title{${Title}}\n\\author{${Author}}\n\\date{\\today}\n\\maketitle\n' },
  { label: 'Abstract', body: '\\begin{abstract}\n  ${}\n\\end{abstract}\n' },
  { label: 'Footnote', body: '\\footnote{${}}' },
  { label: 'Link', body: '\\href{${https://}}{${text}}', packages: ['hyperref'] },
];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const noteTemplates = (): Template[] => [
  { label: 'Task list', detail: 'checklist', body: '- [ ] ${}\n- [ ] \n' },
  { label: 'Table', body: '| ${Column} | Column | Column |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n' },
  { label: 'Callout', detail: 'note, tip, warning…', body: '> [!${note}] ${Title}\n> ${}\n' },
  { label: 'Equation', detail: 'math block', body: '$$\n${}\n$$\n' },
  { label: 'Aligned equations', body: '$$\n\\begin{aligned}\n${a} &= ${b} \\\\\n &= ${c}\n\\end{aligned}\n$$\n' },
  { label: 'Code block', body: '```${python}\n${}\n```\n' },
  { label: 'TikZ picture', detail: 'drawn by LaTeX', body: '```tikz\n\\begin{tikzpicture}\n  \\draw[->] (0,0) -- (${2},${1});\n\\end{tikzpicture}\n```\n' },
  { label: 'Mermaid diagram', detail: 'flowchart', body: '```mermaid\ngraph TD\n  ${A}[Start] --> ${B}[End]\n```\n' },
  { label: 'Link to note', detail: '[[wikilink]]', body: '[[${}]]' },
  { label: 'Image', detail: '![[embed]]', body: '![[${}]]' },
  { label: 'Heading 1', body: '# ${}' },
  { label: 'Heading 2', body: '## ${}' },
  { label: 'Heading 3', body: '### ${}' },
  { label: 'Quote', body: '> ${}' },
  { label: 'Divider', body: '---\n' },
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
export function ensurePackages(view: EditorView, packages: string[], pos: number): number {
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
          // Frequently used templates rise to the top; unused items keep default order.
          boost: Math.round(Math.max(0, 20 - i * 0.5) + usageBoost('slash', t.label, 50)),
          detail: t.detail ?? (t.packages?.length ? t.packages.join(', ') : undefined),
          type: 'text',
          apply: (view, completion, from, to) => {
            recordUsage('slash', t.label);
            const shift = t.packages ? ensurePackages(view, t.packages, from) : 0;
            // Replace the "/" too.
            snippet(t.body)(view, completion, from - 1 + shift, to + shift);
          },
        }),
      ),
    };
  };
}
