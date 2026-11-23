import { useEffect } from 'react';
import { useCoworkTranscript } from '@/stores/coworkTranscript';
import { newFlowEvents, newReports, type FlowEvent } from '@/lib/teamFlow';
import { playUiSound } from '@/lib/uiSounds';

/**
 * Teamwork you can see (Darius, 22 Nov, mockup docs/design/agent-handoff/index.html):
 *  - Cubby hands a teammate a job: a liquid drop leaves the "Messaging a teammate" step in the
 *    chat and melts into that teammate's avatar in the sidebar.
 *  - A teammate asks another one: a small drop runs down the sidebar between their avatars,
 *    drawing a faint line as it goes.
 * One layer over the whole app, fed by the cowork store's subscription, drawing straight into
 * the DOM: no React render per frame, and nothing at all while nobody hands anything over.
 * Gooey is kept to this one moment where something moves from A to B (his rule, 22 Nov).
 */

const TAIL = 4;
type P = [number, number];

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const centre = (el: Element): P => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const visible = (el: Element | null): el is Element => {
  if (!el || el.closest('[aria-hidden="true"]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
};
const quad = (a: P, c: P, b: P) => (t: number): P => [
  (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * c[0] + t * t * b[0],
  (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * c[1] + t * t * b[1],
];
const cubic = (a: P, c1: P, c2: P, b: P) => (t: number): P => {
  const u = 1 - t;
  return [u ** 3 * a[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t ** 3 * b[0], u ** 3 * a[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t ** 3 * b[1]];
};
const frames = (ms: number, fn: (k: number) => void) => new Promise<void>((done) => {
  const start = performance.now();
  const step = (now: number) => { const k = Math.min(1, (now - start) / ms); fn(k); if (k < 1) requestAnimationFrame(step); else done(); };
  requestAnimationFrame(step);
});

function avatarOf(id: string): Element | null {
  return document.querySelector(`[data-teammate-avatar="${CSS.escape(id)}"]`);
}

function ripple(target: Element) {
  const [x, y] = centre(target);
  const ring = document.createElement('div');
  Object.assign(ring.style, {
    position: 'fixed', left: `${x - 14}px`, top: `${y - 14}px`, width: '28px', height: '28px', borderRadius: '50%',
    border: '1.5px solid var(--brand)', pointerEvents: 'none', zIndex: '61',
  });
  document.body.appendChild(ring);
  void ring.animate([{ transform: 'scale(1)', opacity: 0.9 }, { transform: 'scale(2.1)', opacity: 0 }], { duration: 650, easing: 'cubic-bezier(.22,1,.36,1)' })
    .finished.then(() => ring.remove(), () => ring.remove());
  target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.16)' }, { transform: 'scale(1)' }], { duration: 520, easing: 'cubic-bezier(.34,1.56,.64,1)' });
}

/**
 * A drop with a short tail travels the path and melts into the target. Its liquid filter covers
 * only the box the drop moves through, and leaves with it: a filter over the whole window
 * re-rastered the full screen on every frame of every drop (measured 22 Nov).
 */
async function drop(path: (t: number) => P, ms: number, size: number, target: Element) {
  const end0 = centre(target);
  let x0 = end0[0], y0 = end0[1], x1 = x0, y1 = y0, length = 0;
  for (let i = 0, p = path(0); i <= 24; i++) {
    const q = path(i / 24);
    length += Math.hypot(q[0] - p[0], q[1] - p[1]); p = q;
    x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]);
  }
  const pad = size + 24;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = `position:fixed;left:${x0 - pad}px;top:${y0 - pad}px;width:${x1 - x0 + pad * 2}px;height:${y1 - y0 + pad * 2}px;pointer-events:none;z-index:60;filter:url(#team-flow-goo)`;
  document.body.appendChild(layer);
  const orb = () => { const o = document.createElement('div'); o.style.cssText = 'position:absolute;border-radius:999px;background:var(--brand)'; layer.appendChild(o); return o; };
  const place = (o: HTMLElement, [x, y]: P, d: number) => { o.style.left = `${x - d / 2 - x0 + pad}px`; o.style.top = `${y - d / 2 - y0 + pad}px`; o.style.width = `${d}px`; o.style.height = `${d}px`; };
  const head = orb(), sink = orb(), tail = Array.from({ length: TAIL }, orb);
  let last = size;
  await frames(ms, (k) => {
    const e = ease(k);
    last = size * (1 - 0.25 * k);
    place(head, path(e), last);
    // The tail is spaced along the path, not by frames, so it stays one liquid drop at any speed.
    const gap = (last * 0.34 * Math.min(1, Math.sin(Math.PI * k) * 2.2)) / Math.max(1, length);
    tail.forEach((t, j) => place(t, path(Math.max(0, e - (j + 1) * gap)), last * (0.8 - j * 0.15)));
    place(sink, centre(target), 24 * Math.max(0, (k - 0.78) / 0.22));
  });
  tail.forEach((t) => t.remove());
  ripple(target);
  const end = centre(target);
  await frames(200, (k) => { const s = 1 - ease(k); place(sink, end, 24 * s); place(head, end, last * s); });
  layer.remove();
}

function play(line: SVGPathElement, event: FlowEvent) {
  if (event.type === 'report') {
    // The answer goes back: from the teammate to its card at the top of the chat when Cubby
    // asked (else to Cubby), or back down the sidebar to the teammate who asked.
    const source = avatarOf(event.from);
    const card = document.querySelector(`[data-coworker-card="${CSS.escape(event.from)}"]`);
    const target = event.to === 'cubby' && visible(card) ? card : avatarOf(event.to);
    if (!visible(source) || !visible(target)) return;
    const a = centre(source), b = centre(target);
    void drop(quad(a, [b[0], a[1]], b), 760, 16, target);
    return;
  }
  const target = avatarOf(event.to);
  if (!visible(target)) return; // the sidebar is closed: the island still tells it
  if (event.type === 'handoff') {
    const steps = document.querySelectorAll('[data-step-tool="cowork_send"]');
    const from = [...steps].reverse().find(visible) ?? avatarOf('cubby');
    if (!visible(from)) return;
    const a = centre(from), b = centre(target);
    void drop(quad(a, [b[0] + 260, b[1]], b), 900, 22, target);
    return;
  }
  const source = avatarOf(event.from);
  if (!visible(source)) return;
  const a = centre(source), b = centre(target), bend = Math.max(4, a[0] - 26);
  const path = cubic(a, [bend, a[1]], [bend, b[1]], b);
  line.setAttribute('d', `M${a[0]} ${a[1]} C${bend} ${a[1]},${bend} ${b[1]},${b[0]} ${b[1]}`);
  const total = line.getTotalLength();
  line.style.strokeDasharray = `${total}`;
  line.style.opacity = '0.55';
  void frames(640, (k) => { line.style.strokeDashoffset = `${total * (1 - ease(k))}`; })
    .then(() => line.animate([{ opacity: 0.55 }, { opacity: 0 }], { duration: 500, fill: 'forwards' }));
  void drop(path, 640, 12, target);
}

export function TeamFlow() {
  useEffect(() => {
    // Reduced motion skips the drops, not the sounds: the ear still hears the handoff.
    const still = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const ns = 'http://www.w3.org/2000/svg';
    // The liquid look: blur, then a hard alpha cut, so drops that touch flow together.
    const defs = document.createElementNS(ns, 'svg');
    defs.setAttribute('width', '0'); defs.setAttribute('height', '0'); defs.style.position = 'absolute';
    defs.innerHTML = '<filter id="team-flow-goo"><feGaussianBlur in="SourceGraphic" stdDeviation="5"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"/></filter>';
    const lines = document.createElementNS(ns, 'svg');
    lines.setAttribute('aria-hidden', 'true');
    lines.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:59;overflow:visible';
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('fill', 'none'); line.setAttribute('stroke', 'var(--brand)'); line.setAttribute('stroke-width', '1.25'); line.setAttribute('stroke-linecap', 'round');
    line.style.opacity = '0';
    lines.appendChild(line);
    document.body.append(defs, lines);

    // Everything already in the store when we start is history, not a moment.
    const start = useCoworkTranscript.getState().exchanges;
    const seen = new Set(start.map((e) => e.id));
    const finished = new Set(start.filter((e) => e.status !== 'running').map((e) => e.id));
    const unsubscribe = useCoworkTranscript.subscribe((state, prev) => {
      if (state.exchanges === prev.exchanges) return;
      for (const event of [...newFlowEvents(state.exchanges, seen), ...newReports(state.exchanges, finished)]) {
        void playUiSound(event.type);
        if (!still) play(line, event);
      }
    });
    return () => { unsubscribe(); defs.remove(); lines.remove(); };
  }, []);
  return null;
}

/**
 * The same drop for any other "this goes there" moment (a remembered fact flowing into Cubby).
 * Quietly does nothing when motion is reduced, either end is off screen, or TeamFlow (which
 * owns the liquid filter) is not mounted.
 */
export function flowDrop(from: Element, to: Element, size = 14): void {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (!visible(from) || !visible(to) || !document.getElementById('team-flow-goo')) return;
  const a = centre(from), b = centre(to);
  void drop(quad(a, [Math.min(a[0], b[0]) + 30, b[1]], b), 780, size, to);
}
