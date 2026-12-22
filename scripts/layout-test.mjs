// Page geometry of the PDF viewer (client/src/pdf/layout.ts): sharp sizes, and points that stay where they are.
// Run: node --import tsx --test scripts/layout-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  anchorAt, anchorPoint, layoutPages, MAX_SCALE, MIN_SCALE, pageAt, pageDensity, scaleFor, sharpPart, zoomStep,
} from '../client/src/pdf/layout.ts';

const A4 = { w: 595.276, h: 841.89 };
const WIDE = { w: 841.89, h: 595.276 };
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not ${b}`);
const whole = (v, dpr) => Math.abs(v * dpr - Math.round(v * dpr)) < 1e-6;

test('every page is a whole number of screen pixels, at any scale and pixel density', () => {
  for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3]) {
    for (const scale of [0.33, 0.953, 1, 1.37, 2.9]) {
      const l = layoutPages([A4, WIDE, A4], scale, 700, dpr);
      for (const b of l.boxes) for (const v of [b.left, b.top, b.w, b.h]) assert.ok(whole(v, dpr), `${v} at ${dpr}`);
    }
  }
});

test('pages follow each other, centred, inside the document', () => {
  const l = layoutPages([A4, WIDE, A4], 1, 700, 1);
  for (let i = 1; i < l.boxes.length; i++) assert.ok(l.boxes[i].top >= l.boxes[i - 1].top + l.boxes[i - 1].h + 12);
  for (const b of l.boxes) {
    assert.ok(b.left >= 0 && b.left + b.w <= l.width);
    near(b.left + b.w / 2, l.width / 2, 1, 'centre');
  }
  assert.ok(l.height >= l.boxes[2].top + l.boxes[2].h);
});

test('a page that fits the width never needs sideways scrolling', () => {
  for (const viewW of [320, 390, 700, 1213]) {
    for (const dpr of [1, 1.5, 2, 3]) {
      const scale = scaleFor('fit', [A4, WIDE], viewW, 800);
      assert.equal(layoutPages([A4, WIDE], scale, viewW, dpr).width, viewW);
    }
  }
  const whole = scaleFor('page', [A4], 1200, 700);
  assert.ok(A4.h * whole <= 700 && A4.w * whole <= 1200);
});

test('the point under the cursor stays there when zooming', () => {
  const sizes = Array.from({ length: 300 }, (_, i) => (i % 7 ? A4 : WIDE));
  const before = layoutPages(sizes, 1, 700, 1.5);
  for (const y of [5, 900, 123_456, before.height - 40]) {
    const a = anchorAt(before, 300, y);
    for (const scale of [0.5, 1.21, 3]) {
      const after = layoutPages(sizes, scale, 700, 1.5);
      const p = anchorPoint(after, a);
      const back = anchorAt(after, p.x, p.y);
      assert.equal(back.page, a.page);
      near(back.fx, a.fx, 1e-9, 'across');
      near(back.fy, a.fy, 1e-9, 'down');
    }
  }
});

test('a position on a page that is gone becomes the end of the document', () => {
  const l = layoutPages([A4, A4], 1, 700, 1);
  assert.equal(anchorPoint(l, { page: 9, fx: 0.5, fy: 0.2 }).y, l.boxes[1].top + l.boxes[1].h);
});

test('finds the page at a height', () => {
  const l = layoutPages(Array(50).fill(A4), 1, 700, 1);
  assert.equal(pageAt(l, 0), 1);
  l.boxes.forEach((b, i) => {
    assert.equal(pageAt(l, b.top), i + 1);
    assert.equal(pageAt(l, b.top + b.h + 3), i + 1);
  });
  assert.equal(pageAt(l, 1e9), 50);
  assert.equal(pageAt(layoutPages([], 1, 700, 1), 10), 1);
});

test('zoom steps always move, and stop at the ends', () => {
  let s = MIN_SCALE;
  for (let i = 0; i < 40; i++) {
    const n = zoomStep(s, 1);
    assert.ok(n > s || s === MAX_SCALE);
    s = n;
  }
  assert.equal(s, MAX_SCALE);
  assert.equal(zoomStep(1.18, 1), 1.25);
  assert.equal(zoomStep(1.18, -1), 1.1);
  assert.equal(zoomStep(MIN_SCALE, -1), MIN_SCALE);
});

test('no canvas goes over the iOS limit, and a page too large for one gets a sharp part', () => {
  const view = { left: 0, top: 5000, w: 390, h: 700 };
  for (const scale of [0.6, 1, 2, 3, 5]) {
    for (const dpr of [1, 2, 3]) {
      const l = layoutPages([A4, A4, A4], scale, view.w, dpr);
      const page = pageAt(l, view.top);
      const b = l.boxes[page - 1];
      const d = pageDensity(b.w, b.h, dpr);
      assert.ok(b.w * d * b.h * d <= 16_777_216);
      const part = sharpPart(b, view, dpr);
      if (d >= Math.min(dpr, 3)) assert.equal(part, null);
      else if (view.top < b.top + b.h) {
        assert.ok(part.w * dpr * part.h * dpr <= 16_777_216);
        assert.ok(part.left >= 0 && part.top >= 0 && part.left + part.w <= b.w + 1e-6 && part.top + part.h <= b.h + 1e-6);
        // It covers what is on screen.
        assert.ok(part.top <= Math.max(0, view.top - b.top) + 1);
        assert.ok(part.top + part.h >= Math.min(b.h, view.top - b.top + view.h) - 1);
      }
    }
  }
});
