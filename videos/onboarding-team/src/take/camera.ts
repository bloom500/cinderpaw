/**
 * One continuous take: a camera that glides between poses over one big world.
 *
 * Clean-room (24 Oct 2026): built from the general idea of a one-take film
 * (no cuts, beats that carry into each other, moves with weight), not from any
 * other tool's code.
 */
import { Easing, spring, type SpringConfig } from 'remotion';

/** Where the camera looks: the world point at the frame's centre, how close, how tilted (degrees). */
export type Pose = { x: number; y: number; zoom: number; rot?: number };
/** From `at` seconds, move to this pose with this feel. The first key is where the take starts. */
export type Key = Pose & { at: number; feel?: Feel };
export type Feel = 'glide' | 'snap' | 'drift';

// Under-damped a little, so a move lands with weight instead of stopping dead.
const FEELS: Record<Feel, Partial<SpringConfig>> = {
  glide: { damping: 14, stiffness: 70, mass: 1 }, // ~1 s, a hair of overshoot
  snap: { damping: 14, stiffness: 170, mass: 0.7 }, // a whip that overshoots and lands
  drift: { damping: 30, stiffness: 22, mass: 1.2 }, // slow, no overshoot
};

function mix(a: Pose, b: Pose, p: number): Pose {
  return {
    x: a.x + (b.x - a.x) * p,
    y: a.y + (b.y - a.y) * p,
    // In log space, so a 1x -> 4x zoom feels even all the way in.
    zoom: Math.exp(Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * p),
    rot: (a.rot ?? 0) + ((b.rot ?? 0) - (a.rot ?? 0)) * p,
  };
}

const segment = (from: Pose, to: Key, f: number, fps: number) =>
  mix(from, to, spring({ frame: f, fps, config: FEELS[to.feel ?? 'glide'] }));

/**
 * The pose at `frame`. A move that starts before the last one settled starts
 * from wherever the camera is, so nothing ever jumps.
 */
export function cameraAt(keys: Key[], frame: number, fps: number): Pose {
  let start: Pose = keys[0]!;
  for (let i = 1; i < keys.length; i++) {
    const at = Math.round(keys[i]!.at * fps);
    const next = keys[i + 1] ? Math.round(keys[i + 1]!.at * fps) : Infinity;
    if (frame < at) return start;
    if (frame < next) return segment(start, keys[i]!, frame - at, fps);
    start = segment(start, keys[i]!, next - at, fps);
  }
  return start;
}

/** A hand-held breath on top of the pose, seeded by time only (seek-safe), so a hold is never a still. */
export function handheld(p: Pose, frame: number, fps: number, amount = 1): Pose {
  const t = frame / fps;
  const n = (a: number, b: number, c: number) => Math.sin(t * a + c) * 0.6 + Math.sin(t * b + c * 1.7) * 0.4;
  return {
    x: p.x + (n(0.9, 2.3, 1) * 5 * amount) / p.zoom,
    y: p.y + (n(0.7, 1.9, 4) * 5 * amount) / p.zoom,
    zoom: p.zoom * (1 + n(0.3, 0.8, 3) * 0.004 * amount),
    // No roll in the breath: text tilted by a fraction of a degree is never sharp (24 Nov). Keys may still rotate.
    rot: p.rot ?? 0,
  };
}

/**
 * How far the picture slid between two frames, in screen pixels: x, y, and the
 * zoom's push at the frame's edge. Drives the shutter blur and the whooshes.
 */
export function screenMotion(a: Pose, b: Pose, edge: number) {
  const z = (a.zoom + b.zoom) / 2;
  return {
    x: Math.abs(b.x - a.x) * z,
    y: Math.abs(b.y - a.y) * z,
    push: Math.abs(Math.log(b.zoom / a.zoom)) * edge,
  };
}

// ── Shots: the cinematic camera (Darius, 24 Nov: "prea multe zoomuri random") ─────────────────────────────
// Keys say WHERE the camera goes and spring there (with a bounce); a film kept alive with keys ends up a string of
// small zooms in and out. A shot says WHAT the frame is about. The lens follows from that, so it changes only
// when the subject changes. Between shots: one eased move (dolly or whip pan, no overshoot). Inside a shot: a
// creep, one slow motion in one direction for the whole hold (a dolly on rails), never a pulse. The camera never
// shows outside `bounds` (the set), so no strip of backdrop at a frame's edge.

/** A rectangle in world px. */
export type Rect = { x: number; y: number; w: number; h: number };
export type Shot = {
  /** Seconds: the move toward this shot starts here (the first shot is where the take starts). */
  at: number;
  /** What the shot is about; centred, and (without `lens`) filling the frame (plus `pad`). */
  frame: Rect;
  /**
   * A fixed zoom, like a prime lens. Pick two or three for a film (close, build, wide) and reuse them: shots
   * fitted one by one each get a slightly different zoom, and every move then zooms a little in or out,
   * which reads as random. The lens should change only on a deliberate push-in or reveal.
   */
  lens?: number;
  /** Breathing room around `frame`, as a fraction of its size (default 0.08; 0 = edge to edge). */
  pad?: number;
  /** The camera never shows outside this (default: the take's bounds). */
  bounds?: Rect;
  /** dolly = an eased move (~0.8-1.8 s); whip = a fast pan that the shutter smears (~0.4-0.8 s). */
  ease?: 'dolly' | 'whip';
  /** Seconds the move takes (default: from how far it goes). */
  move?: number;
  /**
   * While the shot holds, per second: zoom 0.01 = 1 % closer, x/y = world px. Starts gently. Prefer x/y (a
   * truck that follows the subject); a zoom creep before a move to the same lens turns into a small zoom-out.
   */
  creep?: { zoom?: number; x?: number; y?: number };
};
export type Stage = { width: number; height: number; bounds?: Rect };

const EASES = {
  dolly: Easing.bezier(0.45, 0, 0.2, 1), // a gentle start, a long settle, no overshoot
  whip: Easing.bezier(0.7, 0, 0.15, 1), // gathers, flies, lands softly
};

/** The pose that frames `r`: centred on it, as close as the frame allows. */
export function fit(r: Rect, stage: Stage, pad = 0.08): Pose {
  const zoom = Math.min(stage.width / (r.w * (1 + 2 * pad)), stage.height / (r.h * (1 + 2 * pad)));
  return { x: r.x + r.w / 2, y: r.y + r.h / 2, zoom };
}

/** Keeps the frame inside `b`: closer if `b` is smaller than the view, then slid back inside. */
export function clampTo(p: Pose, b: Rect | undefined, stage: Stage): Pose {
  if (!b) return p;
  const zoom = Math.max(p.zoom, stage.width / b.w, stage.height / b.h);
  const hw = stage.width / 2 / zoom, hh = stage.height / 2 / zoom;
  return { ...p, zoom, x: Math.min(Math.max(p.x, b.x + hw), b.x + b.w - hw), y: Math.min(Math.max(p.y, b.y + hh), b.y + b.h - hh) };
}

const CREEP_RAMP = 0.8; // s: the creep accelerates from rest, so a move's soft landing flows into it
const creepTime = (t: number) => (t < CREEP_RAMP ? (t * t) / (2 * CREEP_RAMP) : t - CREEP_RAMP / 2);

function held(s: Shot, stage: Stage, t: number): Pose {
  const base = s.lens ? { x: s.frame.x + s.frame.w / 2, y: s.frame.y + s.frame.h / 2, zoom: s.lens } : fit(s.frame, stage, s.pad);
  const c = s.creep ?? {}, k = creepTime(Math.max(0, t));
  const p = { x: base.x + (c.x ?? 0) * k, y: base.y + (c.y ?? 0) * k, zoom: base.zoom * Math.exp((c.zoom ?? 0) * k) };
  return clampTo(p, s.bounds ?? stage.bounds, stage);
}

/** How long a move takes when the shot does not say: farther (on screen) = longer, within the feel's range. */
function moveLength(a: Pose, b: Pose, s: Shot, stage: Stage): number {
  const m = screenMotion(a, b, Math.hypot(stage.width, stage.height) / 2);
  const d = Math.hypot(m.x, m.y) + m.push;
  return s.ease === 'whip' ? Math.min(0.8, Math.max(0.4, 0.3 + d / 6000)) : Math.min(1.8, Math.max(0.8, 0.6 + d / 2500));
}

/** The camera at `t` seconds for a list of shots. A shot that starts mid-move starts from where the camera is. */
export function shotPose(shots: Shot[], t: number, stage: Stage): Pose {
  let from = held(shots[0]!, stage, 0);
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]!, next = shots[i + 1]?.at ?? Infinity;
    const target = held(s, stage, 0);
    const len = i === 0 ? 0 : s.move ?? moveLength(from, target, s, stage);
    const at = (u: number): Pose => {
      if (u < s.at + len) {
        const k = EASES[s.ease ?? 'dolly']((u - s.at) / len);
        return mix(from, target, k);
      }
      return held(s, stage, u - s.at - len);
    };
    if (t < next) return at(Math.max(t, s.at));
    from = at(next);
  }
  return from;
}
