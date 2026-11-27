/**
 * Teammate approvals on the phone.
 *
 * A teammate that needs the person's yes (Rook changing a live site, a destructive command) asked on the
 * desktop only, then was refused after 5 minutes: a person who gave the task and walked away never saw it
 * (27 Nov). With a messenger connected, the request also goes to the phone, and a bare YES or NO there
 * answers it. Anything longer is an ordinary message: "nu stiu inca" must never refuse a request.
 *
 * ponytail: pending requests live in memory; after a restart the desktop dock still has them.
 */

import type { OutboundEvent } from "../types.ts";

/** A yes: a yes word first, and nothing that adds a condition or changes the plan. */
const YES = /^\s*(?:yes|y|ok|okay|sure|go|da|sigur|aprob|allow)(?![\p{L}])/iu;
const CHANGE = /(?<![\p{L}])(?:nu|no|not|dar|but|instead|schimba|schimbă|change|stai|wait|fara|fără|without|doar|only)(?![\p{L}])/iu;
/** A plain no, nothing else to pass on. */
const NO = /^\s*(?:no|n|nu|refuse|deny)\s*[.!]*\s*$/i;

export interface PhoneApprovalDeps {
  /** Send to the person's phone; null when no messenger is connected. */
  send: (text: string) => Promise<unknown> | null;
  /** The approval service's verdict door; `note` is what the person wants instead. False when already answered or expired. */
  resolve: (id: string, approve: boolean, note?: string) => boolean;
}

export class PhoneApprovals {
  readonly #deps: PhoneApprovalDeps;
  /** Oldest first: a YES answers the request that has waited longest. */
  #pending: { id: string; label: string }[] = [];

  constructor(deps: PhoneApprovalDeps) {
    this.#deps = deps;
  }

  onEvent(event: OutboundEvent): void {
    if (event.type !== "cowork_event" || !event.eventType.startsWith("approval_")) return;
    const id = typeof event.data?.requestId === "string" ? event.data.requestId : null;
    if (!id) return;
    if (event.eventType !== "approval_requested") {
      this.#pending = this.#pending.filter((p) => p.id !== id);
      return;
    }
    const who = typeof event.data?.agentName === "string" ? event.data.agentName : "A teammate";
    const what = typeof event.data?.description === "string" ? event.data.description : "an action";
    const label = `${who}: ${what}`;
    const sent = this.#deps.send(
      `🔐 ${label}\n\nReply YES to allow it, NO to refuse, or write what you want instead and ${who} will do that. ` +
      "With no answer in 5 minutes it is refused.",
    );
    // Only a request the phone really showed can be answered there: an unrelated "da" must not approve
    // something the person never saw.
    void sent?.then((delivered) => { if (delivered) this.#pending.push({ id, label }); }, () => {});
  }

  /**
   * The person's next message on the phone, while a request waits there. A yes allows it, a plain no refuses
   * it, and anything else refuses this exact step and hands the person's words to the teammate, who carries on
   * with them in the same task (27 Nov: "I should be able to write anything ... without a new request").
   * Returns the confirmation to send back, or null when nothing was waiting.
   */
  answer(text: string): string | null {
    if (this.#pending.length === 0 || !text.trim()) return null;
    const { id, label } = this.#pending.shift()!;
    const yes = YES.test(text) && !CHANGE.test(text.replace(YES, ""));
    const note = yes || NO.test(text) ? undefined : text.trim();
    if (!this.#deps.resolve(id, yes, note)) return `Too late: "${label}" was already answered or has expired.`;
    const who = label.split(":", 1)[0];
    return yes ? `✅ Allowed: ${label}` : note ? `📝 Passed to ${who}: "${note}"` : `⛔ Refused: ${label}`;
  }
}
