import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  label: string;
  hint?: string;
  href?: string;
  /** Runs the item instead of following a link. */
  onSelect?: () => void;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
}

/** A thin rule between groups of items. */
export const MENU_SEPARATOR = 'separator' as const;

/** Button that opens a small list of links or actions. Arrow keys move, Escape closes and returns focus. */
export function Menu({
  label,
  className,
  items,
  buttonLabel,
  title,
  listClassName,
}: {
  label: ReactNode;
  className?: string;
  items: (MenuItem | typeof MENU_SEPARATOR | false | null | undefined)[];
  /** aria-label for an icon-only button. */
  buttonLabel?: string;
  title?: string;
  listClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const list = () => [...root.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')];
    list()[0]?.focus();
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      const items = list();
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      } else if (e.key === 'Tab') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Drop leading, trailing and doubled separators left by items that are switched off.
  const shown: (MenuItem | typeof MENU_SEPARATOR)[] = [];
  for (const item of items) {
    if (!item) continue;
    if (item === MENU_SEPARATOR && (!shown.length || shown[shown.length - 1] === MENU_SEPARATOR)) continue;
    shown.push(item);
  }
  if (shown[shown.length - 1] === MENU_SEPARATOR) shown.pop();

  const body = (item: MenuItem) => (
    <>
      <span className="menu-item-lead">
        {item.icon && <Icon name={item.icon} size={15} />}
        <span>{item.label}</span>
      </span>
      {item.hint && <span className="menu-hint">{item.hint}</span>}
    </>
  );

  return (
    <div className="menu" ref={root}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={buttonLabel}
        title={title}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <div className={listClassName ? `menu-list ${listClassName}` : 'menu-list'} role="menu">
          {shown.map((item, i) => {
            if (item === MENU_SEPARATOR) return <div key={`sep-${i}`} className="ctx-sep" role="separator" />;
            const cls = `menu-item ${item.danger ? 'danger' : ''}`;
            if (item.disabled || (!item.href && !item.onSelect)) {
              return (
                <span key={item.label} className={cls} role="menuitem" aria-disabled="true">
                  {body(item)}
                </span>
              );
            }
            if (item.onSelect) {
              return (
                <button
                  key={item.label}
                  type="button"
                  className={cls}
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect!();
                  }}
                >
                  {body(item)}
                </button>
              );
            }
            return (
              <a key={item.label} className={cls} role="menuitem" href={item.href} onClick={() => setOpen(false)}>
                {body(item)}
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}
