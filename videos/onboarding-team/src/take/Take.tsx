/**
 * The take kit: one world, one camera, no cuts.
 *
 *   <Take keys={KEYS} backdrop={(p) => ...}>   world content, absolutely placed in world px
 *     <Pop at={2.1} style={{ left: 900, top: 400 }}>...</Pop>
 *   </Take>
 *   <Cues cues={[...moveCues(KEYS), ...]} />
 *
 * Shutter blur: while the camera moves, the picture is smeared along the move
 * (an SVG blur stretched on x or y), like a 180-degree shutter; sharp when still.
 */
import React, { type CSSProperties, type ReactNode } from 'react';
import { AbsoluteFill, Audio, Easing, interpolate, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { cameraAt, handheld, screenMotion, shotPose, type Key, type Pose, type Rect, type Shot } from './camera';

export * from './camera';

/**
 * About a 90-degree shutter (sigma ~ 0.29 x a quarter of the slide), and only on real moves (Darius, 24 Nov: text
 * "intra in defocus", frames not "crystal clear"). Was 180 degrees with no dead zone: every slow drift and every
 * settling spring blurred the whole frame by 0.4-1 px (36% of a 25 s take), and whips smeared it by up to 36 px.
 * Now: under DEAD px of slide a frame the picture is sharp, and a zoom never blurs (its centre does not move).
 */
const SHUTTER = 0.075;
const DEAD = 6;
const MAX_BLUR = 14;

export function Take({ keys, shots, bounds, children, backdrop, shake = 1, blur = true, background = '#1B1714' }: {
  /** The older camera: poses reached by springs. Prefer `shots` for anything cinematic. */
  keys?: Key[];
  /** The cinematic camera (camera.ts, Shots): what each shot frames, eased moves, one-way creeps. */
  shots?: Shot[];
  /** With `shots`: the set; the frame never shows outside it unless a shot names its own bounds. */
  bounds?: Rect;
  children: ReactNode;
  /** Drawn behind the world in screen space, given the live pose (parallax, glow). */
  backdrop?: (pose: Pose) => ReactNode;
  shake?: number;
  blur?: boolean;
  background?: string;
}) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const poseAt = (f: number) => (shots ? shotPose(shots, f / fps, { width, height, bounds }) : cameraAt(keys ?? [], f, fps));
  const base = poseAt(frame);
  const p = handheld(base, frame, fps, shake);
  const m = screenMotion(poseAt(frame - 1), base, Math.hypot(width, height) / 2);
  const sx = Math.min(MAX_BLUR, Math.max(0, m.x - DEAD) * SHUTTER);
  const sy = Math.min(MAX_BLUR, Math.max(0, m.y - DEAD) * SHUTTER);
  const moving = blur && Math.max(sx, sy) > 0.3;
  const id = `take-shutter-${frame}`;
  return (
    <AbsoluteFill style={{ background, overflow: 'hidden' }}>
      <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden>
        <filter id={id} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation={`${sx.toFixed(2)} ${sy.toFixed(2)}`} edgeMode="duplicate" />
        </filter>
      </svg>
      {/* The filter sits on an untransformed layer, so the smear is in screen space. */}
      <AbsoluteFill style={{ filter: moving ? `url(#${id})` : undefined }}>
        {backdrop?.(p)}
        <div style={{
          position: 'absolute', left: 0, top: 0, transformOrigin: '0 0',
          transform: `translate(${width / 2}px, ${height / 2}px) rotate(${p.rot ?? 0}deg) scale(${p.zoom}) translate(${-p.x}px, ${-p.y}px)`,
        }}>
          {children}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

/** Arrives at `at` seconds on a spring: rises, sharpens, settles. Leaves at `out` if given. */
export function Pop({ at, out, children, style, rise = 40, scale = 0.92 }: {
  at: number; out?: number; children: ReactNode; style?: CSSProperties; rise?: number; scale?: number;
}) {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const k = spring({ frame: f - Math.round(at * fps), fps, config: { damping: 13, stiffness: 140, mass: 0.8 } });
  const o = out === undefined ? 1 : 1 - interpolate(f, [out * fps, out * fps + 8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const v = Math.min(1, k) * o;
  return (
    <div style={{
      position: 'absolute', ...style, opacity: v,
      transform: `translateY(${(1 - k) * rise}px) scale(${scale + (1 - scale) * k})`,
      filter: v < 0.98 ? `blur(${(1 - v) * 10}px)` : undefined,
    }}>{children}</div>
  );
}

const ease = Easing.bezier(0.16, 1, 0.3, 1);

/** Words that rise and sharpen one after another, an ember glow as each lands. */
export function Words({ text, at = 0, size, color = '#F6EFE6', hot = '#FF9A6C', stagger = 0.07, weight = 800, font, style }: {
  text: string; at?: number; size: number; color?: string; hot?: string; stagger?: number; weight?: number; font?: string; style?: CSSProperties;
}) {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ fontFamily: font, fontSize: size, fontWeight: weight, color, lineHeight: 1.04, letterSpacing: '-0.03em', ...style }}>
      {text.split(' ').map((w, i) => {
        const t0 = (at + i * stagger) * fps;
        const k = interpolate(f - t0, [0, 10], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
        const glow = interpolate(f - t0, [0, 5, 16], [1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
        return (
          <span key={i} style={{
            display: 'inline-block', marginRight: '0.24em', opacity: k,
            transform: `translateY(${(1 - k) * 0.3 * size}px)`, filter: k < 1 ? `blur(${(1 - k) * 8}px)` : undefined,
            textShadow: glow > 0 ? `0 0 ${18 * glow}px ${hot}` : undefined,
          }}>{w}</span>
        );
      })}
    </div>
  );
}

export type Cue = { at: number; src: string; volume?: number };

/** A whoosh on every camera move that travels far enough to be felt, louder the farther it goes. */
export function moveCues(keys: Key[], src = 'sfx/whoosh.wav', edge = 1100): Cue[] {
  const out: Cue[] = [];
  for (let i = 1; i < keys.length; i++) {
    const m = screenMotion(keys[i - 1]!, keys[i]!, edge);
    const d = Math.hypot(m.x, m.y) + m.push;
    if (d > 250) out.push({ at: Math.max(0, keys[i]!.at - 0.06), src, volume: Math.min(0.7, Math.max(0.15, d / 2600)) });
  }
  return out;
}

export function Cues({ cues }: { cues: Cue[] }) {
  const { fps } = useVideoConfig();
  return (
    <>
      {cues.map((c, i) => (
        <Sequence key={i} from={Math.round(c.at * fps)} layout="none">
          <Audio src={staticFile(c.src)} volume={c.volume ?? 0.5} />
        </Sequence>
      ))}
    </>
  );
}
