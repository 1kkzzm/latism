/** The parts of d3-force-3d (which ships no types) that the vault graph uses. Same API as d3-force, plus z. */
declare module 'd3-force-3d' {
  export interface SimNode {
    index?: number;
    x?: number;
    y?: number;
    z?: number;
    vx?: number;
    vy?: number;
    vz?: number;
    fx?: number | null;
    fy?: number | null;
    fz?: number | null;
  }

  export interface Simulation<N extends SimNode> {
    nodes(): N[];
    nodes(nodes: N[]): this;
    numDimensions(): number;
    numDimensions(n: 1 | 2 | 3): this;
    alpha(): number;
    alpha(alpha: number): this;
    alphaTarget(target: number): this;
    alphaDecay(decay: number): this;
    velocityDecay(decay: number): this;
    force(name: string): Force | undefined;
    force(name: string, force: Force | null): this;
    tick(iterations?: number): this;
    restart(): this;
    stop(): this;
    on(type: string, listener: (() => void) | null): this;
  }

  /** A force; its configuration methods chain and are loosely typed here. */
  export interface Force {
    (alpha: number): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [method: string]: any;
  }

  export function forceSimulation<N extends SimNode>(nodes?: N[], numDimensions?: 1 | 2 | 3): Simulation<N>;
  export function forceLink(links?: unknown[]): Force;
  export function forceManyBody(): Force;
  export function forceCenter(x?: number, y?: number, z?: number): Force;
  export function forceCollide(radius?: number | ((node: never) => number)): Force;
  export function forceX(x?: number): Force;
  export function forceY(y?: number): Force;
  export function forceZ(z?: number): Force;
}
