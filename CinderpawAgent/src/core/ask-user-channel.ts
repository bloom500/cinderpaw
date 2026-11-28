/**
 * Channel-ask — ask_user over messaging connectors (Discord/Slack/WhatsApp).
 *
 * The AskUserBridge emits `ask_user` events to the DESKTOP transport, which a
 * user chatting on Discord never sees: the tool stalled for the full timeout
 * and silently auto-picked the recommended option. This module closes that
 * hole: for connector sessions the questions are sent as a plain text message
 * IN the channel, and the user's next reply resolves them.
 *
 * Split:
 *   - `formatQuestionsForChat` / `parseChannelAnswers` — pure, unit-tested.
 *   - `ChannelAskRouter` — the delegate the AskUserBridge consults. Connectors
 *     register a text sender per session prefix ("discord", "slack",
 *     "whatsapp") while connected; their inbound handlers call
 *     `handleInbound()` FIRST so a reply to a pending question answers the
 *     question instead of starting a new agent turn.
 *
 * One pending ask per session: a second ask while one is pending cancels the
 * first (the tool surfaces the cancel; parallel asks in one chat would be
 * unanswerable anyway). Timeout mirrors the bridge default so the ask_user
 * tool auto-resolves routine questions and refuses forced escalation on every surface.
 */

import type { AskUserAnswer, AskUserQuestion } from "../types.ts";
import { AskUserTimeoutError } from "../types.ts";

/** Sends one plain-text message into the chat behind a sessionId. */
export type ChannelSender = (sessionId: string, text: string) => Promise<void>;

/**
 * No timeout by default, matching AskUserBridgeImpl: the question stays until
 * the person replies. In a chat app any reply answers it, so nothing is stuck.
 */
const DEFAULT_TIMEOUT_MS: number | null = null;

/**
 * Discord refuses a message over 2000 characters, and a refused question used to
 * reach the person as nothing at all. A long preview is cut here; the question
 * that carries one (install_skill_from_link) names where the whole text lives.
 */
const CHAT_PREVIEW_CHARS = 1200;

function chatPreview(text: string): string {
  if (text.length <= CHAT_PREVIEW_CHARS) return text;
  const rest = text.length - CHAT_PREVIEW_CHARS;
  return `${text.slice(0, CHAT_PREVIEW_CHARS)}\n… ${rest} more characters not shown in chat. Open the link in the question to read all of it before you answer.`;
}

/** Render 1-4 questions as one compact chat message. */
export function formatQuestionsForChat(questions: AskUserQuestion[]): string {
  const lines: string[] = ["❓ I need your input:"];
  const multi = questions.length > 1;
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]!;
    lines.push(multi ? `${i + 1}. ${q.question}` : q.question);
    // A show_form form arrives as plain lines (its text version), not a quote.
    if (q.preview) lines.push(...(q.form ? [chatPreview(q.preview)] : ["```", chatPreview(q.preview), "```"]));
    for (let j = 0; j < q.options.length; j++) {
      const o = q.options[j]!;
      const star = o.recommended ? " ⭐" : "";
      const desc = o.description ? ` — ${o.description}` : "";
      lines.push(`  ${j + 1}) ${o.label}${star}${desc}`);
    }
  }
  lines.push(
    multi
      ? `Reply with one option number per question, comma-separated (e.g. "1, 2") — or just type your answer.`
      : questions[0]?.form
        ? `Reply in your own words: what to change, or which button you choose.`
        : `Reply with the option number, or just type your answer.`,
  );
  return lines.join("\n");
}

/**
 * Parse a chat reply into answers. Per question token (comma/newline split
 * when there are several questions; the whole reply for one):
 *   - "2" (or "2 3" / "2+3" for multiSelect) → those option labels
 *   - text matching an option label (case-insensitive) → that label
 *   - anything else → free-form `customText`
 * Missing tokens fall back to the recommended (or first) option for routine
 * questions. An omitted escalated question rejects the reply: a human must decide.
 */
export function parseChannelAnswers(
  questions: AskUserQuestion[],
  reply: string,
): AskUserAnswer[] {
  const tokens =
    questions.length > 1
      // Preserve omitted positions; a CRLF is one separator, not two.
      ? reply.split(/\r\n|[,\r\n]/).map((t) => t.trim())
      : [reply.trim()];

  return questions.map((q, i) => {
    const token = tokens[i]?.trim() ?? "";
    if (!token) {
      if (q.forceEscalate === true) {
        throw new Error(`Question "${q.question}" needs a human answer; the reply omitted it. No option was selected.`);
      }
      const fallback = q.options.find((o) => o.recommended) ?? q.options[0];
      return { question: q.question, selected: fallback ? [fallback.label] : [] };
    }

    // Numeric selection(s): "2", "2 3", "2+3".
    const parts = token.split(/[+\s]+/).filter(Boolean);
    if (parts.length > 0 && parts.every((p) => /^\d+$/.test(p))) {
      const picked = parts
        .map((p) => q.options[Number(p) - 1]?.label)
        .filter((l): l is string => typeof l === "string");
      if (picked.length > 0) {
        return {
          question: q.question,
          selected: q.multiSelect ? picked : picked.slice(0, 1),
        };
      }
      // Numbers out of range → treat as free text below.
    }

    const byLabel = q.options.find(
      (o) => o.label.toLowerCase() === token.toLowerCase(),
    );
    if (byLabel) {
      return { question: q.question, selected: [byLabel.label] };
    }
    return { question: q.question, selected: [], customText: token };
  });
}

interface PendingChannelAsk {
  destination: string;
  resolve: (answers: AskUserAnswer[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  questions: AskUserQuestion[];
  /** The promise handed to every caller sharing this entry (see the dedupe
   *  in `ask`). Assigned synchronously right after creation, before the
   *  send await — the same ordering the pending registration already keeps. */
  promise: Promise<AskUserAnswer[]>;
}

/** Same rendered question? Parallel bursts (two experimental-tool approvals
 *  at once) build identical question arrays; JSON order is stable because
 *  both come through the same tool path. */
function sameQuestions(a: AskUserQuestion[], b: AskUserQuestion[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class ChannelAskRouter {
  readonly #senders = new Map<string, ChannelSender>();
  readonly #pending = new Map<string, PendingChannelAsk>();
  readonly #timeoutMs: number | null;

  constructor(timeoutMs: number | null = DEFAULT_TIMEOUT_MS) {
    this.#timeoutMs = timeoutMs;
  }

  readonly #observers: Array<(sessionId: string, direction: "in" | "out") => void> = [];

  /**
   * Be told of every message that passes through here: a person's message in
   * (`handleInbound`) and anything this router says out. The nudge ledger uses
   * it to see whether the owner answered (core/nudges.ts).
   */
  observe(fn: (sessionId: string, direction: "in" | "out") => void): void {
    this.#observers.push(fn);
  }

  #tell(sessionId: string, direction: "in" | "out"): void {
    for (const fn of this.#observers) {
      try { fn(sessionId, direction); } catch { /* an observer never breaks a message */ }
    }
  }

  #answers: ((sessionId: string, text: string) => boolean) | null = null;
  #addressed: ((sessionId: string, text: string) => boolean) | null = null;

  setAddressed(fn: (sessionId: string, text: string) => boolean): void {
    this.#addressed = fn;
  }

  /**
   * Other things a reply can answer when no question is pending: an offer made
   * in this chat (core/phone-offers.ts). True = answered, no agent turn.
   */
  setAnswers(fn: (sessionId: string, text: string) => boolean): void {
    this.#answers = fn;
  }

  /** Connector lifecycle: register a sender for a session prefix on start… */
  registerSender(prefix: string, sender: ChannelSender): void {
    this.#senders.set(prefix, (sessionId, text) => {
      this.#tell(sessionId, "out");
      return sender(sessionId, text);
    });
  }

  /** …and drop it on stop. Pending asks for that prefix are cancelled. */
  unregisterSender(prefix: string): void {
    this.#senders.delete(prefix);
    for (const [sessionId, request] of this.#pending) {
      if (request.destination.startsWith(`${prefix}:`)) {
        this.#cancel(sessionId, `${prefix} connector stopped`);
      }
    }
  }

  /** True when this router can ask in the channel behind `sessionId`. */
  canHandle(sessionId: string): boolean {
    const prefix = sessionId.split(":", 1)[0] ?? "";
    return this.#senders.has(prefix);
  }

  /**
   * Say something in-channel without asking anything, and without a turn to ride
   * along with.
   *
   * What needs it: a run whose process died is picked back up at boot, or given
   * up on there. Either way the person who started it is not mid-conversation,
   * so there is no reply to attach the report to — but they are owed one, and a
   * run that ends in silence is the whole failure being fixed.
   *
   * Reports instead of throwing when it could not be said: a connector that is
   * disabled, not yet connected, or answering 401 must not take down a boot-time
   * pass that still has other runs to deal with. The caller logs it.
   *
   * The two ways of failing are told apart because they mean opposite things to
   * anyone deciding whether to try again:
   *
   *   `no_channel` — nothing was asked of anyone. The connector is not up (yet).
   *                  Retrying later is the whole point; this is not evidence
   *                  about the target at all.
   *   `refused`    — the connector was there and the send failed. THAT is
   *                  evidence: the channel may be deleted, the bot kicked, the
   *                  permission revoked.
   *
   * Collapsing both into `false` is what forces a caller to invent a time-based
   * guess about which one it was.
   */
  async notify(sessionId: string, text: string): Promise<"sent" | "no_channel" | "refused"> {
    const prefix = sessionId.split(":", 1)[0] ?? "";
    const sender = this.#senders.get(prefix);
    if (!sender) return "no_channel";
    try {
      await sender(sessionId, text);
      return "sent";
    } catch {
      return "refused";
    }
  }

  /**
   * Ask in-channel. Sends the formatted questions, then waits for
   * `handleInbound` (or times out with AskUserTimeoutError, matching the
   * bridge: the tool auto-resolves routine batches, but rejects forced escalation).
   */
  async ask(questions: AskUserQuestion[], sessionId: string, teammate?: { destination: string; name: string; address: string }): Promise<AskUserAnswer[]> {
    const destination = teammate?.destination ?? sessionId;
    const prefix = destination.split(":", 1)[0] ?? "";
    const send = this.#senders.get(prefix);
    if (!send) {
      throw new Error(`no channel sender for session ${sessionId}`);
    }
    const sender = (_session: string, text: string) => send(destination,
      teammate ? `${teammate.name}\n\n${text}\n\nStart your reply with “${teammate.address}:”.` : text);
    // Dedupe, not supersede: an identical ask while one is pending shares
    // it. Bursts used to cancel each other — the first tool errored
    // "superseded", the agent retried, and the chat got the same question
    // twice while the user's answer fell into the collision.
    const existing = this.#pending.get(sessionId);
    if (existing?.destination === destination && sameQuestions(existing.questions, questions)) {
      return existing.promise;
    }
    // Replace-not-queue: a second ask in the same chat would be unanswerable.
    this.#cancel(sessionId, "superseded by a newer question");

    // Register the pending entry BEFORE the (async) send: two back-to-back
    // asks otherwise interleave at the send await and the first entry is
    // silently overwritten instead of cancelled — an unsettled Promise and
    // an orphaned timer.
    //
    // Built in two steps because the executor runs synchronously inside
    // `new Promise`, before `answered` exists: resolvers first, then the
    // timer and the stored entry, all still synchronous and still before
    // the send await below.
    let resolveEntry!: (answers: AskUserAnswer[]) => void;
    let rejectEntry!: (err: Error) => void;
    const answered = new Promise<AskUserAnswer[]>((resolve, reject) => {
      resolveEntry = resolve;
      rejectEntry = reject;
    });
    const limit = this.#timeoutMs;
    const timer = limit === null ? null : setTimeout(() => {
      this.#pending.delete(sessionId);
      void sender(
        sessionId,
        questions.some((q) => q.forceEscalate === true)
          ? "⏳ No answer — this decision needs a human. No option was selected."
          : "⏳ No answer — going with the recommended option.",
      ).catch(() => {});
      rejectEntry(new AskUserTimeoutError(sessionId, limit));
    }, limit);
    this.#pending.set(sessionId, {
      destination,
      resolve: resolveEntry,
      reject: rejectEntry,
      timer,
      questions,
      promise: answered,
    });
    // Mark the rejection path observed: a supersede/cancel can reject before
    // the caller adopts the promise (it is suspended at the send await), and
    // that no-handler window fires unhandledRejection in production.
    answered.catch(() => {});

    try {
      await sender(sessionId, formatQuestionsForChat(questions));
    } catch (e) {
      if (this.#pending.get(sessionId)?.promise === answered) {
        this.#cancel(sessionId, `channel send failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return answered;
  }

  /**
   * Called by connector inbound handlers BEFORE running the agent. Returns
   * true when `text` answered a pending question (the caller must NOT start
   * an agent turn for it).
   */
  handleInbound(sessionId: string, text: string): boolean {
    this.#tell(sessionId, "in");
    if (this.#addressed?.(sessionId, text)) return true;
    return this.answerPending(sessionId, sessionId, text) || (this.#answers?.(sessionId, text) ?? false);
  }

  answerPending(sessionId: string, destination: string, text: string): boolean {
    const p = this.#pending.get(sessionId);
    if (!p || p.destination !== destination) return false;
    // A message with only a picture or a file has no text. It is not an answer:
    // read as one, it picked the first option, which is "Allow" on every
    // permission question. The question stays open and the person is told so.
    if (!text.trim()) {
      void this.notify(destination, "I still need your answer to the question above: reply with the option number.");
      return true;
    }
    if (p.timer) clearTimeout(p.timer);
    this.#pending.delete(sessionId);
    try {
      p.resolve(parseChannelAnswers(p.questions, text));
    } catch (err) {
      p.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return true;
  }

  /** Diagnostic: number of chats currently waiting on an answer. */
  get pendingCount(): number {
    return this.#pending.size;
  }

  cancelSession(sessionId: string, reason: string): void {
    this.#cancel(sessionId, reason);
  }

  #cancel(sessionId: string, reason: string): void {
    const p = this.#pending.get(sessionId);
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    this.#pending.delete(sessionId);
    p.reject(new Error(`ask_user in ${sessionId} cancelled: ${reason}`));
  }
}
