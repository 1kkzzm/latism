#!/usr/bin/env node
/**
 * Compile benchmark. Starts nothing itself: it drives the HTTP API of a running Latism server.
 *
 * Start a throwaway server first (temp data dir, no sign-in, no sandbox, no AI), from ./server:
 *   DATA_DIR=$TEMP/latism-bench PORT=3191 HOST=127.0.0.1 TEX_SANDBOX=off AI_AGENT=off \
 *   GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET= ACCESS_TEAM_DOMAIN= ACCESS_AUD= \
 *   node --import tsx src/index.ts
 * then:
 *   node scripts/bench-compile.mjs [--url http://127.0.0.1:3191] [--runs 5] [--pause 3000]
 *                                  [--only name,name] [--font "Times New Roman"] [--keep]
 *
 * Per document it measures (server `durationMs` / wall time of the HTTP call, in ms):
 *   full cold   first full compile of a fresh project
 *   full edit   edit a body file, then full compile (latexmk; usually one pass)
 *   quick 1st   edit + quick compile right after the full ones (may pay for the .fmt dump)
 *   quick       the following quick compiles (the Ctrl+S case)
 *   full clean  clear the build folder, then full compile (every pass from scratch, no .fmt)
 * Medians over --runs runs; a pause after each full compile lets background .fmt warm-up finish.
 */
import { deflateSync, crc32 } from 'node:zlib';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const BASE = opt('url', 'http://127.0.0.1:3191').replace(/\/$/, '');
const RUNS = Math.max(1, Number(opt('runs', '5')));
const PAUSE = Number(opt('pause', '3000'));
const ONLY = opt('only', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const FONT = opt('font', 'Times New Roman');
const KEEP = args.includes('--keep');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

// ---------------------------------------------------------------- API helpers

async function api(method, path, body, form) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function writeText(id, path, content) {
  try {
    await api('POST', `/projects/${id}/files`, { path, content });
  } catch (err) {
    if (!/-> 409/.test(String(err))) throw err;
    await api('PUT', `/projects/${id}/text`, { path, content });
  }
}

async function uploadBinary(id, dir, name, data) {
  const form = new FormData();
  form.append('dir', dir);
  form.append('files', new Blob([data]), name);
  await api('POST', `/projects/${id}/upload`, undefined, form);
}

async function readText(id, path) {
  const res = await fetch(`${BASE}/api/projects/${id}/raw/${path}`);
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.text();
}

async function timedCompile(id, quick) {
  const t0 = performance.now();
  const r = await api('POST', `/projects/${id}/compile`, quick ? { quick: true } : {});
  return { wall: Math.round(performance.now() - t0), dur: r.durationMs, status: r.status, settled: r.settled, entries: r.entries };
}

// ---------------------------------------------------------------- generated content

/** Deterministic PRNG so every run builds byte-identical projects. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A noisy gradient PNG of a few hundred KB. Every fourth image has an alpha channel (slower to embed). */
function makePng(seed, w = 640, h = 480) {
  const rand = rng(seed);
  const alpha = seed % 4 === 0;
  const bpp = alpha ? 4 : 3;
  const raw = Buffer.alloc((w * bpp + 1) * h);
  const [r0, g0, b0] = [rand() * 200, rand() * 200, rand() * 200];
  for (let y = 0; y < h; y++) {
    const row = y * (w * bpp + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const o = row + 1 + x * bpp;
      const noise = () => (rand() * 8) | 0;
      raw[o] = Math.min(255, r0 + (x / w) * 55 + noise());
      raw[o + 1] = Math.min(255, g0 + (y / h) * 55 + noise());
      raw[o + 2] = Math.min(255, b0 + ((x + y) / (w + h)) * 55 + noise());
      if (alpha) raw[o + 3] = 255 - ((x * 40) / w) | 0;
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const VI = [
  'Trong chương này, chúng tôi trình bày cơ sở lý thuyết và các phương pháp được sử dụng để giải quyết bài toán đặt ra.',
  'Kết quả thực nghiệm cho thấy hệ thống hoạt động ổn định, đáp ứng được các yêu cầu về hiệu năng và độ chính xác.',
  'Mỗi thành phần của kiến trúc được thiết kế độc lập, giúp việc mở rộng và bảo trì trở nên thuận tiện hơn nhiều.',
  'Chúng tôi so sánh phương pháp đề xuất với các nghiên cứu trước đây trên cùng một tập dữ liệu chuẩn.',
  'Nhìn chung, việc lựa chọn tham số phù hợp ảnh hưởng đáng kể đến chất lượng của kết quả cuối cùng.',
  'Phần tiếp theo mô tả chi tiết quy trình thu thập, làm sạch và chuẩn hóa dữ liệu đầu vào của hệ thống.',
];
const EN = [
  'This chapter introduces the background and the methods used to approach the problem at hand.',
  'The measurements show that the system behaves consistently and meets the performance requirements.',
  'Each component of the architecture is designed independently, which keeps extensions and maintenance cheap.',
  'We compare the proposed approach with earlier work on the same standard benchmark data set.',
  'Overall, the choice of parameters has a noticeable effect on the quality of the final result.',
  'The next part describes how the input data is collected, cleaned and normalised in detail.',
];
const paragraph = (pool, rand, n = 5) =>
  Array.from({ length: n }, () => pool[Math.floor(rand() * pool.length)]).join(' ');

const BIB = Array.from({ length: 8 }, (_, i) => String.raw`@article{ref${i + 1},
  author  = {Author${i + 1}, Anna and Writer${i + 1}, Bob},
  title   = {A study of benchmark topic number ${i + 1}},
  journal = {Journal of Examples},
  year    = {${2010 + i}},
  volume  = {${i + 3}},
  pages   = {${10 * i + 1}--${10 * i + 9}}
}
`).join('\n');

/** pdfLaTeX report with many PNGs, a table of contents, list of figures, forward references and BibTeX. */
function imageDoc(count = 30) {
  const rand = rng(7);
  const files = { 'references.bib': BIB };
  const perChapter = 5;
  let body = '';
  for (let i = 1; i <= count; i++) {
    if ((i - 1) % perChapter === 0) body += String.raw`\chapter{Results part ${Math.ceil(i / perChapter)}}` + '\n\n';
    const next = Math.min(count, i + 1);
    body += String.raw`\section{Measurement ${i}}
\label{sec:${i}}
${paragraph(EN, rand, 4)} See Figure~\ref{fig:${next}} on page~\pageref{fig:${next}} and \cite{ref${(i % 8) + 1}}.
\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.85\textwidth]{img-${String(i).padStart(2, '0')}.png}
  \caption{Capture number ${i}, discussed in Section~\ref{sec:${i}}.}
  \label{fig:${i}}
\end{figure}

`;
  }
  files['chapters/results.tex'] = body;
  files['main.tex'] = String.raw`\documentclass[12pt,a4paper]{report}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[english]{babel}
\usepackage[left=3cm,right=2cm,top=2.5cm,bottom=2.5cm]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\graphicspath{{images/}}
\usepackage{booktabs}
\usepackage{xcolor}
\usepackage[colorlinks=true]{hyperref}

\title{Image-heavy benchmark document}
\author{Latism}
\begin{document}
\maketitle
\tableofcontents
\listoffigures
\input{chapters/results}
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;
  const images = Array.from({ length: count }, (_, i) => [`img-${String(i + 1).padStart(2, '0')}.png`, makePng(i + 1)]);
  return { files, images, edit: 'chapters/results.tex' };
}

/**
 * XeLaTeX thesis with a typical Vietnamese-thesis preamble. fontspec, polyglossia and the font setup come
 * right after \documentclass, or (when `late`) after most other packages, just before microtype and hyperref.
 */
function thesisDoc(font, late) {
  const rand = rng(11);
  const fontBlock = String.raw`\usepackage{fontspec}
\usepackage{polyglossia}
\setmainlanguage{vietnamese}
\setmainfont{${font}}
\setsansfont{Arial}
\setmonofont{Courier New}
`;
  const files = {};
  files['main.tex'] = String.raw`\documentclass[12pt,a4paper]{report}
${late ? '' : fontBlock}\usepackage[a4paper,left=3cm,right=2cm,top=2.5cm,bottom=2.5cm]{geometry}
\usepackage{amsmath,amssymb,amsthm,mathtools}
\usepackage{graphicx,xcolor}
\usepackage{tikz}
\usetikzlibrary{arrows.meta,positioning,shapes.geometric,calc}
\usepackage{pgfplots}
\pgfplotsset{compat=1.18}
\usepackage{booktabs,array,multirow,longtable}
\usepackage{fancyhdr}
\usepackage{setspace}
\onehalfspacing
\usepackage{titlesec,enumitem,listings}
\usepackage{caption,subcaption}
${late ? fontBlock : ''}\usepackage{microtype}
\definecolor{accent}{HTML}{1E3A8A}
\usepackage[colorlinks=true,linkcolor=accent,citecolor=accent,urlcolor=accent]{hyperref}
\newtheorem{theorem}{Định lý}[chapter]
\newtheorem{definition}{Định nghĩa}[chapter]
\lstset{basicstyle=\ttfamily\small,breaklines=true,frame=single}
\pagestyle{fancy}
\fancyhf{}
\fancyhead[R]{\thepage}
\fancyhead[L]{\leftmark}
\renewcommand{\headrulewidth}{0.4pt}
\begin{document}
\begin{titlepage}
  \centering
  {\Large\bfseries TRƯỜNG ĐẠI HỌC MẪU\par}
  \vspace{2cm}
  {\LARGE\bfseries LUẬN VĂN THẠC SĨ\par}
  \vspace{1cm}
  {\Large Nghiên cứu và đánh giá hiệu năng hệ thống\par}
  \vfill
  {\today\par}
\end{titlepage}
\tableofcontents
\listoffigures
\listoftables
\input{chapters/ch1}
\input{chapters/ch2}
\input{chapters/ch3}
\end{document}
`;
  for (let c = 1; c <= 3; c++) {
    let body = String.raw`\chapter{Chương ${c}: Nội dung nghiên cứu}
\label{ch:${c}}
`;
    for (let s = 1; s <= 6; s++) {
      body += String.raw`
\section{Mục ${c}.${s}}
\label{sec:${c}-${s}}
${paragraph(VI, rand, 6)}

${paragraph(VI, rand, 4)} Xem thêm chương~\ref{ch:${c === 3 ? 1 : c + 1}} và công thức \eqref{eq:${c}-${s}}.
\begin{definition}
Một hệ thống được gọi là ổn định nếu mọi tín hiệu đầu vào bị chặn đều cho tín hiệu đầu ra bị chặn.
\end{definition}
\begin{equation}
  \label{eq:${c}-${s}}
  f_{${s}}(x) = \sum_{k=1}^{n} \frac{a_k}{k!}\, x^k + \int_0^{\infty} e^{-t^2}\,\mathrm{d}t
\end{equation}
\begin{table}[htbp]
  \centering
  \caption{Bảng số liệu ${c}.${s}}
  \begin{tabular}{lrrr}
    \toprule
    Phương pháp & Độ chính xác & Thời gian & Bộ nhớ \\
    \midrule
    Cơ sở & 0.${70 + s} & ${s}.2 & 120 \\
    Đề xuất & 0.${80 + s} & ${s}.9 & 140 \\
    \bottomrule
  \end{tabular}
\end{table}
`;
      if (s % 2 === 1) {
        body += String.raw`\begin{figure}[htbp]
  \centering
  \begin{tikzpicture}[node distance=1.4cm, box/.style={draw,rounded corners,minimum width=2.2cm,minimum height=0.9cm,fill=accent!10}]
    \node[box] (a) {Đầu vào};
    \node[box,right=of a] (b) {Xử lý};
    \node[box,right=of b] (c) {Mô hình};
    \node[box,below=of b] (d) {Bộ nhớ đệm};
    \node[box,right=of c] (e) {Kết quả};
    \draw[-{Stealth}] (a) -- (b);
    \draw[-{Stealth}] (b) -- (c);
    \draw[-{Stealth}] (c) -- (e);
    \draw[-{Stealth}] (b) -- (d);
    \draw[-{Stealth}] (d) -| (c);
  \end{tikzpicture}
  \caption{Sơ đồ khối ${c}.${s}}
  \label{fig:${c}-${s}}
\end{figure}
`;
      } else {
        body += String.raw`\begin{figure}[htbp]
  \centering
  \begin{tikzpicture}
    \begin{axis}[width=0.7\textwidth,height=5cm,xlabel={$x$},ylabel={$f(x)$},grid=major]
      \addplot[accent,thick,domain=0:6,samples=60] {sin(deg(x))*exp(-x/${s + 2})};
    \end{axis}
  \end{tikzpicture}
  \caption{Đồ thị hàm số ${c}.${s}}
  \label{fig:${c}-${s}}
\end{figure}
`;
      }
    }
    files[`chapters/ch${c}.tex`] = body;
  }
  return { files, images: [], edit: 'chapters/ch2.tex' };
}

/** The report template as shipped (pdfLaTeX): only an edit file is chosen. */
const reportDoc = () => ({ files: {}, images: [], edit: 'chapters/intro.tex' });

const DOCS = [
  { name: 'report-pdflatex', engine: 'pdflatex', template: 'report', build: reportDoc },
  { name: 'thesis-xelatex', engine: 'xelatex', template: 'blank', build: () => thesisDoc(FONT, false) },
  { name: 'thesis-xelatex-fontslate', engine: 'xelatex', template: 'blank', build: () => thesisDoc(FONT, true) },
  { name: 'images-pdflatex', engine: 'pdflatex', template: 'blank', build: () => imageDoc(30) },
  { name: 'images-xelatex', engine: 'xelatex', template: 'blank', build: () => imageDoc(30) },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

// ---------------------------------------------------------------- benchmark

async function setup(doc) {
  const meta = await api('POST', '/projects', { name: `bench ${doc.name}`, template: doc.template });
  const id = meta.id;
  await api('PATCH', `/projects/${id}`, { engine: doc.engine });
  const built = doc.build();
  for (const [dir, name, data] of built.images.map(([n, d]) => ['images', n, d])) await uploadBinary(id, dir, name, data);
  for (const [path, content] of Object.entries(built.files)) await writeText(id, path, content);
  const editBase = await readText(id, built.edit);
  let n = 0;
  const edit = () => writeText(id, built.edit, `${editBase}\n\nBenchmark edit ${++n}.\n`);
  return { id, edit };
}

async function benchDoc(doc) {
  const { id, edit } = await setup(doc);
  const runs = { cold: [], full: [], quickFirst: [], quick: [], clean: [] };
  const problems = new Set();
  const keep = (bucket, r) => {
    bucket.push(r);
    if (r.status !== 'success') {
      problems.add(`${r.status}: ${r.entries.filter((e) => e.level === 'error').map((e) => `${e.message} (${e.file}:${e.line})`).slice(0, 2).join(' | ')}`);
    }
  };

  keep(runs.cold, await timedCompile(id, false));
  await sleep(PAUSE);
  for (let i = 0; i < RUNS; i++) {
    await edit();
    keep(runs.full, await timedCompile(id, false));
    await sleep(PAUSE);
  }
  for (let i = 0; i <= RUNS; i++) {
    await edit();
    keep(i === 0 ? runs.quickFirst : runs.quick, await timedCompile(id, true));
  }
  for (let i = 0; i < RUNS; i++) {
    await api('POST', `/projects/${id}/clear-cache`);
    keep(runs.clean, await timedCompile(id, false));
    await sleep(PAUSE);
  }
  if (KEEP) console.log(`kept project ${id} (${doc.name})`);
  else await api('DELETE', `/projects/${id}`).catch(() => {});
  return { runs, problems };
}

const cell = (rs) => (rs.length ? `${Math.round(median(rs.map((r) => r.dur)))} / ${Math.round(median(rs.map((r) => r.wall)))}` : '-');

async function main() {
  const info = await fetch(`${BASE}/api/info`).catch(() => null);
  if (!info?.ok) throw new Error(`No Latism server answering at ${BASE}`);
  console.log(`Latism compile benchmark against ${BASE}, ${RUNS} runs per case, cells are "server durationMs / wall" in ms\n`);

  // Warm the machine (disk cache, TeX file-name database, font caches) so "cold" means a cold project.
  for (const engine of new Set(DOCS.map((d) => d.engine))) {
    const w = await api('POST', '/projects', { name: `bench warmup ${engine}`, template: 'blank' });
    await api('PATCH', `/projects/${w.id}`, { engine });
    await timedCompile(w.id, false);
    await api('DELETE', `/projects/${w.id}`).catch(() => {});
  }

  const rows = [['document', 'full cold', 'full edit', 'quick 1st', 'quick', 'full clean']];
  const raw = [];
  for (const doc of DOCS) {
    process.stderr.write(`running ${doc.name} ...\n`);
    const { runs, problems } = await benchDoc(doc);
    rows.push([doc.name, cell(runs.cold), cell(runs.full), cell(runs.quickFirst), cell(runs.quick), cell(runs.clean)]);
    raw.push(`${doc.name}: durationMs per run  full ${runs.full.map((r) => r.dur)}  quick ${runs.quick.map((r) => r.dur)}  clean ${runs.clean.map((r) => r.dur)}`);
    for (const p of problems) raw.push(`  ! ${p}`);
  }
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  for (const [i, r] of rows.entries()) {
    console.log(`| ${r.map((v, c) => v.padEnd(widths[c])).join(' | ')} |`);
    if (i === 0) console.log(`|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`);
  }
  console.log(`\n${raw.join('\n')}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
