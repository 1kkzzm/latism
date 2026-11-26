import { nextAppearance, setAppearance, useAppearance } from '../appearance';
import { Icon } from './Icon';

export type Severity = 'error' | 'warning' | 'typesetting';

/**
 * TeX's draft-mode "overfull rule": a solid bar in the margin. Width carries severity
 * (error widest, typesetting a hairline), and errors take the danger red accent.
 */
export function Slug({ level }: { level: Severity }) {
  return <span className={`slug slug-${level}`} aria-hidden="true" />;
}

/** The product name, set in Latin Modern. */
export function Wordmark({ as: Tag = 'span' }: { as?: 'span' | 'h1' }) {
  return <Tag className="wordmark">Latism</Tag>;
}

const LABEL = { light: 'Light', dark: 'Dark' } as const;
const ICON = { light: 'sun', dark: 'moon' } as const;

/** Toggles between Light and Dark appearances. */
export function AppearanceToggle({ className = 'icon-btn', tip = false }: { className?: string; tip?: boolean }) {
  const appearance = useAppearance();
  const next = nextAppearance(appearance);
  const hint = `Switch to ${LABEL[next]} mode`;
  return (
    <button
      className={className}
      onClick={() => setAppearance(next)}
      aria-label={`Appearance: ${LABEL[appearance]}. Switch to ${LABEL[next]}`}
      title={tip ? undefined : hint}
      data-tip={tip ? hint : undefined}
    >
      <Icon name={ICON[appearance]} />
    </button>
  );
}
