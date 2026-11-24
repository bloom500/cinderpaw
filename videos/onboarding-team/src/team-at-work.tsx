/**
 * "Your AI team", the first-run film (24 Nov 2026): one continuous take through the app itself.
 *   1. Ask (0-6 s): a bakery owner types a request; the bubble rises.
 *   2. The team works (6-17 s): Cubby hands work to Quill and Rook (drops into their sidebar rows),
 *      the live island counts, the Building dots draw the page Rook is making.
 *   3. Done (17-25 s): the answers come back, "Remembered", "Done · 1m 12s", then the whole team.
 * Every surface copies the app's own: Espresso palette, LiveIsland, TeamContacts rows, the
 * avatar atlas and the Building dots' shapes (imported from the app, not redrawn).
 * Sound: an ElevenLabs bed made for these beats (scripts/make-music.ts; its last chord lands as the team pops in,
 * so the app's sound logo is left out) under the app's own UI sounds (frontend-react/scripts/ui-synth.py).
 *
 * Render (from videos/onboarding-team), then the app's three copies (-15.5 LUFS, peaks -1.4 dBFS; alimiter's
 * auto level is on by default and pushes everything back to 0 dBFS, hence level=disabled):
 *   npx remotion render src/team-at-work.tsx TeamAtWork out/team-at-work-raw.mp4 --concurrency=2 --crf=14
 *   V="scale=in_range=pc:out_range=tv,format=yuv420p"; AF="volume=8.8dB,alimiter=limit=0.84:attack=5:release=50:level=disabled"
 *   ffmpeg -i out/team-at-work-raw.mp4 -vf "$V" -c:v libx264 -preset slow -tune animation -crf 21 -movflags +faststart -af "$AF" -c:a aac -b:a 128k ../../frontend-react/src/assets/onboarding/your-ai-team.mp4
 *   ffmpeg -i out/team-at-work-raw.mp4 -vf "$V" -c:v libvpx-vp9 -crf 31 -b:v 0 -row-mt 1 -cpu-used 4 -af "$AF" -c:a libopus -b:a 96k ../../frontend-react/src/assets/onboarding/your-ai-team.webm
 *   ffmpeg -ss 24 -i ../../frontend-react/src/assets/onboarding/your-ai-team.mp4 -frames:v 1 -quality 88 ../../frontend-react/src/assets/onboarding/your-ai-team-poster.webp
 *   Check: bun ../cubby-remotion/scripts-take/check.ts ../../frontend-react/src/assets/onboarding/your-ai-team.mp4
 */
import React, { type CSSProperties } from 'react';
import { AbsoluteFill, Audio, cancelRender, Composition, continueRender, delayRender, Easing, Img, interpolate, registerRoot, Sequence, spring, useCurrentFrame } from 'remotion';
import { Take, type Rect, type Shot } from './take/Take';
import { BLUEPRINTS, LIBRARY, along, pairByAngle, type Pt } from '../../../frontend-react/src/components/artifacts/buildingShapes';
import logo from '../../../frontend-react/src/assets/logo.svg';
import avatars from '../../../frontend-react/src/assets/cowork-avatars.webp';
import interUrl from '../../../frontend-react/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2';
import serifUrl from '../../../frontend-react/src/assets/fonts/young-serif/young-serif-latin-400.woff2';
import sendSfx from '../../../frontend-react/src/assets/sounds/message-send.wav';
import handoffSfx from '../../../frontend-react/src/assets/sounds/handoff.wav';
import reportSfx from '../../../frontend-react/src/assets/sounds/report.wav';
import rememberedSfx from '../../../frontend-react/src/assets/sounds/remembered.wav';
import doneSfx from '../../../frontend-react/src/assets/sounds/task-done.wav';
import score from '../music/team-at-work.mp3';

const fontsReady = delayRender('fonts');
Promise.all([
  new FontFace('Inter Film', `url(${interUrl}) format('woff2')`, { weight: '100 900' }).load(),
  new FontFace('Young Serif', `url(${serifUrl}) format('woff2')`).load(),
]).then((faces) => { faces.forEach((face) => document.fonts.add(face)); continueRender(fontsReady); }).catch(cancelRender);

const FPS = 30, SECONDS = 25;
const SANS = '"Inter Film", system-ui, sans-serif', SERIF = '"Young Serif", Georgia, serif';
// Espresso, the app's dark theme (globals.css), and the island's own black.
const C = { bg: '#1b1410', side: '#150f0c', card: '#271d17', line: '#3a2c23', bubble: '#2c2119', text: '#f5ebdd', muted: '#bba995', faint: '#8a7766', brand: '#D2410F', ok: '#8BC48A', active: 'rgb(66,42,29)', island: '#0c0806' };

// The starter team, in the engine's order (CinderpawAgent/src/cowork/starter-team.ts).
const TEAM = [
  { id: 'quill', name: 'Quill', role: 'Writes your posts' },
  { id: 'echo', name: 'Echo', role: 'Answers customers' },
  { id: 'rook', name: 'Rook', role: 'Website and SEO' },
  { id: 'moss', name: 'Moss', role: 'Books appointments' },
  { id: 'tally', name: 'Tally', role: 'Tracks your money' },
  { id: 'scout', name: 'Scout', role: 'Researches for you' },
  { id: 'loom', name: 'Loom', role: 'Makes posters' },
  { id: 'pip', name: 'Pip', role: 'Reads contracts' },
];
const ATLAS = ['scout', 'tally', 'pip', 'moss', 'rook', 'loom', 'quill', 'echo']; // left to right in the atlas

// ── Time ────────────────────────────────────────────────────────────────────────────────────
const T = {
  send: 3.7, reply: 4.7, step: 5.6, dropQuill: 6.4, dropRook: 6.9, island: 8.9, panel: 10.4, sphere: 10.7,
  outline: 12.1, fill: 13.3, page: 15.1, report: 16.3, answered: 16.9, answer: 17.1, chip: 18.3, chipDrop: 18.75,
  receipt: 19.4, card: 20.9,
};
const fr = (t: number) => Math.round(t * FPS);
const CLAMP = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
const OUT = Easing.bezier(0.16, 1, 0.3, 1);
const ramp = (f: number, t0: number, dur: number, easing = OUT) => interpolate(f, [t0 * FPS, (t0 + dur) * FPS], [0, 1], { ...CLAMP, easing });
const pop = (f: number, t0: number, config = {}) => spring({ frame: f - fr(t0), fps: FPS, config: { damping: 15, stiffness: 170, mass: 0.8, ...config } });
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const elapsed = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`); // MessageChain's elapsedLabel

// ── Layout (window px; the window sits at world 80,60) ──────────────────────────────────────
// Taller than the content, so close-ups near the composer never show the backdrop under the window.
const WIN = { x: 80, y: 60, w: 1760, h: 1100 };
const SIDE_W = 340, ROW_Y0 = 176, ROW_H = 58;
const rowY = (i: number) => ROW_Y0 + i * ROW_H; // 0 = Cubby, then TEAM
const avatarAt = (id: string) => ({ x: 24 + 18, y: rowY(id === 'cubby' ? 0 : TEAM.findIndex((m) => m.id === id) + 1) + ROW_H / 2 });
const COL_W = 700;
/** The chat column's left edge: centred in the chat, then pushed left when the panel opens. */
// Before the panel, a little right of the chat's centre (1050), so the sidebar close-up ends short of it.
const colLeft = (f: number) => lerp(1155, 745, pop(f, T.panel, { damping: 20, stiffness: 120 })) - COL_W / 2;
const COMPOSER_Y = 836, ISLAND_BOTTOM = 820;
const PANEL = { x: 1150, y: 20, w: 590, h: WIN.h - 40 };

// ── Camera: eight shots, each one says what it frames (camera.ts, Shots) ───────────────────
// The wizard shows the film about 600 px wide, a third of 1080p, so every shot is a close-up
// (lens 2-2.8) and the words land at 12-16 px there. Every move has a reason on screen: the
// camera follows the words, the bubble, the drops, the panel; one pull-back (the reveal), one
// push-in (the answer). Inside a shot it creeps one way only. It never leaves the window.
const APP: Rect = { x: WIN.x, y: WIN.y, w: WIN.w, h: WIN.h };
const CARD: Rect = { x: 0, y: 1240, w: 1920, h: 1080 };
// Prime lenses: one for every close-up in the app, one for the build, the wide and the card. The lens
// changes only where the story widens (the panel arrives, the reveal) or leans in (the answer, the team).
const CLOSE = 2.4, BUILD = 2.0;
const SHOTS: Shot[] = [
  // 1. Ask: the composer; the camera trucks right with the words being typed.
  { at: 0, lens: CLOSE, frame: { x: 865, y: 830, w: 740, h: 200 }, creep: { x: 14 } },
  // The bubble rises and the camera rises with it, to the top of the chat; then it eases down with the reply.
  { at: 3.75, lens: CLOSE, frame: { x: 885, y: 150, w: 700, h: 280 }, creep: { y: 10 } },
  // 2. A whip pan left with the drops, onto the sidebar rows they land in. The frame starts at the window's
  // edge and stops short of the chat (a lone Cubby head at the edge looks like a mistake).
  { at: 6.35, ease: 'whip', lens: CLOSE, frame: { x: 80, y: 190, w: 800, h: 420 }, creep: { y: 8 } },
  // The island opens: back to the composer, same lens.
  { at: 8.7, lens: CLOSE, frame: { x: 885, y: 800, w: 700, h: 220 }, creep: { x: -10 } },
  // The panel slides in: the camera widens and trucks right with it, then leans in while the dots build.
  { at: 10.35, lens: BUILD, frame: { x: 1270, y: 270, w: 510, h: 500 }, creep: { zoom: 0.012 } },
  // 3. The answers come back: pull back to the whole app, the one reveal.
  { at: 16.0, frame: { x: 80, y: 60, w: 1760, h: 990 }, pad: 0 },
  // Lean in on the answer, the Remembered chip and the island's receipt (the sidebar's edge stays out).
  { at: 17.2, lens: CLOSE, frame: { x: 470, y: 440, w: 710, h: 450 }, bounds: { x: 425, y: 60, w: 1415, h: 1100 }, creep: { y: 8 } },
  // Crane down to the whole team, and lean in slowly while they arrive.
  { at: 20.8, frame: CARD, pad: 0, bounds: CARD, creep: { zoom: 0.012 } },
];

const at = (x: number, y: number, extra?: CSSProperties): CSSProperties => ({ position: 'absolute', left: x, top: y, ...extra });

function Avatar({ id, size }: { id: string; size: number }) {
  if (id === 'cubby') return <Img src={logo} style={{ width: size, height: size, flexShrink: 0 }} />;
  const slot = ATLAS.indexOf(id);
  return <div style={{ width: size, height: size, flexShrink: 0, borderRadius: '50%', backgroundImage: `url("${avatars}")`, backgroundSize: '800% 100%', backgroundPosition: `${(slot * 100) / 7}% 0` }} />;
}

/** Words fade in one after another, like the app's word fade on a reply. */
function FadeWords({ text, t0, f, stagger = 0.035 }: { text: string; t0: number; f: number; stagger?: number }) {
  return <>{text.split(' ').map((w, i) => {
    const k = ramp(f, t0 + i * stagger, 0.3);
    // Opacity and a small rise, no blur: a blurred word reads as the camera losing focus (24 Nov).
    return <span key={i} style={{ display: 'inline-block', opacity: k, transform: `translateY(${(1 - k) * 6}px)`, marginRight: '0.27em' }}>{w}</span>;
  })}</>;
}

// ── Beat 1: the composer ────────────────────────────────────────────────────────────────────
const ASK = 'Add our holiday menu to the website and write a post about it.';
const TYPED_AT: number[] = [];
for (let i = 0, t = 0.45; i < ASK.length; i++) { TYPED_AT.push(t); t += 0.03 + ((i * 37) % 5) * 0.005 + (ASK[i] === ' ' ? 0.03 : 0); }

function Composer({ f }: { f: number }) {
  const sec = f / FPS;
  const typed = sec < T.send + 0.12 ? ASK.slice(0, TYPED_AT.filter((t) => t <= sec).length) : '';
  const press = 1 - 0.12 * Math.sin(Math.PI * ramp(f, T.send - 0.05, 0.22, Easing.linear));
  const caret = Math.floor(sec * 2.2) % 2 === 0 || (typed.length > 0 && typed.length < ASK.length);
  return (
    <div style={at(0, COMPOSER_Y, { width: COL_W, height: 104, borderRadius: 26, background: C.card, boxShadow: `inset 0 0 0 1px ${C.line}`, padding: '20px 76px 0 24px', boxSizing: 'border-box', fontSize: 20, lineHeight: 1.4 })}>
      {typed ? <span style={{ color: C.text }}>{typed}</span> : <span style={{ color: C.faint }}>Ask Cubby anything</span>}
      {caret && <span style={{ display: 'inline-block', width: 2, height: 24, marginLeft: 1, verticalAlign: -4, background: C.brand, opacity: typed ? 1 : 0.7 }} />}
      <div style={at(COL_W - 60, 52, { width: 42, height: 42, borderRadius: 21, background: typed ? C.brand : C.line, transform: `scale(${press})`, display: 'flex', alignItems: 'center', justifyContent: 'center' })}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
      </div>
    </div>
  );
}

// ── The live island above the composer (LiveIsland.tsx) ─────────────────────────────────────
function Island({ f }: { f: number }) {
  const sec = f / FPS;
  if (sec < T.island) return null;
  const state = sec < T.answered ? 'team' : sec < T.receipt ? 'answered' : 'receipt';
  const since = state === 'team' ? T.island : state === 'answered' ? T.answered : T.receipt;
  const open = pop(f, T.island, { damping: 14, stiffness: 150 });
  const widths = { team: 352, answered: 226, receipt: 232 };
  const prev = state === 'answered' ? widths.team : state === 'receipt' ? widths.answered : widths.team;
  const width = lerp(prev, widths[state], state === 'team' ? 1 : spring({ frame: f - fr(since), fps: FPS, config: { damping: 18, stiffness: 140 } }));
  const swap = ramp(f, since, 0.3);
  const secs = Math.round(interpolate(sec, [T.island, T.report], [3, 68], { ...CLAMP, easing: Easing.in(Easing.quad) }));
  return (
    <div style={at(COL_W / 2, ISLAND_BOTTOM - 48, { width, height: 48, marginLeft: -width / 2, borderRadius: 24, overflow: 'hidden', background: C.island, color: C.text, opacity: Math.min(1, open * 1.5), transform: `scale(${lerp(0.4, 1, open)})`, boxShadow: '0 14px 36px -10px rgba(0,0,0,0.6), inset 0 0 0 1px rgba(255,255,255,0.06)' })}>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 12, height: 48, whiteSpace: 'nowrap', padding: state === 'receipt' ? '0 22px 0 12px' : '0 22px 0 8px', fontSize: 17, opacity: lerp(0.3, 1, swap), transform: `translateY(${(1 - swap) * 5}px)` }}>
        {state === 'team' && <>
          <span style={{ display: 'flex' }}>
            {['quill', 'rook'].map((id, i) => <span key={id} style={{ marginLeft: i ? -9 : 0, borderRadius: 99, boxShadow: `0 0 0 2.5px ${C.island}`, display: 'flex', opacity: i ? ramp(f, T.dropRook + 0.5, 0.3) : 1 }}><Avatar id={id} size={32} /></span>)}
          </span>
          <span>Rook is working on it</span>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: C.brand, opacity: 0.45 + 0.55 * Math.abs(Math.cos(sec * 2.6)) }} />
          <span style={{ color: '#B8A894', fontVariantNumeric: 'tabular-nums', minWidth: 56 }}>{elapsed(secs)}</span>
        </>}
        {state === 'answered' && <><Avatar id="rook" size={32} /><span style={{ color: C.ok }}>✓</span><span>Rook answered</span></>}
        {state === 'receipt' && <><Img src={logo} style={{ width: 30, height: 30 }} /><span style={{ color: C.ok }}>✓</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>Done · 1m 12s</span></>}
      </div>
    </div>
  );
}

// ── Messages ────────────────────────────────────────────────────────────────────────────────
function CubbyLine({ y, f, t0, text }: { y: number; f: number; t0: number; text: string }) {
  if (f < fr(t0)) return null;
  return (
    <div style={at(0, y, { width: COL_W, display: 'flex', gap: 16, fontSize: 20, lineHeight: 1.5, color: C.text })}>
      <span style={{ opacity: ramp(f, t0, 0.3), marginTop: 1 }}><Avatar id="cubby" size={32} /></span>
      <span><FadeWords text={text} t0={t0 + 0.1} f={f} /></span>
    </div>
  );
}

function StepRow({ y, f, t0, id, name, task }: { y: number; f: number; t0: number; id: string; name: string; task: string }) {
  const k = pop(f, t0);
  return (
    <div style={at(48, y, { display: 'flex', alignItems: 'center', gap: 12, fontSize: 17, opacity: Math.min(1, k), transform: `translateY(${(1 - k) * 10}px)` })}>
      <Avatar id={id} size={28} />
      <span style={{ color: C.text }}>Asked {name}</span>
      <span style={{ color: C.muted }}>· {task}</span>
    </div>
  );
}

function Chat({ f }: { f: number }) {
  const rise = pop(f, T.send + 0.1, { damping: 17, stiffness: 120, mass: 0.9 });
  const chip = pop(f, T.chip);
  const chipLanded = f >= fr(T.chipDrop + 0.7);
  // While the dots are the subject, the chat steps back (the frame's left edge crosses it).
  const dim = 1 * (ramp(f, T.panel + 0.3, 0.5) - ramp(f, T.report - 0.4, 0.5));
  return (
    <div style={at(colLeft(f), 0, { width: COL_W, height: WIN.h, opacity: 1 - dim })}>
      {f >= fr(T.send + 0.1) && (
        <div style={at(COL_W - 560, 86, { width: 560, display: 'flex', justifyContent: 'flex-end', transform: `translateY(${(1 - rise) * 740}px) scale(${lerp(0.96, 1, rise)})`, transformOrigin: '100% 100%' })}>
          <div style={{ padding: '14px 20px', borderRadius: '22px 22px 6px 22px', background: C.bubble, color: C.text, fontSize: 20, lineHeight: 1.45 }}>{ASK}</div>
        </div>
      )}
      <CubbyLine y={206} f={f} t0={T.reply} text="Quill will write the post. Rook will add the menu to your site." />
      <StepRow y={292} f={f} t0={T.step} id="quill" name="Quill" task="Write a post about the menu" />
      <StepRow y={334} f={f} t0={T.step + 0.3} id="rook" name="Rook" task="Add the holiday menu to the site" />
      <CubbyLine y={398} f={f} t0={T.answer} text="Rook made a preview of your holiday menu page. Quill wrote a post about it. Take a look before anything goes live." />
      {f >= fr(T.chip) && (
        <div style={at(48, 520, { display: 'inline-flex', alignItems: 'center', gap: 10, padding: '7px 16px 7px 12px', borderRadius: 99, background: 'rgba(45,34,27,0.6)', boxShadow: `inset 0 0 0 1px ${C.line}`, color: '#E7D9C7', fontSize: 16, opacity: Math.min(1, chip), transform: `scale(${lerp(0.85, 1, chip)})`, transformOrigin: '0 50%' })}>
          <span style={{ width: 10, height: 10, borderRadius: 5, background: chipLanded ? 'rgba(16,185,129,0.8)' : C.brand }} />
          Remembered: The holiday menu runs all December
        </div>
      )}
      <Island f={f} />
      <Composer f={f} />
    </div>
  );
}

// ── Sidebar (SideNav TeamContacts) ──────────────────────────────────────────────────────────
const WORK: Record<string, { from: number; to: number; asked: string; after: string }> = {
  quill: { from: T.dropQuill + 0.7, to: T.report, asked: 'Write a post about the menu', after: 'The post is ready' },
  rook: { from: T.dropRook + 0.7, to: T.report, asked: 'Add the holiday menu to the site', after: 'The menu page is ready' },
};

function Row({ i, f, id, name, role }: { i: number; f: number; id: string; name: string; role?: string }) {
  const sec = f / FPS, work = WORK[id];
  const busy = !!work && sec >= work.from && sec < work.to;
  const doneLine = !!work && sec >= work.to + 0.6;
  const line = busy || doneLine;
  return (
    <div style={at(10, rowY(i), { width: SIDE_W - 20, height: ROW_H - 4, borderRadius: 12, background: id === 'cubby' ? C.active : undefined, display: 'flex', alignItems: 'center', gap: 14, padding: '0 14px', boxSizing: 'border-box' })}>
      <span style={{ position: 'relative', display: 'flex' }}>
        <Avatar id={id} size={36} />
        {busy && <span style={{ position: 'absolute', inset: -5, borderRadius: 99, background: `conic-gradient(from 0deg, transparent 0 55%, ${C.brand} 92%, transparent 100%)`, WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px))', transform: `rotate(${sec * 327}deg)`, opacity: ramp(f, work.from, 0.3) }} />}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 18, fontWeight: 560, color: C.text }}>{name}</span>
          {role && <span style={{ fontSize: 14, color: C.muted, whiteSpace: 'nowrap' }}>{role}</span>}
        </span>
        {line && (busy
          ? <span style={{ display: 'block', fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', backgroundImage: `linear-gradient(90deg, ${C.muted} 0%, ${C.muted} 35%, ${C.text} 50%, ${C.muted} 65%, ${C.muted} 100%)`, backgroundSize: '250% 100%', backgroundPosition: `${100 - ((sec / 1.8) % 1) * 250}% 0`, WebkitBackgroundClip: 'text', color: 'transparent', opacity: ramp(f, work.from, 0.3) }}>{work.asked}</span>
          : <span style={{ display: 'block', fontSize: 15, color: C.muted, opacity: ramp(f, work.to + 0.6, 0.3) }}>{work.after}</span>)}
      </span>
    </div>
  );
}

function Sidebar({ f }: { f: number }) {
  return (
    <div style={at(0, 0, { width: SIDE_W, height: WIN.h, background: C.side, boxShadow: `inset -1px 0 0 ${C.line}` })}>
      <div style={at(24, 26, { display: 'flex', alignItems: 'center', gap: 12 })}><Img src={logo} style={{ width: 34, height: 34 }} /><span style={{ fontFamily: SERIF, fontSize: 25, color: C.text }}>Cinderpaw</span></div>
      <div style={at(24, 94, { fontSize: 17, color: C.muted, display: 'flex', alignItems: 'center', gap: 12 })}><span style={{ fontSize: 22, lineHeight: 1 }}>+</span> New chat</div>
      <div style={at(24, 140, { fontSize: 15, color: C.faint })}>Team</div>
      <Row i={0} f={f} id="cubby" name="Cubby" />
      {TEAM.map((m, i) => <Row key={m.id} i={i + 1} f={f} id={m.id} name={m.name} role={m.role} />)}
      <div style={at(24, rowY(9) + 20, { fontSize: 15, color: C.faint })}>Chats</div>
      {['Holiday menu', 'Weekly specials', 'New reviews'].map((t, i) => <div key={t} style={at(24, rowY(9) + 54 + i * 38, { fontSize: 17, color: i ? C.muted : C.text })}>{t}</div>)}
    </div>
  );
}

// ── Gooey drops between the chat and the sidebar (TeamFlow) ─────────────────────────────────
type P = { x: number; y: number };
function bez(a: P, c: P, b: P, t: number): P {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}
function Drop({ f, t0, from, to, dur = 0.7, lift = 110 }: { f: number; t0: number; from: P; to: P; dur?: number; lift?: number }) {
  const sec = f / FPS;
  if (sec < t0 || sec > t0 + dur + 0.6) return null;
  const k = ramp(f, t0, dur, Easing.inOut(Easing.cubic));
  const c = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - lift };
  const end = ramp(f, t0 + dur * 0.92, 0.16, Easing.linear);
  const blobs = [0, 1, 2, 3, 4].map((j) => ({ ...bez(from, c, to, Math.max(0, k - j * 0.06)), r: (11 - j * 1.8) * (1 - end) }));
  const ring = ramp(f, t0 + dur, 0.45);
  return <>
    <g filter="url(#goo)">
      <circle cx={from.x} cy={from.y} r={10 * Math.max(0, 1 - k * 2.2)} fill={C.brand} />
      {blobs.map((b, j) => b.r > 0.5 && <circle key={j} cx={b.x} cy={b.y} r={b.r} fill={C.brand} />)}
      <circle cx={to.x} cy={to.y} r={12 * Math.sin(Math.PI * ramp(f, t0 + dur * 0.8, 0.4, Easing.linear))} fill={C.brand} />
    </g>
    {ring > 0 && ring < 1 && <circle cx={to.x} cy={to.y} r={lerp(20, 46, ring)} fill="none" stroke={C.brand} strokeWidth={2.5} opacity={1 - ring} />}
  </>;
}

function Drops({ f }: { f: number }) {
  const colA = colLeft(fr(T.dropQuill) + 1), colB = colLeft(fr(T.report) + 1), colC = colLeft(fr(T.chipDrop) + 1);
  return (
    <svg width={WIN.w} height={WIN.h} style={at(0, 0, { overflow: 'visible' })}>
      <filter id="goo"><feGaussianBlur in="SourceGraphic" stdDeviation="6" /><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8" /></filter>
      <Drop f={f} t0={T.dropQuill} from={{ x: colA + 62, y: 306 }} to={avatarAt('quill')} />
      <Drop f={f} t0={T.dropRook} from={{ x: colA + 62, y: 348 }} to={avatarAt('rook')} />
      <Drop f={f} t0={T.report} from={avatarAt('quill')} to={{ x: colB + 16, y: 415 }} lift={60} />
      <Drop f={f} t0={T.report + 0.25} from={avatarAt('rook')} to={{ x: colB + 16, y: 415 }} lift={40} />
      <Drop f={f} t0={T.chipDrop} from={{ x: colC + 65, y: 540 }} to={avatarAt('cubby')} lift={120} />
    </svg>
  );
}

// ── The Artifacts panel: the Building dots draw the page Rook is making (BuildingMark) ───────
const N = 140, BOX = 440, S = BOX / 256;
const OUTLINE = along(BLUEPRINTS.page.segs, N);
const SLOTS = pairByAngle(LIBRARY.sphere(N, T.outline - T.sphere).map((p): [number, number] => [p[0], p[1]]), OUTLINE);

function Building({ f }: { f: number }) {
  const sec = f / FPS, t = Math.max(0, sec - T.sphere);
  const sphere = LIBRARY.sphere(N, t);
  const pageIn = ramp(f, T.page, 0.6);
  const scan = ((sec - T.fill) / 1.6) % 1 * 300 - 20;
  const dots = sphere.map((sp: Pt, i) => {
    const target = OUTLINE[SLOTS[i]!]!;
    const k = Math.min(1, spring({ frame: f - fr(T.outline + (target[0] - 40) * 0.0022), fps: FPS, config: { damping: 12, stiffness: 110, mass: 0.9 } }));
    const appear = ramp(f, T.sphere + (i % 24) * 0.014, 0.45);
    const rSphere = 3.3 * (0.55 + 0.45 * ((sp[2] + 1) / 2));
    const rLine = sec > T.fill ? 3 + Math.exp(-(((target[0] - scan) / 40) ** 2)) * 0.7 : 3;
    return { x: lerp(sp[0], target[0], k), y: lerp(sp[1], target[1], k), r: lerp(rSphere, rLine, k) * appear };
  });
  const blocks = BLUEPRINTS.page.blocks;
  return (
    <div style={at((PANEL.w - BOX) / 2, 210, { width: BOX, height: BOX })}>
      <svg width={BOX} height={BOX} viewBox="0 0 256 256" style={{ overflow: 'visible', opacity: 1 - pageIn }}>
        {blocks.map(([x1, y1, x2, y2, rx], i) => <rect key={i} x={x1} y={y1} width={x2 - x1} height={y2 - y1} rx={rx} fill={C.brand} opacity={0.16 * ramp(f, T.fill + i * 0.3, 0.35)} />)}
        {dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={Math.max(0, d.r)} fill={C.brand} />)}
      </svg>
      {pageIn > 0 && <PagePreview k={pageIn} />}
    </div>
  );
}

/** The finished page, laid on the blueprint's own boxes so the outline turns into it. */
function PagePreview({ k }: { k: number }) {
  const box = (x1: number, y1: number, x2: number, y2: number): CSSProperties => ({ position: 'absolute', left: x1 * S, top: y1 * S, width: (x2 - x1) * S, height: (y2 - y1) * S });
  const items = [['Cookies', '#c98b4e'], ['Rolls', '#b8653a'], ['Pies', '#8f4a2c']];
  return (
    <div style={{ position: 'absolute', inset: 0, opacity: k, transform: `scale(${lerp(0.97, 1, k)})` }}>
      <div style={{ ...box(26, 30, 230, 220), borderRadius: 14, background: '#f7f1e8', boxShadow: '0 20px 60px rgba(0,0,0,0.45)' }} />
      <div style={{ ...box(40, 40, 216, 56), display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 14, color: '#1e1813' }}>
        <span style={{ fontFamily: SERIF }}>Corner Bakery</span><span style={{ color: '#6b5d50', fontSize: 12 }}>Menu · Visit · Order</span>
      </div>
      <div style={{ ...box(40, 64, 216, 124), borderRadius: 10, background: 'linear-gradient(120deg, #e8b98a, #c9673b)', padding: '18px 20px', boxSizing: 'border-box', color: '#fff8ee' }}>
        <div style={{ fontFamily: SERIF, fontSize: 30, lineHeight: 1.05 }}>Holiday menu</div>
        <div style={{ fontSize: 14, marginTop: 6, opacity: 0.9 }}>All December</div>
      </div>
      {items.map(([name, color], i) => (
        <div key={name} style={{ ...box([40, 101, 162][i]!, 138, [94, 155, 216][i]!, 206), borderRadius: 8, background: '#eadfcf', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <span style={{ width: 40, height: 40, borderRadius: 20, background: color }} />
          <span style={{ fontSize: 13, color: '#1e1813' }}>{name}</span>
        </div>
      ))}
    </div>
  );
}

function Panel({ f }: { f: number }) {
  const k = pop(f, T.panel, { damping: 20, stiffness: 120 });
  if (k <= 0.001) return null;
  const ready = f >= fr(T.page);
  return (
    <div style={at(PANEL.x, PANEL.y, { width: PANEL.w, height: PANEL.h, borderRadius: 22, background: '#0b0807', boxShadow: `inset 0 0 0 1px ${C.line}`, overflow: 'hidden', transform: `translateX(${(1 - k) * 640}px)` })}>
      <div style={at(28, 24, { fontSize: 19, color: C.text })}>Holiday menu page</div>
      <Building f={f} />
      <div style={at(0, 664, { width: PANEL.w, textAlign: 'center', fontSize: 20, color: ready ? C.ok : C.muted })}>{ready ? '✓ Preview, not live yet' : 'Building the menu page'}</div>
    </div>
  );
}

// ── Beat 3: the whole team ──────────────────────────────────────────────────────────────────
function TeamCard({ f }: { f: number }) {
  const top = 1240;
  const head = pop(f, T.card + 0.35, { damping: 16, stiffness: 120 });
  const CW = 440, X0 = (1920 - 4 * CW) / 2;
  return (
    <div style={at(0, top, { width: 1920, height: 1080 })}>
      <div style={at(0, 54, { width: 1920, display: 'flex', flexDirection: 'column', alignItems: 'center', opacity: Math.min(1, head), transform: `translateY(${(1 - head) * 30}px)` })}>
        <Img src={logo} style={{ width: 92, height: 92 }} />
        <div style={{ fontFamily: SERIF, fontSize: 118, lineHeight: 1.1, color: C.text, marginTop: 8, letterSpacing: '-0.01em' }}>Your AI team</div>
        <div style={{ fontSize: 40, color: C.muted, marginTop: 6 }}>Cubby leads. Each teammate does one job.</div>
      </div>
      {TEAM.map((m, i) => {
        const k = pop(f, T.card + 0.8 + i * 0.09);
        return (
          <div key={m.id} style={at(X0 + (i % 4) * CW, 420 + Math.floor(i / 4) * 300, { width: CW, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', opacity: Math.min(1, k), transform: `translateY(${(1 - k) * 36}px) scale(${lerp(0.94, 1, k)})` })}>
            <Avatar id={m.id} size={96} />
            <div style={{ fontSize: 52, fontWeight: 560, color: C.text, marginTop: 14, lineHeight: 1.1 }}>{m.name}</div>
            <div style={{ fontSize: 36, color: C.muted, marginTop: 4 }}>{m.role}</div>
          </div>
        );
      })}
    </div>
  );
}

function World() {
  const f = useCurrentFrame();
  return (
    <>
      {/* No coloured glow behind the window: at a frame's edge it read as a lighting fault (24 Nov). */}
      <div style={at(WIN.x, WIN.y, { width: WIN.w, height: WIN.h, borderRadius: 26, overflow: 'hidden', background: C.bg, boxShadow: `0 50px 140px rgba(0,0,0,0.6), 0 0 0 1px ${C.line}`, fontFamily: SANS })}>
        <Sidebar f={f} />
        <Chat f={f} />
        <Panel f={f} />
        <Drops f={f} />
      </div>
      <div style={{ fontFamily: SANS }}><TeamCard f={f} /></div>
    </>
  );
}

const SOUNDS: [number, string, number][] = [
  // The app plays these very quietly (-28..-33 LUFS); here each is lifted to sit ~6 dB over the ducked music
  // under it (measured per sound against the bed), and all still peak below -4 dBFS.
  [T.send - 0.05, sendSfx, 2.1], [T.dropQuill, handoffSfx, 3], [T.dropRook, handoffSfx, 3], [T.report, reportSfx, 3.2],
  [T.chipDrop, rememberedSfx, 5.6], [T.receipt, doneSfx, 1.8],
];

/** The music dips to half under each UI sound and comes back (ducking): they peak as high as the bed. */
function musicVolume(f: number) {
  const s = f / FPS;
  const duck = Math.max(0, ...SOUNDS.map(([t]) => interpolate(s - t, [-0.06, 0, 0.35, 0.8], [0, 1, 1, 0], CLAMP)));
  return 0.25 * (1 - 0.5 * duck);
}

function Film() {
  return (
    <AbsoluteFill style={{ background: '#110c09' }}>
      <Take shots={SHOTS} bounds={APP} shake={0.4} background="#110c09"><World /></Take>
      {/* Under the UI sounds (the bed is -13 LUFS on its own; the master is levelled after). */}
      <Audio src={score} volume={musicVolume} />
      {SOUNDS.map(([t, src, volume], i) => <Sequence key={i} from={fr(t)} layout="none"><Audio src={src} volume={volume} /></Sequence>)}
    </AbsoluteFill>
  );
}

registerRoot(() => <Composition id="TeamAtWork" component={Film} durationInFrames={SECONDS * FPS} fps={FPS} width={1920} height={1080} />);
