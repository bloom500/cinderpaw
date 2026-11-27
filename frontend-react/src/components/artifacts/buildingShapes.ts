/**
 * The shapes the Building dots make (Darius, 22 Nov: "macar 100 de puncte, optiunile sunt
 * matematic nelimitate"). Pure functions of (dot count, time), so they can be tested and the
 * component only moves dots toward them. Coordinates are in a 256 x 256 box; every point is
 * [x, y, depth], depth from -1 (far) to 1 (near), which sizes the dot so 3D reads as 3D.
 */

export const VIEW = 256;
export const DOTS = 140;
export type Pt = [number, number, number];
type Seg = [number, number, number, number];

const TAU = Math.PI * 2;
const C = VIEW / 2;
const GOLDEN = 2.39996; // the golden angle, radians

function rotate([x, y, z]: Pt, yaw: number, pitch: number): Pt {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  [x, z] = [x * cy + z * sy, -x * sy + z * cy];
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  [y, z] = [y * cp - z * sp, y * sp + z * cp];
  return [x, y, z];
}
// Depth is clamped: a tilt lends a tall shape (the helix) depth beyond its radius.
const place = ([x, y, z]: Pt, depthScale: number): Pt => [C + x, C + y, Math.max(-1, Math.min(1, z / depthScale))];

/** Shapes to play with while there is no outline to draw. `t` is seconds, so the 3D ones turn. */
export const LIBRARY = {
  sphere: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), a = i * GOLDEN;
    return place(rotate([Math.cos(a) * r * 78, y * 78, Math.sin(a) * r * 78], t * 0.9, 0.35), 78);
  }),
  sunflower: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const r = 8 * Math.sqrt(i), a = i * GOLDEN + t * 0.5;
    return [C + Math.cos(a) * r, C + Math.sin(a) * r, 1 - (2 * i) / n];
  }),
  helix: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const k = Math.floor(i / 2) / (n / 2), a = k * TAU * 2.2 + (i % 2) * Math.PI;
    return place(rotate([Math.cos(a) * 44, (k - 0.5) * 170, Math.sin(a) * 44], t * 1.3, 0.15), 44);
  }),
  lissajous: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const s = (i / n) * TAU;
    return [C + Math.sin(3 * s + t * 1.2) * 84, C + Math.sin(2 * s) * 70, Math.cos(3 * s + t * 1.2)];
  }),
  torus: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const u = ((i % 14) / 14) * TAU, v = (Math.floor(i / 14) / (n / 14)) * TAU;
    const ring = 58 + 24 * Math.cos(u);
    return place(rotate([ring * Math.cos(v), ring * Math.sin(v), 24 * Math.sin(u)], t * 0.7, 0.62 + Math.sin(t * 0.6) * 0.12), 82);
  }),
  rose: (n: number, t: number) => Array.from({ length: n }, (_, i): Pt => {
    const s = (i / n) * TAU, r = 84 * Math.cos(5 * s);
    return [C + Math.cos(s + t * 0.4) * r, C + Math.sin(s + t * 0.4) * r, Math.abs(Math.cos(5 * s)) * 2 - 1];
  }),
  paw: (n: number, t: number) => {
    // The cub's paw print: a palm and four toes, each a loop of dots.
    const pads: [number, number, number, number, number][] = [
      [128, 150, 40, 32, 0.34], [84, 100, 15, 19, 0.165], [112, 80, 15, 19, 0.165], [144, 80, 15, 19, 0.165], [172, 100, 15, 19, 0.165],
    ];
    const out: Pt[] = [];
    pads.forEach(([cx, cy, rx, ry, share], k) => {
      const count = k === pads.length - 1 ? n - out.length : Math.round(n * share);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU + t * 0.6 * (k % 2 ? 1 : -1);
        out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry + Math.sin(t * 2 + k) * 2, 0]);
      }
    });
    return out;
  },
} satisfies Record<string, (n: number, t: number) => Pt[]>;

export type LibraryShape = keyof typeof LIBRARY;
export const LIBRARY_ORDER: LibraryShape[] = ['sphere', 'sunflower', 'helix', 'lissajous', 'torus', 'rose', 'paw'];

const box = (x1: number, y1: number, x2: number, y2: number): Seg[] => [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]];

/** What is being built, drawn as an outline, and the blocks that fill in as lines are written. */
export interface Blueprint { segs: Seg[]; blocks: [number, number, number, number, number][] }
export const BLUEPRINTS = {
  page: {
    segs: [[40, 50, 216, 50], ...box(40, 64, 216, 124), ...box(40, 138, 94, 206), ...box(101, 138, 155, 206), ...box(162, 138, 216, 206)],
    blocks: [[40, 46, 216, 54, 4], [40, 64, 216, 124, 10], [40, 138, 94, 206, 8], [101, 138, 155, 206, 8], [162, 138, 216, 206, 8]],
  },
  app: {
    segs: [...box(36, 48, 220, 208), [36, 68, 220, 68], [88, 68, 88, 208], ...box(102, 84, 206, 128), ...box(102, 140, 150, 196), ...box(158, 140, 206, 196)],
    blocks: [[36, 48, 220, 68, 10], [36, 68, 88, 208, 0], [102, 84, 206, 128, 8], [102, 140, 150, 196, 8], [158, 140, 206, 196, 8]],
  },
  table: {
    segs: [...box(40, 56, 216, 204), [40, 80, 216, 80], [40, 111, 216, 111], [40, 142, 216, 142], [40, 173, 216, 173], [84, 56, 84, 204], [128, 56, 128, 204], [172, 56, 172, 204]],
    blocks: [[40, 56, 216, 80, 6], [40, 80, 216, 111, 0], [40, 111, 216, 142, 0], [40, 142, 216, 173, 0], [40, 173, 216, 204, 0]],
  },
} satisfies Record<string, Blueprint>;
export type BlueprintKind = keyof typeof BLUEPRINTS;

/** The artifact kinds that have a blueprint. Anything else (a board, code, data) plays the library. */
export function blueprintFor(kind: string | undefined): BlueprintKind | null {
  if (kind === 'html') return 'page';
  if (kind === 'app') return 'app';
  if (kind === 'table' || kind === 'csv') return 'table';
  return null;
}

/** `n` points spread evenly along the segments. */
export function along(segs: Seg[], n: number): Pt[] {
  const lengths = segs.map(([x1, y1, x2, y2]) => Math.hypot(x2 - x1, y2 - y1));
  const total = lengths.reduce((a, b) => a + b, 0);
  return Array.from({ length: n }, (_, i): Pt => {
    let at = ((i + 0.5) / n) * total, k = 0;
    while (k < segs.length - 1 && at > lengths[k]!) { at -= lengths[k]!; k++; }
    const [x1, y1, x2, y2] = segs[k]!, u = lengths[k] ? at / lengths[k]! : 0;
    return [x1 + (x2 - x1) * u, y1 + (y2 - y1) * u, 0];
  });
}

/**
 * How many blocks have filled as text arrives. The final length is unknown while it is
 * written, so each block needs twice as much text as the one before: the picture keeps
 * moving early and never fills completely before the artifact actually opens.
 */
export function blocksFilled(characters: number, count: number): number {
  let filled = 0;
  for (let need = 480; filled < count - 1 && characters >= need; need *= 2) filled++;
  return filled;
}

/**
 * Which target each dot takes when the shape changes: dots and points are both ordered by
 * their angle around the centre and paired in that order, so neighbours stay neighbours and
 * one shape melts into the next instead of every dot crossing the picture.
 */
export function pairByAngle(from: [number, number][], to: Pt[]): number[] {
  const angle = (x: number, y: number) => Math.atan2(y - C, x - C);
  const targets = to.map((p, i) => [angle(p[0], p[1]), i] as const).sort((a, b) => a[0] - b[0]);
  const dots = from.map((p, i) => [angle(p[0], p[1]), i] as const).sort((a, b) => a[0] - b[0]);
  const slot = new Array<number>(from.length);
  dots.forEach(([, dot], j) => { slot[dot] = targets[j % targets.length]![1]; });
  return slot;
}
