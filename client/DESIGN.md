---
name: Latism
description: A self-hosted collaborative LaTeX editor that looks like the page TeX sets.
colors:
  paper: "#f7f7f4"
  surface: "#ffffff"
  surface-2: "#f0f0ec"
  hover: "#f2f2ee"
  selected: "#ebecf3"
  hairline: "#dcddd8"
  hairline-strong: "#c4c6c0"
  ink: "#16181d"
  ink-2: "#565a62"
  ink-3: "#686c74"
  proof-blue: "#2f4fb3"
  proof-blue-hover: "#26419a"
  proof-blue-soft: "#e8ebf6"
  proof-blue-text: "#233f97"
  on-accent: "#ffffff"
  danger: "#b42318"
  danger-soft: "#fbeceb"
  warning-text: "#7d5300"
  warning-soft: "#fbf3e2"
  shell: "#121418"
  shell-raised: "#1c1f25"
  shell-hover: "#23262d"
  shell-line: "#2e323a"
  shell-text: "#eceef1"
  shell-text-2: "#a8adb6"
  shell-accent: "#3a5bd0"
  shell-accent-hover: "#4a6ae0"
  shell-focus: "#9db0ff"
  pdf-ground: "#e6e7e2"
  page-edge: "#d2d3ce"
  pdf-page: "#ffffff"
  syn-math: "#0f6b62"
  syn-comment: "#757980"
  dark-paper: "#0f1115"
  dark-surface: "#15181d"
  dark-hairline: "#272b33"
  dark-ink: "#e4e6ea"
  dark-proof-blue: "#93a8ff"
  dark-shell: "#0b0d10"
  dark-pdf-ground: "#22262e"
typography:
  display:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "36px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.005em"
  headline:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "22px"
    fontWeight: 400
    lineHeight: 1.2
  title:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "'Latin Modern Roman Caps', 'Latin Modern Roman', serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "0.04em"
  body:
    fontFamily: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  body-strong:
    fontFamily: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.45
  small:
    fontFamily: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
  code:
    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.65
rounded:
  hair: "2px"
  sm: "3px"
  lg: "5px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  page: "48px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.hover}"
  button-primary:
    backgroundColor: "{colors.proof-blue}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.proof-blue-hover}"
  button-shell-primary:
    backgroundColor: "{colors.shell-accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    height: "32px"
    width: "120px"
  button-shell-primary-hover:
    backgroundColor: "{colors.shell-accent-hover}"
  button-small:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "26px"
  button-small-active:
    backgroundColor: "{colors.proof-blue-soft}"
    textColor: "{colors.proof-blue-text}"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.sm}"
    size: "28px"
  text-input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "36px"
  tree-row-active:
    backgroundColor: "{colors.proof-blue-soft}"
    textColor: "{colors.proof-blue-text}"
    height: "28px"
  menu:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "4px"
    width: "220px"
  modal:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    width: "460px"
  shell-bar:
    backgroundColor: "{colors.shell}"
    textColor: "{colors.shell-text}"
    height: "52px"
    padding: "0 12px 0 16px"
---

# Design System: Latism

## Overview

**Creative North Star: "The TeX Page"**

Latism looks like what it produces: a page set by TeX. Paper and ink, one-pixel hairlines, one proof-blue accent, and TeX's own draft-mode proof mark, the overfull rule, as the entire state language. The chrome is a single ink-black bar across the top; everything below it is ruled panes on paper, so the source and the PDF stay the brightest, most legible things on screen for sessions that run for hours and into the night.

Density is that of a working tool, not a marketing page: 12/14/16/22 type, 26 to 36px controls, ruled lists instead of boxed tables or cards. Latin Modern, the face TeX itself sets, appears only where the product speaks as a document (the wordmark, page and dialog headings, project titles, small-caps panel labels); Source Sans 3 sets every control and JetBrains Mono sets source. The system rejects the category default of grey chrome with a green button and the dark neon IDE.

Both appearances ship. The system setting chooses by default; a manual switch cycles System, Light, Dark, is stored in localStorage and is applied before first paint by an inline script in `index.html`, so neither appearance flashes the other. In dark, the panes turn to ink and the accent lightens, but PDF pages stay white because they are the real output.

**Key Characteristics:**
- Ink shell bar over paper panes, split by one-pixel hairlines.
- One accent, proof blue, for the primary action, the caret, the current item and links.
- State is drawn as solid ink "slugs" whose width carries severity; never red, never coloured.
- Latin Modern for document voice, Source Sans 3 for controls, JetBrains Mono for source.
- Flat: no structural shadows; only popovers (menus, modals, tooltips, toasts) lift.
- System-following light and dark, with PDF pages white in both.

## Colors

A near-monochrome paper-and-ink palette with a single proof-blue accent; colour beyond that is reserved for identity (file types, collaborators), never for state.

### Primary
- **Proof Blue** (`proof-blue`): the one accent. The Compile button on light surfaces, primary dialog buttons, the text caret, the cursor, active toggles, the matched bracket, the progress bar, drag-hover on pane dividers and focus rings. Hover deepens to `proof-blue-hover`; tints use `proof-blue-soft`; accent-coloured text (links, active tree row, outline item) uses `proof-blue-text` for AA contrast. In dark it becomes `dark-proof-blue` with `dark-paper` text on it.
- **Shell Proof Blue** (`shell-accent`): the Compile button on the ink bar only. The page accent is 2.5:1 against the bar, short of the 3:1 WCAG 1.4.11 needs for a control boundary; the shell accent reaches 3.15:1 against the bar while keeping white label text at 5.9:1. Hover lightens to `shell-accent-hover`; focus rings on the bar use `shell-focus`.

### Neutral
- **Paper** (`paper`): the app ground, sidebars, pane toolbars, panel headers.
- **Sheet White** (`surface`): editor pane, inputs, buttons, menus, modals.
- **Tinted Paper** (`surface-2`, `hover`, `selected`): inline code, row hover, selected tree row.
- **Hairline** (`hairline`) and **Strong Hairline** (`hairline-strong`): every divider and pane split; control borders use the strong rule.
- **Ink** (`ink`): body text, and the colour of every slug and failure mark. Secondary text is `ink-2`; placeholders, carets and tertiary hints are `ink-3`.
- **Ink Bar** (`shell`, `shell-raised`, `shell-hover`, `shell-line`, `shell-text`, `shell-text-2`): the top bar and toasts.
- **Proof Ground** (`pdf-ground`, `page-edge`, `pdf-page`): the grey desk the PDF sits on, a one-pixel page edge, and the always-white page. Dark ground is `dark-pdf-ground`.
- **Dark Ink** (`dark-paper`, `dark-surface`, `dark-hairline`, `dark-ink`, `dark-shell`): the dark appearance's counterparts; the full dark set lives in `styles.css` under `:root[data-theme='dark']` and the `prefers-color-scheme` block, which must stay identical.

### Functional (not state)
- **Danger** (`danger`, `danger-soft`): destructive actions only (Delete buttons, danger row actions, the error banner, a lost-sync note). It never marks a compile problem.
- **Warning** (`warning-text`, `warning-soft`): the sync-status note and search matches.
- **Syntax** (`syn-math` for math and numbers, `syn-comment` italic for comments; commands take proof blue, environments and arguments stay ink). Driven by `--syn-*` variables so both appearances re-tint without touching the highlighter.
- **File-type chips** (`--file-tex`, `--file-bib`, `--file-img`, `--file-pdf`, `--file-sty`, `--file-other` in `styles.css`): small solid tags in the tree. Collaborator colours come from user data. These are identity colours.

### Named Rules
**The One Accent Rule.** Proof blue is the only chromatic accent in the chrome. If a second hue appears on a control, it is either a file-type chip, a collaborator mark, or a destructive action.

**The Ink State Rule.** Success, warnings, errors and typesetting notes are all drawn in ink. A green "compiled" badge or a red error dot breaks the world.

**The White Proof Rule.** PDF pages are pure white in both appearances; only the ground around them darkens.

## Typography

**Display Font:** Latin Modern Roman (with Times New Roman, serif)
**Small-caps Label Font:** Latin Modern Roman Caps (with Latin Modern Roman)
**Body Font:** Source Sans 3 (with system-ui, Segoe UI, sans-serif)
**Mono Font:** JetBrains Mono (with Cascadia Code, Consolas)

**Character:** Latin Modern is the document speaking, set at regular weight like a TeX title; Source Sans 3 is the tool, plain and readable at small sizes; JetBrains Mono carries the source. All four faces are self-hosted (`public/fonts/`, Latin Modern under the GUST Font License) so the app works offline.

### Hierarchy
- **Display** (400, 36px desktop / 32px under 640px, line-height 1): the Latism wordmark on the project list only.
- **Headline** (400, 22px, 1.2): the wordmark in the ink bar, dialog titles, empty-state and centre-page headings, the PDF empty-state line. Serif.
- **Title** (400, 16px): project titles in the list, template names. Serif.
- **Label** (400, 16px, letter-spacing 0.04em, lowercased into Latin Modern small caps): panel headers ("files", "file outline"), list column heads, field labels, log levels.
- **Body Strong** (600, 16px): the project name in the ink bar.
- **Body** (400 and 600, 14px, 1.45): every control, menu item, log message, toast. Buttons and tabs use 600.
- **Small** (400 and 600, 12px): toolbar text, file paths, hints, counts, kbd.
- **Code** (400, 14px, 1.65): the source editor; 12px for paths, log context and raw log.

### Named Rules
**The Four Sizes Rule.** UI type uses 12, 14, 16 and 22px only, plus the list-page wordmark. The scale is one step above the contract's 11/13/15/20 because Source Sans 3 at 13px read too small for hours-long sessions; do not drop back.

**The Document Voice Rule.** Latin Modern appears where the product names a document or a section of the workspace; it never sets a button, input or menu item.

## Layout

The editor is a fixed three-column workspace under a 52px ink bar: Files (default 250px, with the outline below it at 38% height when open) | Source | PDF, each split by a one-pixel hairline divider with an invisible 11px grab area that turns proof blue on hover or focus. The compile log docks under the PDF at 45% height (minimum 160px). Pane toolbars and panel headers are 38px, sit on paper and end in a hairline.

The project list is a single centred column (max 1080px) headed by one row: the wordmark, Connect AI, New, and the account menu, over an ink rule. The two sections, LaTeX and Vaults, hang from that rule. Then a ruled list: 52px rows of name, compiler, last change and one ⋯ menu, hairlines between rows, no boxes. The Name and Changed column labels sort the list. A search field appears from seven projects on.

Spacing runs on a 4px base (4, 8, 12, 16, 24, with 48 for page tops); control heights are 26 (small), 28 (icon), 32 (default) and 36 (fields). Under a finger (`pointer: coarse`) every control is at least 40px, whatever the width of the screen.

Responsive: under 760px, top-bar button labels collapse to icons. When the workspace is narrow it shows one pane at a time behind a Files / Source / PDF switch, with Compile in the same row. Under 640px the bar's rarer actions move into its ⋯ menu, the project list drops the compiler column, and the vault's ribbon becomes a bottom bar.

## Elevation & Depth

Flat. Structure is drawn with one-pixel hairlines and tonal shifts between paper, sheet white and the ink bar; nothing that sits in the layout casts a shadow. PDF pages are separated from their ground by a one-pixel page-edge ring, not a drop shadow. Only things that float above the layout lift.

### Shadow Vocabulary
- **Popover** (`--shadow-pop`: `0 10px 30px rgba(10,12,16,0.18), 0 0 0 1px rgba(10,12,16,0.06)`; dark `0 12px 36px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.06)`): menus, modals, editor tooltips, toasts.

### Named Rules
**The Hairline Rule.** If two regions need separating, use a one-pixel rule. If something needs lifting, it must be floating above the layout.

## Shapes

Nearly square. Controls, rows, inputs and tooltips use a 3px radius; menus and modals 5px; inline code, kbd and file chips 2px. Slugs are hard rectangles with no radius. Circles are kept for people: avatars and presence dots. Icons are one stroke set on a 24px grid at 1.75 stroke (`src/components/Icon.tsx`), filled only for the Compile play triangle.

## Components

### Buttons
Quiet, ruled, and decisive only once.
- **Shape:** gently squared (3px), 32px tall, 12px side padding, 6px icon gap.
- **Default:** sheet white with a strong hairline; hover moves to the hover tint with an `ink-3` border. Transitions 0.12s on background, border and colour.
- **Primary:** proof blue, white 600 label; hover deepens. One per surface.
- **Compile:** a split button, Compile and a ▾ with the compiler, compiling while typing, and clearing the cache. There is one on screen at a time: in the PDF toolbar, or beside the pane switch when narrow.
- **Small:** 26px, 12px text, hairline border; active state is the accent tint with accent border and accent text. Danger variant colours only the text, with a danger-soft hover.
- **Icon / row actions:** borderless 28px (32px in list rows), `ink-2` glyph that darkens on hover.
- **Focus:** a 2px proof-blue outline with 1px offset everywhere (`shell-focus` on the bar).

### Inputs / Fields
- **Style:** 36px, sheet white, strong hairline, 3px radius, proof-blue caret.
- **Focus:** border and a 1px ring both turn proof blue; no glow.
- **Labels:** small-caps Latin Modern, lowercased, `ink-2`.

### Navigation
- **Top bar:** 52px, `shell` ground, `shell-line` bottom rule. Left to right: wordmark, the Files, PDF and search buttons, the project name (16px 600, outlined on hover when renamable); then the others' avatars, History, Connect AI, Share, and a ⋯ menu with everything used less often. A lost connection is said in words ("Reconnecting…"); a working one is not mentioned.
- **Tabs (log panel):** 600 text with a 2px ink underline when active; no fill.
- **Tree and outline:** 28px rows; hover tint, selected `selected`, the open file in accent tint with accent text at 600. File types are 30px solid chips with paper-coloured abbreviations.

### Menus and Modals
- **On touch:** Safari on iPhone and iPad has no long-press context menu, so whatever a context menu offers also has a ⋯ button there (file tree rows).
- **Menu:** sheet white, hairline, 5px, popover shadow, 4px inset, 220px minimum; 600 items with a 12px hint on the right; enters with a 6px rise over 0.16s on `cubic-bezier(0.16, 1, 0.3, 1)`.
- **Modal:** 460px (720px wide variant), serif 22px heading over a hairline, right-aligned actions, 50% ink scrim. Reduced motion swaps the rise for a fade.

### Overfull Slug (signature)
TeX's draft-mode overfull rule: a solid bar, 12px tall, in `--slug` (ink in light, light ink in dark). Width carries severity: **error 9px, warning 4px, typesetting 1px**. It appears in the editor lint gutter beside the offending line (with a 1px ink underline under the range, 2px for errors), in the file tree beside a file with problems, at the head of each log entry and diagnostic tooltip, and in the Log tab counts. Colour never changes with severity.

### PDF Viewer
One toolbar row: Compile, Log with its slugs and counts, then the page field, zoom, find and present. A build shows as the progress line under the toolbar; the PDF is never dimmed or taken away. If the source does not compile, the last good PDF stays and one line above it says so.

Pages are drawn at the pixels of the screen, their edges on whole pixels, so text is as sharp as the PDF allows; a zoomed-in page draws only the part on screen at full sharpness and stays under 8 megapixels, the memory a phone allows. Zooming keeps the point under the pointer or the fingers. A resize, a recompile or a zoom never moves the reader's place.

### Log Entries
Ruled lines, as in a log file: 10px vertical padding, a hairline below, slug and small-caps level in the head, mono location, a proof-blue "jump" link that fades in on hover, 14px message, optional hint with a proof-blue icon, and mono context on paper.

## Do's and Don'ts

### Do:
- **Do** mark every compile state with the ink slug at 9 / 4 / 1px for error / warning / typesetting, in gutter, tree, log and counts alike.
- **Do** use `shell-accent` for the primary action on the ink bar and `proof-blue` for primary actions on paper; the bar needs the lighter blue for its 3:1 control boundary.
- **Do** separate regions with one-pixel hairlines and keep radius at 3px (5px for menus and modals).
- **Do** keep PDF pages white in both appearances, on `pdf-ground` (light) or `dark-pdf-ground` (dark).
- **Do** keep the light and dark token blocks complete and identical between `:root[data-theme='dark']` and the `prefers-color-scheme` block.
- **Do** set panel and column labels in lowercased Latin Modern Caps at 16px with 0.04em tracking.

### Don't:
- **Don't** colour compile state: no red errors, amber warnings or green success. Success is ink.
- **Don't** introduce a second accent hue in the chrome.
- **Don't** add shadows to panes, cards, rows or buttons; only popovers lift.
- **Don't** add type sizes outside 12 / 14 / 16 / 22 (and the 36/32px list wordmark).
- **Don't** set controls in Latin Modern, or source in anything but JetBrains Mono.
- **Don't** darken or invert the rendered PDF in dark mode.
