/**
 * What chat apps and social sites show for a link to a project or vault.
 *
 * A share link shows the project's own name and a picture: the top of its PDF's first page, or its name
 * when there is no PDF (a vault, or nothing compiled yet). Any other link to a project only says what
 * kind of page it is, and says the same whether or not the project exists.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { findOutputPdf, runInCompileSlot } from './compile.js';
import { buildDir, getProject, kindOf, verifyShareToken, type ProjectKind, type ProjectMeta } from './projects.js';
import { texRunner } from './sandbox.js';
import { ensureBuildFolder, pdfVersion, readBuildFile, writeBuildFile } from './texOutput.js';

const TIMEOUT_MS = 20_000;
/** A longer PDF is not worth copying for one picture; its card shows the name instead. */
const MAX_PDF = 64 * 1024 * 1024;
const MAX_IMAGE = 4 * 1024 * 1024;
/** Raise this when the card's design changes, so cards drawn before are not reused. */
const DESIGN = 1;

const KIND_NAME: Record<ProjectKind, string> = { latex: 'LaTeX project', vault: 'Markdown vault' };

// ------------------------------------------------------------ the page's <meta> tags

export interface LinkPreview {
  /** The browser tab's title until the app has loaded; unset keeps the page's own. */
  pageTitle?: string;
  title: string;
  description: string;
  /** Absolute address of the page. */
  url: string;
  /** Absolute address of a 1200x630 picture; unset keeps the site's own. */
  image?: { url: string; alt: string };
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The app's page with its preview tags changed to describe `preview`. */
export function withPreview(page: string, preview: LinkPreview): string {
  // Replacements are functions: a name may contain "$&", which a replacement string would expand.
  const set = (html: string, key: string, value: string) =>
    html.replace(new RegExp(`(<meta (?:property|name)="${key}" content=")[^"]*`), (_m, start: string) => start + escapeHtml(value));
  let html = page;
  if (preview.pageTitle) html = html.replace(/<title>[^<]*/, () => `<title>${escapeHtml(preview.pageTitle!)}`);
  html = set(html, 'description', preview.description);
  html = set(html, 'og:title', preview.title);
  html = set(html, 'og:description', preview.description);
  html = set(html, 'og:url', preview.url);
  if (preview.image) {
    html = set(html, 'og:image', preview.image.url);
    html = set(html, 'og:image:alt', preview.image.alt);
  }
  return html;
}

/** The project a share link opens, or null if the link is not (or no longer) valid. */
export async function sharedProject(id: string, token: string | null): Promise<ProjectMeta | null> {
  if (!token) return null;
  const meta = await getProject(id).catch(() => null);
  return meta && verifyShareToken(meta, token) ? meta : null;
}

/** The preview of "/project/<id>" or "/vault/<id>", opened with `token` as its share link's secret. */
export async function previewFor(origin: string, route: 'project' | 'vault', id: string, token: string | null): Promise<LinkPreview> {
  const meta = await sharedProject(id, token);
  if (!meta) {
    return {
      title: `${KIND_NAME[route === 'vault' ? 'vault' : 'latex']} on Latism`,
      description: 'Sign in to Latism to open it.',
      url: `${origin}/${route}/${id}`,
    };
  }
  const kind = kindOf(meta);
  const { key } = await cardOf(meta);
  void linkCard(meta); // drawn by the time the picture is asked for
  return {
    pageTitle: `${meta.name} – Latism`,
    title: meta.name,
    description: `${KIND_NAME[kind]} on Latism. ${
      meta.shareRole === 'editor' ? 'Open the link to read it, or sign in to edit.' : 'Open the link to read it, no sign-in needed.'
    }`,
    url: `${origin}/${kind === 'vault' ? 'vault' : 'project'}/${id}?share=${token}`,
    // The key changes with the picture, so apps that keep pictures by address fetch the new one.
    image: { url: `${origin}/preview/${id}.jpg?share=${token}&v=${key}`, alt: meta.name },
  };
}

// ------------------------------------------------------------ the picture

/** Text for TeX, without the characters Latin Modern cannot draw (emoji, other scripts). */
export function texText(text: string): string {
  return [...text.normalize('NFC').replace(/[^\p{Script=Latin}\p{Nd}\p{P}\p{Sc}\p{Zs}+=<>|~^`]/gu, ' ')]
    .map((c) => (/[\\{}$&#^_%~]/.test(c) ? `{\\char"${c.charCodeAt(0).toString(16).toUpperCase()}}` : c))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The card as a XeLaTeX document, in the style of client/public/og.png: a sheet of paper on a desk. */
export function cardSource(card: { name: string; kind: ProjectKind; pdf?: string }): string {
  const sheet = card.pdf
    ? [
        `\\newcommand\\firstpage[1]{\\includegraphics[page=1,#1]{${card.pdf}}}`,
        '\\newsavebox\\sheet',
        '\\sbox\\sheet{\\firstpage{}}',
        // Slides fit whole; an upright page is cut off by the bottom edge.
        '\\ifdim\\wd\\sheet>\\ht\\sheet',
        '\\sbox\\sheet{\\firstpage{width=1072bp,height=502bp,keepaspectratio}}',
        '\\else',
        '\\sbox\\sheet{\\firstpage{width=820bp}}',
        '\\fi',
      ]
    : [];
  const name = card.name.length > 90 ? `${card.name.slice(0, 88).trimEnd()}…` : card.name;
  const size = name.length <= 14 ? 104 : name.length <= 45 ? 76 : 56;
  const drawing = card.pdf
    ? ['\\put(600,-64){\\makebox(0,0)[t]{\\fcolorbox{edge}{white}{\\usebox\\sheet}}}']
    : [
        '\\put(600,-64){\\makebox(0,0)[t]{\\fcolorbox{edge}{white}{\\rule{0bp}{1160bp}\\rule{820bp}{0bp}}}}',
        '\\put(262,-140){\\caps latism}',
        `\\put(938,-140){\\makebox(0,0)[br]{\\caps ${KIND_NAME[card.kind].toLowerCase()}}}`,
        '\\put(262,-155){\\rule{676bp}{1bp}}',
        `\\put(600,-392){\\makebox(0,0){\\parbox{676bp}{\\centering\\name\\baselineskip=${Math.round(size * 1.16)}bp ${texText(name)}\\par}}}`,
      ];
  return [
    '\\documentclass{article}',
    '\\usepackage[paperwidth=1200bp,paperheight=630bp,margin=0bp]{geometry}',
    '\\usepackage{graphicx,xcolor}',
    '\\definecolor{desk}{HTML}{E6E7E2}\\definecolor{edge}{HTML}{D2D3CE}\\definecolor{bar}{HTML}{2F4FB3}',
    '\\pagestyle{empty}\\parindent=0pt \\topskip=0pt \\setlength\\unitlength{1bp}\\setlength\\fboxsep{0bp}\\setlength\\fboxrule{1bp}',
    '\\pagecolor{desk}',
    '\\font\\caps="[lmromancaps10-regular]" at 20bp',
    `\\font\\name="[lmroman17-regular]" at ${size}bp`,
    '\\begin{document}',
    ...sheet,
    '\\begin{picture}(0,0)',
    '\\put(0,-6){\\color{bar}\\rule{456bp}{6bp}}',
    ...drawing,
    '\\end{picture}',
    '\\end{document}',
    '',
  ].join('\n');
}

/** What a project's card shows now, and a key that changes when that does. */
async function cardOf(meta: ProjectMeta): Promise<{ key: string; pdfPath: string | null }> {
  const kind = kindOf(meta);
  const pdfPath = kind === 'latex' ? ((await findOutputPdf(meta.id).catch(() => null))?.pdfPath ?? null) : null;
  const shows = pdfPath ? ['pdf', path.basename(pdfPath), await pdfVersion(pdfPath)] : ['name', kind, meta.name];
  return { key: createHash('sha256').update(JSON.stringify([DESIGN, meta.name, ...shows])).digest('hex').slice(0, 16), pdfPath };
}

const drawing = new Map<string, Promise<Buffer | null>>();
/** Cards that could not be drawn, and when: not tried again for a while. */
const failed = new Map<string, number>();
const RETRY_MS = 10 * 60_000;

/** The project's card as a 1200x630 JPEG, or null if it cannot be drawn. Kept in the build folder. */
export async function linkCard(meta: ProjectMeta): Promise<Buffer | null> {
  try {
    const { key, pdfPath } = await cardOf(meta);
    const id = `${meta.id}:${key}`;
    const kept = await readBuildFile(buildDir(meta.id), path.join(buildDir(meta.id), 'preview', `${key}.jpg`), MAX_IMAGE);
    if (kept?.length) return kept;
    if (Date.now() - (failed.get(id) ?? 0) < RETRY_MS) return null;
    let job = drawing.get(id);
    if (!job) {
      job = draw(meta, key, pdfPath)
        .catch((err) => {
          console.error('[preview]', meta.id, (err as Error).message);
          return null;
        })
        .then((image) => {
          if (image) failed.delete(id);
          else failed.set(id, Date.now());
          return image;
        })
        .finally(() => drawing.delete(id));
      drawing.set(id, job);
    }
    return await job;
  } catch (err) {
    console.error('[preview]', meta.id, (err as Error).message);
    return null;
  }
}

async function draw(meta: ProjectMeta, key: string, pdfPath: string | null): Promise<Buffer | null> {
  const { runner } = await texRunner();
  if (!runner) return null;
  const root = buildDir(meta.id);
  const hostDir = await ensureBuildFolder(root, 'preview');
  const dir = runner.kind === 'docker' ? `${runner.paths(meta.id).out}/preview` : hostDir.split(path.sep).join('/');
  const kind = kindOf(meta);

  const render = async (pdf: Buffer | null): Promise<Buffer | null> => {
    const page = `${key}-page.pdf`;
    // The published PDF is outside what the sandbox sees, so TeX gets a copy.
    if (pdf) await writeBuildFile(path.join(hostDir, page), pdf);
    await writeBuildFile(path.join(hostDir, `${key}.tex`), cardSource({ name: meta.name, kind, pdf: pdf ? `${dir}/${page}` : undefined }));
    const tex = await runner.run(
      meta.id,
      'xelatex',
      ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', `-output-directory=${dir}`, `${dir}/${key}.tex`],
      {},
      TIMEOUT_MS,
    );
    if (tex.code !== 0) return null;
    const jpg = await runner.run(
      meta.id,
      'gs',
      ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=jpeg', '-dJPEGQ=90', '-r72', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
        '-dLastPage=1', `-sOutputFile=${dir}/${key}.new`, `${dir}/${key}.pdf`],
      {},
      TIMEOUT_MS,
    );
    if (jpg.code !== 0) return null;
    const image = await readBuildFile(root, path.join(hostDir, `${key}.new`), MAX_IMAGE);
    if (!image?.length) return null;
    // Put in place whole, so another request never reads half a picture.
    await writeBuildFile(path.join(hostDir, `${key}.jpg`), image);
    return image;
  };

  try {
    return await runInCompileSlot(async () => {
      const size = pdfPath ? ((await fs.stat(pdfPath).catch(() => null))?.size ?? 0) : 0;
      const pdf = pdfPath && size > 0 && size <= MAX_PDF ? await fs.readFile(pdfPath) : null;
      const image = (pdf && (await render(pdf))) || (/[\p{L}\p{N}]/u.test(texText(meta.name)) ? await render(null) : null);
      if (image) {
        // Only the newest card is kept.
        for (const old of await fs.readdir(hostDir)) {
          if (old.endsWith('.jpg') && old !== `${key}.jpg`) await fs.rm(path.join(hostDir, old), { force: true });
        }
      }
      return image;
    });
  } finally {
    for (const rest of ['.tex', '.aux', '.log', '.pdf', '.xdv', '.new', '-page.pdf']) {
      await fs.rm(path.join(hostDir, key + rest), { force: true }).catch(() => {});
    }
  }
}
