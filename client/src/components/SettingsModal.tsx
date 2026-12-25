import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { setAppearance, useAppearance } from '../appearance';
import { isTouchDevice, setLayoutMode, useLayoutMode } from '../layoutMode';
import {
  SYNTAX_COLOR_FIELDS,
  SYNTAX_PRESETS,
  resolveSyntaxColors,
  type SyntaxColorKey,
} from '../editor/syntaxThemes';
import { resetCompletionUsage } from '../editor/usage';
import { useSession } from '../session';
import {
  ACCENT_PRESETS,
  SURFACE_TONES,
  resetSettings,
  resetSyntaxSettings,
  updateSettings,
  useSettings,
} from '../settings';
import { USER_COLORS, personColor, setUserColor, setUserName, useUser } from '../user';
import { Modal } from './Dialog';
import { Icon } from './Icon';
import { NoteDisplayFields } from './NoteDisplay';
import { radioKeys, useTabs } from './tabKeys';

const TABS = [
  ['profile', 'Profile'],
  ['appearance', 'Theme'],
  ['syntax', 'Syntax'],
  ['editor', 'Editor & Suggestions'],
  ['notes', 'Notes'],
] as const;

type SettingsTab = (typeof TABS)[number][0];

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const user = useUser();
  const appearance = useAppearance();
  const layout = useLayoutMode();
  const settings = useSettings();

  const [tab, setTab] = useState<SettingsTab>('profile');
  const tabs = useTabs(TABS.map(([id]) => id), tab, setTab);
  const shownColor = personColor(user.color);
  const [nameDraft, setNameDraft] = useState(() => user.name || session.name || '');
  const [savingName, setSavingName] = useState(false);
  const [nameStatus, setNameStatus] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [usageCleared, setUsageCleared] = useState(false);

  const savedName = user.name || session.name || '';
  const cleanDraft = nameDraft.trim().replace(/\s+/g, ' ').slice(0, 40);
  const nameDirty = cleanDraft.length > 0 && cleanDraft !== savedName;

  const isDark = appearance === 'dark';
  const activeOverrides = isDark ? settings.syntaxColorsDark : settings.syntaxColorsLight;
  const overrideCount = Object.keys(activeOverrides).length;
  const resolvedColors = resolveSyntaxColors(settings, appearance);

  const setSyntaxColor = (key: SyntaxColorKey, hex: string) => {
    if (isDark) {
      updateSettings({ syntaxColorsDark: { ...settings.syntaxColorsDark, [key]: hex } });
    } else {
      updateSettings({ syntaxColorsLight: { ...settings.syntaxColorsLight, [key]: hex } });
    }
  };

  const clearSyntaxColor = (key: SyntaxColorKey) => {
    if (isDark) {
      const next = { ...settings.syntaxColorsDark };
      delete next[key];
      updateSettings({ syntaxColorsDark: next });
    } else {
      const next = { ...settings.syntaxColorsLight };
      delete next[key];
      updateSettings({ syntaxColorsLight: next });
    }
  };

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
        {TABS.map(([id, label]) => (
          <button key={id} {...tabs.tab(id)} className={`settings-tab ${tab === id ? 'active' : ''}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'profile' && (
        <div className="settings-panel" {...tabs.panel}>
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
            <div className="swatch-row" role="radiogroup" aria-label="Cursor color" onKeyDown={radioKeys}>
              {USER_COLORS.map((hex, i) => {
                const selected = shownColor === hex;
                return (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected || (i === 0 && !USER_COLORS.some((c) => c === shownColor)) ? 0 : -1}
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
        <div className="settings-panel" {...tabs.panel}>
          {isTouchDevice() && (
            <div className="settings-row">
              <div>
                <span className="settings-label">Layout on this device</span>
                <p className="settings-desc">Desktop shows the full computer layout, zoomed out; pinch to zoom in.</p>
              </div>
              <div className="seg-group" role="group" aria-label="Layout on this device">
                <button
                  type="button"
                  className={`seg-btn ${layout === 'mobile' ? 'active' : ''}`}
                  aria-pressed={layout === 'mobile'}
                  onClick={() => setLayoutMode('mobile')}
                >
                  Mobile
                </button>
                <button
                  type="button"
                  className={`seg-btn ${layout === 'desktop' ? 'active' : ''}`}
                  aria-pressed={layout === 'desktop'}
                  onClick={() => setLayoutMode('desktop')}
                >
                  Desktop
                </button>
              </div>
            </div>
          )}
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
            <p className="settings-desc">Re-tints primary buttons, links, and active tabs.</p>
            <div className="swatch-row" role="radiogroup" aria-label="Accent color preset" onKeyDown={radioKeys}>
              {ACCENT_PRESETS.map((p, i) => {
                const selected = settings.accentPreset === p.id;
                const hex = appearance === 'dark' ? p.darkHex : p.lightHex;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected || (i === 0 && settings.accentPreset === 'custom') ? 0 : -1}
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
              <span className="settings-preview-kw">\section</span>
              <span className="settings-preview-bracket">{'{'}</span>
              <span className="settings-preview-heading">Introduction</span>
              <span className="settings-preview-bracket">{'}'}</span>
              {'  '}
              <span className="settings-preview-math-wrap">
                <span className="settings-preview-delim">$</span>
                <span className="settings-preview-cmd">\text</span>
                <span className="settings-preview-bracket">{'{'}</span>
                <span className="settings-preview-str">let </span>
                <span className="settings-preview-bracket">{'}'}</span>
                <span className="settings-preview-math">x</span>
                {' '}
                <span className="settings-preview-op">=</span>
                {' '}
                <span className="settings-preview-num">2</span>
                <span className="settings-preview-delim">$</span>
              </span>
              {'  '}
              <span className="settings-preview-comment">% ready</span>
            </code>
            <span className="settings-preview-pill">Compile</span>
          </div>
        </div>
      )}

      {tab === 'syntax' && (
        <div className="settings-panel" {...tabs.panel}>
          <div className="syn-preview-card syn-preview" aria-label="Syntax preview">
            <div className="syn-preview-head">
              <span>Live preview ({isDark ? 'Dark' : 'Light'})</span>
              <div className="seg-group" role="group" aria-label="Preview theme mode">
                <button
                  type="button"
                  className={`seg-btn ${!isDark ? 'active' : ''}`}
                  aria-pressed={!isDark}
                  onClick={() => setAppearance('light')}
                >
                  <Icon name="sun" size={12} />
                  Light
                </button>
                <button
                  type="button"
                  className={`seg-btn ${isDark ? 'active' : ''}`}
                  aria-pressed={isDark}
                  onClick={() => setAppearance('dark')}
                >
                  <Icon name="moon" size={12} />
                  Dark
                </button>
              </div>
            </div>
            <div className="syn-preview-lines">
              <div className="syn-preview-line">
                <span className="cm-syn-keyword">\section</span>
                <span className="cm-syn-curly">{'{'}</span>
                <span className="cm-syn-heading">Introduction</span>
                <span className="cm-syn-curly">{'}'}</span>
                {'  '}
                <span className="cm-syn-cmd">\textbf</span>
                <span className="cm-syn-curly">{'{'}</span>
                <span className="cm-syn-bold">bold</span>
                <span className="cm-syn-curly">{'}'}</span>
                {'  '}
                <span className="cm-syn-cmd">\ref</span>
                <span className="cm-syn-curly">{'{'}</span>
                <span className="cm-syn-ref">eq:1</span>
                <span className="cm-syn-curly">{'}'}</span>
                {'  '}
                <span className="cm-syn-comment">% note</span>
              </div>
              <div className="syn-preview-line">
                <span className="cm-tex-math-region">
                  <span className="cm-syn-math-delim">$$</span>
                  <span className="cm-syn-cmd">\text</span>
                  <span className="cm-syn-curly">{'{'}</span>
                  <span className="cm-syn-string">abc</span>
                  <span className="cm-syn-curly">{'}'}</span>
                  {' '}
                  <span className="cm-syn-paren">(</span>
                  <span className="cm-syn-math">x</span>
                  <span className="cm-syn-operator"> + </span>
                  <span className="cm-syn-number">1</span>
                  <span className="cm-syn-paren">)</span>
                  {' '}
                  <span className="cm-syn-square">[</span>
                  <span className="cm-syn-math">y</span>
                  <span className="cm-syn-operator"> - </span>
                  <span className="cm-syn-number">2</span>
                  <span className="cm-syn-square">]</span>
                  {' '}
                  <span className="cm-syn-curly">{'\\{'}</span>
                  <span className="cm-syn-math-cmd">\frac</span>
                  <span className="cm-syn-curly-2">{'{'}</span>
                  <span className="cm-syn-math">a</span>
                  <span className="cm-syn-curly-2">{'}{'}</span>
                  <span className="cm-syn-math">b</span>
                  <span className="cm-syn-curly-2">{'}'}</span>
                  <span className="cm-syn-curly">{'\\}'}</span>
                  {' '}
                  <span className="cm-syn-math-delim">$$</span>
                </span>
              </div>
              <div className="syn-preview-line">
                <span className="cm-md-mark">#</span>
                {' '}
                <span className="cm-syn-heading">Heading</span>
                {'  '}
                <span className="cm-md-mark">**</span>
                <span className="cm-syn-bold">bold</span>
                <span className="cm-md-mark">**</span>
                {'  '}
                <span className="cm-md-mark">*</span>
                <span className="cm-syn-italic">italic</span>
                <span className="cm-md-mark">*</span>
                {'  '}
                <span className="cm-md-mark">`</span>
                <span className="cm-syn-verbatim">code</span>
                <span className="cm-md-mark">`</span>
                {'  '}
                <span className="cm-md-bracket">[[</span>
                <span className="cm-wikilink-target">Note</span>
                <span className="cm-wikilink-heading">#Sec</span>
                <span className="cm-md-op">|</span>
                <span className="cm-wikilink-alias">Alias</span>
                <span className="cm-md-bracket">]]</span>
              </div>
            </div>
          </div>

          <div className="settings-block">
            <span className="settings-label">Palette preset</span>
            <p className="settings-desc">Applies curated colors for both LaTeX and Vault Markdown.</p>
            <div className="syn-presets" role="radiogroup" aria-label="Syntax palette preset" onKeyDown={radioKeys}>
              {SYNTAX_PRESETS.map((p) => {
                const pal = p[appearance];
                const selected = settings.syntaxPreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    className={`syn-preset ${selected ? 'active' : ''}`}
                    onClick={() => updateSettings({ syntaxPreset: p.id })}
                  >
                    <span className="syn-preset-dots" aria-hidden="true">
                      <span className="syn-preset-dot" style={{ background: pal.command }} />
                      <span className="syn-preset-dot" style={{ background: pal.string }} />
                      <span className="syn-preset-dot" style={{ background: pal.mathCmd }} />
                      <span className="syn-preset-dot" style={{ background: pal.curly }} />
                    </span>
                    <span className="syn-preset-label">{p.label}</span>
                    <span className="syn-preset-hint">{p.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="syn-toggles">
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.syntaxDistinctBrackets}
                onChange={(e) => updateSettings({ syntaxDistinctBrackets: e.target.checked })}
              />
              <span>Distinct bracket colors ( ), [ ], {'{ }'}</span>
            </label>
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.syntaxMathTint}
                onChange={(e) => updateSettings({ syntaxMathTint: e.target.checked })}
              />
              <span>Subtle math background</span>
            </label>
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.syntaxTextArgTint}
                onChange={(e) => updateSettings({ syntaxTextArgTint: e.target.checked })}
              />
              <span>Highlight \text{'{...}'} background</span>
            </label>
            <label className="checkbox settings-check">
              <input
                type="checkbox"
                checked={settings.syntaxBoldTokens}
                onChange={(e) => updateSettings({ syntaxBoldTokens: e.target.checked })}
              />
              <span>Bold commands &amp; brackets</span>
            </label>
          </div>

          <div className="settings-block">
            <div className="syn-colors-head">
              <div>
                <span className="settings-label">Custom colors ({isDark ? 'Dark' : 'Light'})</span>
                <p className="settings-desc">Click any swatch to override its token color for {isDark ? 'Dark' : 'Light'} mode.</p>
              </div>
              <button
                type="button"
                className="btn-small"
                disabled={overrideCount === 0}
                onClick={() => resetSyntaxSettings(appearance)}
              >
                Reset colors
              </button>
            </div>
            <div className="syn-color-grid">
              {SYNTAX_COLOR_FIELDS.map((field) => {
                const hex = resolvedColors[field.key];
                const isOverridden = activeOverrides[field.key] !== undefined;
                return (
                  <div key={field.key} className={`syn-color-item ${isOverridden ? 'custom' : ''}`}>
                    <label
                      className="syn-color-swatch"
                      style={{ background: hex }}
                      title={`Pick color for ${field.label}`}
                    >
                      <input
                        type="color"
                        aria-label={`${field.label} (${field.sample}) color`}
                        value={hex}
                        onChange={(e) => setSyntaxColor(field.key, e.target.value)}
                      />
                    </label>
                    <div className="syn-color-meta">
                      <span className="syn-color-label">{field.label}</span>
                      <code className="syn-color-sample" style={{ color: hex }}>{field.sample}</code>
                    </div>
                    {isOverridden && (
                      <button
                        type="button"
                        className="syn-color-reset"
                        aria-label={`Reset ${field.label} color`}
                        title="Reset to preset color"
                        onClick={() => clearSyntaxColor(field.key)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === 'editor' && (
        <div className="settings-panel" {...tabs.panel}>
          <div className="settings-row">
            <div>
              <label className="settings-label" htmlFor="settings-font-size">Editor font size</label>
              <p className="settings-desc">Controls LaTeX source. Markdown notes have their own size under Notes.</p>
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

      {tab === 'notes' && (
        <div className="settings-panel" {...tabs.panel}>
          <p className="settings-desc settings-notes-intro">
            How Markdown notes look in vaults and in the Markdown view of LaTeX projects. Only on this device.
          </p>
          <NoteDisplayFields />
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
