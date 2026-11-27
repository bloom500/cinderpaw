import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import logoUrl from '@/assets/logo.svg';
import logoSvg from '@/assets/logo.svg?raw';
import {
  BLUEPRINTS, DOTS, LIBRARY, LIBRARY_ORDER, VIEW, along, blocksFilled, blueprintFor, pairByAngle,
  type LibraryShape, type Pt,
} from './buildingShapes';

/**
 * What the Artifacts panel shows while a page, an app or a table is being written, instead of
 * the code itself (Darius, 14 Nov). Redone 22 Nov with his "macar 100 de puncte":
 *  1. Cubby's logo melts into 140 dots that gather into a turning sphere while the work starts.
 *  2. A page, an app or a table: the dots draw its outline, and its blocks fill in as lines are
 *     written (real progress, so it never looks stuck). Anything else: the dots keep playing
 *     through a library of shapes (sunflower, double helix, lissajous, torus, rose, paw print).
 * The dots are moved by a small spring simulation in one animation frame loop that writes the
 * circles' attributes directly: 140 framer-motion circles would re-render React every frame.
 */

const LOGO_MS = 800;
const SPHERE_MS = 2400;
const SHAPE_MS = 2300;
/** After this the outline's dots have landed: they stop moving and only breathe. */
const SETTLE_MS = 1700;

/** N points along the logo's outlines, drawn at half size in the middle; a circle where SVG lengths are not measurable (tests). */
function logoPoints(n: number): Pt[] {
  try {
    const doc = new DOMParser().parseFromString(logoSvg, 'image/svg+xml');
    const ns = 'http://www.w3.org/2000/svg';
    const els = [...doc.querySelectorAll('path')].map((p) => {
      const el = document.createElementNS(ns, 'path');
      el.setAttribute('d', p.getAttribute('d') ?? '');
      return el;
    });
    const lengths = els.map((el) => el.getTotalLength());
    const total = lengths.reduce((a, b) => a + b, 0);
    if (!(total > 0)) throw new Error('no length');
    return Array.from({ length: n }, (_, i): Pt => {
      let at = (i / n) * total, k = 0;
      while (k < els.length - 1 && at > lengths[k]!) { at -= lengths[k]!; k++; }
      const p = els[k]!.getPointAtLength(at);
      return [64 + p.x / 2, 64 + p.y / 2, 0];
    });
  } catch {
    return Array.from({ length: n }, (_, i): Pt => [128 + Math.cos((i / n) * Math.PI * 2) * 40, 128 + Math.sin((i / n) * Math.PI * 2) * 40, 0]);
  }
}

interface Dot { el: SVGCircleElement; x: number; y: number; vx: number; vy: number; tx: number; ty: number; r: number; tr: number; z: number; slot: number; delay: number }

export function BuildingMark({ size = 220, kind, characters = 0 }: { size?: number; kind?: string; characters?: number }) {
  const still = useReducedMotion();
  const blueprint = blueprintFor(kind);
  const dotsRef = useRef<SVGGElement>(null);
  const logoRef = useRef<SVGImageElement>(null);
  const blocksRef = useRef<SVGGElement>(null);

  useEffect(() => {
    const g = dotsRef.current;
    if (still || !g) return;
    const ns = 'http://www.w3.org/2000/svg';
    const start = logoPoints(DOTS);
    // Worked out before the switch, so the moment the outline starts costs nothing extra.
    const outline = blueprint ? along(BLUEPRINTS[blueprint].segs, DOTS) : null;
    const dots: Dot[] = start.map(([x, y], i) => {
      const el = document.createElementNS(ns, 'circle');
      g.appendChild(el);
      return { el, x, y, vx: 0, vy: 0, tx: x, ty: y, r: 0, tr: 0, z: 0, slot: i, delay: 0 };
    });
    let shape: LibraryShape | null = null;
    let shapeIndex = 0, shapeSince = 0, drawSince = 0, skip = 0, phase: 'logo' | 'play' | 'draw' = 'logo';
    const begin = performance.now();
    let last = begin, frame = 0;
    const takeShape = (next: LibraryShape, t: number) => {
      shape = next; shapeSince = t;
      const slots = pairByAngle(dots.map((d) => [d.x, d.y]), LIBRARY[next](DOTS, t));
      dots.forEach((d, i) => { d.slot = slots[i]!; });
    };
    const tick = (now: number) => {
      const t = (now - begin) / 1000, dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      if (phase === 'logo' && t * 1000 > LOGO_MS) {
        // The logo lets go: its dots burst a little outwards and gather into the sphere.
        phase = 'play';
        if (logoRef.current) { logoRef.current.style.opacity = '0'; logoRef.current.style.transform = 'scale(1.08)'; }
        dots.forEach((d) => { const a = Math.atan2(d.y - 128, d.x - 128); d.vx = Math.cos(a) * 140; d.vy = Math.sin(a) * 140; });
        takeShape('sphere', t);
      }
      if (phase === 'play' && shape) {
        if (blueprint && (t * 1000 > LOGO_MS + SPHERE_MS)) {
          // Draw the outline of what is being built, left to right.
          phase = 'draw'; shape = null; drawSince = now;
          if (blocksRef.current) blocksRef.current.style.opacity = '1'; // the fills only belong to a drawn outline
          const points = outline!;
          const slots = pairByAngle(dots.map((d) => [d.x, d.y]), points);
          dots.forEach((d, i) => { const p = points[slots[i]!]!; d.tx = p[0]; d.ty = p[1]; d.z = 0; d.tr = 3; d.delay = now + (d.x - 40) * 2.2; });
        } else {
          if (!blueprint && (t - shapeSince) * 1000 > SHAPE_MS) takeShape(LIBRARY_ORDER[++shapeIndex % LIBRARY_ORDER.length]!, t);
          const points = LIBRARY[shape](DOTS, t);
          dots.forEach((d) => {
            const p = points[d.slot]!;
            d.tx = p[0]; d.ty = p[1]; d.z = p[2];
            d.tr = 3.3 * (0.55 + 0.45 * ((d.z + 1) / 2)); // nearer dots are bigger
          });
        }
      }
      // Measured 22 Nov (headless Chrome, CPU slowed 4x): a liquid filter on the outline cost a
      // re-raster every frame for the whole build, minutes of it. The outline is crisp dots, and
      // once they have landed only their size changes, 30 times a second instead of 60.
      const settled = phase === 'draw' && now - drawSince > SETTLE_MS;
      if (settled && ++skip % 2) { frame = requestAnimationFrame(tick); return; }
      if (phase === 'draw') {
        // A soft wave of light runs across the outline so it is alive between new lines.
        const scan = -30 + ((t * 120) % 330);
        dots.forEach((d) => { d.tr = 3 + Math.exp(-(((d.x - scan) / 40) ** 2)) * 0.7; });
      }
      const live = phase === 'play';
      const k = live ? 220 : 150, damp = live ? 23 : 15;
      for (const d of dots) {
        if (!settled && now >= d.delay) {
          d.vx += (k * (d.tx - d.x) - damp * d.vx) * dt; d.vy += (k * (d.ty - d.y) - damp * d.vy) * dt;
          d.x += d.vx * dt; d.y += d.vy * dt;
          d.el.setAttribute('cx', d.x.toFixed(2));
          d.el.setAttribute('cy', d.y.toFixed(2));
        }
        d.r += (d.tr - d.r) * Math.min(1, (settled ? 2 * dt : dt) * 10);
        d.el.setAttribute('r', Math.max(0, d.r).toFixed(2));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame); g.replaceChildren();
      // A restart (the kind became known) begins again from the logo.
      if (blocksRef.current) blocksRef.current.style.opacity = '0';
      if (logoRef.current) { logoRef.current.style.opacity = ''; logoRef.current.style.transform = ''; }
    };
  }, [still, blueprint]);

  const blocks = blueprint ? BLUEPRINTS[blueprint].blocks : [];
  const filled = blocksFilled(characters, blocks.length);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden className="overflow-visible text-brand">
      <g ref={blocksRef} style={{ opacity: 0, transition: 'opacity 0.7s ease' }}>
        {!still && blocks.map(([x1, y1, x2, y2, rx], i) => (
          <rect
            key={i} x={x1} y={y1} width={x2 - x1} height={y2 - y1} rx={rx}
            fill="currentColor" opacity={i < filled ? 0.16 : 0}
            style={{ transition: 'opacity 0.7s ease' }}
          />
        ))}
      </g>
      <image
        ref={logoRef}
        href={logoUrl}
        x={64} y={64} width={128} height={128}
        style={{ transformOrigin: '128px 128px', transition: 'opacity 0.5s ease, transform 0.5s ease' }}
      />
      <g ref={dotsRef} fill="currentColor" />
    </svg>
  );
}
