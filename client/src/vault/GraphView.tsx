import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  forceZ,
  type SimNode,
  type Simulation,
} from 'd3-force-3d';
import type { NoteLink } from '../api';
import { Icon } from '../components/Icon';
import { isNote, noteName } from './links';

type Scope = 'all' | 'local';
type Mode = '2d' | '3d';

interface GraphNode extends SimNode {
  id: string;
  label: string;
  /** A note that exists, or a [[link]] to a note nobody has written yet. */
  ghost: boolean;
  degree: number;
  r: number;
}
interface GraphLink {
  source: GraphNode | string;
  target: GraphNode | string;
}
type Rgb = [number, number, number];

interface Palette {
  hub: Rgb;
  node: Rgb;
  leaf: Rgb;
  accent: Rgb;
  edge: Rgb;
  label: Rgb;
  text2: Rgb;
  ghost: Rgb;
  ground: Rgb;
  font: string;
}

/** Where a node landed on screen in the last frame. */
interface Projected {
  sx: number;
  sy: number;
  /** Radius on screen. */
  sr: number;
  /** 0 nearest to 1 farthest (3D only). */
  fog: number;
  depth: number;
}

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;
const TOP = 56; // room for the options bar
const BOTTOM = 40; // and the legend

/** A 3x3 rotation matrix, row-major. */
type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Rotation about the screen's vertical (y) axis, then horizontal (x) axis. */
function screenRotation(ay: number, ax: number): Mat3 {
  const cy = Math.cos(ay), sy = Math.sin(ay), cx = Math.cos(ax), sx = Math.sin(ax);
  // Rx(ax) * Ry(ay)
  return [cy, 0, sy, sx * sy, cx, -sx * cy, -cx * sy, sx, cx * cy];
}

function mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

/** Re-orthonormalises a rotation so rounding never skews it after many small turns. */
function orthonormal(m: Mat3): Mat3 {
  let [a0, a1, a2] = [m[0], m[1], m[2]];
  let n = Math.hypot(a0, a1, a2) || 1;
  a0 /= n; a1 /= n; a2 /= n;
  let [b0, b1, b2] = [m[3], m[4], m[5]];
  const d = a0 * b0 + a1 * b1 + a2 * b2;
  b0 -= d * a0; b1 -= d * a1; b2 -= d * a2;
  n = Math.hypot(b0, b1, b2) || 1;
  b0 /= n; b1 /= n; b2 /= n;
  return [a0, a1, a2, b0, b1, b2, a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0];
}

const rgb = (c: Rgb, a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t].map(Math.round) as Rgb;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/** Resolves any CSS colour (hex, rgb(), color-mix()) to rgb through the browser. */
function readPalette(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const probe = document.createElement('span');
  probe.style.display = 'none';
  el.parentElement!.appendChild(probe);
  const color = (name: string, fallback: string): Rgb => {
    probe.style.color = '';
    probe.style.color = css.getPropertyValue(name).trim() || fallback;
    const m = getComputedStyle(probe).color.match(/[\d.]+/g);
    return m ? [Number(m[0]), Number(m[1]), Number(m[2])] : [128, 128, 128];
  };
  const p: Palette = {
    hub: color('--text', '#16181d'),
    node: color('--text-2', '#565a62'),
    leaf: color('--text-3', '#686c74'),
    accent: color('--accent', '#2f4fb3'),
    edge: color('--line-strong', '#c4c6c0'),
    label: color('--text', '#16181d'),
    text2: color('--text-2', '#565a62'),
    ghost: color('--text-3', '#686c74'),
    ground: color('--surface', '#ffffff'),
    font: css.getPropertyValue('--font').trim() || 'system-ui, sans-serif',
  };
  probe.remove();
  return p;
}

function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  return [
    value,
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {
        /* storage blocked */
      }
    },
  ];
}

const keyOf = (path: string) => path.toLowerCase();
const ghostId = (target: string) => `ghost:${target.trim().toLowerCase()}`;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The vault's notes as a force-directed graph, flat or in 3D, drawn on a canvas: one sphere per note,
 * one line per link. Hover shows a note's neighbours, a click opens it, drag moves a note or turns the
 * view, the wheel or a pinch zooms.
 */
export function GraphView({
  notes,
  links,
  resolve,
  active,
  onOpen,
  onOpenMissing,
}: {
  notes: string[];
  links: Record<string, NoteLink[]>;
  resolve: (target: string, from: string) => string | null;
  active: string | null;
  onOpen: (path: string) => void;
  onOpenMissing: (name: string) => void;
}) {
  const [mode, setMode] = useStoredState<Mode>('latism:vault:graph-mode', '3d');
  const [scope, setScope] = useStoredState<Scope>('latism:vault:graph-scope', 'all');
  const [depth, setDepth] = useStoredState<1 | 2>('latism:vault:graph-depth', 1);
  const [showGhosts, setShowGhosts] = useStoredState('latism:vault:graph-ghosts', true);
  const [spin, setSpin] = useStoredState('latism:vault:graph-spin', true);
  const [query, setQuery] = useState('');
  const [card, setCard] = useState<{ label: string; degree: number; ghost: boolean; current: boolean } | null>(null);

  // ------------------------------------------------------------ the graph's data

  const full = useMemo(() => {
    const nodes = new Map<string, { id: string; label: string; ghost: boolean }>();
    for (const n of notes) nodes.set(n, { id: n, label: noteName(n), ghost: false });
    const noteByKey = new Map(notes.map((n) => [keyOf(n), n]));
    const edges = new Map<string, [string, string]>();
    for (const [source, list] of Object.entries(links)) {
      if (!nodes.has(source)) continue;
      for (const l of list) {
        let target: string | null;
        if (l.by === 'path') target = noteByKey.get(keyOf(l.target)) ?? noteByKey.get(keyOf(`${l.target}.md`)) ?? null;
        else target = resolve(l.target, source);
        if (target && !isNote(target)) continue; // images and PDFs are embeds, not notes
        if (!target) {
          if (l.by !== 'wiki' || (/\.[a-z0-9]{2,5}$/i.test(l.target) && !/\.md$/i.test(l.target))) continue;
          target = ghostId(l.target);
          if (!nodes.has(target)) nodes.set(target, { id: target, label: l.target.split('/').pop()!.replace(/\.md$/i, ''), ghost: true });
        }
        if (target === source) continue;
        const key = source < target ? `${source}\n${target}` : `${target}\n${source}`;
        if (!edges.has(key)) edges.set(key, [source, target]);
      }
    }
    return { nodes, edges: [...edges.values()] };
  }, [notes, links, resolve]);

  const visible = useMemo(() => {
    let ids = new Set(full.nodes.keys());
    let edges = full.edges;
    if (!showGhosts) {
      ids = new Set([...ids].filter((id) => !full.nodes.get(id)!.ghost));
      edges = edges.filter(([a, b]) => ids.has(a) && ids.has(b));
    }
    if (scope === 'local' && active && ids.has(active)) {
      const adj = new Map<string, string[]>();
      for (const [a, b] of edges) {
        (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
        (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
      }
      const keep = new Set([active]);
      let frontier = [active];
      for (let d = 0; d < depth; d++) {
        const next: string[] = [];
        for (const id of frontier) for (const n of adj.get(id) ?? []) if (!keep.has(n)) (keep.add(n), next.push(n));
        frontier = next;
      }
      ids = keep;
      edges = edges.filter(([a, b]) => keep.has(a) && keep.has(b));
    }
    return { ids, edges };
  }, [full, showGhosts, scope, depth, active]);

  // ------------------------------------------------------------ simulation, camera, drawing

  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cardEl = useRef<HTMLDivElement>(null);
  const sim = useRef<Simulation<GraphNode> | null>(null);
  const nodesById = useRef(new Map<string, GraphNode>());
  const view = useRef({ nodes: [] as GraphNode[], links: [] as GraphLink[] });
  /** 2D: pan and zoom. 3D: orbit angles, zoom and pan. */
  const cam2 = useRef({ x: 0, y: 0, k: 1 });
  const cam3 = useRef({ m: screenRotation(-0.6, -0.4), zoom: 1, x: 0, y: 0, focal: 600, radius: 200 });
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const hover = useRef<GraphNode | null>(null);
  const projected = useRef(new Map<GraphNode, Projected>());
  const palette = useRef<Palette | null>(null);
  const frame = useRef(0);
  const fitted = useRef(false);
  const intro = useRef(performance.now());
  const lastSpin = useRef(0);
  const spinPausedUntil = useRef(0);
  const resumeTimer = useRef(0);
  const state = useRef({ active, query: '', mode, spin });
  state.current = { active, query: query.trim().toLowerCase(), mode, spin };
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: 'drag'; node: GraphNode; startX: number; startY: number; moved: boolean }
    | { kind: 'turn'; lastX: number; lastY: number; pan: boolean }
    | { kind: 'pinch'; dist: number }
    | null
  >(null);

  const requestDraw = () => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  };

  /** Rotates a point by the 3D camera; returns [x, y, z] with z growing away from the viewer. */
  const rotate = (x: number, y: number, z: number): [number, number, number] => {
    const m = cam3.current.m;
    return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
  };

  /** Turns the view about the screen axes: drag right turns the front to the right, drag down turns it down. */
  const turn = (dx: number, dy: number) => {
    const c = cam3.current;
    c.m = orthonormal(mul(screenRotation(-dx, dy), c.m));
  };

  const projectPoint = (x: number, y: number, z: number, w: number, h: number) => {
    const c = cam3.current;
    const [rx, ry, rz] = rotate(x, y, z);
    const s = c.focal / Math.max(c.focal * 0.15, c.focal + rz);
    return { sx: w / 2 + c.x + rx * s * c.zoom, sy: (h + TOP - BOTTOM) / 2 + c.y + ry * s * c.zoom, s, rz };
  };
  const project = (n: GraphNode, w: number, h: number) => projectPoint(n.x ?? 0, n.y ?? 0, n.z ?? 0, w, h);

  const draw = () => {
    frame.current = 0;
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const { w, h, dpr } = size.current;
    if (!w || !h) return;
    const p = (palette.current ??= readPalette(c));
    const { nodes, links: edges } = view.current;
    const hov = hover.current;
    const { active: current, query: q, mode: m, spin: spinOn } = state.current;
    const now = performance.now();

    // Nodes grow in when the view opens.
    const t = Math.min(1, (now - intro.current) / 600);
    const grow = 1 - Math.pow(1 - t, 3);
    if (t < 1) requestDraw();

    // The 3D view turns slowly on its own until someone hovers, drags or asks it to stop.
    if (m === '3d' && spinOn && !hov && !gesture.current && now > spinPausedUntil.current && !reducedMotion()) {
      const dt = lastSpin.current ? Math.min(64, now - lastSpin.current) : 16;
      turn(dt * 0.00012, 0);
      lastSpin.current = now;
      requestDraw();
    } else {
      lastSpin.current = 0;
      if (m === '3d' && spinOn && now <= spinPausedUntil.current && !resumeTimer.current) {
        resumeTimer.current = window.setTimeout(() => {
          resumeTimer.current = 0;
          requestDraw();
        }, spinPausedUntil.current - now + 20);
      }
    }

    const near = new Set<GraphNode>();
    if (hov) {
      near.add(hov);
      for (const l of edges) {
        const s = l.source as GraphNode;
        const tg = l.target as GraphNode;
        if (s === hov) near.add(tg);
        else if (tg === hov) near.add(s);
      }
    }
    const matches = q ? new Set(nodes.filter((n) => n.label.toLowerCase().includes(q))) : null;
    const focus = hov ? near : matches;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Where every node lands on screen.
    const proj = projected.current;
    proj.clear();
    if (m === '3d') {
      let zMin = Infinity, zMax = -Infinity;
      const raw: [GraphNode, ReturnType<typeof project>][] = [];
      for (const n of nodes) {
        const pr = project(n, w, h);
        raw.push([n, pr]);
        zMin = Math.min(zMin, pr.rz);
        zMax = Math.max(zMax, pr.rz);
      }
      const span = Math.max(1, zMax - zMin);

      // A lattice of dots around the graph that turns with it, the 3D version of the 2D grid:
      // near dots are larger and darker, far ones fade, so the space itself reads as depth.
      const L = cam3.current.radius * 1.35;
      const N = 9;
      const step = (2 * L) / (N - 1);
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          for (let k = 0; k < N; k++) {
            const pt = projectPoint(-L + i * step, -L + j * step, -L + k * step, w, h);
            if (pt.sx < -4 || pt.sx > w + 4 || pt.sy < -4 || pt.sy > h + 4) continue;
            const near = Math.max(0, Math.min(1, 0.5 - pt.rz / (2 * L)));
            const a = (0.14 + near * 0.46) * grow;
            const r = Math.min(1.8, Math.max(0.6, 0.9 * pt.s * Math.min(1.3, cam3.current.zoom)));
            ctx.fillStyle = rgb(p.edge, a);
            ctx.beginPath();
            ctx.arc(pt.sx, pt.sy, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      for (const [n, pr] of raw) {
        proj.set(n, { sx: pr.sx, sy: pr.sy, sr: n.r * pr.s * Math.sqrt(cam3.current.zoom) * grow, fog: (pr.rz - zMin) / span, depth: pr.rz });
      }
    } else {
      const { x, y, k } = cam2.current;
      for (const n of nodes) {
        proj.set(n, { sx: w / 2 + x + (n.x ?? 0) * k, sy: h / 2 + y + (n.y ?? 0) * k, sr: n.r * Math.max(0.6, Math.sqrt(k)) * grow, fog: 0, depth: 0 });
      }
      // A dot grid, like squared paper, that pans and zooms with the graph.
      let step = 32 * k;
      while (step < 18) step *= 2;
      while (step > 56) step /= 2;
      const ox = (((w / 2 + x) % step) + step) % step;
      const oy = (((h / 2 + y) % step) + step) % step;
      ctx.fillStyle = rgb(p.edge, 0.6);
      for (let gx = ox; gx < w; gx += step) for (let gy = oy; gy < h; gy += step) ctx.fillRect(gx - 0.5, gy - 0.5, 1, 1);
    }

    const fogAlpha = (f: number) => 1 - f * 0.72;
    const depthOf = (l: GraphLink) => proj.get(l.source as GraphNode)!.depth + proj.get(l.target as GraphNode)!.depth;

    // Links, far ones first.
    const order = m === '3d' ? [...edges].sort((a, b) => depthOf(b) - depthOf(a)) : edges;
    ctx.lineCap = 'round';
    for (const l of order) {
      const s = l.source as GraphNode;
      const tg = l.target as GraphNode;
      const a = proj.get(s)!;
      const b = proj.get(tg)!;
      const lit = hov && (s === hov || tg === hov);
      const f = (a.fog + b.fog) / 2;
      const alpha = (focus && !lit ? 0.1 : lit ? 0.95 : 0.75 * fogAlpha(f)) * grow;
      ctx.strokeStyle = lit ? rgb(p.accent, alpha) : rgb(p.edge, alpha);
      ctx.lineWidth = lit ? 1.8 : m === '3d' ? 0.6 + (1 - f) * 0.9 : 1;
      if (s.ghost || tg.ghost) ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Nodes, far ones first so near ones cover them.
    const drawOrder = m === '3d' ? [...nodes].sort((a, b) => proj.get(b)!.depth - proj.get(a)!.depth) : nodes;
    for (const n of drawOrder) {
      const pr = proj.get(n)!;
      const isCurrent = n.id === current;
      const lit = n === hov || isCurrent || (matches?.has(n) ?? false);
      const dim = focus && !focus.has(n) && !isCurrent;
      const alpha = dim ? 0.16 : fogAlpha(pr.fog);
      const r = pr.sr;
      if (r <= 0.2) continue;

      if (lit) {
        // A soft accent glow behind the focused note.
        const glow = ctx.createRadialGradient(pr.sx, pr.sy, r * 0.6, pr.sx, pr.sy, r + 14);
        glow.addColorStop(0, rgb(p.accent, 0.32));
        glow.addColorStop(1, rgb(p.accent, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(pr.sx, pr.sy, r + 14, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
      if (n.ghost) {
        ctx.fillStyle = rgb(p.ground, alpha);
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = rgb(lit ? p.accent : p.ghost, alpha);
        ctx.stroke();
      } else {
        // Ink weight follows connectedness: hubs darkest, leaves lightest.
        const base = lit ? p.accent : n.degree >= 5 ? p.hub : n.degree <= 1 ? p.leaf : p.node;
        if (m === '3d' && r > 2) {
          // Shade it as a sphere lit from the upper left.
          const g = ctx.createRadialGradient(pr.sx - r * 0.38, pr.sy - r * 0.42, r * 0.08, pr.sx, pr.sy, r);
          g.addColorStop(0, rgb(mix(base, WHITE, 0.6), alpha));
          g.addColorStop(0.5, rgb(base, alpha));
          g.addColorStop(1, rgb(mix(base, BLACK, 0.3), alpha));
          ctx.fillStyle = g;
        } else {
          ctx.fillStyle = rgb(base, alpha);
        }
        ctx.fill();
      }
      if (isCurrent) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgb(p.accent, 0.9);
        ctx.beginPath();
        ctx.arc(pr.sx, pr.sy, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Labels: in focus, hubs, and the rest as you zoom in (fainter with distance, in 3D).
    // Placed most important and nearest first; a label that would overlap one already placed is left out.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const zoomLevel = m === '3d' ? cam3.current.zoom : cam2.current.k;
    const from = nodes.length <= 40 ? 0.55 : m === '3d' ? 1.05 : 0.95;
    const fade = Math.max(0, Math.min(1, (zoomLevel - from) / 0.3));
    const candidates: { n: GraphNode; pr: Projected; a: number; strong: boolean; rank: number }[] = [];
    for (const n of nodes) {
      const pr = proj.get(n)!;
      const inFocus = focus ? focus.has(n) : false;
      const strong = n === hov || n.id === current || inFocus;
      let a = strong ? 1 : n.degree >= 5 && !n.ghost ? Math.max(fade, 0.9) : fade;
      // Far labels fade, but never into an unreadable smudge: they show clearly or not at all.
      if (m === '3d' && !strong) a *= 1 - pr.fog * 0.45;
      if (focus && !inFocus && n.id !== current) a = Math.min(a, 0.2);
      else if (!strong && a < 0.5) continue;
      a *= grow;
      if (a <= 0.03) continue;
      const rank = (n === hov ? 3000 : n.id === current ? 2000 : strong ? 1000 : 0) + n.degree * 10 - pr.fog * 5;
      candidates.push({ n, pr, a, strong, rank });
    }
    candidates.sort((x, y) => y.rank - x.rank);
    const placed: [number, number, number, number][] = [];
    for (const { n, pr, a, strong } of candidates) {
      ctx.font = `${strong ? 600 : 400} 12px ${p.font}`;
      const tw = ctx.measureText(n.label).width;
      const ty = pr.sy + pr.sr + 5;
      const box: [number, number, number, number] = [pr.sx - tw / 2 - 2, ty - 1, pr.sx + tw / 2 + 2, ty + 15];
      if (placed.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]) && n !== hov) continue;
      placed.push(box);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = rgb(p.ground, a * 0.9);
      ctx.strokeText(n.label, pr.sx, ty);
      ctx.fillStyle = rgb(n.ghost ? p.ghost : strong ? p.label : p.text2, a);
      ctx.fillText(n.label, pr.sx, ty);
    }

    placeCard();
  };

  /** Keeps the hover card beside its note. */
  const placeCard = () => {
    const ce = cardEl.current;
    const hov = hover.current;
    const pr = hov && projected.current.get(hov);
    if (!ce || !pr) return;
    const { w } = size.current;
    const cw = ce.offsetWidth;
    const left = pr.sx + pr.sr + 14 + cw > w - 8 ? pr.sx - pr.sr - 14 - cw : pr.sx + pr.sr + 14;
    ce.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(pr.sy - 22)}px)`;
    ce.style.visibility = 'visible';
  };
  useLayoutEffect(placeCard, [card]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Frames the whole graph. */
  const fit = (animate = false) => {
    const { nodes } = view.current;
    const { w, h } = size.current;
    if (!nodes.length || !w || !h) return;
    /** Moves the numeric camera fields in `to` there, eased unless motion is reduced. */
    const ease = (camera: object, to: Record<string, number>) => {
      const target = camera as Record<string, number>;
      if (!animate || reducedMotion()) {
        Object.assign(target, to);
        requestDraw();
        return;
      }
      const start = performance.now();
      const begin = { ...target };
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / 320);
        const e = 1 - Math.pow(1 - t, 3);
        for (const key of Object.keys(to)) target[key] = begin[key] + (to[key] - begin[key]) * e;
        draw();
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    if (state.current.mode === '3d') {
      let cx = 0, cy = 0, cz = 0;
      for (const n of nodes) (cx += n.x ?? 0), (cy += n.y ?? 0), (cz += n.z ?? 0);
      cx /= nodes.length;
      cy /= nodes.length;
      cz /= nodes.length;
      let R = 40;
      for (const n of nodes) R = Math.max(R, Math.hypot((n.x ?? 0) - cx, (n.y ?? 0) - cy, (n.z ?? 0) - cz) + n.r);
      cam3.current.focal = R * 2.2;
      cam3.current.radius = R;
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(w - (w < 600 ? 24 : 80), h - TOP - BOTTOM - 40) / 2 / (R * 0.98)));
      ease(cam3.current, { zoom, x: 0, y: 0 });
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, (n.x ?? 0) - n.r);
      y0 = Math.min(y0, (n.y ?? 0) - n.r);
      x1 = Math.max(x1, (n.x ?? 0) + n.r);
      y1 = Math.max(y1, (n.y ?? 0) + n.r + 18);
    }
    const k = Math.min(2, Math.max(MIN_ZOOM, Math.min((w - 80) / Math.max(x1 - x0, 1), (h - TOP - BOTTOM) / Math.max(y1 - y0, 1))));
    ease(cam2.current, { k, x: -((x0 + x1) / 2) * k, y: -((y0 + y1) / 2) * k + (TOP - BOTTOM) / 2 });
  };

  const zoomBy = (factor: number, px?: number, py?: number) => {
    const { w, h } = size.current;
    if (state.current.mode === '3d') {
      cam3.current.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cam3.current.zoom * factor));
    } else {
      const c = cam2.current;
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.k * factor));
      const ax = (px ?? w / 2) - w / 2;
      const ay = (py ?? h / 2) - h / 2;
      cam2.current = { k, x: ax - ((ax - c.x) / c.k) * k, y: ay - ((ay - c.y) / c.k) * k };
    }
    spinPausedUntil.current = performance.now() + 2500;
    requestDraw();
  };

  // Build the simulation once.
  useEffect(() => {
    const s = forceSimulation<GraphNode>([], mode === '3d' ? 3 : 2)
      .force('link', forceLink([]).id((n: GraphNode) => n.id).distance(82).strength(0.45))
      .force('charge', forceManyBody().strength(-240).distanceMax(600))
      .force('center', forceCenter(0, 0, 0))
      .force('x', forceX(0).strength((n: GraphNode) => (n.degree ? 0.035 : 0.2)))
      .force('y', forceY(0).strength((n: GraphNode) => (n.degree ? 0.035 : 0.2)))
      .force('z', forceZ(0).strength((n: GraphNode) => (n.degree ? 0.035 : 0.2)))
      .force('collide', forceCollide((n: GraphNode) => n.r + 10 + Math.min(n.label.length * 1.6, 28)).strength(0.9))
      .on('tick', requestDraw);
    sim.current = s;
    return () => {
      s.stop();
      cancelAnimationFrame(frame.current);
      window.clearTimeout(resumeTimer.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Feed it the visible graph, keeping the positions of nodes it already had.
  useEffect(() => {
    const s = sim.current;
    if (!s) return;
    const degree = new Map<string, number>();
    for (const [a, b] of visible.edges) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    const known = nodesById.current;
    const nodes: GraphNode[] = [];
    let added = 0;
    for (const id of visible.ids) {
      const info = full.nodes.get(id)!;
      const d = degree.get(id) ?? 0;
      let n = known.get(id);
      if (!n) {
        n = { id, label: info.label, ghost: info.ghost, degree: d, r: 0 };
        const neighbour = visible.edges.find(([a, b]) => a === id || b === id);
        const anchor = neighbour && known.get(neighbour[0] === id ? neighbour[1] : neighbour[0]);
        const u = Math.random() * Math.PI * 2;
        const v = Math.acos(2 * Math.random() - 1);
        const dist = anchor ? 30 : 60 + Math.random() * 120;
        n.x = (anchor?.x ?? 0) + Math.sin(v) * Math.cos(u) * dist;
        n.y = (anchor?.y ?? 0) + Math.sin(v) * Math.sin(u) * dist;
        n.z = (anchor?.z ?? 0) + Math.cos(v) * dist;
        known.set(id, n);
        added++;
      }
      n.label = info.label;
      n.ghost = info.ghost;
      n.degree = d;
      n.r = Math.min(13, 4 + Math.sqrt(d) * 2);
      nodes.push(n);
    }
    const links: GraphLink[] = visible.edges.map(([a, b]) => ({ source: a, target: b }));
    s.nodes(nodes);
    s.force('link')!.links(links);
    view.current = { nodes, links };

    if (!fitted.current) {
      // Settle the first layout off screen so the graph opens composed, not exploding.
      s.alpha(1).stop();
      s.tick(260);
      fitted.current = true;
      fit();
      s.alpha(0.05).restart();
    } else {
      s.alpha(added ? 0.5 : 0.25).restart();
    }
    requestDraw();
  }, [visible, full]); // eslint-disable-line react-hooks/exhaustive-deps

  // Switching 2D and 3D re-runs the layout in that many dimensions, then re-frames it.
  const firstMode = useRef(true);
  useEffect(() => {
    if (firstMode.current) {
      firstMode.current = false;
      return;
    }
    const s = sim.current;
    if (!s) return;
    if (mode === '3d') for (const n of view.current.nodes) n.z = (Math.random() - 0.5) * 160;
    s.numDimensions(mode === '3d' ? 3 : 2);
    s.alpha(1).stop();
    s.tick(160);
    fit();
    s.alpha(0.08).restart();
    intro.current = performance.now();
    requestDraw();
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(requestDraw, [active, query, spin]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scope changes re-frame the graph.
  const firstScope = useRef(true);
  useEffect(() => {
    if (firstScope.current) {
      firstScope.current = false;
      return;
    }
    const t = window.setTimeout(() => fit(true), 450);
    return () => window.clearTimeout(t);
  }, [scope, depth, showGhosts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Canvas size follows its box.
  useEffect(() => {
    const el = wrap.current!;
    const c = canvas.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const first = !size.current.w;
      size.current = { w: r.width, h: r.height, dpr };
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.style.width = `${r.width}px`;
      c.style.height = `${r.height}px`;
      if (first) fit();
      draw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Theme, accent and paper tone changes re-colour the graph.
  useEffect(() => {
    const refresh = () => {
      palette.current = null;
      requestDraw();
    };
    const mo = new MutationObserver(refresh);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-surface', 'style', 'class'] });
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', refresh);
    return () => {
      mo.disconnect();
      mq.removeEventListener('change', refresh);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ pointer: hover, drag, orbit, pan, zoom, pinch

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** The front-most node under a screen point. */
  const hit = (x: number, y: number): GraphNode | null => {
    let best: GraphNode | null = null;
    let bestDepth = Infinity;
    for (const [n, pr] of projected.current) {
      if (Math.hypot(pr.sx - x, pr.sy - y) <= Math.max(pr.sr, 4) + 5 && pr.depth < bestDepth) {
        best = n;
        bestDepth = pr.depth;
      }
    }
    return best;
  };

  /** Moves a dragged node to follow the pointer, at its own depth in 3D. */
  const placeAt = (n: GraphNode, x: number, y: number) => {
    const { w, h } = size.current;
    if (state.current.mode === '2d') {
      const { x: cx, y: cy, k } = cam2.current;
      n.fx = (x - w / 2 - cx) / k;
      n.fy = (y - h / 2 - cy) / k;
      return;
    }
    const c = cam3.current;
    const [, , rz] = rotate(n.x ?? 0, n.y ?? 0, n.z ?? 0);
    const s = c.focal / Math.max(c.focal * 0.15, c.focal + rz);
    const rx = (x - w / 2 - c.x) / (s * c.zoom);
    const ry = (y - (h + TOP - BOTTOM) / 2 - c.y) / (s * c.zoom);
    // The inverse of a rotation is its transpose.
    const m = c.m;
    n.fx = m[0] * rx + m[3] * ry + m[6] * rz;
    n.fy = m[1] * rx + m[4] * ry + m[7] * rz;
    n.fz = m[2] * rx + m[5] * ry + m[8] * rz;
  };

  const showCard = (n: GraphNode | null) => {
    setCard(n ? { label: n.label, degree: n.degree, ghost: n.ghost, current: n.id === state.current.active } : null);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    canvas.current!.setPointerCapture(e.pointerId);
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const g = gesture.current;
      if (g?.kind === 'drag') g.node.fx = g.node.fy = g.node.fz = null;
      gesture.current = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) };
      return;
    }
    const n = hit(pt.x, pt.y);
    if (n) {
      gesture.current = { kind: 'drag', node: n, startX: pt.x, startY: pt.y, moved: false };
      hover.current = n;
      showCard(n);
    } else {
      const pan = state.current.mode === '2d' || e.shiftKey || e.button === 2;
      gesture.current = { kind: 'turn', lastX: pt.x, lastY: pt.y, pan };
    }
    requestDraw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = local(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, pt);
    const g = gesture.current;
    if (!g) {
      const n = hit(pt.x, pt.y);
      if (n !== hover.current) {
        hover.current = n;
        showCard(n);
        canvas.current!.style.cursor = n ? 'pointer' : 'grab';
        requestDraw();
      }
      return;
    }
    if (g.kind === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.dist > 0) zoomBy(dist / g.dist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      g.dist = dist;
    } else if (g.kind === 'drag') {
      if (!g.moved && Math.hypot(pt.x - g.startX, pt.y - g.startY) < 4) return;
      if (!g.moved) {
        g.moved = true;
        sim.current?.alphaTarget(0.3).restart();
      }
      placeAt(g.node, pt.x, pt.y);
    } else if (g.kind === 'turn') {
      const dx = pt.x - g.lastX;
      const dy = pt.y - g.lastY;
      g.lastX = pt.x;
      g.lastY = pt.y;
      if (g.pan) {
        const c = state.current.mode === '3d' ? cam3.current : cam2.current;
        c.x += dx;
        c.y += dy;
      } else {
        turn(dx * 0.006, dy * 0.006);
      }
      spinPausedUntil.current = performance.now() + 2500;
      canvas.current!.style.cursor = 'grabbing';
      requestDraw();
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.kind === 'drag') {
      g.node.fx = g.node.fy = g.node.fz = null;
      sim.current?.alphaTarget(0);
      if (!g.moved && e.type === 'pointerup') {
        if (g.node.ghost) onOpenMissing(g.node.label);
        else onOpen(g.node.id);
      }
    }
    gesture.current = null;
    canvas.current!.style.cursor = hover.current ? 'pointer' : 'grab';
    if (e.pointerType !== 'mouse') {
      hover.current = null;
      showCard(null);
    }
    spinPausedUntil.current = performance.now() + 2500;
    requestDraw();
  };

  // Wheel zoom needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const c = canvas.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const noteCount = [...visible.ids].filter((id) => !full.nodes.get(id)!.ghost).length;
  const ghostCount = visible.ids.size - noteCount;
  const localUnavailable = scope === 'local' && (!active || !full.nodes.has(active));

  return (
    <div className={`graph-view graph-${mode}`}>
      <div className="graph-canvas" ref={wrap}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={`Graph of ${noteCount} notes and ${visible.edges.length} links. Use the note list or Ctrl+O to open notes by keyboard.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onContextMenu={(e) => e.preventDefault()}
          onPointerLeave={(e) => {
            if (!gesture.current && hover.current) {
              hover.current = null;
              showCard(null);
              requestDraw();
            }
            if (e.pointerType === 'mouse') pointers.current.delete(e.pointerId);
          }}
        />

        {card && (
          <div className="graph-card" ref={cardEl} aria-hidden="true" style={{ visibility: 'hidden' }}>
            <span className="graph-card-name">{card.label}</span>
            <span className="graph-card-meta">
              {card.ghost
                ? 'Not written yet · click to create'
                : `${card.degree} ${card.degree === 1 ? 'link' : 'links'}${card.current ? ' · open now' : ' · click to open'}`}
            </span>
          </div>
        )}

        {notes.length === 0 ? (
          <p className="graph-empty">No notes yet.</p>
        ) : localUnavailable ? (
          <p className="graph-empty">Open a note to see what links to it.</p>
        ) : full.edges.length === 0 ? (
          <p className="graph-empty">
            No links yet. Type <kbd>[[</kbd> in a note to link another one, and the lines show up here.
          </p>
        ) : null}
      </div>

      <div className="graph-bar" role="toolbar" aria-label="Graph options">
        <div className="graph-seg" role="group" aria-label="Dimensions">
          {(['2d', '3d'] as const).map((m) => (
            <button key={m} type="button" className={mode === m ? 'active' : undefined} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m.toUpperCase()}
            </button>
          ))}
        </div>
        <span className="graph-bar-sep" aria-hidden="true" />
        <div className="graph-seg" role="group" aria-label="Graph scope">
          <button type="button" className={scope === 'all' ? 'active' : undefined} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
            Whole vault
          </button>
          <button
            type="button"
            className={scope === 'local' ? 'active' : undefined}
            aria-pressed={scope === 'local'}
            onClick={() => setScope('local')}
            title={active ? `Notes linked to “${noteName(active)}”` : 'Open a note first'}
          >
            This note
          </button>
        </div>
        {scope === 'local' && (
          <div className="graph-seg" role="group" aria-label="Link depth">
            {([1, 2] as const).map((d) => (
              <button key={d} type="button" className={depth === d ? 'active' : undefined} aria-pressed={depth === d} onClick={() => setDepth(d)} title={`${d} ${d === 1 ? 'link' : 'links'} away`}>
                {d === 1 ? 'Direct' : '2 steps'}
              </button>
            ))}
          </div>
        )}
        <span className="graph-bar-sep" aria-hidden="true" />
        <button
          type="button"
          className={`graph-chip ${showGhosts ? 'active' : ''}`}
          aria-pressed={showGhosts}
          onClick={() => setShowGhosts(!showGhosts)}
          title="Show links to notes that have not been written yet"
        >
          <span className="graph-chip-dot" aria-hidden="true" />
          Unwritten
        </button>
        <div className="graph-search">
          <Icon name="search" size={14} />
          <input type="search" value={query} placeholder="Find a note" aria-label="Highlight notes by name" onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>

      <div className="graph-zoom" role="group" aria-label="View">
        {mode === '3d' && (
          <button
            type="button"
            className={spin ? 'active' : undefined}
            aria-pressed={spin}
            onClick={() => setSpin(!spin)}
            aria-label={spin ? 'Stop turning' : 'Turn slowly'}
            title={spin ? 'Stop turning' : 'Turn slowly'}
          >
            <Icon name="orbit" size={15} />
          </button>
        )}
        <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in">
          <Icon name="plus" size={15} />
        </button>
        <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out" title="Zoom out">
          <Icon name="minus" size={15} />
        </button>
        <button type="button" onClick={() => fit(true)} aria-label="Fit graph to view" title="Fit to view">
          <Icon name="maximize" size={15} />
        </button>
      </div>

      <div className="graph-legend tabular" aria-hidden="true">
        <span>
          {noteCount} {noteCount === 1 ? 'note' : 'notes'} · {visible.edges.length} {visible.edges.length === 1 ? 'link' : 'links'}
          {ghostCount > 0 && <> · {ghostCount} unwritten</>}
        </span>
        <span className="graph-legend-hint">{mode === '3d' ? 'Drag to turn · Shift+drag to pan · Scroll to zoom' : 'Drag to pan · Scroll to zoom'}</span>
      </div>
    </div>
  );
}
