# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Student project teams (3–5 people) writing a report, thesis or slides in LaTeX together. Several members are often in the same project at the same time and need to see who is editing what. Sessions are long: writing, compiling, reading the PDF, fixing errors, repeated for hours, frequently in the evening.

## Product Purpose

A self-hosted Overleaf alternative: write and compile LaTeX in the browser, with real-time collaborative editing and a PDF preview. Success is a team finishing a document together without passing files around, and fixing compile errors without leaving the editor.

## Positioning

Self-hosted on the team's own machine, so projects stay with them; real-time co-editing (Yjs) with presence per file, SyncTeX in both directions, readable compile logs with fix hints, and per-project sharing by email through Cloudflare Access.

## Operating Context

- Three-pane workspace: file tree, source editor, PDF preview, with a compile log under the PDF.
- Compile with latexmk (pdfLaTeX / XeLaTeX / LuaLaTeX), Ctrl+S / Ctrl+Enter; optional auto-compile.
- Projects come from templates (blank, report/thesis, slides) or a .zip imported from Overleaf.
- Sign-in through Cloudflare Access (email one-time PIN); owners share projects by email; editors and viewers.
- Used on laptops; narrow screens get one pane at a time.

## Capabilities and Constraints

- The three-column layout (Files | Source | PDF) stays; restyling must not move it.
- Must offer both a light and a dark appearance, following the system setting with a manual switch.
- Compilation is not sandboxed; access is limited to trusted people.

## Brand Commitments

Name "Latism" (renamed from "LaTeX Studio"). The old green accent and the "TeX" square mark are not binding.

## Evidence on Hand

No real users' documents, testimonials or metrics in the repo. Templates in `server/templates/` are the only sample content.

## Product Principles

- The document is the subject: chrome stays quiet so source and PDF stay readable for hours.
- Collaboration is visible but never noisy: who is here and where, at a glance.
- Errors are explained and one click away from the line that caused them.
- Familiar to Overleaf users: controls stay where they expect them.

## Accessibility & Inclusion

WCAG AA contrast in both themes; full keyboard operation of the file tree, outline, log and dialogs; respects reduced motion.
