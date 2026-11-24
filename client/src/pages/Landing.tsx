import { signInUrl } from '../session';

/**
 * Each | is a place TeX would hyphenate the word. They become discretionary hyphens (U+00AD), so the
 * justified lines stay even in browsers that do not hyphenate on their own.
 */
const ABOUT = (
  'Latism is a LaTeX ed|i|tor and Mark|down vault in the brows|er for teams writ|ing a re|port, ' +
  'a the|sis, slides or linked notes. Ev|ery|one types in the same file at once and sees where ' +
  'the oth|ers are. Af|ter an ed|it, a doc|u|ment re|com|piles in a sec|ond, with the PDF ' +
  'be|side the source. Start from a the|sis tem|plate, sync with Git|Hub, or con|nect your AI ' +
  'a|gent; the as|sis|tant tid|ies a pas|sage or fix|es an er|ror and shows a diff be|fore it ' +
  'writes any change.'
).replaceAll('|', String.fromCharCode(0xad));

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
          <span>A collaborative LaTeX editor</span>
        </header>
        <div className="sheet-title">
          <h1>Latism</h1>
          <p className="sheet-subtitle">Write LaTeX together, in the browser</p>
          <a className="btn btn-primary sheet-signin" href={signInUrl()}>Sign in with Google</a>
          <p className="sheet-note">Sign in to start a project, or open one shared with your email.</p>
        </div>
        <p className="sheet-text">{ABOUT}</p>
        <footer className="sheet-folio" aria-hidden="true">1</footer>
      </article>
    </main>
  );
}
