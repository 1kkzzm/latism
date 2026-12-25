import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { useMenuKeys } from './menuKeys';

export interface MenuItem {
  label: string;
  hint?: string;
  href?: string;
  /** Runs the item instead of following a link. */
  onSelect?: () => void;
  icon?: IconName;
  /** A setting that is on or off, or one of several: shows a tick when on. */
  checked?: boolean;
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
  const [above, setAbove] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listBox = useRef<HTMLDivElement>(null);

  // Opens upwards when it would run off the bottom of the screen and there is room above.
  useLayoutEffect(() => {
    if (!open) return setAbove(false);
    const list = listBox.current!.getBoundingClientRect();
    const from = button.current!.getBoundingClientRect();
    setAbove(list.bottom > window.innerHeight && from.top > list.height + 8);
  }, [open]);

  useMenuKeys(open, {
    menu: () => listBox.current,
    inside: () => root.current,
    opener: () => button.current,
    close: () => setOpen(false),
  });

  // The item is about to go, so focus returns to the button first, where a dialog the item opens can give it back.
  const leave = () => {
    button.current?.focus({ preventScroll: true });
    setOpen(false);
  };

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
        {item.checked !== undefined && <span className="menu-tick">{item.checked && <Icon name="check" size={14} />}</span>}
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
        <div ref={listBox} className={`menu-list ${above ? 'menu-above' : ''} ${listClassName ?? ''}`} role="menu">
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
                  tabIndex={-1}
                  className={cls}
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked}
                  onClick={() => {
                    leave();
                    item.onSelect!();
                  }}
                >
                  {body(item)}
                </button>
              );
            }
            return (
              <a key={item.label} tabIndex={-1} className={cls} role="menuitem" href={item.href} onClick={leave}>
                {body(item)}
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}
