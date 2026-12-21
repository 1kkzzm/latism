// Run with node --import tsx --test scripts/lint-test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { lintLatex } from '../client/src/editor/lint.ts';

function messages(text) {
  return lintLatex(text, {
    filePath: 'chapters/ch_1.tex',
    symbolsLoaded: true,
    symbols: { files: ['fig_dir/plot_1.png', 'parts/part_a.tex'], labels: ['fig:plot_1'], citations: [] },
  }).map(d => d.message);
}

test('unmatched ends report diagnostics and parsing continues', () => {
  assert.deepEqual(messages(String.raw`\end{figure}\begin{table}\end{table}\end{document}`), [
    'Unmatched "\\end{figure}"', 'Unmatched "\\end{document}"',
  ]);
  assert.deepEqual(messages(String.raw`\begin{figure}\begin{center}\end{figure}`), ['Unclosed environment "\\begin{center}"']);
});

test('image paths, figure keys and escaped text', () => {
  assert.deepEqual(messages(String.raw`\begin{figure}
    \includegraphics[width=.8\linewidth]{../fig_dir/plot_1.png}
    \caption{Plot\_1}\label{fig:plot_1}
  \end{figure}
  \subref{fig:plot_1} \crefrange{fig:plot_1}{fig:plot_2}
  \input{../parts/part_a} \path{fig_dir/plot_1.png}`), []);
});

test('delimited paths and URLs end before ordinary text', () => {
  const errors = messages(String.raw`\path|fig_dir/a_b.png| \url!https://a.b/c_d! text_a`);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Unescaped "_"/);
});

test('custom macros taking paths and figure keys', () => {
  assert.deepEqual(messages(String.raw`\myfigure[ht]{fig_dir/plot_1.png} \figref{fig:plot_1}`), []);
});

test('still warn for prose, captions and missing images', () => {
  const errors = messages(String.raw`text_a \caption{Plot_1} \includegraphics{../fig_dir/missing_2.png}`);
  assert.equal(errors.filter(m => m.includes('Unescaped "_"')).length, 2);
  assert.ok(errors.some(m => m.includes('missing_2.png') && m.includes('not found')));
});

test('an \\end with nothing open does not throw', () => {
  assert.deepEqual(messages(String.raw`\end{multicols} text`), ['Unmatched "\\end{multicols}"']);
});
