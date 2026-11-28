/**
 * Curated syntax highlighting presets, customizable color metadata, and CSS custom-property
 * resolvers for both Light and Dark editor themes.
 */

export type SyntaxPreset = 'editorial' | 'overleaf' | 'prism' | 'minimal';

export type SyntaxColorKey =
  | 'command'
  | 'keyword'
  | 'env'
  | 'heading'
  | 'ref'
  | 'string'
  | 'math'
  | 'mathDelim'
  | 'mathCmd'
  | 'number'
  | 'operator'
  | 'paren'
  | 'square'
  | 'curly'
  | 'mdMark'
  | 'comment';

export type SyntaxColorOverrides = Partial<Record<SyntaxColorKey, string>>;

export const SYNTAX_COLOR_KEYS: readonly SyntaxColorKey[] = [
  'command',
  'string',
  'mathDelim',
  'mathCmd',
  'math',
  'paren',
  'square',
  'curly',
  'number',
  'operator',
  'keyword',
  'comment',
  'env',
  'heading',
  'ref',
  'mdMark',
] as const;

export interface SyntaxColorField {
  key: SyntaxColorKey;
  label: string;
  sample: string;
  cssVar: string;
  group: 'math' | 'structure';
}

export const SYNTAX_COLOR_FIELDS: readonly SyntaxColorField[] = [
  { key: 'command', label: 'Commands', sample: '\\text', cssVar: '--syn-command', group: 'math' },
  { key: 'string', label: 'Text args', sample: 'abc', cssVar: '--syn-string', group: 'math' },
  { key: 'mathDelim', label: 'Math $ / $$', sample: '$$', cssVar: '--syn-math-delim', group: 'math' },
  { key: 'mathCmd', label: 'Math cmds', sample: '\\frac', cssVar: '--syn-math-cmd', group: 'math' },
  { key: 'math', label: 'Math vars', sample: 'x, y', cssVar: '--syn-math', group: 'math' },
  { key: 'paren', label: 'Parens', sample: '( )', cssVar: '--syn-paren', group: 'math' },
  { key: 'square', label: 'Brackets', sample: '[ ]', cssVar: '--syn-square', group: 'math' },
  { key: 'curly', label: 'Braces', sample: '{ }', cssVar: '--syn-curly', group: 'math' },
  { key: 'number', label: 'Numbers', sample: '12', cssVar: '--syn-number', group: 'math' },
  { key: 'operator', label: 'Operators', sample: '+ = .', cssVar: '--syn-operator', group: 'math' },
  { key: 'keyword', label: 'Keywords', sample: '\\begin', cssVar: '--syn-keyword', group: 'math' },
  { key: 'comment', label: 'Comments', sample: '% note', cssVar: '--syn-comment', group: 'math' },
  { key: 'env', label: 'Environments', sample: 'equation', cssVar: '--syn-env', group: 'structure' },
  { key: 'heading', label: 'Headings', sample: '# Title', cssVar: '--syn-heading', group: 'structure' },
  { key: 'ref', label: 'Refs & Links', sample: '\\ref', cssVar: '--syn-ref', group: 'structure' },
  { key: 'mdMark', label: 'MD marks', sample: '# **', cssVar: '--syn-md-mark', group: 'structure' },
] as const;

export interface SyntaxModePalette extends Record<SyntaxColorKey, string> {
  arg: string;
  bold: string;
  italic: string;
  bracket: string;
  curly2: string;
  curly3: string;
  mathBg: string;
  codeBg: string;
}

export interface SyntaxPresetDef {
  id: SyntaxPreset;
  label: string;
  hint: string;
  light: SyntaxModePalette;
  dark: SyntaxModePalette;
}

export const SYNTAX_PRESETS: readonly SyntaxPresetDef[] = [
  {
    id: 'editorial',
    label: 'Editorial',
    hint: 'Balanced ink contrast, calm for long writing',
    light: {
      command: '#1e40af',
      keyword: '#6d28d9',
      env: '#0f766e',
      heading: '#9d174d',
      ref: '#92400e',
      arg: '#0369a1',
      string: '#166534',
      bold: '#7c2d12',
      italic: '#115e59',
      math: '#1e3a5f',
      mathDelim: '#c2410c',
      mathCmd: '#be123c',
      number: '#b45309',
      operator: '#52525b',
      paren: '#0f766e',
      square: '#be185d',
      curly: '#b45309',
      curly2: '#6d28d9',
      curly3: '#0369a1',
      bracket: '#64748b',
      mdMark: '#9333ea',
      comment: '#6b7280',
      mathBg: 'rgba(15, 118, 110, 0.038)',
      codeBg: 'rgba(15, 23, 42, 0.05)',
    },
    dark: {
      command: '#7aa2f7',
      keyword: '#bb9af7',
      env: '#73daca',
      heading: '#f7768e',
      ref: '#e0af68',
      arg: '#7dcfff',
      string: '#9ece6a',
      bold: '#ff9e64',
      italic: '#73daca',
      math: '#c0caf5',
      mathDelim: '#ff9e64',
      mathCmd: '#f7768e',
      number: '#ff9e64',
      operator: '#89a0c2',
      paren: '#2ac3de',
      square: '#e06c9f',
      curly: '#e0af68',
      curly2: '#bb9af7',
      curly3: '#7dcfff',
      bracket: '#9aa5ce',
      mdMark: '#bb9af7',
      comment: '#6b7280',
      mathBg: 'rgba(122, 162, 247, 0.06)',
      codeBg: 'rgba(255, 255, 255, 0.07)',
    },
  },
  {
    id: 'overleaf',
    label: 'Overleaf',
    hint: 'Familiar crisp TeX blue, green, and amber',
    light: {
      command: '#0052cc',
      keyword: '#7b2cbf',
      env: '#0e7490',
      heading: '#881337',
      ref: '#9a3412',
      arg: '#0284c7',
      string: '#1b7f4b',
      bold: '#7c2d12',
      italic: '#0f766e',
      math: '#0369a1',
      mathDelim: '#c2410c',
      mathCmd: '#b91c1c',
      number: '#d97706',
      operator: '#475569',
      paren: '#0f766e',
      square: '#be185d',
      curly: '#a16207',
      curly2: '#7b2cbf',
      curly3: '#0284c7',
      bracket: '#475569',
      mdMark: '#7b2cbf',
      comment: '#6b7280',
      mathBg: 'rgba(0, 82, 204, 0.045)',
      codeBg: 'rgba(15, 23, 42, 0.055)',
    },
    dark: {
      command: '#6cb6ff',
      keyword: '#d2a8ff',
      env: '#76e3ea',
      heading: '#ff9bce',
      ref: '#f2cc60',
      arg: '#79c0ff',
      string: '#56d364',
      bold: '#ffa657',
      italic: '#76e3ea',
      math: '#79c0ff',
      mathDelim: '#ffa657',
      mathCmd: '#ff7b72',
      number: '#ffa657',
      operator: '#a5b4fc',
      paren: '#56d4dd',
      square: '#f778ba',
      curly: '#f2cc60',
      curly2: '#d2a8ff',
      curly3: '#79c0ff',
      bracket: '#9ca3af',
      mdMark: '#d2a8ff',
      comment: '#8b949e',
      mathBg: 'rgba(108, 182, 255, 0.075)',
      codeBg: 'rgba(255, 255, 255, 0.075)',
    },
  },
  {
    id: 'prism',
    label: 'Prism',
    hint: 'High-contrast vivid rainbow separation',
    light: {
      command: '#1d4ed8',
      keyword: '#7c3aed',
      env: '#0f766e',
      heading: '#9d174d',
      ref: '#a16207',
      arg: '#0e7490',
      string: '#15803d',
      bold: '#9a3412',
      italic: '#0f766e',
      math: '#0369a1',
      mathDelim: '#ea580c',
      mathCmd: '#be123c',
      number: '#c2410c',
      operator: '#6d28d9',
      paren: '#0d9488',
      square: '#db2777',
      curly: '#b45309',
      curly2: '#7c3aed',
      curly3: '#0284c7',
      bracket: '#475569',
      mdMark: '#c026d3',
      comment: '#6b7280',
      mathBg: 'rgba(14, 116, 144, 0.065)',
      codeBg: 'rgba(15, 23, 42, 0.06)',
    },
    dark: {
      command: '#60a5fa',
      keyword: '#c084fc',
      env: '#2dd4bf',
      heading: '#f472b6',
      ref: '#fcd34d',
      arg: '#67e8f9',
      string: '#4ade80',
      bold: '#fdba74',
      italic: '#5eead4',
      math: '#38bdf8',
      mathDelim: '#fb923c',
      mathCmd: '#fb7185',
      number: '#fb923c',
      operator: '#a78bfa',
      paren: '#2dd4bf',
      square: '#f472b6',
      curly: '#facc15',
      curly2: '#c084fc',
      curly3: '#7dd3fc',
      bracket: '#cbd5e1',
      mdMark: '#e879f9',
      comment: '#7f8794',
      mathBg: 'rgba(56, 189, 248, 0.09)',
      codeBg: 'rgba(255, 255, 255, 0.08)',
    },
  },
  {
    id: 'minimal',
    label: 'Minimal',
    hint: 'Restrained ink palette with gentle accents',
    light: {
      command: '#1e293b',
      keyword: '#334155',
      env: '#3f6212',
      heading: '#7f1d1d',
      ref: '#78350f',
      arg: '#334155',
      string: '#2f684e',
      bold: '#18181b',
      italic: '#3f3f46',
      math: '#374151',
      mathDelim: '#92400e',
      mathCmd: '#7f1d1d',
      number: '#92400e',
      operator: '#475569',
      paren: '#475569',
      square: '#78350f',
      curly: '#334155',
      curly2: '#475569',
      curly3: '#64748b',
      bracket: '#475569',
      mdMark: '#64748b',
      comment: '#94a3b8',
      mathBg: 'rgba(15, 23, 42, 0.03)',
      codeBg: 'rgba(15, 23, 42, 0.045)',
    },
    dark: {
      command: '#cbd5e1',
      keyword: '#e2e8f0',
      env: '#bef264',
      heading: '#fca5a5',
      ref: '#fcd34d',
      arg: '#cbd5e1',
      string: '#86efac',
      bold: '#f4f4f5',
      italic: '#d4d4d8',
      math: '#e2e8f0',
      mathDelim: '#fcd34d',
      mathCmd: '#fca5a5',
      number: '#fdba74',
      operator: '#94a3b8',
      paren: '#94a3b8',
      square: '#fcd34d',
      curly: '#cbd5e1',
      curly2: '#94a3b8',
      curly3: '#64748b',
      bracket: '#94a3b8',
      mdMark: '#94a3b8',
      comment: '#71717a',
      mathBg: 'rgba(255, 255, 255, 0.045)',
      codeBg: 'rgba(255, 255, 255, 0.065)',
    },
  },
];

export interface SyntaxThemeOptions {
  syntaxPreset: SyntaxPreset;
  syntaxDistinctBrackets: boolean;
  syntaxMathTint: boolean;
  syntaxTextArgTint: boolean;
  syntaxBoldTokens: boolean;
  syntaxColorsLight: SyntaxColorOverrides;
  syntaxColorsDark: SyntaxColorOverrides;
}

export function getPresetPalette(preset: SyntaxPreset, mode: 'light' | 'dark'): SyntaxModePalette {
  const found = SYNTAX_PRESETS.find((p) => p.id === preset) ?? SYNTAX_PRESETS[0];
  return found[mode];
}

export function resolveSyntaxColors(opts: SyntaxThemeOptions, mode: 'light' | 'dark'): Record<SyntaxColorKey, string> {
  const base = getPresetPalette(opts.syntaxPreset, mode);
  const overrides = mode === 'dark' ? opts.syntaxColorsDark : opts.syntaxColorsLight;
  const resolved = {} as Record<SyntaxColorKey, string>;
  for (const key of SYNTAX_COLOR_KEYS) {
    resolved[key] = overrides[key] ?? base[key];
  }
  return resolved;
}

export function resolveSyntaxCssVars(opts: SyntaxThemeOptions, mode: 'light' | 'dark'): Record<string, string> {
  const palette = getPresetPalette(opts.syntaxPreset, mode);
  const colors = resolveSyntaxColors(opts, mode);
  const bracketFallback = palette.bracket;

  const vars: Record<string, string> = {};
  for (const field of SYNTAX_COLOR_FIELDS) {
    vars[field.cssVar] = colors[field.key];
  }

  vars['--syn-arg'] = palette.arg;
  vars['--syn-bold'] = palette.bold;
  vars['--syn-italic'] = palette.italic;
  vars['--syn-bracket'] = bracketFallback;

  if (opts.syntaxDistinctBrackets) {
    vars['--syn-curly-2'] = palette.curly2;
    vars['--syn-curly-3'] = palette.curly3;
  } else {
    vars['--syn-paren'] = bracketFallback;
    vars['--syn-square'] = bracketFallback;
    vars['--syn-curly'] = bracketFallback;
    vars['--syn-curly-2'] = bracketFallback;
    vars['--syn-curly-3'] = bracketFallback;
  }

  vars['--syn-math-bg'] = opts.syntaxMathTint ? palette.mathBg : 'transparent';
  vars['--syn-text-arg-bg'] = opts.syntaxTextArgTint
    ? `color-mix(in srgb, ${colors.string} 11%, transparent)`
    : 'transparent';
  vars['--syn-code-bg'] = palette.codeBg;
  vars['--syn-weight'] = opts.syntaxBoldTokens ? '600' : '500';
  vars['--syn-brace-weight'] = opts.syntaxBoldTokens ? '700' : '600';

  return vars;
}
