import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import logoUrl from '@/assets/logo.svg';
import { CoworkAvatar } from './CoworkTranscriptPanel';
import { elapsedLabel } from './MessageChain';
import { tauri } from '@/lib/tauri';
import { islandFor } from '@/lib/teamFlow';
import { priceLabel } from '@/lib/remembered';
import { playUiSound } from '@/lib/uiSounds';
import { useChat } from '@/stores/chat';
import { useCoworkTranscript } from '@/stores/coworkTranscript';

/**
 * The live island (Darius, 22 Nov, mockup docs/design/agent-handoff): a small black capsule just
 * above the composer.
 *  - While teammates work for this chat: who is working, who asked whom, for how long; "answered"
 *    for a moment when they finish. The answer to "is it stuck?", even with the sidebar closed.
 *  - When a longer reply of Cubby's ends: "Done · 12s · 0.4¢". The price is the chat's own spend
 *    meter before and after the turn (the one behind chat budgets), never an estimate, and it is
 *    left out when nothing was spent or the meter cannot be read. Replies under 3 s get no
 *    receipt: nobody looked away from those.
 * The coworker cards at the top of the chat stay as they were.
 */
const RECEIPT_MIN_S = 3;
const RECEIPT_MS = 3500;
const BACK_ONLINE_MS = 1500;

/** The chat's spend so far, or null where it cannot be read (no engine, a browser preview). */
async function spentSoFar(sessionId: string): Promise<number | null> {
  try { return (await tauri.cinderpawAgent.chatSpend(sessionId)).usedUsd; } catch { return null; }
}

export function LiveIsland() {
  const exchanges = useCoworkTranscript((s) => s.exchanges);
  const threadId = useCoworkTranscript((s) => s.activeThreadId);
  const status = useChat((s) => s.streamStatus);
  const sessionId = useChat((s) => s.sessionId);
  const [now, setNow] = useState(() => Date.now());
  // `now` moves once a second only while the island is open: "answered" closes on its own.
  const team = useMemo(() => islandFor(exchanges, threadId, now), [exchanges, threadId, now]);

  const turn = useRef<{ at: number; base: Promise<number | null>; sessionId: string } | null>(null);
  const [receipt, setReceipt] = useState<{ text: string; until: number } | null>(null);
  useEffect(() => {
    if (status === 'streaming') {
      turn.current = { at: Date.now(), base: spentSoFar(sessionId), sessionId };
      return;
    }
    const t = turn.current;
    turn.current = null;
    if (!t || status !== 'done' || t.sessionId !== sessionId) return;
    const secs = Math.round((Date.now() - t.at) / 1000);
    if (secs < RECEIPT_MIN_S) return;
    let cancelled = false;
    void Promise.all([t.base, spentSoFar(sessionId)]).then(([before, after]) => {
      if (cancelled) return;
      const price = before !== null && after !== null ? priceLabel(after - before) : null;
      // "2m 46s", not "166s" (Darius, 24 Nov): the same clock the reply's steps use.
      setReceipt({ text: ['Done', elapsedLabel(secs * 1000), price].filter(Boolean).join(' · '), until: Date.now() + RECEIPT_MS });
      setNow(Date.now());
    });
    return () => { cancelled = true; };
  }, [status, sessionId]);

  // No internet (feedback tour, moment 7): the island says so first, then "Back online" for a
  // moment. No countdown: nothing here knows when the next retry is, so it does not pretend to.
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const [backUntil, setBackUntil] = useState(0);
  useEffect(() => {
    const off = () => setOffline(true);
    const on = () => { setOffline(false); setBackUntil(Date.now() + BACK_ONLINE_MS); setNow(Date.now()); void playUiSound('back-online'); };
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    return () => { window.removeEventListener('offline', off); window.removeEventListener('online', on); };
  }, []);
  const net = offline ? 'off' : now < backUntil ? 'back' : null;

  const showReceipt = !net && !team && receipt !== null && now < receipt.until;
  const showTeam = !net && team;
  const open = !!net || !!showTeam || showReceipt;
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const inner = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(38);
  const key = net ? `net-${net}` : showTeam ? showTeam.text : showReceipt ? receipt!.text : '';
  // Grows (and shrinks) to fit what it says: measured, then the width eases there. Each line is
  // w-max, its own width: squeezed to the pill's, the measure left out the right padding and the
  // last characters ran into the edge (Darius, 28 Nov: "Done · 2m 2s · $0.01").
  useLayoutEffect(() => { if (inner.current) setWidth(inner.current.scrollWidth); }, [key, team?.agents.length, now]);

  return (
    <div className="pointer-events-none relative mx-auto h-0 w-full max-w-3xl">
      <div
        role="status"
        aria-live="polite"
        className="live-island absolute bottom-2 left-1/2 h-[38px] overflow-hidden rounded-full"
        data-show={open ? '' : undefined}
        // Always as wide as what it says, so the whole line shows (Darius, 24 Nov: no "…").
        style={{ width }}
      >
        {net && (
          <div ref={inner} key={key} className="live-island-swap inline-flex h-[38px] w-max items-center gap-2.5 whitespace-nowrap pl-3 pr-4 text-xs">
            {net === 'off' ? (
              <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="#B8A894" strokeWidth="2" strokeLinecap="round">
                <path d="M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0" />
                <path d="M3 3l18 18" stroke="#D2410F" />
              </svg>
            ) : <span aria-hidden className="text-[#8BC48A]">✓</span>}
            <span>{net === 'off' ? 'Waiting for the internet' : 'Back online'}</span>
          </div>
        )}
        {showTeam && team && (
          <div ref={inner} key={key} className="live-island-swap inline-flex h-[38px] w-max items-center gap-2.5 whitespace-nowrap pl-1.5 pr-4 text-xs">
            <span className="flex">
              {team.agents.map((a, i) => (
                <span key={a.id} className={i ? '-ml-2' : undefined} style={{ borderRadius: 999, boxShadow: '0 0 0 2px #0C0806' }}>
                  <CoworkAvatar id={a.id} name={a.name} className="size-[26px]" />
                </span>
              ))}
            </span>
            {team.done && <span aria-hidden className="text-[#8BC48A]">✓</span>}
            <span>{team.text}</span>
            {!team.done && <>
              <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-brand" />
              <span className="tabular-nums text-[#B8A894]">{elapsedLabel(Math.max(0, now - team.since))}</span>
            </>}
          </div>
        )}
        {showReceipt && (
          <div ref={inner} key={key} className="live-island-swap inline-flex h-[38px] w-max items-center gap-2.5 whitespace-nowrap pl-2 pr-4 text-xs">
            <img src={logoUrl} alt="" className="size-6" />
            <span aria-hidden className="text-[#8BC48A]">✓</span>
            <span className="tabular-nums">{receipt!.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}
