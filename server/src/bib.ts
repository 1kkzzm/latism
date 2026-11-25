/**
 * DOI and arXiv BibTeX resolver (for quick citation insertion into `.bib` files).
 * Only fetches from `api.crossref.org` and `export.arxiv.org` after strict ID validation.
 */
import { HttpError } from './projects.js';

export type BibQuery = { kind: 'doi' | 'arxiv'; id: string };

const DOI_RE = /^10\.\d{4,9}\/[^\s"'<>]+$/;
const ARXIV_NEW_RE = /^\d{4}\.\d{4,5}(?:v\d+)?$/i;
const ARXIV_OLD_RE = /^[a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?$/i;

export function parseBibQuery(raw: string): BibQuery | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;

  // DOI URL or `doi:` prefix or bare `10.xxxx/...`
  const doiCandidate = trimmed
    .replace(/^doi:\s*/i, '')
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim();
  if (DOI_RE.test(doiCandidate)) {
    return { kind: 'doi', id: doiCandidate };
  }

  // arXiv URL (`arxiv.org/abs/...`, `arxiv.org/pdf/...`) or `arxiv:` prefix or bare ID
  const urlMatch = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/([^\s?#]+?)(?:\.pdf)?(?:[?#].*)?$/i.exec(trimmed);
  const arxivCandidate = (urlMatch ? urlMatch[1] : trimmed.replace(/^ar[xX]iv:\s*/i, ''))
    .replace(/[.,;)\]]+$/, '')
    .trim();
  if (ARXIV_NEW_RE.test(arxivCandidate) || ARXIV_OLD_RE.test(arxivCandidate)) {
    return { kind: 'arxiv', id: arxivCandidate };
  }

  return null;
}

const ASCII_FOLD = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();

function slugWord(s: string): string {
  return ASCII_FOLD(s).replace(/[^a-z0-9]/g, '');
}

const decodeXml = (s: string) =>
  s
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, n) => String.fromCodePoint(parseInt(n, 16)));

function escapeBibBraces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function formatCrossrefBibtex(raw: string): string {
  let s = raw.trim();
  // Crossref sometimes returns everything on a single line; add readable line breaks between fields.
  if (!s.includes('\n') && s.length > 100) {
    s = s
      .replace(/^(@\w+\{[^,]+,)\s*/, '$1\n  ')
      .replace(/,\s+([a-zA-Z][a-zA-Z0-9_-]*\s*=)/g, ',\n  $1')
      .replace(/\}\s*$/, '\n}');
  }
  return s;
}

function extractKey(bibtex: string, fallback: string): string {
  return /^@\w+\s*[{(]\s*([^,\s]+)\s*,/.exec(bibtex)?.[1] ?? fallback;
}

async function fetchCrossref(doi: string): Promise<{ bibtex: string; key: string }> {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/x-bibtex`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/x-bibtex',
        'User-Agent': 'Latism/1.0 (https://latism.1kkzzm.com)',
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new HttpError(502, `Could not reach Crossref: ${(err as Error).message}`);
  }
  if (res.status === 404) throw new HttpError(404, `DOI "${doi}" was not found on Crossref`);
  if (!res.ok) throw new HttpError(502, `Crossref answered HTTP ${res.status}`);
  const text = await res.text();
  if (!/^@\w+\s*[{(]/.test(text.trim())) {
    throw new HttpError(502, 'Crossref did not return a valid BibTeX entry');
  }
  const bibtex = formatCrossrefBibtex(text);
  return { bibtex, key: extractKey(bibtex, doi) };
}

async function fetchArxiv(id: string): Promise<{ bibtex: string; key: string }> {
  const cleanId = id.replace(/v\d+$/i, '');
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'Latism/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new HttpError(502, `Could not reach arXiv: ${(err as Error).message}`);
  }
  if (!res.ok) throw new HttpError(502, `arXiv answered HTTP ${res.status}`);
  const xml = await res.text();
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1];
  if (!entry) throw new HttpError(404, `arXiv paper "${id}" was not found`);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/.exec(entry)?.[1];
  if (!titleMatch || /^Error$/i.test(titleMatch.trim())) {
    throw new HttpError(404, `arXiv paper "${id}" was not found`);
  }
  const title = escapeBibBraces(decodeXml(titleMatch));
  const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) =>
    escapeBibBraces(decodeXml(m[1])),
  );
  if (authors.length === 0) throw new HttpError(404, `arXiv paper "${id}" was not found`);
  const published = /<published>(\d{4})/.exec(entry)?.[1] ?? '';
  const primaryClass = /<arxiv:primary_category[^>]*term="([^"]+)"/.exec(entry)?.[1] ?? '';

  const firstLast = slugWord(authors[0].split(/\s+/).pop() ?? 'arxiv') || 'arxiv';
  const titleWords = title.split(/\s+/).filter((w) => w.length > 3 && !/^(with|from|that|this|into|over|using)$/i.test(w));
  const topicSlug = slugWord(titleWords[0] ?? '') || cleanId.replace(/[^a-zA-Z0-9]/g, '');
  const key = `${firstLast}${published || 'arxiv'}${topicSlug}`;

  const fields = [
    `  title         = {${title}}`,
    `  author        = {${authors.join(' and ')}}`,
    ...(published ? [`  year          = {${published}}`] : []),
    `  eprint        = {${id}}`,
    `  archivePrefix = {arXiv}`,
    ...(primaryClass ? [`  primaryClass  = {${primaryClass}}`] : []),
    `  url           = {https://arxiv.org/abs/${id}}`,
  ];
  const bibtex = `@misc{${key},\n${fields.join(',\n')}\n}`;
  return { bibtex, key };
}

export async function lookupBibtex(raw: string): Promise<{ bibtex: string; key: string; source: 'doi' | 'arxiv' }> {
  const parsed = parseBibQuery(raw);
  if (!parsed) {
    throw new HttpError(400, 'Enter a valid DOI (e.g. 10.1145/3290605.3300233) or arXiv ID/URL (e.g. 2301.07041)');
  }
  const res = parsed.kind === 'doi' ? await fetchCrossref(parsed.id) : await fetchArxiv(parsed.id);
  return { ...res, source: parsed.kind };
}
