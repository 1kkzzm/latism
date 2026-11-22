import { nextAppearance, setAppearance, useAppearance } from '../appearance';
import { Icon } from './Icon';

export type Severity = 'error' | 'warning' | 'typesetting';

/**
 * TeX's draft-mode "overfull rule": a solid bar in the margin. Its width carries the severity
 * (error widest, typesetting a hairline), so the mark reads the same in either appearance.
 */
export function Slug({ level }: { level: Severity }) {
  return <span className={`slug slug-${level}`} aria-hidden="true" />;
}

/** The product name, set in Latin Modern. */
export function Wordmark({ as: Tag = 'span' }: { as?: 'span' | 'h1' }) {
  return <Tag className="wordmark">Latism</Tag>;
}

const LABEL = { system: 'System', light: 'Light', dark: 'Dark' } as const;
const ICON = { system: 'monitor', light: 'sun', dark: 'moon' } as const;

/** Cycles System → Light → Dark. */
export function AppearanceToggle({ className = 'icon-btn' }: { className?: string }) {
  const appearance = useAppearance();
  const next = nextAppearance(appearance);
  return (
    <button
      className={className}
      onClick={() => setAppearance(next)}
      aria-label={`Appearance: ${LABEL[appearance]}. Switch to ${LABEL[next]}`}
      title={`Appearance: ${LABEL[appearance]}`}
    >
      <Icon name={ICON[appearance]} />
    </button>
  );
}
