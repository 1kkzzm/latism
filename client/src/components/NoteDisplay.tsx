import { useEffect, useId, useRef, useState } from 'react';
import '@fontsource-variable/literata/wght.css';
import '@fontsource-variable/literata/wght-italic.css';
import '@fontsource-variable/source-serif-4/wght.css';
import '@fontsource-variable/source-serif-4/wght-italic.css';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/inter/wght-italic.css';
import {
  cleanFontName,
  DEFAULT_SETTINGS,
  MARKDOWN_WIDTH_MAX,
  MARKDOWN_WIDTH_MIN,
  MARKDOWN_WIDTH_PRESETS,
  NOTE_FONT_SIZE_MAX,
  NOTE_FONT_SIZE_MIN,
  NOTE_FONTS,
  NOTE_LINE_HEIGHTS,
  noteFontStack,
  resetNoteDisplay,
  updateSettings,
  useSettings,
  type UserSettings,
} from '../settings';
import { Icon } from './Icon';
import { takeKey, useKeyLayer } from './menuKeys';
import { radioKeys } from './tabKeys';

function widthPx(s: UserSettings): number {
  if (s.markdownWidth === 'full') return MARKDOWN_WIDTH_MAX;
  if (s.markdownWidth === 'wide') return 1080;
  if (s.markdownWidth === 'standard') return 760;
  return s.markdownWidthPx;
}

const widthReadout = (s: UserSettings) => (s.markdownWidth === 'full' ? 'Full' : `${widthPx(s)} px`);

/** Whether any note display setting differs from the default. */
function isCustomized(s: UserSettings): boolean {
  return (
    s.noteFont !== DEFAULT_SETTINGS.noteFont ||
    s.noteFontSize !== DEFAULT_SETTINGS.noteFontSize ||
    s.noteLineHeight !== DEFAULT_SETTINGS.noteLineHeight ||
    s.noteAlign !== DEFAULT_SETTINGS.noteAlign ||
    s.markdownWidth !== DEFAULT_SETTINGS.markdownWidth
  );
}

/** Font, size, spacing, alignment and page width for Markdown notes. Shared by the popover and Settings. */
export function NoteDisplayFields({ compact = false }: { compact?: boolean }) {
  const settings = useSettings();
  const ids = useId();
  const [customName, setCustomName] = useState(settings.noteCustomFont);
  const customInput = useRef<HTMLInputElement>(null);

  const pickCustom = (e: React.MouseEvent) => {
    updateSettings({ noteFont: 'custom' });
    // With the keyboard the box is the next Tab away, and arrows may be on their way past.
    if (e.detail) requestAnimationFrame(() => customInput.current?.focus());
  };

  return (
    <div className={`nd-fields ${compact ? 'compact' : ''}`}>
      <div className="nd-row nd-row-stack">
        <span className="nd-label" id={`${ids}-font`}>Font</span>
        <div className="nd-fonts" role="radiogroup" aria-labelledby={`${ids}-font`} onKeyDown={radioKeys}>
          {NOTE_FONTS.map((f) => {
            const on = settings.noteFont === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                className={`nd-font ${on ? 'active' : ''}`}
                onClick={() => updateSettings({ noteFont: f.id })}
              >
                <span className="nd-font-sample" style={{ fontFamily: f.stack }} aria-hidden="true">Ag</span>
                <span className="nd-font-text">
                  <span className="nd-font-name">{f.label}</span>
                  <span className="nd-font-hint">{f.hint}</span>
                </span>
              </button>
            );
          })}
          <button
            type="button"
            role="radio"
            aria-checked={settings.noteFont === 'custom'}
            tabIndex={settings.noteFont === 'custom' ? 0 : -1}
            className={`nd-font ${settings.noteFont === 'custom' ? 'active' : ''}`}
            onClick={pickCustom}
            title="A font installed on this device"
          >
            <span
              className="nd-font-sample"
              style={{ fontFamily: settings.noteCustomFont ? noteFontStack({ noteFont: 'custom', noteCustomFont: settings.noteCustomFont }) : undefined }}
              aria-hidden="true"
            >
              {settings.noteCustomFont ? 'Ag' : '…'}
            </span>
            <span className="nd-font-text">
              <span className="nd-font-name">Custom</span>
              <span className="nd-font-hint">{settings.noteCustomFont || 'Installed font'}</span>
            </span>
          </button>
        </div>
        {settings.noteFont === 'custom' && (
          <div className="nd-custom">
            <label className="sr-only" htmlFor={`${ids}-custom`}>Installed font name</label>
            <input
              ref={customInput}
              id={`${ids}-custom`}
              className="text-input nd-custom-input"
              placeholder="Installed font, e.g. Georgia"
              value={customName}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => {
                setCustomName(e.target.value);
                updateSettings({ noteCustomFont: cleanFontName(e.target.value) });
              }}
            />
            <p className="nd-hint">Uses a font installed on this device. Falls back to Latin Modern if it is missing.</p>
          </div>
        )}
      </div>

      <div className="nd-row">
        <label className="nd-label" htmlFor={`${ids}-size`}>Size</label>
        <div className="nd-size">
          <button
            type="button"
            className="nd-step"
            aria-label="Smaller text"
            disabled={settings.noteFontSize <= NOTE_FONT_SIZE_MIN}
            onClick={() => updateSettings({ noteFontSize: settings.noteFontSize - 1 })}
          >
            <Icon name="minus" size={14} />
          </button>
          <input
            id={`${ids}-size`}
            className="nd-range"
            type="range"
            min={NOTE_FONT_SIZE_MIN}
            max={NOTE_FONT_SIZE_MAX}
            step={1}
            value={settings.noteFontSize}
            onChange={(e) => updateSettings({ noteFontSize: Number(e.target.value) })}
          />
          <button
            type="button"
            className="nd-step"
            aria-label="Larger text"
            disabled={settings.noteFontSize >= NOTE_FONT_SIZE_MAX}
            onClick={() => updateSettings({ noteFontSize: settings.noteFontSize + 1 })}
          >
            <Icon name="plus" size={14} />
          </button>
          <span className="tabular nd-val">{settings.noteFontSize} px</span>
        </div>
      </div>

      <div className="nd-row">
        <span className="nd-label" id={`${ids}-lh`}>Spacing</span>
        <div className="seg-group nd-seg" role="group" aria-labelledby={`${ids}-lh`}>
          {NOTE_LINE_HEIGHTS.map((h) => (
            <button
              key={h.value}
              type="button"
              className={`seg-btn ${settings.noteLineHeight === h.value ? 'active' : ''}`}
              aria-pressed={settings.noteLineHeight === h.value}
              onClick={() => updateSettings({ noteLineHeight: h.value })}
            >
              {h.label}
            </button>
          ))}
        </div>
      </div>

      <div className="nd-row">
        <span className="nd-label" id={`${ids}-align`}>Align</span>
        <div className="seg-group nd-seg" role="group" aria-labelledby={`${ids}-align`}>
          {(
            [
              ['left', 'Left'],
              ['justify', 'Justified'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`seg-btn ${settings.noteAlign === value ? 'active' : ''}`}
              aria-pressed={settings.noteAlign === value}
              onClick={() => updateSettings({ noteAlign: value })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="nd-row nd-row-stack">
        <div className="nd-label-line">
          <span className="nd-label" id={`${ids}-width`}>Page width</span>
          <span className="tabular nd-val">{widthReadout(settings)}</span>
        </div>
        <div className="seg-group nd-seg nd-seg-fill" role="group" aria-labelledby={`${ids}-width`}>
          {MARKDOWN_WIDTH_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`seg-btn ${settings.markdownWidth === p.id ? 'active' : ''}`}
              aria-pressed={settings.markdownWidth === p.id}
              onClick={() => updateSettings(p.px !== null ? { markdownWidth: p.id, markdownWidthPx: p.px } : { markdownWidth: 'full' })}
            >
              {p.label}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor={`${ids}-wpx`}>Custom page width in pixels</label>
        <input
          id={`${ids}-wpx`}
          className="nd-range nd-range-full"
          type="range"
          min={MARKDOWN_WIDTH_MIN}
          max={MARKDOWN_WIDTH_MAX}
          step={20}
          value={widthPx(settings)}
          onChange={(e) => updateSettings({ markdownWidth: 'custom', markdownWidthPx: Number(e.target.value) })}
        />
      </div>
    </div>
  );
}

/** "Tt" button that opens the note display popover. */
export function NoteDisplayControl({ variant = 'icon' }: { variant?: 'icon' | 'toolbar' }) {
  const settings = useSettings();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const byKeyboard = useRef(false);
  const focusChoice = () => root.current?.querySelector<HTMLElement>('.nd-popover [aria-checked="true"]')?.focus({ preventScroll: true });

  useKeyLayer(open, (e) => {
    if (e.key !== 'Escape') return;
    takeKey(e);
    setOpen(false);
    button.current?.focus();
  });

  useEffect(() => {
    if (!open) return;
    // Opened by keyboard: go into the popover. A mouse or finger leaves focus where it was.
    if (byKeyboard.current) focusChoice();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const customized = isCustomized(settings);

  return (
    <div
      className="nd-wrap"
      ref={root}
      // Tabbing out of the popover closes it.
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        ref={button}
        type="button"
        className={variant === 'icon' ? 'icon-btn' : `btn-small nd-btn ${open ? 'active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Text display: font, size and width"
        title="Text display: font, size and width"
        onClick={(e) => {
          byKeyboard.current = e.detail === 0;
          setOpen((v) => !v);
        }}
      >
        <Icon name="type" size={variant === 'icon' ? 17 : 14} />
        {variant === 'toolbar' && <span className="nd-btn-label">Display</span>}
      </button>
      {open && (
        <div className="nd-popover" role="dialog" aria-label="Text display">
          <div className="nd-head">
            <span>Text display</span>
            {customized && (
              <button
                type="button"
                className="link-btn nd-reset"
                onClick={(e) => {
                  resetNoteDisplay();
                  // This button goes away with the change it undoes.
                  if (e.detail === 0) requestAnimationFrame(focusChoice);
                }}
              >
                Reset
              </button>
            )}
          </div>
          <NoteDisplayFields compact />
        </div>
      )}
    </div>
  );
}
