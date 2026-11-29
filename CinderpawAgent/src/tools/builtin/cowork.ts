/**
 * cowork_team / cowork_send — the door from ordinary chat into Agent Cowork.
 *
 * Until S4.5 the cowork mailbox had NO user-facing entry point: the runtime
 * is strictly reactive (it only drains inboxes), so nothing ever arrived
 * unless something else wrote a row first. These tools let the main agent
 * — talking to its user — see who the teammates are and hand one of them
 * work. The teammate's answer does NOT come back through this tool's
 * result (turns run on their own schedule against a 5-minute wall);
 * it streams into the UI as `cowork_event`s rendered live by the A2A
 * transcript panel. The tool says so explicitly so the model never sits
 * waiting on a result that will not arrive.
 *
 * Sender identity is honest by construction: a call made INSIDE a
 * `cowork:<id>` session is that agent speaking (real A2A, hop-guarded by
 * the runtime); anything else is `"human"`. Fresh-install discipline:
 * boot registers these only when at least one cowork agent exists, so an
 * install without teammates never sees them.
 *
 * The same rule covers the roster tools below: changing, removing and
 * reading a teammate's replies only exist once there is a teammate.
 */

import { setTimeout as delay } from "node:timers/promises";
import type { Tool, ToolManifest } from "../../types.ts";
import type { CoworkAgent, CoworkAgentRepo } from "../../cowork/agent-store.ts";
import type { CoworkMailboxRepo } from "../../cowork/mailbox.ts";
import type { ToolRegistry } from "../registry.ts";
import { rootSessionId } from "../../cowork/approval.ts";
import { coworkPayload, HUMAN, runtimeForRoster, type HumanReplyPayload } from "../../cowork/runtime.ts";

/**
 * Register every roster tool the registry does not have yet, and return the
 * names added. Boot calls it when teammates already exist; creating the first
 * teammate calls it too, so none of these needs a restart to appear.
 */
export function registerCoworkRosterTools(
  registry: ToolRegistry,
  agents: CoworkAgentRepo,
  mailbox: CoworkMailboxRepo,
): string[] {
  const tools = [
    createCoworkTeamTool(agents),
    createCoworkSendTool(agents, mailbox),
    createCoworkRepliesTool(agents, mailbox),
    createCoworkUpdateTool(agents, registry),
    createCoworkRemoveTool(agents, mailbox),
  ];
  const gained: string[] = [];
  for (const t of tools) {
    if (registry.has(t.manifest.name)) continue;
    registry.register(t);
    gained.push(t.manifest.name);
  }
  return gained;
}

/**
 * "human" is the person's mailbox address. A teammate whose id were "human"
 * would drain the person's replies and answer them itself.
 */
export function isReservedTeammateName(name: string, id: string): boolean {
  return id === HUMAN || name.trim().toLowerCase() === HUMAN;
}

/** Tool names the registry does not know, so a typo is refused, not stored. */
function unknownTools(registry: ToolRegistry, tools: string[]): string[] {
  return tools.filter((t) => !registry.has(t));
}

/** Resolve a teammate by id or case-insensitive name; `null` when absent. */
function findTeammate(repo: CoworkAgentRepo, q: string): CoworkAgent | null {
  const needle = q.trim().toLowerCase();
  if (!needle) return null;
  const roster = repo.list();
  return (
    roster.find((a) => a.id.toLowerCase() === needle) ??
    roster.find((a) => a.name.toLowerCase() === needle) ??
    null
  );
}

export function ownerTeamBrief(agents: CoworkAgentRepo): string {
  const roster = agents.list();
  if (!roster.length) return "";
  const roles = roster.slice(0, 12).map(({ name, role }) => [name.slice(0, 80), role.slice(0, 160)]);
  return `Your current team (name, role): ${JSON.stringify(roles)}. See cowork_team for full capabilities and availability. ` +
    "For a comparison with a recommendation, a plan based on research, or another multi-part deliverable, " +
    "send a distinct part to a matching colleague now and own the synthesis. The person need only give you the goal. " +
    "Handle simple requests yourself and honor any request to work alone.";
}

export function createCoworkTeamTool(agents: CoworkAgentRepo): Tool {
  const manifest: ToolManifest = {
    name: "cowork_team",
    description:
      "List your configured teammates (persistent cowork agents). Use this " +
      "before cowork_send when unsure who can take a task.",
    permissions: [],
    networkAccess: false,
  };
  return {
    manifest,
    parameters: {},
    async execute() {
      const roster = agents.list();
      if (roster.length === 0) {
        return { ok: true, content: "No teammates are configured.", data: { teammates: [] } };
      }
      const runtime = runtimeForRoster(agents);
      const out = roster.map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role || undefined,
        presence: runtime?.isWorking(a.id) ? "working" : "available",
        instructions: a.instructions || undefined,
        // What they can touch and which model they run on: the two things a
        // person asks before handing a teammate anything consequential.
        tools: a.tools ?? "all (unrestricted)",
        model: a.modelPin ?? "routed per task",
      }));
      return {
        ok: true,
        content: `Teammates: ${out.map((a) => `"${a.name}"${a.role ? ` (${a.role})` : ""} — ${a.presence}`).join(", ")}`,
        data: { teammates: out },
      };
    },
  };
}

export function createCoworkSendTool(agents: CoworkAgentRepo, mailbox: CoworkMailboxRepo): Tool {
  const manifest: ToolManifest = {
    name: "cowork_send",
    description:
      "Hand a task or question to a named teammate (persistent cowork agent). " +
      "They start on it at once, but a turn can take minutes, and the exchange " +
      "appears in the teammate's chat. The owner can collect the result in " +
      "the same turn with cowork_replies(wait_for: messageId).",
    permissions: [],
    networkAccess: false,
  };
  return {
    manifest,
    parameters: {
      to: {
        type: "string",
        description: "Teammate name or id. Call cowork_team first if unsure.",
        required: true,
      },
      message: {
        type: "string",
        description: "What you are asking them to do or answer. Be specific — they have their own role and standing instructions, not yours.",
        required: true,
      },
      thread_id: {
        type: "string",
        description: "Optional conversation thread id, so follow-ups stay together.",
        required: false,
      },
    },
    async execute(args, ctx) {
      const to = typeof args.to === "string" ? args.to.trim() : "";
      const body = typeof args.message === "string" ? args.message.trim() : "";
      // Default the thread to the CHAT this was sent from. The frontend uses
      // the conversation id as its session id, so this is what ties a cowork
      // exchange to the conversation in the sidebar - without it every message
      // was thread-less and a reopened chat could never find its own history.
      // A cowork session's own id would be the wrong anchor (it names the
      // teammate, not the conversation), so it is left thread-less as before.
      const fromChat =
        typeof ctx.sessionId === "string" && !rootSessionId(ctx.sessionId).startsWith("cowork:")
          ? ctx.sessionId
          : null;
      const requestedThread = typeof args.thread_id === "string" && args.thread_id.trim()
        ? args.thread_id.trim()
        : fromChat;
      if (!to || !body) {
        return { ok: false, content: "cowork_send needs 'to' (teammate) and 'message'.", error: "bad_args" };
      }
      const target = findTeammate(agents, to);
      if (!target) {
        const roster = agents.list();
        return {
          ok: false,
          content:
            `No teammate "${to}". Configured: ` +
            (roster.length > 0
              ? roster.map((a) => `"${a.name}"`).join(", ")
              : "(none — no cowork agents are configured)") +
            ". Call cowork_team for details.",
          error: "unknown_teammate",
        };
      }
      // Honest sender: inside a cowork session the speaker IS that agent;
      // anywhere else the request ultimately comes from the person. The ROOT
      // session, so a subagent a teammate spawned is still attributed to that
      // teammate rather than being recorded as the human.
      const root =
        typeof ctx.sessionId === "string" ? rootSessionId(ctx.sessionId) : "";
      const sender = root.startsWith("cowork:") ? root.slice("cowork:".length) : "human";
      if (sender === target.id) {
        return { ok: false, content: "Choose another teammate.", error: "self_message" };
      }
      const outgoing = runtimeForRoster(agents)?.outgoing(sender, target.id);
      if (outgoing && !outgoing.allowed) {
        return { ok: false, content: "This exchange has reached its delegation limit.", error: "cowork_limit" };
      }
      // A peer send continues the active task. A new human request starts its
      // own chain even when it shares a chat with earlier completed tasks.
      const threadId = outgoing?.threadId ?? requestedThread;
      const hops = outgoing?.hops ?? (sender === HUMAN ? 1 : mailbox.lastHopsInThread(threadId) + 1);
      const msg = mailbox.send({
        fromAgentId: sender,
        toAgentId: target.id,
        threadId,
        body,
        // origin: the person's request this chain serves, so the helper's answer finds its way back to them.
        payloadJson: JSON.stringify({ coworkHops: hops, ...(outgoing?.origin ? { origin: outgoing.origin } : {}) }),
      });
      outgoing?.record();
      return {
        ok: true,
        content:
          `Delivered to "${target.name}" (from: ${sender}). Their reply will appear ` +
          `in ${target.name}'s chat in Team activity. ` +
          (sender === HUMAN && msg.threadId === ctx.sessionId
            ? `Continue your part, then call cowork_replies with wait_for="${msg.id}" to use their answer in yours.`
            : "Continue your part of the task."),
        data: {
          messageId: msg.id,
          to: target.id,
          toName: target.name,
          from: sender,
          threadId: msg.threadId,
        },
      };
    },
  };
}

/** Longest reply cowork_replies hands back per message, in characters. */
const REPLY_MAX = 6000;

/**
 * A thread's answers to the person, formatted the way cowork_replies shows
 * them, and who is still working. Unread answers are marked read here, so one
 * answer is not acted on twice whichever road it reached the agent by.
 */
function takeReplies(threadId: string, agents: CoworkAgentRepo, mailbox: CoworkMailboxRepo, all: boolean, requestId?: string) {
  const rows = mailbox.byThread(threadId);
  const nameOf = (id: string) => agents.get(id)?.name ?? id;
  const replies = rows.filter((r) => r.toAgentId === HUMAN && (all || r.status === "pending") &&
    (!requestId || coworkPayload(r).replyTo === requestId));
  // A message from the person stays `pending` until its teammate has
  // finished with it, so this is also who is still working.
  const working = [
    ...new Set(
      rows.filter((r) => r.fromAgentId === HUMAN && r.status === "pending" && (!requestId || r.id === requestId)).map((r) => nameOf(r.toAgentId)),
    ),
  ];

  const lines = replies.map((r) => {
    let p: Partial<HumanReplyPayload> = {};
    try {
      p = JSON.parse(r.payloadJson ?? "{}") as HumanReplyPayload;
    } catch {
      /* an unreadable payload still has a body worth showing */
    }
    const asked = p.replyTo ? rows.find((q) => q.id === p.replyTo)?.body : undefined;
    const about = asked ? ` (to "${asked.slice(0, 80).replace(/\s+/g, " ")}")` : "";
    const body = r.body.length > REPLY_MAX ? `${r.body.slice(0, REPLY_MAX)} … (truncated)` : r.body;
    return p.failed
      ? `${nameOf(r.fromAgentId)} could not answer${about}: ${body}`
      : `${nameOf(r.fromAgentId)}${about}:\n${body}`;
  });
  for (const r of replies) if (r.status === "pending") mailbox.updateStatus(r.id, "read");
  return { replies, working, lines, nameOf };
}

/**
 * Answers that arrived since the agent last looked, as a note for its next
 * turn; empty when nothing new came.
 *
 * cowork_send tells the agent not to wait, so an answer landing between turns
 * reached it only if it remembered to call cowork_replies. On 15 Oct 2026 a
 * small model polled once, too early, and eight minutes later wrote the plan
 * alone while Atlas's answer sat unread. Remembering is no longer the agent's
 * job.
 */
export function teammateRepliesBrief(threadId: string, agents: CoworkAgentRepo, mailbox: CoworkMailboxRepo): string {
  const { lines } = takeReplies(threadId, agents, mailbox, false);
  if (lines.length === 0) return "";
  return [
    "Your teammates answered in this conversation since your last turn. " +
      "Use what they said in this answer, and tell the user it came from them.",
    ...lines,
  ].join("\n\n");
}

/**
 * cowork_replies — what teammates answered the person in this conversation.
 *
 * cowork_send is fire-and-forget, so without this the main agent could hand
 * work out and never use what came back: "ask Atlas, then summarise it for
 * me" could not work, because the answer existed only in the panel. Unread
 * replies are marked read once returned, so one answer is not acted on
 * twice; `all: true` re-reads the whole thread.
 */
export function createCoworkRepliesTool(agents: CoworkAgentRepo, mailbox: CoworkMailboxRepo): Tool {
  const manifest: ToolManifest = {
    name: "cowork_replies",
    description:
      "Read what your teammates answered in this conversation, and who is still " +
      "working. Call it when you need a teammate's answer to continue, or when the " +
      "user asks what a teammate said.",
    permissions: [],
    networkAccess: false,
  };
  return {
    manifest,
    parameters: {
      wait_for: {
        type: "string",
        description: "A cowork_send message ID from this owner chat. Wait up to 45 seconds for that exact result. Repeat with the same ID if still working.",
        required: false,
      },
      thread_id: {
        type: "string",
        description: "Conversation thread id. Omit to use this conversation.",
        required: false,
      },
      all: {
        type: "boolean",
        description: "Include replies already read before. Default: only new ones.",
        required: false,
      },
    },
    async execute(args, ctx) {
      const root = typeof ctx.sessionId === "string" ? rootSessionId(ctx.sessionId) : "";
      const threadId =
        typeof args.thread_id === "string" && args.thread_id.trim()
          ? args.thread_id.trim()
          : root && !root.startsWith("cowork:")
            ? ctx.sessionId
            : "";
      if (!threadId) {
        return { ok: false, content: "cowork_replies needs a thread_id here.", error: "bad_args" };
      }
      const requestId = typeof args.wait_for === "string" ? args.wait_for.trim() : undefined;
      if (args.wait_for !== undefined) {
        const request = requestId && mailbox.get(requestId);
        if (!request || request.fromAgentId !== HUMAN || request.threadId !== ctx.sessionId ||
            threadId !== ctx.sessionId || root.startsWith("cowork:")) {
          return { ok: false, error: "bad_args", content: "Use the cowork_send message ID from this owner chat." };
        }
        const deadline = Date.now() + 45_000;
        let current = request;
        while (current.status === "pending" && Date.now() < deadline) {
          await delay(400, undefined, { signal: ctx.signal });
          const updated = mailbox.get(request.id);
          if (!updated) return { ok: false, error: "missing_request", content: "The delegated request is no longer available." };
          current = updated;
        }
      }
      const all = args.all === true || !!requestId;
      const { replies, working, lines, nameOf } = takeReplies(threadId, agents, mailbox, all, requestId);
      if (requestId && !working.length) {
        const request = mailbox.get(requestId);
        if (request && coworkPayload(request).result?.stopped) {
          return { ok: false, error: "stopped", content: "The delegated request was stopped." };
        }
        if (request?.status === "rejected" || !replies.length) {
          return { ok: false, error: "no_reply", content: lines.join("\n\n") || "The delegated request ended without a reply." };
        }
      }

      const tail = working.length > 0 ? `Still working: ${working.join(", ")}.` : "";
      const content =
        lines.length > 0
          ? [...lines, tail].filter(Boolean).join("\n\n")
          : [all ? "No teammate has answered in this conversation yet." : "No new replies.", tail]
              .filter(Boolean)
              .join(" ");
      return {
        ok: true,
        content,
        data: {
          threadId,
          replies: replies.map((r) => ({ id: r.id, from: nameOf(r.fromAgentId), body: r.body, at: r.createdAt })),
          working,
        },
      };
    },
  };
}

/**
 * cowork_update_teammate — change a teammate instead of living with it.
 *
 * Creation refuses an existing name and told the model to "change that one
 * instead", but nothing could: a typo in a role, a tool the teammate turned
 * out to need, or a model pin that stopped existing stayed for good.
 */
export function createCoworkUpdateTool(agents: CoworkAgentRepo, registry: ToolRegistry): Tool {
  const manifest: ToolManifest = {
    name: "cowork_update_teammate",
    description:
      "Change a teammate: rename them, or change their role, standing instructions, " +
      "tools or model. Use ONLY when the user asks for the change.",
    permissions: [],
    networkAccess: false,
  };
  return {
    manifest,
    parameters: {
      teammate: { type: "string", description: "Current name or id of the teammate.", required: true },
      name: { type: "string", description: "New name. The id stays the same.", required: false },
      role: { type: "string", description: "New one-line role.", required: false },
      instructions: {
        type: "string",
        description: "New standing instructions (replaces the old ones).",
        required: false,
      },
      tools: {
        type: "array",
        description: "The full new list of tool names (replaces the old list). [] means no tools.",
        required: false,
      },
      model: {
        type: "string",
        description: "Model id to pin, or \"\" to let the Brain Stack route again.",
        required: false,
      },
    },
    async execute(args) {
      const current = findTeammate(agents, typeof args.teammate === "string" ? args.teammate : "");
      if (!current) return unknownTeammate(agents, args.teammate);

      const changed: string[] = [];
      let name = current.name;
      if (typeof args.name === "string" && args.name.trim() && args.name.trim() !== current.name) {
        name = args.name.trim();
        const clash = agents
          .list()
          .find((a) => a.id !== current.id && a.name.toLowerCase() === name.toLowerCase());
        if (clash || isReservedTeammateName(name, "")) {
          return {
            ok: false,
            content: clash
              ? `Another teammate is already called "${clash.name}". Nothing was changed.`
              : `"${name}" is reserved for the person. Nothing was changed.`,
            error: "name_taken",
          };
        }
        changed.push("name");
      }
      let tools = current.tools;
      if (args.tools !== undefined) {
        if (!Array.isArray(args.tools)) {
          return { ok: false, content: "tools must be a list of tool names.", error: "bad_args" };
        }
        const list = args.tools.filter((t): t is string => typeof t === "string");
        const unknown = unknownTools(registry, list);
        if (unknown.length > 0) {
          return {
            ok: false,
            content: `No such tool: ${unknown.join(", ")}. Nothing was changed.`,
            error: "unknown_tool",
          };
        }
        tools = list;
        changed.push("tools");
      }
      let role = current.role;
      if (typeof args.role === "string") {
        role = args.role.trim();
        changed.push("role");
      }
      let instructions = current.instructions;
      if (typeof args.instructions === "string") {
        instructions = args.instructions;
        changed.push("instructions");
      }
      let modelPin = current.modelPin;
      if (typeof args.model === "string") {
        modelPin = args.model.trim() || undefined;
        changed.push("model");
      }
      if (changed.length === 0) {
        return {
          ok: false,
          content: "Nothing to change: pass at least one of name, role, instructions, tools, model.",
          error: "bad_args",
        };
      }
      const saved = agents.upsert({ id: current.id, name, role, instructions, modelPin, tools });
      return {
        ok: true,
        content: `Updated "${saved.name}" (${changed.join(", ")}). It applies from their next turn.`,
        data: { id: saved.id, name: saved.name, changed, tools: saved.tools ?? null, model: saved.modelPin ?? null },
      };
    },
  };
}

/**
 * cowork_remove_teammate — the way out. The store could always delete a row;
 * nothing called it, so a teammate made by mistake, or one spending budget
 * nobody wanted, stayed until someone edited the database by hand.
 */
export function createCoworkRemoveTool(agents: CoworkAgentRepo, mailbox: CoworkMailboxRepo): Tool {
  const manifest: ToolManifest = {
    name: "cowork_remove_teammate",
    description:
      "Remove a teammate for good. Messages still waiting for them are cancelled. " +
      "Use ONLY when the user asks for it.",
    permissions: [],
    networkAccess: false,
  };
  return {
    manifest,
    parameters: {
      teammate: { type: "string", description: "Name or id of the teammate to remove.", required: true },
    },
    async execute(args) {
      const target = findTeammate(agents, typeof args.teammate === "string" ? args.teammate : "");
      if (!target) return unknownTeammate(agents, args.teammate);
      const { cancelled } = removeTeammate(agents, mailbox, target.id);
      return {
        ok: true,
        content:
          `Removed "${target.name}".` +
          (cancelled > 0 ? ` ${cancelled} message(s) still waiting for them were cancelled.` : "") +
          " Their past messages stay in the conversation history.",
        data: { id: target.id, name: target.name, cancelled },
      };
    },
  };
}

/**
 * Delete a teammate and cancel what was still waiting for them. Shared by the
 * tool and the Settings list, so both leave the mailbox in the same state.
 * Left pending, those messages would show as "working" in the panel for ever:
 * nobody drains the inbox of a teammate that no longer exists.
 */
export function removeTeammate(
  agents: CoworkAgentRepo,
  mailbox: CoworkMailboxRepo,
  id: string,
): { removed: boolean; cancelled: number } {
  const waiting = mailbox.inbox(id, "pending");
  for (const m of waiting) mailbox.updateStatus(m.id, "rejected");
  return { removed: agents.remove(id), cancelled: waiting.length };
}

function unknownTeammate(agents: CoworkAgentRepo, asked: unknown) {
  const roster = agents.list().map((a) => `"${a.name}"`).join(", ") || "(none)";
  return {
    ok: false,
    content: `No teammate "${typeof asked === "string" ? asked : ""}". Configured: ${roster}.`,
    error: "unknown_teammate",
  };
}
