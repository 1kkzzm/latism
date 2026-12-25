import { useId, type KeyboardEvent } from 'react';

/**
 * Props for a set of tabs and their panel: one tab stop, arrows, Home and End select.
 * Only the selected panel is rendered, so only its tab points at one.
 */
export function useTabs<T extends string>(ids: readonly T[], current: T, select: (id: T) => void) {
  const base = useId();
  const tabId = (id: T) => `${base}-tab-${id}`;
  const panelId = `${base}-panel`;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const i = ids.indexOf(current);
    const to =
      e.key === 'ArrowRight'
        ? (i + 1) % ids.length
        : e.key === 'ArrowLeft'
          ? (i - 1 + ids.length) % ids.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? ids.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    select(ids[to]);
    const tab = document.getElementById(tabId(ids[to]));
    tab?.focus({ preventScroll: true });
    // A row of tabs that scrolls sideways (settings on a phone) follows the selection.
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  return {
    tab: (id: T) => ({
      type: 'button' as const,
      role: 'tab',
      id: tabId(id),
      'aria-selected': id === current,
      'aria-controls': id === current ? panelId : undefined,
      tabIndex: id === current ? 0 : -1,
      onClick: () => select(id),
      onKeyDown,
    }),
    panel: { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId(current) },
  };
}

/**
 * Arrow keys for a `radiogroup` made of buttons: they move to the next choice and take it, as native radios do.
 * The group is one tab stop: `tabIndex` 0 on the chosen button, -1 on the rest.
 */
export function radioKeys(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const i = radios.indexOf(e.target as HTMLElement);
  if (!step || i === -1 || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const next = radios[(i + step + radios.length) % radios.length];
  next.focus();
  next.click();
}
