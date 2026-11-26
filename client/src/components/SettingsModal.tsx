import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { setAppearance, useAppearance } from '../appearance';
import { resetCompletionUsage } from '../editor/usage';
import { useSession } from '../session';
import {
  ACCENT_PRESETS,
  MARKDOWN_WIDTH_MAX,
  MARKDOWN_WIDTH_MIN,
  MARKDOWN_WIDTH_PRESETS,
  SURFACE_TONES,
  resetSettings,
  updateSettings,
  useSettings,
} from '../settings';
import { USER_COLORS, setUserColor, setUserName, useUser } from '../user';
import { Modal } from './Dialog';
import { Icon } from './Icon';

type SettingsTab = 'profile' | 'appearance' | 'editor';

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const user = useUser();
  const appearance = useAppearance();
  const settings = useSettings();

  const [tab, setTab] = useState<SettingsTab>('profile');
  const [nameDraft, setNameDraft] = useState(() => user.name || session.name || '');
  const [savingName, setSavingName] = useState(false);
  const [nameStatus, setNameStatus] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [usageCleared, setUsageCleared] = useState(false);

  const savedName = user.name || session.name || '';
  const cleanDraft = nameDraft.trim().replace(/\s+/g, ' ').slice(0, 40);
  const nameDirty = cleanDraft.length > 0 && cleanDraft !== savedName;

  const saveDisplayName = async (e: FormEvent) => {
    e.preventDefault();
    if (!cleanDraft || savingName) return;
    setSavingName(true);
    setNameError(null);
    setNameStatus(null);
    try {
      const next = session.email ? (await api.updateProfile(cleanDraft)).name : cleanDraft;
      setUserName(next);
      setNameDraft(next);
      setNameStatus('Saved');
      window.setTimeout(() => setNameStatus(null), 1800);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingName(false);
    }
  };

  return (
    <Modal title="Settings" onClose={onClose} wide>
      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {(
          [
            ['profile', 'Profile'],
            ['appearance', 'Theme'],
            ['editor', 'Editor & Suggestions'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`settings-tab ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'profile' && (
        <div className="settings-panel" role="tabpanel">
          <form className="settings-block" onSubmit={(e) => void saveDisplayName(e)}>
            <label className="settings-label" htmlFor="settings-display-name">Display name</label>
            <p className="settings-desc">Shown on your dashboard, collaborators&rsquo; cursors, and activity.</p>
            <div className="share-row">
              <input
                id="settings-display-name"
                className="text-input"
                maxLength={40}
                placeholder="e.g. Clara"
                value={nameDraft}
                onChange={(e) => {
                  setNameDraft(e.target.value);
                  setNameStatus(null);
                  setNameError(null);
                }}
              />
              <button type="submit" className="btn btn-primary" disabled={savingName || !nameDirty}>
                {savingName ? 'Saving…' : nameStatus ?? 'Save'}
              </button>
            </div>
            {session.email && <p className="muted small">Signed in as {session.email}</p>}
            {nameError && <p className="error-text small">{nameError}</p>}
          </form>

          <div className="settings-block">
            <span className="settings-label">Collaborator cursor color</span>
            <p className="settings-desc">Highlights your caret and badge for teammates editing with you.</p>
            <div className="swatch-row" role="radiogroup" aria-label="Cursor color">
              {USER_COLORS.map((hex) => {
                const selected = user.color.toLowerCase() === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`Color ${hex}`}
                    className={`swatch ${selected ? 'selected' : ''}`}
                    style={{ background: hex }}
                    onClick={() => setUserColor(hex)}
                  >
                    {selected && <Icon name="check" size={13} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === 'appearance' && (
        <div className="settings-panel" role="tabpanel">
          <div className="settings-row">
            <div>
              <span className="settings-label">Mode</span>
              <p className="settings-desc">Switch between light proof paper and dark ink panes.</p>
            </div>
            <div className="seg-group" role="group" aria-label="Appearance mode">
              <button
                type="button"
                className={`seg-btn ${appearance === 'light' ? 'active' : ''}`}
                aria-pressed={appearance === 'light'}
                onClick={() => setAppearance('light')}
              >
                <Icon name="sun" size={14} />
                Light
              </button>
              <button
                type="button"
                className={`seg-btn ${appearance === 'dark' ? 'active' : ''}`}
                aria-pressed={appearance === 'dark'}
                onClick={() => setAppearance('dark')}
              >
                <Icon name="moon" size={14} />
                Dark
              </button>
            </div>
          </div>

          <div className="settings-block">
            <span className="settings-label">Accent color</span>
            <p className="settings-desc">Re-tints primary buttons, links, active tabs, and LaTeX command highlights.</p>
            <div className="swatch-row" role="radiogroup" aria-label="Accent color preset">
              {ACCENT_PRESETS.map((p) => {
                const selected = settings.accentPreset === p.id;
                const hex = appearance === 'dark' ? p.darkHex : p.lightHex;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={p.label}
                    aria-label={p.label}
                    className={`swatch ${selected ? 'selected' : ''}`}
                    style={{ background: hex }}
                    onClick={() => updateSettings({ accentPreset: p.id })}
                  >
                    {selected && <Icon name="check" size={13} />}
                  </button>
                );
              })}
              <label
                className={`swatch swatch-custom ${settings.accentPreset === 'custom' ? 'selected' : ''}`}
                style={{ background: settings.customAccent }}
                title="Pick custom accent color"
              >
                <input
                  type="color"
                  aria-label="Custom accent color"
                  value={settings.customAccent}
                  onChange={(e) => updateSettings({ accentPreset: 'custom', customAccent: e.target.value })}
                />
                <span className="swatch-plus" aria-hidden="true">+</span>
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div>
              <span className="settings-label">Paper tone</span>
              <p className="settings-desc">Background warmth across dashboard, sidebars, and editor.</p>
            </div>
            <div className="seg-group" role="group" aria-label="Paper tone">
              {SURFACE_TONES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`seg-btn ${settings.surface === t.id ? 'active' : ''}`}
                  aria-pressed={settings.surface === t.id}
                  onClick={() => updateSettings({ surface: t.id })}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-preview" aria-label="Theme preview">
            <code className="settings-preview-code">
              <span className="settings-preview-cmd">\section</span>
              <span>{'{'}</span>
              <span>Introduction</span>
              <span>{'}'}</span>
              {'  '}
              <span className="settings-preview-comment">% ready to compile</span>
            </code>
            <span className="settings-preview-pill">Compile</span>
          </div>
        </div>
      )}

      {tab === 'editor' && (
        <div className="settings-panel" role="tabpanel">
          <div className="settings-row">
            <div>
              <label className="settings-label" htmlFor="settings-font-size">Editor font size</label>
              <p className="settings-desc">Controls LaTeX source and proportionally scales Markdown notes.</p>
            </div>
            <div className="range-row">
              <input
                id="settings-font-size"
                type="range"
                min={12}
                max={20}
                step={1}
                value={settings.editorFontSize}
                onChange={(e) => updateSettings({ editorFontSize: Number(e.target.value) })}
              />
              <span className="tabular settings-val">{settings.editorFontSize} px</span>
            </div>
          </div>

          <div className="settings-row">
            <div>
              <span className="settings-label">Line spacing</span>
              <p className="settings-desc">Vertical breathing room inside the editor.</p>
            </div>
            <div className="seg-group" role="group" aria-label="Line spacing">
              {(
                [
                  [1.45, 'Compact'],
                  [1.65, 'Balanced'],
                  [1.85, 'Relaxed'],
                ] as const
              ).map(([lh, label]) => (
                <button
                  key={lh}
                  type="button"
                  className={`seg-btn ${Math.abs(settings.editorLineHeight - lh) < 0.01 ? 'active' : ''}`}
                  aria-pressed={Math.abs(settings.editorLineHeight - lh) < 0.01}
                  onClick={() => updateSettings({ editorLineHeight: lh })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <div>
              <span className="settings-label">Indent width</span>
              <p className="settings-desc">Spaces inserted by Tab inside LaTeX sources.</p>
            </div>
            <div className="seg-group" role="group" aria-label="Indent width">
              {([2, 4] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`seg-btn ${settings.editorTabSize === sz ? 'active' : ''}`}
                  aria-pressed={settings.editorTabSize === sz}
                  onClick={() => updateSettings({ editorTabSize: sz })}
                >
                  {sz} spaces
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <div>
              <span className="settings-label">Markdown page width</span>
              <p className="settings-desc">Column width for Markdown previews and Vault notes.</p>
            </div>
            <div className="seg-group" role="group" aria-label="Markdown page width preset">
              {MARKDOWN_WIDTH_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-btn ${settings.markdownWidth === p.id ? 'active' : ''}`}
                  aria-pressed={settings.markdownWidth === p.id}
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
              ))}
            </div>
          </div>

          <div className="settings-row">
            <div>
              <label className="settings-label" htmlFor="settings-md-width">Custom Markdown width</label>
              <p className="settings-desc">Fine-tune column width between {MARKDOWN_WIDTH_MIN} and {MARKDOWN_WIDTH_MAX} px.</p>
            </div>
            <div className="range-row">
              <input
                id="settings-md-width"
                type="range"
                min={MARKDOWN_WIDTH_MIN}
                max={MARKDOWN_WIDTH_MAX}
                step={20}
                value={
                  settings.markdownWidth === 'full'
                    ? MARKDOWN_WIDTH_MAX
                    : settings.markdownWidth === 'wide'
                      ? 1080
                      : settings.markdownWidth === 'standard'
                        ? 760
                        : settings.markdownWidthPx
                }
                onChange={(e) =>
                  updateSettings({
                    markdownWidth: 'custom',
                    markdownWidthPx: Number(e.target.value),
                  })
                }
              />
              <span className="tabular settings-val">
                {settings.markdownWidth === 'full'
                  ? '100%'
                  : `${settings.markdownWidth === 'wide' ? 1080 : settings.markdownWidth === 'standard' ? 760 : settings.markdownWidthPx} px`}
              </span>
            </div>
          </div>

          <div className="settings-toggles">
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.editorWordWrap}
                onChange={(e) => updateSettings({ editorWordWrap: e.target.checked })}
              />
              <span>Wrap long lines inside the editor</span>
            </label>
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.liveLint}
                onChange={(e) => updateSettings({ liveLint: e.target.checked })}
              />
              <span>Live syntax, math &amp; bibliography checker while typing</span>
            </label>
            <div className="settings-usage-row">
              <label className="checkbox settings-check">
                <input
                  type="checkbox"
                  checked={settings.rankSuggestionsByUsage}
                  onChange={(e) => updateSettings({ rankSuggestionsByUsage: e.target.checked })}
                />
                <span>Prioritize frequently used suggestions first</span>
              </label>
              <button
                type="button"
                className="btn-small"
                onClick={() => {
                  resetCompletionUsage();
                  setUsageCleared(true);
                  window.setTimeout(() => setUsageCleared(false), 1800);
                }}
              >
                {usageCleared ? 'Cleared' : 'Reset history'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          onClick={() => resetSettings()}
          title="Restore default theme and editor preferences"
        >
          Reset defaults
        </button>
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
