// Run with node --import tsx --test scripts/log-test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLog } from '../server/src/logParser.ts';

test('source quoted in an error does not confuse which file is open', () => {
  const log = [
    '(./main.tex',
    '(./chapters/intro.tex',
    './chapters/intro.tex:12: Undefined control sequence.',
    'l.12 $f(x',
    '         = \\foo$',
    ')',
    'Overfull \\hbox (3.0pt too wide) in paragraph at lines 20--21',
    '[]',
    ')',
  ].join('\n');
  const entries = parseLog(log);
  assert.deepEqual(entries.map((e) => [e.level, e.file, e.line]), [
    ['error', './chapters/intro.tex', 12],
    ['typesetting', './main.tex', 20],
  ]);
});

test('characters a font lacks are reported once per font', () => {
  const log = [
    '(./main.tex',
    'Missing character: There is no ạ (U+1EA1) in font [lmroman10-regular]:mapping=tex-text;!',
    'Missing character: There is no ế (U+1EBF) in font [lmroman10-regular]:mapping=tex-text;!',
    'Missing character: There is no ạ (U+1EA1) in font [lmroman10-regular]:mapping=tex-text;!',
    'Missing character: There is no ơ (U+01A1) in font "Arial/OT:script=latn;language=dflt;"!',
    ')',
  ].join('\n');
  assert.deepEqual(parseLog(log).map((e) => [e.level, e.file, e.message]), [
    ['warning', './main.tex', 'Font "lmroman10-regular" has no ạ ế: these characters are missing from the PDF'],
    ['warning', './main.tex', 'Font "Arial" has no ơ: these characters are missing from the PDF'],
  ]);
});

test('errors, warnings and follow-up stops', () => {
  const log = [
    '(./main.tex',
    './main.tex:3: LaTeX Error: File `nope.sty\' not found.',
    'l.3 \\usepackage{nope}',
    '',
    'LaTeX Warning: Reference `fig:a\' on page 1 undefined on input line 9.',
    'Package natbib Warning: Citation `k\' on page 1 undefined on input line 10.',
    '! Emergency stop.',
    ')',
  ].join('\n');
  assert.deepEqual(parseLog(log).map((e) => [e.level, e.line, e.message]), [
    ['error', 3, 'File `nope.sty\' not found.'],
    ['warning', 9, 'Reference `fig:a\' on page 1 undefined on input line 9.'],
    ['warning', 10, 'natbib: Citation `k\' on page 1 undefined on input line 10.'],
  ]);
});
