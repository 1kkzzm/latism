import { signInUrl } from '../session';

/**
 * Each | is a place TeX would hyphenate the word. They become discretionary hyphens (U+00AD), so the
 * justified lines stay even in browsers that do not hyphenate on their own.
 */
const ABOUT = (
  'Latism is a LaTeX ed|i|tor in the brows|er for teams writ|ing a re|port, a the|sis or slides. ' +
  'Ev|ery|one types in the same file at once and sees where the oth|ers are. Af|ter an ed|it, ' +
  'a re|port re|com|piles in about three sec|onds, with no short time lim|it, and the PDF sits ' +
  'be|side the source. Start from a re|port or the|sis tem|plate set in Times New Ro|man, or ' +
  'bring a proj|ect over from Over|leaf; the as|sis|tant tid|ies a pas|sage or fix|es an ' +
  'er|ror, and shows its chang|es be|fore it writes any of them.'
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
          <p className="sheet-note">Sign in, then ask a project's owner to share it with your email.</p>
        </div>
        <p className="sheet-text">{ABOUT}</p>
        <footer className="sheet-folio" aria-hidden="true">1</footer>
      </article>
    </main>
  );
}
