import { useEffect, useMemo, useRef, useState } from 'react';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import type { NoteLink } from '../api';
import { Icon } from '../components/Icon';
import { isNote, noteName } from './links';

type Scope = 'all' | 'local';

interface GraphNode extends SimulationNodeDatum {
  id: string;
  label: string;
  /** A note that exists, or a [[link]] to a note nobody has written yet. */
  ghost: boolean;
  degree: number;
  r: number;
}
type GraphLink = SimulationLinkDatum<GraphNode> & { source: GraphNode | string; target: GraphNode | string };

interface Palette {
  node: string;
  ghost: string;
  edge: string;
  accent: string;
  label: string;
  text2: string;
  halo: string;
  font: string;
}

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;

function readPalette(el: Element): Palette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    node: v('--text-2', '#565a62'),
    ghost: v('--text-3', '#686c74'),
    edge: v('--line-strong', '#c4c6c0'),
    accent: v('--accent', '#2f4fb3'),
    label: v('--text', '#16181d'),
    text2: v('--text-2', '#565a62'),
    halo: v('--surface', '#ffffff'),
    font: v('--font', 'system-ui, sans-serif'),
  };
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

/**
 * The vault's notes as a force-directed graph, drawn on a canvas: one dot per note, one line per link.
 * Hover shows a note's neighbours, a click opens it, drag moves it, the wheel or a pinch zooms.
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
  const [scope, setScope] = useStoredState<Scope>('latism:vault:graph-scope', 'all');
  const [depth, setDepth] = useStoredState<1 | 2>('latism:vault:graph-depth', 1);
  const [showGhosts, setShowGhosts] = useStoredState('latism:vault:graph-ghosts', true);
  const [query, setQuery] = useState('');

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
          if (l.by !== 'wiki' || /\.[a-z0-9]{2,5}$/i.test(l.target) && !/\.md$/i.test(l.target)) continue;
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

  // ------------------------------------------------------------ simulation and drawing

  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sim = useRef<Simulation<GraphNode, GraphLink> | null>(null);
  const nodesById = useRef(new Map<string, GraphNode>());
  const view = useRef({ nodes: [] as GraphNode[], links: [] as GraphLink[] });
  const cam = useRef({ x: 0, y: 0, k: 1 });
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const hover = useRef<GraphNode | null>(null);
  const palette = useRef<Palette | null>(null);
  const frame = useRef(0);
  const fitted = useRef(false);
  const intro = useRef(performance.now());
  const state = useRef({ active, query: '' });
  state.current = { active, query: query.trim().toLowerCase() };

  const draw = () => {
    frame.current = 0;
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const { w, h, dpr } = size.current;
    const { x, y, k } = cam.current;
    const p = (palette.current ??= readPalette(c));
    const { nodes, links: edges } = view.current;
    const hov = hover.current;
    const { active: current, query: q } = state.current;

    // Nodes grow in when the view opens.
    const t = Math.min(1, (performance.now() - intro.current) / 520);
    const grow = 1 - Math.pow(1 - t, 3);
    if (t < 1) requestDraw();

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

    // A dot grid, like squared paper, that pans and zooms with the graph.
    let step = 32 * k;
    while (step < 18) step *= 2;
    while (step > 56) step /= 2;
    const ox = (((w / 2 + x) % step) + step) % step;
    const oy = (((h / 2 + y) % step) + step) % step;
    ctx.fillStyle = p.edge;
    ctx.globalAlpha = 0.55;
    for (let gx = ox; gx < w; gx += step) {
      for (let gy = oy; gy < h; gy += step) ctx.fillRect(gx - 0.5, gy - 0.5, 1, 1);
    }

    ctx.translate(w / 2 + x, h / 2 + y);
    ctx.scale(k, k);
    ctx.lineCap = 'round';

    for (const l of edges) {
      const s = l.source as GraphNode;
      const tg = l.target as GraphNode;
      const lit = hov && (s === hov || tg === hov);
      ctx.globalAlpha = (focus && !lit ? 0.12 : lit ? 0.95 : 0.75) * grow;
      ctx.strokeStyle = lit ? p.accent : p.edge;
      ctx.lineWidth = (lit ? 1.6 : 1) / k;
      if (s.ghost || tg.ghost) ctx.setLineDash([3 / k, 3 / k]);
      ctx.beginPath();
      ctx.moveTo(s.x!, s.y!);
      ctx.lineTo(tg.x!, tg.y!);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (const n of nodes) {
      const isCurrent = n.id === current;
      const lit = n === hov || isCurrent || (matches?.has(n) ?? false);
      const dim = focus && !focus.has(n) && !isCurrent;
      const r = n.r * grow;
      if (lit) {
        // A soft halo behind the focused note.
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = p.accent;
        ctx.beginPath();
        ctx.arc(n.x!, n.y!, r + 7 / Math.max(k, 0.7), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = dim ? 0.2 : 1;
      ctx.beginPath();
      ctx.arc(n.x!, n.y!, r, 0, Math.PI * 2);
      if (n.ghost) {
        ctx.fillStyle = p.halo;
        ctx.fill();
        ctx.lineWidth = 1.2 / k;
        ctx.strokeStyle = lit ? p.accent : p.ghost;
        ctx.stroke();
      } else {
        // Ink weight follows connectedness: hubs darkest, leaves lightest.
        ctx.fillStyle = lit ? p.accent : n.degree >= 5 ? p.label : n.degree <= 1 ? p.ghost : p.node;
        ctx.fill();
      }
      if (isCurrent) {
        ctx.lineWidth = 1.5 / k;
        ctx.strokeStyle = p.accent;
        ctx.beginPath();
        ctx.arc(n.x!, n.y!, r + 3.5 / k + 1, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Labels: every one once zoomed in or on a small vault, otherwise only those in focus.
    const fontPx = 12 / k; // always 12px on screen
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    // Labels appear as you zoom in; a small vault shows them sooner.
    const from = nodes.length <= 40 ? 0.6 : 0.95;
    const fade = Math.max(0, Math.min(1, (k - from) / 0.3));
    for (const n of nodes) {
      const inFocus = focus ? focus.has(n) : false;
      const strong = n === hov || n.id === current || inFocus;
      // Hubs keep their names even zoomed out, so the map stays readable.
      const a = strong ? 1 : n.degree >= 5 && !n.ghost ? Math.max(fade, 0.85) : fade;
      if (a <= 0.02) continue;
      ctx.globalAlpha = (focus && !inFocus && n.id !== current ? 0.25 : a) * grow;
      ctx.font = `${strong ? 600 : 400} ${fontPx}px ${p.font}`;
      const ty = n.y! + n.r + 5 / k;
      ctx.lineWidth = 3.5 / k;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(n.label, n.x!, ty);
      ctx.fillStyle = n.ghost ? p.ghost : strong ? p.label : p.text2;
      ctx.fillText(n.label, n.x!, ty);
    }
    ctx.globalAlpha = 1;
  };

  const requestDraw = () => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  };

  const fit = (animate = false) => {
    const { nodes } = view.current;
    const { w, h } = size.current;
    if (!nodes.length || !w || !h) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, n.x! - n.r);
      y0 = Math.min(y0, n.y! - n.r);
      x1 = Math.max(x1, n.x! + n.r);
      y1 = Math.max(y1, n.y! + n.r + 18);
    }
    const pad = 40;
    const top = 52; // room for the options bar
    const bottom = 36; // and the legend
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((w - pad * 2) / Math.max(x1 - x0, 1), (h - top - bottom) / Math.max(y1 - y0, 1), 2)));
    const target = { k, x: -((x0 + x1) / 2) * k, y: -((y0 + y1) / 2) * k + (top - bottom) / 2 };
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cam.current = target;
      requestDraw();
      return;
    }
    const from = { ...cam.current };
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 280);
      const e = 1 - Math.pow(1 - t, 3);
      cam.current = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e };
      draw();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  // Build the simulation once.
  useEffect(() => {
    const s = forceSimulation<GraphNode, GraphLink>([])
      .force('link', forceLink<GraphNode, GraphLink>([]).id((n) => n.id).distance(82).strength(0.45))
      .force('charge', forceManyBody<GraphNode>().strength(-240).distanceMax(600))
      .force('center', forceCenter(0, 0))
      .force('x', forceX<GraphNode>(0).strength(0.035))
      .force('y', forceY<GraphNode>(0).strength(0.035))
      .force('collide', forceCollide<GraphNode>((n) => n.r + 10 + Math.min(n.label.length * 1.6, 28)).strength(0.9))
      .on('tick', requestDraw);
    sim.current = s;
    return () => {
      s.stop();
      cancelAnimationFrame(frame.current);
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
        const angle = Math.random() * Math.PI * 2;
        const dist = anchor ? 30 : 60 + Math.random() * 120;
        n.x = (anchor?.x ?? 0) + Math.cos(angle) * dist;
        n.y = (anchor?.y ?? 0) + Math.sin(angle) * dist;
        known.set(id, n);
        added++;
      }
      n.label = info.label;
      n.ghost = info.ghost;
      n.degree = d;
      n.r = Math.min(12, 3.5 + Math.sqrt(d) * 1.8);
      nodes.push(n);
    }
    const links: GraphLink[] = visible.edges.map(([a, b]) => ({ source: a, target: b }));
    view.current = { nodes, links: links as GraphLink[] };
    s.nodes(nodes);
    (s.force('link') as ReturnType<typeof forceLink<GraphNode, GraphLink>>).links(links);
    view.current.links = links;

    if (!fitted.current) {
      // Settle the first layout off screen so the graph opens composed, not exploding.
      s.alpha(1).stop();
      for (let i = 0; i < 220; i++) s.tick();
      fitted.current = true;
      fit();
      s.alpha(0.05).restart();
    } else {
      s.alpha(added ? 0.5 : 0.25).restart();
    }
    requestDraw();
  }, [visible, full]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(requestDraw, [active, query]); // eslint-disable-line react-hooks/exhaustive-deps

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
      size.current = { w: r.width, h: r.height, dpr };
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.style.width = `${r.width}px`;
      c.style.height = `${r.height}px`;
      draw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Theme, accent and paper tone changes re-colour the graph.
  useEffect(() => {
    const mo = new MutationObserver(() => {
      palette.current = null;
      requestDraw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-surface', 'style', 'class'] });
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => {
      palette.current = null;
      requestDraw();
    };
    mq.addEventListener('change', onScheme);
    return () => {
      mo.disconnect();
      mq.removeEventListener('change', onScheme);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ pointer: hover, drag, pan, zoom, pinch

  const toWorld = (clientX: number, clientY: number) => {
    const r = canvas.current!.getBoundingClientRect();
    const { w, h } = size.current;
    const { x, y, k } = cam.current;
    return { x: (clientX - r.left - w / 2 - x) / k, y: (clientY - r.top - h / 2 - y) / k };
  };

  const hit = (clientX: number, clientY: number): GraphNode | null => {
    const p = toWorld(clientX, clientY);
    const k = cam.current.k;
    let best: GraphNode | null = null;
    let bestD = Infinity;
    for (const n of view.current.nodes) {
      const d = Math.hypot(n.x! - p.x, n.y! - p.y);
      if (d <= n.r + 6 / k && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  };

  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    const r = canvas.current!.getBoundingClientRect();
    const { w, h } = size.current;
    const c = cam.current;
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.k * factor));
    const px = clientX - r.left - w / 2;
    const py = clientY - r.top - h / 2;
    cam.current = { k, x: px - ((px - c.x) / c.k) * k, y: py - ((py - c.y) / c.k) * k };
    requestDraw();
  };

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: 'drag'; node: GraphNode; startX: number; startY: number; moved: boolean }
    | { kind: 'pan'; lastX: number; lastY: number }
    | { kind: 'pinch'; dist: number }
    | null
  >(null);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    canvas.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const g = gesture.current;
      if (g?.kind === 'drag') {
        g.node.fx = g.node.fy = null;
      }
      gesture.current = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) };
      return;
    }
    const n = hit(e.clientX, e.clientY);
    if (n) {
      gesture.current = { kind: 'drag', node: n, startX: e.clientX, startY: e.clientY, moved: false };
      hover.current = n;
    } else {
      gesture.current = { kind: 'pan', lastX: e.clientX, lastY: e.clientY };
    }
    requestDraw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) {
      const n = hit(e.clientX, e.clientY);
      if (n !== hover.current) {
        hover.current = n;
        canvas.current!.style.cursor = n ? 'pointer' : 'grab';
        requestDraw();
      }
      return;
    }
    if (g.kind === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.dist > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / g.dist);
      g.dist = dist;
    } else if (g.kind === 'drag') {
      if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 4) return;
      if (!g.moved) {
        g.moved = true;
        sim.current?.alphaTarget(0.3).restart();
      }
      const p = toWorld(e.clientX, e.clientY);
      g.node.fx = p.x;
      g.node.fy = p.y;
    } else if (g.kind === 'pan') {
      cam.current = { ...cam.current, x: cam.current.x + e.clientX - g.lastX, y: cam.current.y + e.clientY - g.lastY };
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      canvas.current!.style.cursor = 'grabbing';
      requestDraw();
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.kind === 'drag') {
      g.node.fx = g.node.fy = null;
      sim.current?.alphaTarget(0);
      if (!g.moved && e.type === 'pointerup') {
        if (g.node.ghost) onOpenMissing(g.node.label);
        else onOpen(g.node.id);
      }
    }
    gesture.current = null;
    canvas.current!.style.cursor = hover.current ? 'pointer' : 'grab';
    if (e.pointerType !== 'mouse') hover.current = null;
    requestDraw();
  };

  // Wheel zoom needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const c = canvas.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const noteCount = [...visible.ids].filter((id) => !full.nodes.get(id)!.ghost).length;
  const ghostCount = visible.ids.size - noteCount;
  const localUnavailable = scope === 'local' && (!active || !full.nodes.has(active));

  return (
    <div className="graph-view">
      <div className="graph-controls" role="toolbar" aria-label="Graph options">
        <div className="md-mode-group" role="group" aria-label="Graph scope">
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
          <div className="md-mode-group" role="group" aria-label="Link depth">
            {([1, 2] as const).map((d) => (
              <button key={d} type="button" className={depth === d ? 'active' : undefined} aria-pressed={depth === d} onClick={() => setDepth(d)} title={`${d} ${d === 1 ? 'link' : 'links'} away`}>
                {d === 1 ? 'Direct' : '2 steps'}
              </button>
            ))}
          </div>
        )}
        <label className="graph-toggle" title="Show links to notes that have not been written yet">
          <input type="checkbox" checked={showGhosts} onChange={(e) => setShowGhosts(e.target.checked)} />
          <span>Unwritten</span>
        </label>
        <div className="graph-search">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={query}
            placeholder="Find a note"
            aria-label="Highlight notes by name"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button type="button" className="icon-btn graph-fit" onClick={() => fit(true)} aria-label="Fit graph to view" title="Fit to view">
          <Icon name="maximize" size={15} />
        </button>
      </div>

      <div className="graph-canvas" ref={wrap}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={`Graph of ${noteCount} notes and ${visible.edges.length} links. Use the note list or Ctrl+O to open notes by keyboard.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={(e) => {
            if (!gesture.current && hover.current) {
              hover.current = null;
              requestDraw();
            }
            if (e.pointerType === 'mouse') pointers.current.delete(e.pointerId);
          }}
        />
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

      <div className="graph-legend tabular" aria-hidden="true">
        {noteCount} {noteCount === 1 ? 'note' : 'notes'} · {visible.edges.length} {visible.edges.length === 1 ? 'link' : 'links'}
        {ghostCount > 0 && <> · {ghostCount} unwritten</>}
      </div>
    </div>
  );
}
