import { useEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from '../components/Icon';
import { planHighlight, type Span } from './highlight';
import type { NoteEditorHandle } from './NoteEditor';
import { sourceRanges } from './reading';

interface Props {
  scroller: RefObject<HTMLElement | null>;
  editor: RefObject<NoteEditorHandle | null>;
  /** The reading view, while it is what shows. */
  article: RefObject<HTMLElement | null>;
  reading: boolean;
  text: string;
  /** With the new text of the note. */
  onHighlight: (text: string) => void;
}

interface Place {
  x: number;
  y: number;
  clears: boolean;
  range: Range;
}

/** Room for the button and a little air, in pixels. */
const HEIGHT = 40;
const HALF_WIDTH = 80;

/** Appears at text selected with a pointer, or at a highlight pressed while reading. Keys have Ctrl+Shift+H. */
export function HighlightButton({ scroller, editor, article, reading, text, onHighlight }: Props) {
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pressing = useRef(false);

  const planFor = (range: Range) => {
    const view = editor.current?.view;
    if (!view || view.state.readOnly) return null;
    const source = view.state.doc.toString();
    let ranges: Span[] = [];
    if (reading) {
      if (article.current && range.intersectsNode(article.current)) ranges = sourceRanges(article.current, range, source);
    } else if (view.dom.contains(range.commonAncestorContainer) && !view.state.selection.main.empty) {
      ranges = [view.state.selection.main];
    }
    const plan = planHighlight(source, ranges);
    return plan && { view, plan };
  };

  const highlight = (range: Range) => {
    const found = planFor(range);
    setPlace(null);
    if (!found) return;
    found.view.dispatch({ changes: found.plan.changes, userEvent: 'input' });
    if (reading) getSelection()?.removeAllRanges();
    onHighlight(found.view.state.doc.toString());
  };

  const locate = (pressed: Element | null): Place | null => {
    const selection = getSelection();
    let range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if ((!range || range.collapsed) && reading && pressed) {
      range = document.createRange();
      range.selectNodeContents(pressed);
    }
    const found = range && !range.collapsed && planFor(range);
    const box = scroller.current?.getBoundingClientRect();
    const rects = range ? [...range.getClientRects()].filter((r) => r.width > 0) : [];
    if (!range || !found || !box || !rects.length) return null;
    // Phones put their own menu above the selection.
    const below = matchMedia('(pointer: coarse)').matches || rects[0].top - box.top < HEIGHT;
    const line = below ? rects[rects.length - 1] : rects[0];
    const y = below ? Math.min(line.bottom + 6, box.bottom - HEIGHT - 6) : line.top - HEIGHT + 6;
    return {
      x: Math.max(HALF_WIDTH, Math.min(box.width - HALF_WIDTH, (line.left + line.right) / 2 - box.left)),
      y: y - box.top + scroller.current!.scrollTop,
      clears: found.plan.clears,
      range: range.cloneRange(),
    };
  };

  const latest = useRef({ highlight, locate });
  latest.current = { highlight, locate };

  useEffect(() => {
    /** The selection was made with a pointer, not with the keyboard. */
    let pointed = false;
    let held = false;
    let pressed: Element | null = null;
    let timer = 0;
    const look = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!held && !pressing.current) setPlace(pointed ? latest.current.locate(pressed) : null);
      }, 120);
    };
    const onDown = (e: PointerEvent) => {
      if (button.current?.contains(e.target as Node)) return;
      pointed = true;
      pressed = null;
      // A finger selects by holding still, and says nothing when it is lifted.
      held = e.pointerType === 'mouse';
      setPlace(null);
    };
    const onUp = (e: PointerEvent) => {
      if (button.current?.contains(e.target as Node)) return;
      held = false;
      const el = e.target instanceof Element ? e.target : null;
      pressed = el && !el.closest('a') ? el.closest('mark') : null;
      look();
    };
    const onKey = (e: KeyboardEvent) => {
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      pointed = false;
      setPlace(null);
      if (!reading || !(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'h') return;
      e.preventDefault();
      const selection = getSelection();
      if (selection?.rangeCount && !selection.isCollapsed) latest.current.highlight(selection.getRangeAt(0));
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('selectionchange', look);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('selectionchange', look);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [reading]);

  // The page under it was drawn again.
  useEffect(() => setPlace(null), [text, reading]);

  if (!place) return null;
  return (
    <button
      ref={button}
      type="button"
      className="btn-small highlight-button"
      style={{ left: place.x, top: place.y }}
      title={`${place.clears ? 'Remove highlight' : 'Highlight'} (Ctrl+Shift+H)`}
      onPointerDown={() => (pressing.current = true)}
      onPointerCancel={() => (pressing.current = false)}
      onPointerLeave={() => (pressing.current = false)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        pressing.current = false;
        highlight(place.range);
      }}
    >
      <Icon name={place.clears ? 'eraser' : 'highlighter'} size={14} />
      {place.clears ? 'Remove highlight' : 'Highlight'}
    </button>
  );
}
