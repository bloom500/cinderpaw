import { useEffect, useRef, useState } from 'react';
import type { ToolActivity } from '@/hooks/useLiveToolActivity';
import { flowDrop } from '@/components/team/TeamFlow';
import { rememberedFact } from '@/lib/remembered';
import { playUiSound } from '@/lib/uiSounds';
import { cn } from '@/lib/utils';

/**
 * "Remembered: you're vegetarian" (Darius, 22 Nov mockup): what Cubby just saved, under its
 * reply, so learning is something you see happen rather than take on trust. Live, the chip's dot
 * flows as a drop into Cubby's avatar in the sidebar (where the memory lives) and turns green;
 * in an old reply it is just the chip. MemoryPeek, which shows what memory was USED, stays.
 */
function Chip({ text, live }: { text: string; live: boolean }) {
  const dot = useRef<HTMLSpanElement>(null);
  const [landed, setLanded] = useState(!live);
  useEffect(() => {
    if (!live) return;
    const t = window.setTimeout(() => {
      const cubby = document.querySelector('[data-teammate-avatar="cubby"]');
      if (dot.current && cubby) flowDrop(dot.current, cubby);
      void playUiSound('remembered');
      setLanded(true);
    }, 700);
    return () => window.clearTimeout(t);
    // Mount only: one flight per fact, never again on a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span className="row-pop inline-flex max-w-full items-center gap-2 rounded-full border border-border-subtle bg-bg-elevated py-1 pl-2 pr-3 text-xs text-text-secondary">
      <span ref={dot} aria-hidden className={cn('size-2 shrink-0 rounded-full transition-colors duration-(--motion-slow)', landed ? 'bg-emerald-500/80' : 'bg-brand')} />
      <span className="truncate">Remembered: {text}</span>
    </span>
  );
}

export function RememberedChips({ activity, live }: { activity: ToolActivity[]; live: boolean }) {
  const facts = activity.flatMap((a) => { const text = rememberedFact(a); return text ? [{ id: a.id, text }] : []; });
  if (facts.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {facts.map((f) => <Chip key={f.id} text={f.text} live={live} />)}
    </div>
  );
}
