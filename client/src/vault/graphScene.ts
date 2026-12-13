import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DynamicDrawUsage,
  Fog,
  Group,
  HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshStandardMaterial,
  NormalBlending,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Quaternion,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export type Rgb = [number, number, number];

/** A node as the scene needs it: a position from the layout and a radius. */
export interface SceneNode {
  x?: number;
  y?: number;
  z?: number;
  r: number;
  ghost: boolean;
}

/** How one node is drawn this frame. */
export interface NodeLook {
  color: Rgb;
  /** Accent halo behind it (hover, current note, search match). */
  halo: boolean;
}

/** Where a node landed on screen. */
export interface ScreenPoint {
  sx: number;
  sy: number;
  sr: number;
  /** 0 nearest to 1 farthest. */
  fog: number;
  depth: number;
}

export interface SceneTheme {
  ground: Rgb;
  edge: Rgb;
  accent: Rgb;
  dark: boolean;
}

const FOV = 42;
const MAX_NODES = 4096;
const tmpM = new Matrix4();
const tmpV = new Vector3();
const tmpQ = new Quaternion();
const Y = new Vector3(0, 1, 0);
const X = new Vector3(1, 0, 0);

const color = (c: Rgb) => new Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, SRGBColorSpace);

/** A soft round texture, for the dot lattice and the accent halo. */
function radialTexture(stops: [number, string][]): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, col] of stops) grad.addColorStop(at, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/**
 * The vault graph in WebGL: lit spheres for notes, lines for links, a lattice of dots that turns with
 * them, fog for depth and, in the dark appearance, a soft bloom. The layout and the labels live in
 * GraphView; this only draws and answers where things are on screen.
 */
export class GraphScene {
  private renderer: WebGLRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private scene = new Scene();
  private camera = new PerspectiveCamera(FOV, 1, 1, 20000);
  /** Everything that turns with the view. */
  private world = new Group();
  private notes: InstancedMesh;
  private ghosts: InstancedMesh;
  private lines: LineSegments;
  private linePos = new Float32Array(MAX_NODES * 6);
  private lineCol = new Float32Array(MAX_NODES * 6);
  private lattice: Points | null = null;
  private halos: Sprite[] = [];
  private haloTexture = radialTexture([
    [0, 'rgba(255,255,255,0.9)'],
    [0.35, 'rgba(255,255,255,0.35)'],
    [1, 'rgba(255,255,255,0)'],
  ]);
  private dotTexture = radialTexture([
    [0, 'rgba(255,255,255,1)'],
    [0.5, 'rgba(255,255,255,0.9)'],
    [1, 'rgba(255,255,255,0)'],
  ]);
  private theme: SceneTheme = { ground: [255, 255, 255], edge: [196, 198, 192], accent: [47, 79, 179], dark: false };
  private size = { w: 1, h: 1 };
  private radius = 200;
  /** Camera distance at zoom 1, set by fit(). */
  private baseDistance = 600;
  zoom = 1;
  private pan = new Vector2();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = SRGBColorSpace;

    this.scene.add(this.world);
    this.scene.add(this.camera);
    this.scene.add(new HemisphereLight(0xffffff, 0x8a8f99, 1.15));
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(-0.6, 0.8, 1); // upper left, from the viewer's side
    this.camera.add(key);

    const sphere = new SphereGeometry(1, 28, 18);
    this.notes = new InstancedMesh(sphere, new MeshStandardMaterial({ roughness: 0.42, metalness: 0.08 }), MAX_NODES);
    this.notes.instanceMatrix.setUsage(DynamicDrawUsage);
    this.notes.count = 0;
    this.ghosts = new InstancedMesh(
      sphere,
      new MeshStandardMaterial({ roughness: 0.6, transparent: true, opacity: 0.32, depthWrite: false }),
      MAX_NODES,
    );
    this.ghosts.instanceMatrix.setUsage(DynamicDrawUsage);
    this.ghosts.count = 0;
    // Instance colours need the attribute to exist before the first frame.
    this.notes.setColorAt(0, new Color());
    this.ghosts.setColorAt(0, new Color());

    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.linePos, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute('color', new BufferAttribute(this.lineCol, 3).setUsage(DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.lines = new LineSegments(geo, new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
    this.world.add(this.lines, this.ghosts, this.notes);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new Vector2(256, 256), 0.42, 0.5, 0.25);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    // A slight tilt so the first view already reads as 3D.
    this.world.quaternion.setFromAxisAngle(X, 0.42).multiply(tmpQ.setFromAxisAngle(Y, -0.6));
  }

  resize(w: number, h: number, dpr: number) {
    this.size = { w, h };
    this.renderer.setPixelRatio(Math.min(dpr, 2));
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(Math.min(dpr, 2));
    this.composer.setSize(w, h);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }

  setTheme(theme: SceneTheme) {
    this.theme = theme;
    const ground = color(theme.ground);
    this.scene.background = ground;
    this.scene.fog = new Fog(ground, 1, 2);
    this.bloom.enabled = theme.dark;
    for (const h of this.halos) {
      const m = h.material as SpriteMaterial;
      m.color = color(theme.accent);
      m.blending = theme.dark ? AdditiveBlending : NormalBlending;
    }
    if (this.lattice) (this.lattice.material as PointsMaterial).color = color(theme.edge);
  }

  /** Turns the view about the screen axes, like rolling a ball: right turns the front right, down turns it down. */
  turn(dx: number, dy: number) {
    tmpQ.setFromAxisAngle(Y, dx);
    this.world.quaternion.premultiply(tmpQ);
    tmpQ.setFromAxisAngle(X, dy);
    this.world.quaternion.premultiply(tmpQ);
    this.world.quaternion.normalize();
  }

  panBy(dx: number, dy: number) {
    const perPixel = (2 * this.distance() * Math.tan((FOV * Math.PI) / 360)) / this.size.h;
    this.pan.x -= dx * perPixel;
    this.pan.y += dy * perPixel;
  }

  private distance() {
    return this.baseDistance / this.zoom;
  }

  /** Frames a graph of this radius, and rebuilds the dot lattice around it. */
  fit(radius: number) {
    this.radius = Math.max(40, radius);
    const half = (FOV * Math.PI) / 360;
    const fitH = this.radius / Math.sin(half);
    const fitW = this.radius / Math.sin(Math.atan(Math.tan(half) * this.camera.aspect));
    this.baseDistance = Math.max(fitH, fitW) * 1.02;
    this.buildLattice();
  }

  resetView() {
    this.zoom = 1;
    this.pan.set(0, 0);
  }

  /** Pan and zoom, for easing from GraphView. */
  get view() {
    return { zoom: this.zoom, px: this.pan.x, py: this.pan.y };
  }

  set view(v: { zoom: number; px: number; py: number }) {
    this.zoom = v.zoom;
    this.pan.set(v.px, v.py);
  }

  private buildLattice() {
    if (this.lattice) {
      this.world.remove(this.lattice);
      this.lattice.geometry.dispose();
    }
    const n = 9;
    const L = this.radius * 1.4;
    const step = (2 * L) / (n - 1);
    const pts = new Float32Array(n * n * n * 3);
    let i = 0;
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) for (let c = 0; c < n; c++) {
      pts[i++] = -L + a * step;
      pts[i++] = -L + b * step;
      pts[i++] = -L + c * step;
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pts, 3));
    const mat = new PointsMaterial({
      size: this.radius * 0.018,
      map: this.dotTexture,
      color: color(this.theme.edge),
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.lattice = new Points(geo, mat);
    this.world.add(this.lattice);
  }

  private haloAt(i: number): Sprite {
    while (this.halos.length <= i) {
      const s = new Sprite(
        new SpriteMaterial({
          map: this.haloTexture,
          color: color(this.theme.accent),
          transparent: true,
          depthWrite: false,
          blending: this.theme.dark ? AdditiveBlending : NormalBlending,
          opacity: 0.55,
        }),
      );
      this.world.add(s);
      this.halos.push(s);
    }
    return this.halos[i];
  }

  /**
   * Draws a frame and reports where every node landed on screen. `grow` scales nodes in when the view opens.
   */
  frame<N extends SceneNode>(
    nodes: N[],
    edges: { source: N; target: N; color: Rgb }[],
    look: (n: N) => NodeLook,
    grow: number,
  ): Map<N, ScreenPoint> {
    const { w, h } = this.size;
    const dist = this.distance();
    this.camera.position.set(this.pan.x, this.pan.y, dist);
    this.camera.lookAt(this.pan.x, this.pan.y, 0);
    this.camera.updateMatrixWorld();
    const fog = this.scene.fog as Fog;
    fog.near = dist - this.radius * 0.4;
    fog.far = dist + this.radius * 2.2;
    this.world.updateMatrixWorld();

    let ni = 0;
    let gi = 0;
    let hi = 0;
    const c = new Color();
    for (const n of nodes) {
      const s = Math.max(0.001, n.r * grow);
      tmpM.makeScale(s, s, s).setPosition(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      const l = look(n);
      c.setRGB(l.color[0] / 255, l.color[1] / 255, l.color[2] / 255, SRGBColorSpace);
      if (n.ghost) {
        this.ghosts.setMatrixAt(gi, tmpM);
        this.ghosts.setColorAt(gi++, c);
      } else {
        this.notes.setMatrixAt(ni, tmpM);
        this.notes.setColorAt(ni++, c);
      }
      if (l.halo) {
        const sp = this.haloAt(hi++);
        sp.visible = true;
        sp.position.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
        const hs = (n.r + 9) * 2.6 * grow;
        sp.scale.set(hs, hs, 1);
      }
    }
    for (let i = hi; i < this.halos.length; i++) this.halos[i].visible = false;
    this.notes.count = ni;
    this.ghosts.count = gi;
    this.notes.instanceMatrix.needsUpdate = true;
    this.ghosts.instanceMatrix.needsUpdate = true;
    if (this.notes.instanceColor) this.notes.instanceColor.needsUpdate = true;
    if (this.ghosts.instanceColor) this.ghosts.instanceColor.needsUpdate = true;

    const count = Math.min(edges.length, MAX_NODES);
    for (let i = 0; i < count; i++) {
      const e = edges[i];
      const o = i * 6;
      this.linePos[o] = e.source.x ?? 0;
      this.linePos[o + 1] = e.source.y ?? 0;
      this.linePos[o + 2] = e.source.z ?? 0;
      this.linePos[o + 3] = e.target.x ?? 0;
      this.linePos[o + 4] = e.target.y ?? 0;
      this.linePos[o + 5] = e.target.z ?? 0;
      c.setRGB(e.color[0] / 255, e.color[1] / 255, e.color[2] / 255, SRGBColorSpace);
      this.lineCol[o] = this.lineCol[o + 3] = c.r;
      this.lineCol[o + 1] = this.lineCol[o + 4] = c.g;
      this.lineCol[o + 2] = this.lineCol[o + 5] = c.b;
    }
    const geo = this.lines.geometry;
    geo.setDrawRange(0, count * 2);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeBoundingSphere();

    if (this.theme.dark) this.composer.render();
    else this.renderer.render(this.scene, this.camera);

    // Where each node is on screen, for labels, hit testing and the hover card.
    const out = new Map<N, ScreenPoint>();
    const tanHalf = Math.tan((FOV * Math.PI) / 360);
    const near = dist - this.radius;
    const span = this.radius * 2;
    for (const n of nodes) {
      tmpV.set(n.x ?? 0, n.y ?? 0, n.z ?? 0).applyMatrix4(this.world.matrixWorld);
      const d = tmpV.distanceTo(this.camera.position);
      tmpV.project(this.camera);
      out.set(n, {
        sx: ((tmpV.x + 1) / 2) * w,
        sy: ((1 - tmpV.y) / 2) * h,
        sr: ((n.r * grow) / (d * tanHalf)) * (h / 2),
        fog: Math.max(0, Math.min(1, (d - near) / span)),
        depth: d,
      });
    }
    return out;
  }

  /** The layout position under a screen point, at the depth of the given node (for dragging it). */
  toLayout(sx: number, sy: number, n: SceneNode): { x: number; y: number; z: number } {
    const { w, h } = this.size;
    tmpV.set(n.x ?? 0, n.y ?? 0, n.z ?? 0).applyMatrix4(this.world.matrixWorld).project(this.camera);
    tmpV.set((sx / w) * 2 - 1, -(sy / h) * 2 + 1, tmpV.z).unproject(this.camera);
    this.world.worldToLocal(tmpV);
    return { x: tmpV.x, y: tmpV.y, z: tmpV.z };
  }

  dispose() {
    this.notes.geometry.dispose();
    (this.notes.material as MeshStandardMaterial).dispose();
    (this.ghosts.material as MeshStandardMaterial).dispose();
    this.lines.geometry.dispose();
    (this.lines.material as LineBasicMaterial).dispose();
    if (this.lattice) {
      this.lattice.geometry.dispose();
      (this.lattice.material as PointsMaterial).dispose();
    }
    for (const s of this.halos) (s.material as SpriteMaterial).dispose();
    this.haloTexture.dispose();
    this.dotTexture.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}

/** Whether this browser can draw WebGL at all. */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    const ctx = c.getContext('webgl2') ?? c.getContext('webgl');
    // Give the test context back at once: browsers allow few at a time (iOS Safari especially).
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(ctx);
  } catch {
    return false;
  }
}

