---
name: Latism
description: A self-hosted collaborative LaTeX editor that looks like the page TeX sets.
colors:
  paper: "#f7f7f4"
  surface: "#ffffff"
  surface-2: "#f0f0ec"
  hover: "#f2f2ee"
  selected: "#ebecf3"
  hairline: "#e3e4df"
  hairline-strong: "#cbcdc7"
  field-line: "#8b8c8e"
  ink: "#16181d"
  ink-2: "#565a62"
  ink-3: "#686c74"
  proof-blue: "#2b479f"
  proof-blue-hover: "#213882"
  proof-blue-soft: "#eaedf6"
  proof-blue-text: "#263f8f"
  on-accent: "#ffffff"
  danger: "#b42318"
  danger-soft: "#fbeceb"
  warning-text: "#7d5300"
  warning-soft: "#fbf3e2"
  pdf-ground: "#ebebe7"
  page-edge: "#d8d9d4"
  pdf-page: "#ffffff"
  syn-math: "#0f6b62"
  syn-comment: "#606674"
  dark-paper: "#0f1115"
  dark-surface: "#15181d"
  dark-hairline: "#23272e"
  dark-ink: "#e4e6ea"
  dark-proof-blue: "#93a8ff"
  dark-shell: "#0b0d10"
  dark-pdf-ground: "#1b1e24"
typography:
  display:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "44px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.015em"
  display-phone:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "32px"
    fontWeight: 400
    lineHeight: 1
  headline:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "22px"
    fontWeight: 400
    lineHeight: 1.2
  title:
    fontFamily: "'Latin Modern Roman', 'Times New Roman', serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.35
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
  sm: "4px"
  md: "5px"
  lg: "8px"
  pill: "999px"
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
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "34px"
  button-hover:
    backgroundColor: "{colors.hover}"
  button-primary:
    backgroundColor: "{colors.proof-blue}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.proof-blue-hover}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 11px"
    height: "32px"
  button-quiet-hover:
    backgroundColor: "{colors.hover}"
  button-small:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "28px"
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
    rounded: "{rounded.md}"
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
    padding: "6px"
    width: "224px"
  modal:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    width: "460px"
  top-bar:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    height: "52px"
    padding: "0 12px 0 16px"
---

# Design System: Latism

## Overview

**Creative North Star: "The TeX Page"**

Latism looks like what it produces: a page set by TeX. Paper and ink, one-pixel hairlines, one proof-blue accent, and TeX's own draft-mode proof mark, the overfull rule, as the entire state language. The chrome is one quiet bar on the same paper, ruled off by a hairline; below it are ruled panes, so the source and the PDF stay the brightest, most legible things on screen for sessions that run for hours and into the night.

It should feel like a well-made book rather than a dashboard: quality shows in alignment, air and light type, never in gradients, bevels or decoration. Density is that of a working tool, not a marketing page: 12/14/16/22 type, 28 to 36px controls, ruled lists instead of boxed tables or cards. Latin Modern, the face TeX itself sets, appears only where the product speaks as a document (the wordmark, page and dialog headings, project titles, small-caps panel labels); Source Sans 3 sets every control and JetBrains Mono sets source. The system rejects the category default of grey chrome with a green button and the dark neon IDE.

Both appearances ship. The system setting chooses by default; a manual switch cycles System, Light, Dark, is stored in localStorage and is applied before first paint by an inline script in `index.html`, so neither appearance flashes the other. In dark, the panes turn to ink and the accent lightens, but PDF pages stay white because they are the real output.

**Key Characteristics:**
- One paper bar over paper panes, split by one-pixel hairlines (all ink in dark).
- One filled button per surface; every other control is words, an icon, and at most a hairline.
- One accent, proof blue, for the primary action, the caret, the current item and links.
- State is drawn as solid ink "slugs" whose width carries severity; never red, never coloured.
- Latin Modern for document voice, Source Sans 3 for controls, JetBrains Mono for source.
- Flat: only popovers (menus, modals, tooltips, toasts) and the PDF page itself lift.
- System-following light and dark, with PDF pages white in both.

## Colors

A near-monochrome paper-and-ink palette with a single proof-blue accent; colour beyond that is reserved for identity (file types, collaborators), never for state.

### Primary
- **Proof Blue** (`proof-blue`): the one accent. The Compile button on light surfaces, primary dialog buttons, the text caret, the cursor, active toggles, the matched bracket, the progress bar, drag-hover on pane dividers and focus rings. The accent's hex is also in `settings.ts`, `GraphView.tsx`, the landing sheet and `server/src/oauth.ts`; change them together. Hover deepens to `proof-blue-hover`; tints use `proof-blue-soft`; accent-coloured text (links, active tree row, outline item) uses `proof-blue-text` for AA contrast. In dark it becomes `dark-proof-blue` with `dark-paper` text on it.

### Neutral
- **Paper** (`paper`): the app ground, sidebars, pane toolbars, panel headers.
- **Sheet White** (`surface`): editor pane, inputs, buttons, menus, modals.
- **Tinted Paper** (`surface-2`, `hover`, `selected`): inline code, row hover, selected tree row.
- **Hairline** (`hairline`) and **Strong Hairline** (`hairline-strong`): every divider and pane split; button borders use the strong rule.
- **Field Line** (`field-line`, `--field-line`): the edge of anything you type or choose in. It is mixed from the ink and the sheet, at least 3:1 on every paper, because the edge is all that says "this is a field".
- **Ink** (`ink`): body text, and the colour of every slug and failure mark. Secondary text is `ink-2`; placeholders, carets and tertiary hints are `ink-3`.
- **Bar** (`--shell*`): the top bar and the vault ribbon. In light they are the paper itself; in dark they are one step darker than it.
- **Proof Ground** (`pdf-ground`, `page-edge`, `pdf-page`): the grey desk the PDF sits on, the edge of images and the landing sheet, and the always-white page. Dark ground is `dark-pdf-ground`.
- **Dark Ink** (`dark-paper`, `dark-surface`, `dark-hairline`, `dark-ink`, `dark-shell`): the dark appearance's counterparts; the full dark set lives in `styles.css` under `:root[data-theme='dark']`. `index.html` sets `data-theme` before the first paint, for the system setting too.

### Functional (not state)
- **Danger** (`danger`, `danger-soft`): destructive actions only (Delete buttons, danger row actions, the error banner, a lost-sync note). It never marks a compile problem.
- **Warning** (`warning-text`, `warning-soft`): the sync-status note and search matches.
- **Syntax**: four palettes in `editor/syntaxThemes.ts`, written to `--syn-*` variables, so both appearances re-tint without touching the highlighter; `styles.css` repeats the first one for the moment before the script runs. `syn-math` belongs to the landing sheet. Line numbers are `ink-3`.
- **Presenting and finding**: the laser dot, the pen colours and the marks on found words in a PDF are drawn over someone's slides, not over the interface, so they are bright on purpose and are not tokens.
- **Highlights** (`--highlight` in `vault.css`): `==text==` in a note, yellow as from a marker pen. It belongs to the note, not to the interface; text on it is ink.
- **File-type chips** (`--file-tex`, `--file-bib`, `--file-img`, `--file-pdf`, `--file-sty`, `--file-other` in `styles.css`): small solid tags in the tree. Collaborator colours come from user data. These are identity colours.

### Named Rules
**The One Accent Rule.** Proof blue is the only chromatic accent in the chrome. If a second hue appears on a control, it is either a file-type chip, a collaborator mark, or a destructive action.

**The Ink State Rule.** Success, warnings, errors and typesetting notes are all drawn in ink. A green "compiled" badge or a red error dot breaks the world.

**The Readable Source Rule.** Every colour of every syntax palette reads at 4.5:1 or more on every paper, on the current line, and on the tints behind math and code. Blocks of code sit on `--code-ground` (4% ink in the sheet) for that reason. Check a new colour against the sepia paper first: it is the hardest.

**The White Proof Rule.** PDF pages are pure white in both appearances; only the ground around them darkens.

## Typography

**Display Font:** Latin Modern Roman (with Times New Roman, serif)
**Small-caps Label Font:** Latin Modern Roman Caps (with Latin Modern Roman)
**Body Font:** Source Sans 3 (with system-ui, Segoe UI, sans-serif)
**Mono Font:** JetBrains Mono (with Cascadia Code, Consolas)

**Character:** Latin Modern is the document speaking, set at regular weight like a TeX title; Source Sans 3 is the tool, plain and readable at small sizes; JetBrains Mono carries the source. All four faces are self-hosted (`public/fonts/`, Latin Modern under the GUST Font License) so the app works offline.

### Hierarchy
- **Display** (400, 44px desktop / 32px under 640px, line-height 1): the Latism wordmark on the project list only.
- **Headline** (400, 22px, 1.2): the wordmark in the top bar, dialog titles, empty-state and centre-page headings, the PDF empty-state line. Serif.
- **Title** (400, 18px): the name of a document, wherever it stands for itself: rows of the project list, the project name in the top bar, the name over a vault's files. Template names are 16px. Serif.
- **Label** (400, 16px, letter-spacing 0.04em, lowercased into Latin Modern small caps): panel headers ("files", "file outline"), list column heads, field labels, log levels.
- **Strong** (600, 14px): the label of the filled button, and the name of a setting or a section in a dialog. Nothing else in the chrome is bold.
- **Body** (400, 14px, 1.45): every other control, menu item, tab, log message, toast.
- **Small** (400, 12px): file paths, hints, counts, kbd.
- **Code** (400, 14px, 1.65): the source editor; 12px for paths, log context and raw log.

### Named Rules
**The Four Sizes Rule.** UI type uses 12, 14, 16 and 22px only, plus 18px for the name of a document and 44/32px for the wordmark and the title of the landing sheet. A note and its source are the user's to size; what is set inside them follows in em. The scale is one step above the contract's 11/13/15/20 because Source Sans 3 at 13px read too small for hours-long sessions; do not drop back.

**The Light Type Rule.** Weight 600 is for the one thing to press and for headings inside dialogs. A row of bold buttons makes every one of them shout; use 400 and let position and ink carry the order.

**The Document Voice Rule.** Latin Modern appears where the product names a document or a section of the workspace; it never sets a button, input or menu item.

## Layout

The editor is a fixed three-column workspace under a 52px bar: Files (default 250px, with the outline below it at 38% height when open) | Source | PDF, each split by a one-pixel hairline divider with an invisible 11px grab area that turns proof blue on hover or focus. The compile log docks under the PDF at 45% height (minimum 160px). Pane toolbars and panel headers are 40px (48px under a finger), so their rules meet across the panes; they sit on paper and end in a hairline.

The project list is a single centred column (max 1040px, 72px from the top) headed by one row: the wordmark, Connect AI, the account menu and New, over an ink rule. The two sections, LaTeX and Vaults, hang from that rule, with the search field on a ruled line at the right of the same row (from seven projects on). Then a ruled list: 60px rows of name, compiler, last change and one ⋯ menu, hairlines between rows, no boxes. Names, labels and rules all start on the left edge of the wordmark; the hover tint reaches 12px past them on both sides. The Name and Changed column labels sort the list.

Spacing runs on a 4px base (4, 8, 12, 16, 24, with 48 for page tops); control heights are 28 (small, icon), 32 (top bar), 34 (default) and 36 (fields). Under a finger (`pointer: coarse`) every control is at least 40px, whatever the width of the screen.

Responsive: under 760px, top-bar button labels collapse to icons. When the workspace is narrow it shows one pane at a time behind a Files / Source / PDF switch, with Compile in the same row. Under 640px the bar's rarer actions move into its ⋯ menu, the project list drops the compiler column, and the vault's ribbon becomes a bottom bar, with Settings in the note's ⋯ menu. Every page works down to 320px without scrolling sideways; under 380px the New button drops its noun.

## Elevation & Depth

Flat. Structure is drawn with one-pixel hairlines and tonal shifts between paper and sheet white; no control, pane, card or row casts a shadow or carries a gradient. One thing in the layout is lifted, because it is the work itself: a PDF page lies on its desk like a sheet of paper, with a soft shadow below it. Otherwise only things that float above the layout lift.

### Shadow Vocabulary
- **Popover** (`--shadow-pop`: `0 24px 56px -16px rgba(10,12,16,0.24), 0 4px 14px -4px rgba(10,12,16,0.08)`; darker in dark), with a hairline border: menus, modals, editor tooltips, toasts.
- **Sheet** (`--page-shadow`: a 7% ink ring, a contact shadow and `0 14px 34px -10px rgba(22,24,29,0.16)`; no ring in dark): PDF pages only.

### Named Rules
**The Hairline Rule.** If two regions need separating, use a one-pixel rule. If something needs lifting, it must be floating above the layout.

## Shapes

Nearly square. Small controls use a 4px radius, buttons and fields 5px, menus and modals 8px; inline code, kbd and file chips 2px. Pills (999px) are the scrollbar, the mark of an AI at work, and the bars that float over a presentation. Slugs are hard rectangles with no radius. Circles are kept for people: avatars and presence dots. Icons are one stroke set on a 24px grid at 1.75 stroke (`src/components/Icon.tsx`), filled only for the Compile play triangle.

## Components

### Buttons
Flat, quiet, and decisive only once. Three levels:
- **Primary:** proof blue, white 600 label; hover deepens. One per surface.
- **Default:** sheet white with a strong hairline, 34px, 400 label; hover moves to the hover tint with an `ink-3` border. For dialogs and forms.
- **Quiet:** no frame and no ground, only the word and an `ink-2` icon; the hover tint shows under the pointer and while its menu is open. Every button in the top bar, the list header, the pane toolbars, the vault header and the log header is quiet.
- **Pressed:** a toggle whose pane is hidden turns `ink-3`.
- **Choice of a few** (pane switch, Edit / Read, settings): a `surface-2` track without a frame and one `--chip` for the chosen one, which is lighter than the track in both appearances.
- **Motion:** 0.16s on background, border and colour. Nothing moves or scales when pressed.
- **Compile:** a split button, Compile and a ▾ with the compiler, compiling while typing, and clearing the cache. There is one on screen at a time: in the PDF toolbar, or beside the pane switch when narrow.
- **Small:** 28px, 12px text (14px in the bars); the active state is the accent tint with accent text. The danger variant colours only the text, with a danger-soft hover.
- **Icon / row actions:** borderless 28px, `ink-2` glyph (`ink-3` in list rows) that darkens on hover.
- **Focus:** a 2px proof-blue outline with 1px offset everywhere, drawn inside rows and menu items. A tint alone is never the focus mark.

### Inputs / Fields
- **Style:** 36px, sheet white, a `field-line` border that turns `ink-2` under the pointer, 5px radius, proof-blue caret. The search field of the project list and the page number of the PDF are only a ruled line.
- **Focus:** border and a 1px ring both turn proof blue; no glow.
- **Labels:** small-caps Latin Modern, lowercased, `ink-2`.

### Navigation
- **Top bar:** 52px, on paper, with a hairline below. Left to right: wordmark, the Files, PDF and search buttons, the project name (Latin Modern 18px, tinted on hover when renamable); then the others' avatars (five circles at most, three on a phone, one below 380px, the last one a count when there are more; six and two in the vault), History, Connect AI, Share, and a ⋯ menu with everything used less often. A lost connection is said in words ("Reconnecting…"); a working one is not mentioned.
- **Tabs (log panel, settings):** `ink-2` text, ink with a 2px ink underline when active; no fill. One tab stop; arrows, Home and End choose.
- **Landmarks:** a page has one `main` and one `h1`: the wordmark, the project name, or the note.
- **Dividers:** arrows move them by 20px, 80 with Shift; Home and End go to the narrowest and the widest. They say their width.
- **Tree and outline:** 28px rows; hover tint, selected `selected`, the open file in accent tint with accent text. File types are 30px solid chips with paper-coloured abbreviations.

### Menus and Modals
- **On touch:** Safari on iPhone and iPad has no long-press context menu, so whatever a context menu offers also has a ⋯ button there (file tree rows).
- **Keyboard:** menus and context menus share `components/menuKeys.ts`: focus goes in, arrows, Home and End move, Escape and Tab close it and give focus back. Escape closes only what is on top.
- **Menu:** sheet white, hairline, 8px, popover shadow, 6px inset, 224px minimum; 400 items with an `ink-3` icon and a 12px hint on the right; enters with a 6px rise over 0.16s on `cubic-bezier(0.16, 1, 0.3, 1)`.
- **Modal:** 460px (720px wide variant), serif 22px heading that stays in view when the dialog scrolls, 28px side padding (20px on a phone), right-aligned actions, 40% ink scrim without blur. Reduced motion swaps the rise for a fade.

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
- **Do** keep one filled button per surface, and start every line of text on the same edge.
- **Do** separate regions with one-pixel hairlines.
- **Do** keep PDF pages white in both appearances, on `pdf-ground` (light) or `dark-pdf-ground` (dark).
- **Do** derive control colours from the accent and the paper (`--btn-*`, `--chip`), so that a new accent or paper needs no colours of its own for buttons.
- **Do** set panel and column labels in lowercased Latin Modern Caps at 16px with 0.04em tracking.

### Don't:
- **Don't** colour compile state: no red errors, amber warnings or green success. Success is ink.
- **Don't** introduce a second accent hue in the chrome.
- **Don't** add shadows, gradients, bevels or blur to panes, cards, rows or buttons; only popovers and PDF pages lift.
- **Don't** add type sizes outside 12 / 14 / 16 / 22 (and 18 for document names, 44/32px for the wordmark and the landing title).
- **Don't** put a small label above a heading, or a coloured bar on one side of a box.
- **Don't** set controls in Latin Modern, or source in anything but JetBrains Mono.
- **Don't** darken or invert the rendered PDF in dark mode.
