import { signInUrl } from '../session';

/**
 * Each | is a place TeX would hyphenate the word. They become discretionary hyphens (U+00AD), so the
 * justified lines stay even in browsers that do not hyphenate on their own.
 */
const ABOUT = (
  'Latism is a LaTeX ed|i|tor and Mark|down vault in the brows|er for teams writ|ing a re|port, ' +
  'a the|sis, slides or linked notes. Ev|ery|one types in the same file at once and sees where ' +
  'the oth|ers are. Af|ter an ed|it, a doc|u|ment re|com|piles in a sec|ond, with the PDF ' +
  'be|side the source, ready to sync with Git|Hub or your AI a|gent.'
).replaceAll('|', String.fromCharCode(0xad));

const CAPABILITIES = [
  {
    title: 'Real-time & 1-second builds',
    desc: 'Live multi-cursor editing, per-file .tex compilation, SyncTeX (Ctrl+click), and / slash blocks.',
  },
  {
    title: 'AI rewrite & 1-click log fix',
    desc: 'Press Ctrl+K to draft or tidy passages, or click Fix with AI on any compile error with a diff preview.',
  },
  {
    title: 'Clipboard paste & hover cards',
    desc: 'Paste screenshots (Ctrl+V) straight into images/ figures; hover \\ref, \\cite, images or math to preview in place.',
  },
  {
    title: 'Version history & GitHub',
    desc: 'Save named or automatic snapshots, inspect line diffs, restore a file or project safely, and sync with GitHub.',
  },
  {
    title: 'Markdown vault → LaTeX',
    desc: 'Linked notes with [[wikilinks]], backlinks, KaTeX math, live word count, and 1-click export into a LaTeX project.',
  },
  {
    title: 'Connect your AI (MCP)',
    desc: 'Let Claude, ChatGPT or Codex search, edit and compile your projects over OAuth with your own permissions.',
  },
] as const;

/**
 * The home page for visitors who are not signed in: the first page of a paper about Latism,
 * lying on the proof ground like a page in the PDF viewer.
 */
export function Landing() {
  return (
    <main className="landing">
      <div className="landing-compile" aria-hidden="true" />
      <article className="sheet">
        <header className="sheet-head" aria-hidden="true">
          <span>Latism</span>
          <span>LaTeX editor &amp; Markdown vault</span>
        </header>
        <div className="sheet-title">
          <h1>Latism</h1>
          <p className="sheet-subtitle">Write LaTeX and linked notes together, in the browser</p>
          <a className="btn btn-primary sheet-signin" href={signInUrl()}>Sign in with Google</a>
          <p className="sheet-note">Sign in to start a project, or open one shared with your email.</p>
        </div>
        <p className="sheet-text">{ABOUT}</p>
        <section className="sheet-cap" aria-labelledby="sheet-cap-heading">
          <h2 id="sheet-cap-heading" className="sheet-sec">
            <span className="sheet-sec-no">1</span>
            <span>Capabilities</span>
          </h2>
          <dl className="sheet-features">
            {CAPABILITIES.map((c) => (
              <div key={c.title}>
                <dt>{c.title}</dt>
                <dd>{c.desc}</dd>
              </div>
            ))}
          </dl>
        </section>
        <footer className="sheet-folio" aria-hidden="true">1</footer>
      </article>
    </main>
  );
}
