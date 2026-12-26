import type { ReactNode } from 'react';
import { Modal } from '../components/Dialog';

const K = ({ children }: { children: ReactNode }) => <kbd>{children}</kbd>;

const SECTIONS: { title: string; rows: [ReactNode, ReactNode][] }[] = [
  {
    title: 'Write',
    rows: [
      [<>Just type</>, 'Notes format as you write. Click a line to see its Markdown.'],
      [<><K>Ctrl</K>+<K>E</K></>, 'Switch between editing and reading.'],
      [<code>/</code>, 'At the start of a line: checklist, table, math, code block, diagram.'],
      [<>Title</>, 'Rename a note by editing its title. Links to it follow.'],
    ],
  },
  {
    title: 'Link',
    rows: [
      [<code>[[</code>, 'Link another note; suggestions ignore Vietnamese accents.'],
      [<code>[[New note]]</code>, 'A link to a note that does not exist yet creates it when clicked.'],
      [<>Right panel</>, 'Backlinks show every note that mentions this one; Outline jumps between headings.'],
      [<code>![[image.png]]</code>, 'Drop images or PDFs on the note list, then embed them like this.'],
    ],
  },
  {
    title: 'Find',
    rows: [
      [<><K>Ctrl</K>+<K>O</K></>, 'Open or create a note by name.'],
      [<><K>Ctrl</K>+<K>Shift</K>+<K>F</K></>, 'Search the text of every note.'],
      [<><K>Ctrl</K>+<K>G</K></>, 'Graph view: every note and how they link.'],
    ],
  },
  {
    title: 'Format',
    rows: [
      [<><K>Ctrl</K>+<K>B</K> / <K>I</K></>, 'Bold, italic.'],
      [<><K>Ctrl</K>+<K>Shift</K>+<K>X</K></>, 'Strikethrough.'],
      [<><K>Ctrl</K>+<K>Shift</K>+<K>H</K></>, 'Highlight. Or select text, also while reading, and press Highlight.'],
      [<><K>Ctrl</K>+<K>K</K></>, 'Link to a web page.'],
      [<><code>$x^2$</code> <code>$$…$$</code></>, 'Inline and display math.'],
      [<>Tt</>, 'Font, size, spacing and page width, in the note header.'],
    ],
  },
  {
    title: 'Share & keep',
    rows: [
      [<>Share</>, 'Invite people by email, or turn on a read-only link.'],
      [<>⋯ menu</>, 'Version history, GitHub sync, download a note or the whole vault, export a note to LaTeX.'],
    ],
  },
];

/** The vault's quick guide: what to type and where things are. */
export function VaultGuide({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Vault guide" onClose={onClose} wide>
      <div className="vguide">
        {SECTIONS.map((s) => (
          <section key={s.title} className="vguide-section">
            <h3 className="vguide-title">{s.title}</h3>
            <dl className="vguide-rows">
              {s.rows.map(([key, text], i) => (
                <div key={i} className="vguide-row">
                  <dt>{key}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="dialog-actions">
        <button className="btn btn-primary" onClick={onClose}>Start writing</button>
      </div>
    </Modal>
  );
}
