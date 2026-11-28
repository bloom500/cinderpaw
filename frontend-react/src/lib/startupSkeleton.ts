/**
 * The startup skeleton (Darius, 22 Nov): instead of the sleeping Cubby, the next start shows the
 * app's own shape, grey bars where its words will be, and the real screen takes their place
 * layer by layer. The shape is MEASURED from this app's own first screen, so every bar lands
 * exactly where its text appears; nothing jumps.
 *
 * Only rectangles are saved, never a word: a chat title becomes a bar of the same width.
 * The app always opens on an empty chat (greeting + composer), so the snapshot is taken on
 * that screen; the sidebar is measured again when the window hides, so a new chat in the list
 * is in the next start's skeleton. public/cinderpaw-prepaint.js reads the snapshot before the
 * first paint and public/cinderpaw-skeleton.js draws it. With no snapshot yet (the first start,
 * onboarding, a new window size) it draws the skeleton from the known layout instead (24 Nov,
 * Darius: always the skeleton, never the sleeping Cubby); the measured one is exact, that one close.
 */

export const SKELETON_KEY = 'cinderpaw.skeleton';
const MAX_BONES = 160;
/** The layers come in this order: sidebar, the page, the composer. */
export type Layer = 0 | 1 | 2;
export interface Bone { x: number; y: number; w: number; h: number; r: number; l: Layer }
export interface Snapshot { v: 1; w: number; h: number; bones: Bone[] }

type Rect = { left: number; top: number; width: number; height: number };
const round = (n: number) => Math.round(n * 10) / 10;

/** A line of text becomes a bar a little over half its height, centred on it. */
export function barFor(rect: Rect, l: Layer): Bone {
  const h = Math.max(6, rect.height * 0.56);
  return { x: round(rect.left), y: round(rect.top + (rect.height - h) / 2), w: round(rect.width), h: round(h), r: round(h / 2), l };
}

/** Collects the bones inside one region of the screen. */
function collect(region: Element, l: Layer | ((r: Rect) => Layer), bones: Bone[], w: number, h: number) {
  const layer = (r: Rect) => (typeof l === 'function' ? l(r) : l);
  const visible = (r: Rect) => r.width > 2 && r.height > 4 && r.left < w && r.top < h && r.left + r.width > 0 && r.top + r.height > 0;
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node && bones.length < MAX_BONES; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (visible(r) && bones.length < MAX_BONES) bones.push(barFor(r, layer(r)));
  }
  // Avatars, icons and the logo are round bones.
  for (const el of region.querySelectorAll('img, svg, canvas')) {
    const r = el.getBoundingClientRect();
    if (visible(r) && r.width <= 48 && r.height <= 48 && bones.length < MAX_BONES) {
      bones.push({ x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), r: round(Math.min(r.width, r.height) / 2), l: layer(r) });
    }
  }
}

/**
 * The bones of the sidebar alone (layer 0): none when it is collapsed (that choice is kept for
 * the next start too), null when it is not on screen at all (an error page, a blank start), so
 * a refresh never wipes a good sidebar with nothing.
 */
function sidebarBones(w: number, h: number): Bone[] | null {
  const side = document.querySelector('#root .fixed.inset-y-0.left-0');
  if (!side) return null;
  const bones: Bone[] = [];
  if (side.getAttribute('aria-hidden') !== 'true') collect(side, 0, bones, w, h);
  return bones;
}

/**
 * The whole first screen, or null when this is not the screen the app opens on (any page
 * other than an empty chat would teach the next start the wrong shape).
 */
export function measureStartScreen(): Snapshot | null {
  const main = document.querySelector('#root main');
  const greeting = main?.querySelector('h1.font-display');
  const composer = main?.querySelector('textarea')?.closest('[class*="rounded-[28px]"]');
  if (!main || !greeting || !composer) return null;
  const w = window.innerWidth, h = window.innerHeight;
  const bones = sidebarBones(w, h) ?? [];
  const box = composer.getBoundingClientRect();
  // The composer's own frame is a bone too: an outlined box (r < 0 marks it).
  bones.push({ x: round(box.left), y: round(box.top), w: round(box.width), h: round(box.height), r: -28, l: 2 });
  collect(main, (r) => (r.top >= box.top - 4 ? 2 : 1), bones, w, h);
  return { v: 1, w, h, bones };
}

/** Keeps the snapshot's page as it was and refreshes its sidebar (chats come and go). */
export function withFreshSidebar(snap: Snapshot): Snapshot {
  const w = window.innerWidth, h = window.innerHeight;
  const side = w === snap.w && h === snap.h ? sidebarBones(w, h) : null;
  if (!side) return snap;
  return { ...snap, bones: [...side, ...snap.bones.filter((b) => b.l !== 0)] };
}

function save(snap: Snapshot | null) {
  if (!snap) return;
  try { localStorage.setItem(SKELETON_KEY, JSON.stringify(snap)); } catch { /* storage full or off: the next start shows Cubby */ }
}
function load(): Snapshot | null {
  try { const s = JSON.parse(localStorage.getItem(SKELETON_KEY) ?? 'null') as Snapshot | null; return s?.v === 1 ? s : null; } catch { return null; }
}

/** Measures the start screen once it has settled, and the sidebar again whenever the window hides. */
export function installStartupSkeleton(): () => void {
  // In an idle moment after the screen settles: reading every line's box forces a layout, and
  // it must never land in the middle of an animation or a reply arriving.
  const idle = (fn: () => void) => ('requestIdleCallback' in window ? window.requestIdleCallback(fn, { timeout: 2000 }) : fn());
  const first = window.setTimeout(() => idle(() => save(measureStartScreen())), 3000);
  const refresh = () => { const s = load(); if (s) save(withFreshSidebar(s)); };
  const onHide = () => { if (document.visibilityState === 'hidden') refresh(); };
  window.addEventListener('pagehide', refresh);
  document.addEventListener('visibilitychange', onHide);
  return () => { window.clearTimeout(first); window.removeEventListener('pagehide', refresh); document.removeEventListener('visibilitychange', onHide); };
}
