/**
 * Where the words were when they were sent (Darius, 22 Nov, "your message rises into the chat"):
 * the composer notes the text's place on send, and the new bubble starts its flight from there.
 * Taken once, and only fresh: a bubble that mounts later (history, a reload) keeps its plain
 * entrance.
 */
let origin: { left: number; top: number; at: number } | null = null;

export function markSendOrigin(el: Element | null): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  origin = { left: r.left, top: r.top, at: performance.now() };
}

export function takeSendOrigin(maxAgeMs = 1500): { left: number; top: number } | null {
  const o = origin;
  origin = null;
  return o && performance.now() - o.at < maxAgeMs ? { left: o.left, top: o.top } : null;
}
