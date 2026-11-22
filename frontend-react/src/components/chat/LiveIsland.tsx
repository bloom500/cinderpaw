import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CoworkAvatar } from './CoworkTranscriptPanel';
import { elapsedLabel } from './MessageChain';
import { islandFor } from '@/lib/teamFlow';
import { useCoworkTranscript } from '@/stores/coworkTranscript';

/**
 * The live island (Darius, 22 Nov, mockup docs/design/agent-handoff/index.html): a small black
 * capsule just above the composer that says who is working for this chat, who asked whom, and
 * for how long. It is the answer to "is it stuck?" even with the sidebar closed, and it grows to
 * fit what it says. The coworker cards at the top of the chat stay as they were; this adds the
 * conversation between agents, which nothing on screen showed before.
 */
export function LiveIsland() {
  const exchanges = useCoworkTranscript((s) => s.exchanges);
  const threadId = useCoworkTranscript((s) => s.activeThreadId);
  const [now, setNow] = useState(() => Date.now());
  // `now` moves once a second only while the island is open: "answered" closes on its own.
  const state = useMemo(() => islandFor(exchanges, threadId, now), [exchanges, threadId, now]);
  const inner = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(38);

  const open = !!state;
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open]);
  // Grows (and shrinks) to fit what it says: measured, then the width eases there.
  useLayoutEffect(() => { if (inner.current) setWidth(inner.current.scrollWidth); }, [state?.text, state?.agents.length, now]);

  return (
    <div className="pointer-events-none relative mx-auto h-0 w-full max-w-3xl">
      <div
        role="status"
        aria-live="polite"
        className="live-island absolute bottom-2 left-1/2 h-[38px] overflow-hidden rounded-full"
        data-show={state ? '' : undefined}
        style={{ width }}
      >
        {state && (
          <div ref={inner} key={state.text} className="live-island-swap inline-flex h-[38px] items-center gap-2.5 whitespace-nowrap pl-1.5 pr-4 text-xs">
            <span className="flex">
              {state.agents.map((a, i) => (
                <span key={a.id} className={i ? '-ml-2' : undefined} style={{ borderRadius: 999, boxShadow: '0 0 0 2px #0C0806' }}>
                  <CoworkAvatar id={a.id} name={a.name} className="size-[26px]" />
                </span>
              ))}
            </span>
            {state.done && <span aria-hidden className="text-[#8BC48A]">✓</span>}
            <span>{state.text}</span>
            {!state.done && <>
              <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-brand" />
              <span className="tabular-nums text-[#B8A894]">{elapsedLabel(Math.max(0, now - state.since))}</span>
            </>}
          </div>
        )}
      </div>
    </div>
  );
}
