import { useState, type ReactNode } from 'react';
import { AppearanceToggle } from '../components/Marks';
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

type SpecimenKey = 'equation' | 'theorem' | 'table';

const SPECIMENS: Record<
  SpecimenKey,
  {
    label: string;
    source: ReactNode;
    output: ReactNode;
    meta: string;
  }
> = {
  equation: {
    label: 'Equation',
    source: (
      <>
        <span className="tok-comment">% Fourier transform</span>
        {'\n'}
        <span className="tok-cmd">\begin</span>
        {'{'}
        <span className="tok-env">equation</span>
        {'}'}
        {'\n  '}
        <span className="tok-math">\hat{'{'}f{'}'}(\xi) =</span>
        {'\n  '}
        <span className="tok-math">
          \int_{'{'}-\infty{'}'}^{'{'}\infty{'}'} f(x)
        </span>
        {'\n  '}
        <span className="tok-math">
          \,e^{'{'}-2\pi i x\xi{'}'}\,\mathrm{'{'}d{'}'}x
        </span>
        <span className="specimen-caret" aria-hidden="true">
          <span className="specimen-caret-tag">Clara</span>
        </span>
        {'\n'}
        <span className="tok-cmd">\end</span>
        {'{'}
        <span className="tok-env">equation</span>
        {'}'}
      </>
    ),
    output: (
      <div className="specimen-eq-row">
        <div className="specimen-eq-formula">
          <span className="math-it">f&#770;</span>
          <span>(</span>
          <span className="math-it">&xi;</span>
          <span>) = </span>
          <span className="math-op">
            <span className="math-int">&int;</span>
            <span className="math-lim">
              <sup>&infin;</sup>
              <sub>&minus;&infin;</sub>
            </span>
          </span>
          <span className="math-it">f</span>
          <span>(</span>
          <span className="math-it">x</span>
          <span>)</span>
          <span className="specimen-thin" />
          <span className="math-it">e</span>
          <sup>
            &minus;2&pi;<span className="math-it">i x&xi;</span>
          </sup>
          <span className="specimen-thin" />
          <span>d</span>
          <span className="math-it">x</span>
        </div>
        <span className="specimen-eq-num">(1)</span>
      </div>
    ),
    meta: 'pdfLaTeX · 0.38 s · 0 errors',
  },
  theorem: {
    label: 'Theorem',
    source: (
      <>
        <span className="tok-cmd">\begin</span>
        {'{'}
        <span className="tok-env">theorem</span>
        {'}['}
        <span className="tok-arg">Parseval</span>
        {']'}
        {'\n  '}If <span className="tok-math">$f \in L^2(\mathbb{'{'}R{'}'})$</span>,
        {'\n  '}then <span className="tok-math">$\|\hat{'{'}f{'}'}\|_2 = \|f\|_2$</span>.
        <span className="specimen-caret" aria-hidden="true">
          <span className="specimen-caret-tag">Lucas</span>
        </span>
        {'\n'}
        <span className="tok-cmd">\end</span>
        {'{'}
        <span className="tok-env">theorem</span>
        {'}'}
      </>
    ),
    output: (
      <div className="specimen-thm">
        <p>
          <strong>Theorem 1.1</strong> <span className="specimen-thm-note">(Parseval).</span>{' '}
          <em>
            If <span className="math-it">f</span> &isin; <span className="math-it">L</span>
            <sup>2</sup>(&#8477;), then &#8214;<span className="math-it">f&#770;</span>&#8214;
            <sub>2</sub> = &#8214;<span className="math-it">f</span>&#8214;<sub>2</sub>.
          </em>
        </p>
        <span className="specimen-qed" aria-hidden="true">
          &#9633;
        </span>
      </div>
    ),
    meta: 'amsthm · SyncTeX ready',
  },
  table: {
    label: 'Booktabs',
    source: (
      <>
        <span className="tok-cmd">\begin</span>
        {'{'}
        <span className="tok-env">tabular</span>
        {'}'}
        {'{lrr}'}
        {'\n  '}
        <span className="tok-cmd">\toprule</span>
        {'\n  '}Model &amp; Params &amp; F1 (\%) \\
        {'\n  '}
        <span className="tok-cmd">\midrule</span>
        {'\n  '}Small &amp; 12M &amp; 91.4 \\
        {'\n  '}Base &amp; 86M &amp; 94.8 \\
        <span className="specimen-caret" aria-hidden="true">
          <span className="specimen-caret-tag">Sofia</span>
        </span>
        {'\n  '}
        <span className="tok-cmd">\bottomrule</span>
        {'\n'}
        <span className="tok-cmd">\end</span>
        {'{'}
        <span className="tok-env">tabular</span>
        {'}'}
      </>
    ),
    output: (
      <table className="specimen-table">
        <thead>
          <tr>
            <th>Model</th>
            <th className="num">Params</th>
            <th className="num">F1 (%)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Small</td>
            <td className="num tabular">12M</td>
            <td className="num tabular">91.4</td>
          </tr>
          <tr>
            <td>Base</td>
            <td className="num tabular">86M</td>
            <td className="num tabular">94.8</td>
          </tr>
        </tbody>
      </table>
    ),
    meta: 'Excel paste → booktabs',
  },
};

const CAPABILITIES = [
  {
    title: 'Real-time & sub-second builds',
    desc: 'Live multi-cursor CRDT editing, precompiled .fmt passes, SyncTeX (Ctrl+click), and / slash blocks.',
  },
  {
    title: 'Live lint & 1-click Quick Fixes',
    desc: 'Immediate syntax, missing \\usepackage, brace, math-mode, and typo diagnostics with one-click fixes in place.',
  },
  {
    title: 'AI rewrite & diff-reviewed fix',
    desc: 'Press Ctrl+K to draft or polish prose, or click Fix with AI on any log error with a side-by-side diff.',
  },
  {
    title: 'Smart paste & DOI / arXiv lookup',
    desc: 'Paste screenshots into figures, Excel/Sheets tables into booktabs, and DOIs or arXiv IDs straight into .bib.',
  },
  {
    title: 'Searchable PDF & project outline',
    desc: 'Find text in PDF (Ctrl+F), select and copy cleanly, follow internal links, jump files (Ctrl+P), and navigate multi-file outlines.',
  },
  {
    title: 'Markdown vault, GitHub & MCP',
    desc: 'Linked notes with [[wikilinks]], backlinks, 1-click export to LaTeX, snapshots, GitHub sync, and MCP OAuth.',
  },
] as const;

function GoogleMark() {
  return (
    <span className="google-badge" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24">
        <path
          fill="#4285F4"
          d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.57-5.15 3.57-8.81Z"
        />
        <path
          fill="#34A853"
          d="M12 24c3.24 0 5.95-1.07 7.93-2.92l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.4v3.09A12 12 0 0 0 12 24Z"
        />
        <path
          fill="#FBBC05"
          d="M5.39 14.31A7.21 7.21 0 0 1 5 12c0-.8.14-1.58.39-2.31V6.6H1.4a12 12 0 0 0 0 10.8l3.99-3.09Z"
        />
        <path
          fill="#EA4335"
          d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44A11.96 11.96 0 0 0 1.4 6.6l3.99 3.09A7.16 7.16 0 0 1 12 4.77Z"
        />
      </svg>
    </span>
  );
}

/**
 * The home page for visitors who are not signed in: a typeset academic proof sheet
 * lying on the proof desk, with a live interactive specimen.
 */
export function Landing() {
  const [tab, setTab] = useState<SpecimenKey>('equation');
  const specimen = SPECIMENS[tab];

  return (
    <main className="landing">
      <div className="landing-compile" aria-hidden="true" />
      <AppearanceToggle className="btn btn-icon landing-theme" />
      <article className="sheet">
        <span className="sheet-crop tl" aria-hidden="true" />
        <span className="sheet-crop tr" aria-hidden="true" />
        <span className="sheet-crop bl" aria-hidden="true" />
        <span className="sheet-crop br" aria-hidden="true" />

        <header className="sheet-head" aria-hidden="true">
          <span>Latism</span>
          <span>Real-Time LaTeX &amp; Markdown Vault</span>
        </header>

        <div className="sheet-title">
          <p className="sheet-kicker">Collaborative Typesetting &middot; CRDT &middot; MCP</p>
          <h1>Latism</h1>
          <p className="sheet-subtitle">Write LaTeX and linked notes together, in the browser</p>
          <a className="btn btn-primary sheet-signin" href={signInUrl()}>
            <GoogleMark />
            Sign in with Google
          </a>
          <p className="sheet-note">Sign in to start a project, or open one shared with your email.</p>
        </div>

        <p className="sheet-text sheet-abstract">
          <span className="sheet-abstract-label">Abstract.</span> {ABOUT}
        </p>

        <section className="sheet-cap" aria-labelledby="sheet-spec-heading">
          <div className="sheet-sec-row">
            <h2 id="sheet-spec-heading" className="sheet-sec">
              <span className="sheet-sec-no">1</span>
              <span>Specimen</span>
            </h2>
            <div className="specimen-tabs" role="tablist" aria-label="Typesetting examples">
              {(Object.keys(SPECIMENS) as SpecimenKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  className={`specimen-tab ${tab === key ? 'active' : ''}`}
                  onClick={() => setTab(key)}
                >
                  {SPECIMENS[key].label}
                </button>
              ))}
            </div>
          </div>

          <div className="specimen-box" role="tabpanel">
            <div className="specimen-split">
              <pre className="specimen-src" aria-label="LaTeX source">
                <code>{specimen.source}</code>
              </pre>
              <div className="specimen-out" aria-label="Rendered output">
                {specimen.output}
              </div>
            </div>
            <div className="specimen-bar" aria-hidden="true">
              <span>{specimen.meta}</span>
              <span>Instant PDF beside your source</span>
            </div>
          </div>
        </section>

        <section className="sheet-cap" aria-labelledby="sheet-cap-heading">
          <h2 id="sheet-cap-heading" className="sheet-sec">
            <span className="sheet-sec-no">2</span>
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

        <footer className="sheet-foot" aria-hidden="true">
          <span className="sheet-colophon">Typeset in Latin Modern &middot; Collaborative CRDT &middot; Self-hosted</span>
          <span className="sheet-folio">1</span>
        </footer>
      </article>
    </main>
  );
}
