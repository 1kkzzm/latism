import { useEffect, useId, useRef, useState } from 'react';
import {
  MARKDOWN_WIDTH_MAX,
  MARKDOWN_WIDTH_MIN,
  MARKDOWN_WIDTH_PRESETS,
  markdownWidthLabel,
  updateSettings,
  useSettings,
} from '../settings';
import { Icon } from './Icon';

interface Props {
  variant?: 'toolbar' | 'icon';
}

export function MarkdownWidthControl({ variant = 'toolbar' }: Props) {
  const settings = useSettings();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const sliderId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = markdownWidthLabel(settings);
  const isModified = settings.markdownWidth !== 'standard';
  const readout = settings.markdownWidth === 'full' ? '100%' : `${settings.markdownWidth === 'wide' ? 1080 : settings.markdownWidth === 'standard' ? 760 : settings.markdownWidthPx} px`;
  const sliderVal =
    settings.markdownWidth === 'full'
      ? MARKDOWN_WIDTH_MAX
      : settings.markdownWidth === 'wide'
        ? 1080
        : settings.markdownWidth === 'standard'
          ? 760
          : settings.markdownWidthPx;

  return (
    <div className="md-width-wrap" ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className={
          variant === 'icon'
            ? 'icon-btn'
            : `btn-small md-width-btn ${open || isModified ? 'active' : ''}`
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={variant === 'icon' ? open || isModified : undefined}
        aria-label={`Markdown page width: ${readout}`}
        title={`Page width: ${label} (${readout})`}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="fitWidth" size={variant === 'icon' ? 16 : 14} />
        {variant === 'toolbar' && <span className="md-width-label">{label}</span>}
      </button>

      {open && (
        <div className="md-width-popover" role="dialog" aria-label="Markdown page width">
          <div className="md-width-head">
            <span>Page width</span>
            <span className="tabular md-width-val">{readout}</span>
          </div>

          <div className="seg-group md-width-presets" role="group" aria-label="Width presets">
            {MARKDOWN_WIDTH_PRESETS.map((p) => {
              const active = settings.markdownWidth === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-btn ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() =>
                    updateSettings(
                      p.px !== null
                        ? { markdownWidth: p.id, markdownWidthPx: p.px }
                        : { markdownWidth: 'full' },
                    )
                  }
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="md-width-slider-block">
            <label className="sr-only" htmlFor={sliderId}>
              Custom page width in pixels
            </label>
            <input
              id={sliderId}
              className="md-width-slider"
              type="range"
              min={MARKDOWN_WIDTH_MIN}
              max={MARKDOWN_WIDTH_MAX}
              step={20}
              value={sliderVal}
              onChange={(e) =>
                updateSettings({
                  markdownWidth: 'custom',
                  markdownWidthPx: Number(e.target.value),
                })
              }
            />
            <div className="md-width-ticks">
              <span>{MARKDOWN_WIDTH_MIN} px</span>
              <span>{MARKDOWN_WIDTH_MAX} px</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
