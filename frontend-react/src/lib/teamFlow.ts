import type { CoworkExchange } from '@/stores/coworkTranscript';

/**
 * The moments of teamwork worth showing as motion (Darius, 22 Nov: "sa vad fizic cand Cubby
 * paseaza un task la Atlas sau cand Atlas comunica cu alt agent"):
 *  - handoff: Cubby gave a teammate a job from a chat. The engine files Cubby's sends as from
 *    'human' (Cubby speaks for the person) in the chat's own thread, which is how they are told
 *    apart from the person typing in a teammate's own chat (thread `cowork:<id>`).
 *  - relay: one teammate asked another on its own (from and to are both teammates).
 * Only what starts while the app is watching counts (`startedAt` is set live, never from
 * history), so reopening the app never replays yesterday's handoffs.
 */
export type FlowEvent =
  | { type: 'handoff'; to: string; threadId: string; exchangeId: string }
  | { type: 'relay'; from: string; to: string; threadId: string; exchangeId: string }
  /** The teammate answered: back to whoever asked ('cubby' when Cubby did). */
  | { type: 'report'; from: string; to: string; threadId: string; exchangeId: string };

const HUMAN = 'human';
/** Older than this when first seen: it started before we were watching. */
const FRESH_MS = 10_000;

export function isTeammate(id: string): boolean {
  return id !== HUMAN && id !== 'unknown' && id !== '';
}

/** Is this exchange one a teammate is working on right now? */
export function isLiveWork(e: CoworkExchange): boolean {
  return e.status === 'running' && e.kind !== 'approval' && !!e.startedAt && isTeammate(e.toAgentId);
}

/**
 * The new moments since the last look. `seen` holds the exchanges already shown; it is updated
 * in place, so each moment is shown once.
 */
export function newFlowEvents(exchanges: readonly CoworkExchange[], seen: Set<string>, now = Date.now()): FlowEvent[] {
  const out: FlowEvent[] = [];
  for (const e of exchanges) {
    if (seen.has(e.id) || !isLiveWork(e)) continue;
    seen.add(e.id);
    if (now - e.startedAt! > FRESH_MS) continue;
    if (e.fromAgentId === HUMAN) {
      if (!e.threadId.startsWith('cowork:')) out.push({ type: 'handoff', to: e.toAgentId, threadId: e.threadId, exchangeId: e.id });
    } else if (isTeammate(e.fromAgentId) && e.fromAgentId !== e.toAgentId) {
      out.push({ type: 'relay', from: e.fromAgentId, to: e.toAgentId, threadId: e.threadId, exchangeId: e.id });
    }
  }
  return out;
}

/**
 * Answers that just came back from work started while watching. `finished` holds the exchanges
 * already reported (seed it with the ones already done when watching starts).
 */
export function newReports(exchanges: readonly CoworkExchange[], finished: Set<string>, now = Date.now()): FlowEvent[] {
  const out: FlowEvent[] = [];
  for (const e of exchanges) {
    if (finished.has(e.id) || e.status !== 'done' || e.kind === 'approval' || !e.startedAt || !isTeammate(e.toAgentId)) continue;
    finished.add(e.id);
    if (now - (e.responseAt ?? now) > FRESH_MS) continue;
    if (e.fromAgentId === HUMAN && e.threadId.startsWith('cowork:')) continue; // the person's own chat with it
    out.push({ type: 'report', from: e.toAgentId, to: e.fromAgentId === HUMAN ? 'cubby' : e.fromAgentId, threadId: e.threadId, exchangeId: e.id });
  }
  return out;
}

/** How many times Cubby has sent this teammate work in this chat: round 2 means "try again". */
export function roundFor(exchanges: readonly CoworkExchange[], threadId: string, agentId: string): number {
  return exchanges.filter((e) => e.threadId === threadId && e.toAgentId === agentId && e.fromAgentId === HUMAN && e.kind !== 'approval').length;
}

/** The teammates' own conversation in a chat, oldest first: "how they worked it out". Without an agent, all of it. */
export function relaysFor(exchanges: readonly CoworkExchange[], threadId: string, agentId?: string): CoworkExchange[] {
  return exchanges
    .filter((e) => e.threadId === threadId && e.kind !== 'approval' && isTeammate(e.fromAgentId) && isTeammate(e.toAgentId)
      && (agentId === undefined || e.fromAgentId === agentId || e.toAgentId === agentId))
    .sort((a, b) => a.at - b.at);
}

/** What the live island says for one chat: who is working, on whose request, since when. */
export interface IslandState {
  agents: { id: string; name: string }[];
  text: string;
  since: number;
  /** Everyone has answered: the island says so for a moment, then closes. */
  done?: boolean;
}

const nameOf = (id: string, name?: string) => name?.trim() || id.split(':').pop() || id;
/** How long "answered" stays on the island after the last answer. */
const DONE_MS = 4000;

export function islandFor(exchanges: readonly CoworkExchange[], threadId: string | null, now = Date.now()): IslandState | null {
  if (!threadId) return null;
  const live = exchanges.filter((e) => e.threadId === threadId && isLiveWork(e));
  if (live.length === 0) {
    const answered = exchanges.filter((e) => e.threadId === threadId && e.status === 'done' && !!e.startedAt
      && e.kind !== 'approval' && isTeammate(e.toAgentId) && now - (e.responseAt ?? 0) < DONE_MS);
    if (answered.length === 0) return null;
    const last = answered.reduce((a, b) => ((b.responseAt ?? 0) > (a.responseAt ?? 0) ? b : a));
    return { agents: [{ id: last.toAgentId, name: nameOf(last.toAgentId, last.toName) }], text: `${nameOf(last.toAgentId, last.toName)} answered`, since: last.responseAt ?? now, done: true };
  }
  // The newest exchange says what is happening now; everyone working is in the avatar stack.
  const newest = live.reduce((a, b) => (b.startedAt! > a.startedAt! ? b : a));
  const agents = new Map<string, string>();
  for (const e of live) {
    agents.set(e.toAgentId, nameOf(e.toAgentId, e.toName));
    if (isTeammate(e.fromAgentId)) agents.set(e.fromAgentId, nameOf(e.fromAgentId, e.fromName));
  }
  const to = nameOf(newest.toAgentId, newest.toName);
  const round = isTeammate(newest.fromAgentId) ? 1 : roundFor(exchanges, threadId, newest.toAgentId);
  const text = isTeammate(newest.fromAgentId)
    ? `${nameOf(newest.fromAgentId, newest.fromName)} asked ${to}`
    : `${round > 1 ? `Round ${round} · ` : ''}${to} is working on it`;
  const since = Math.min(...live.map((e) => e.startedAt!));
  return { agents: [...agents].map(([id, name]) => ({ id, name })).slice(0, 3), text, since };
}
