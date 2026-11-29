/**
 * The artifact tools — six, and the count is the design.
 *
 * The obvious shape for this was fourteen verbs: document_create,
 * document_insert, document_replace_range, document_rewrite_section,
 * document_add_table, chart_create, chart_update, pdf_… and so on. That shape
 * is unaffordable here and `tools/tiers.ts` records why in numbers: every
 * advertised schema is re-sent on EVERY completion, 26 tools already cost 4,901
 * tokens of schema, and one measured task spent 317,000 of its 337,000 tokens
 * re-sending a prefix that never changed. Fourteen more would be the largest
 * schema regression this product has ever shipped.
 *
 * So the verbs collapse. `document_insert`, `document_replace_range` and
 * `document_rewrite_section` are one operation — replace a span with text —
 * differing only in which argument is supplied, and `artifact_edit` takes both
 * shapes. The model loses nothing: it could always express the intent, it just
 * has one door to express it through instead of nine.
 *
 * Two are core tier (`artifact_list`, `artifact_read`) because a task cannot
 * move forward without knowing what exists. The other four live in the drawer.
 *
 * SECURITY. Nothing here opens a new hole: every store write goes through
 * `artifactStoreGuard`, so `read_only` mode blocks an artifact edit and a path
 * cannot escape the artifact root. `artifact_export` is the only tool that writes outside it, and it can
 * only reach the workspace roots the user already granted.
 */

import type { Database } from "bun:sqlite";
import type { Tool, ToolManifest } from "../../types.ts";
import { extname, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  PermissionDeniedError,
  pathWithin,
  realpathBestEffort,
} from "../../egress/tool-permissions.ts";
import { canAskAHuman, permissionMode } from "../../core/permission-mode.ts";
import {
  ArtifactStore,
  isArtifactKind,
  looksLikeHtml,
  titleExtension,
  type Artifact,
  type ArtifactKind,
} from "../../artifacts/store.ts";
import { APP_AUTHORING_BRIEF } from "../../artifacts/app.ts";
import { BOARD_BRIEF, validateBoard } from "../../artifacts/board.ts";
import {
  applyPdfEdits,
  isPdf,
  parsePdfEdits,
  pdfFields,
  pdfFromMarkdown,
  unsupportedChars,
  pdfLayout,
  pdfText,
  PDF_MAX_BYTES,
} from "../../artifacts/pdf.ts";
import { docxReplace, docxText, isDocx } from "../../artifacts/docx.ts";
import { readScan } from "../../artifacts/scan-ocr.ts";
import { ArtifactExporter, EXPORT_FORMATS, artifactFile, isExportAs } from "../../artifacts/export.ts";
import type { ArtifactPreviewServer } from "../../artifacts/preview.ts";
import { openInBrowser } from "../../egress/mcp-oauth.ts";
import { transportFor, type OutboundFile } from "../../transports/registry.ts";
import {
  ensureWorkspace,
  getActiveWorkspaceId,
  getWorkspace,
} from "../../memory/workspaces.ts";
import { loadUserConfig } from "../../core/user-loader.ts";

/**
 * The workspace an artifact belongs to, on a machine that has never been set up.
 *
 * `getActiveWorkspaceId` returns null until something has set one, which on a
 * fresh install is always — nobody has opened a directory yet. Falling back to
 * a named default (creating it if needed) means the first artifact a stranger
 * ever makes has somewhere to live, instead of failing with "no active
 * workspace", which is a sentence about our data model and not about anything
 * they did.
 */
export function activeWorkspaceId(db: Database): string {
  const active = getActiveWorkspaceId(db);
  // A stale pointer (the workspace was deleted) is the same situation as no
  // pointer at all, so check the row actually exists rather than trusting the id.
  if (active && getWorkspace(db, active)) return active;
  return ensureWorkspace(db, "default").id;
}

/**
 * A board's text as it is stored (validated, normalised JSON), or the reason it
 * cannot be one, said so the agent can fix it. Dropped blocks are named in a
 * note: the board is kept, and the agent learns which parts did not make it.
 */
function boardContent(content: string, title: string): { text?: string; note?: string; error?: string } {
  const { board, dropped, error } = validateBoard(content, title);
  if (!board) {
    return { error: `artifact: this board cannot be drawn: ${error}${dropped.length ? `; dropped blocks ${dropped.join(", ")}` : ""}. Check the board shape in the artifact_create description.` };
  }
  const note = dropped.length ? ` Blocks ${dropped.join(", ")} did not fit their shape and were left out; fix them with artifact_edit.` : "";
  return { text: JSON.stringify(board, null, 1), note };
}

/**
 * An artifact by id, but only from the active workspace.
 *
 * `artifact_list` filters by workspace; the by-id tools did not, so a model
 * holding an id from workspace A could read, edit, export, delete or send it
 * from B (Astra, D2, 20 Sep). The workspace is the isolation boundary the
 * brief promises, so it is checked once here, for all of them. "Not found"
 * rather than "belongs elsewhere": the other workspace's existence is not
 * this one's business.
 */
function artifactInScope(deps: Pick<ArtifactToolDeps, "db" | "store">, id: string): Artifact | null {
  const a = deps.store.get(id);
  if (!a || a.workspaceId !== activeWorkspaceId(deps.db)) return null;
  return a;
}

/**
 * Where an artifact was made, in words, or null when that is not knowable.
 *
 * The listing is the only way the model can resolve "the report I made on
 * Telegram" from a voice call or the desktop. Artifacts are already shared
 * across every surface (they belong to the workspace, not the conversation),
 * so what was missing was never access, it was this one fact. A desktop chat
 * id is a bare uuid, and a voice call runs in that same session.
 */
function madeWhere(sessionId: string): string | null {
  const colon = sessionId.indexOf(":");
  if (colon === -1) return /^[0-9a-f-]{36}$/i.test(sessionId) ? "in the desktop app" : null;
  return transportFor(sessionId.slice(0, colon)) ? `on ${platformName(sessionId)}` : null;
}

/** One line per artifact, the shape every listing uses. */
function line(a: Artifact): string {
  const where = madeWhere(a.createdBy);
  const made = `made ${where ? `${where}, ` : ""}${new Date(a.createdAt).toISOString().slice(0, 10)}`;
  return `- ${a.id}  [${a.kind}] ${a.title}  (v${a.version}, ${a.bytes} bytes, ${made})`;
}

/**
 * The guard the store itself writes through.
 *
 * The store owns its own file writes, so the permission check has to reach
 * inside it rather than sitting in front of it — otherwise `read_only` mode
 * would be enforced by whichever tools remembered to ask, which is the kind of
 * promise that has exactly as many holes as there are callers.
 *
 * It does NOT go through `resolveAllowedPath`. That function's deny wall
 * refuses the whole profile dir, and the artifact root lives inside it, so the
 * first version of this guard refused every write on every install (17 Sep:
 * `artifact_create` failed twice with PermissionDeniedError). The wall is right
 * to stay whole for the agent's own fs tools, which pick their paths; exempting
 * `artifacts/` there would let `write_file` rewrite version bytes behind the
 * store's back. The store picks its own paths from a uuid, so it keeps the two
 * checks that still mean something here: `read_only` refuses a write, and the
 * realpath of the target must stay inside the root. It throws, and the registry
 * turns a throw into a structured tool error, so there is nothing to catch here.
 */
export function artifactStoreGuard(root: string): (path: string, mode: "read" | "write") => string {
  return (path, mode) => {
    if (mode === "write" && permissionMode() === "read_only") {
      throw new PermissionDeniedError(
        `read-only mode: the artifact store may not write "${path}".`,
      );
    }
    const target = realpathBestEffort(resolve(path));
    if (!pathWithin(target, realpathBestEffort(resolve(root)))) {
      throw new PermissionDeniedError(`path "${target}" is outside the artifact store`);
    }
    return path;
  };
}

export interface ArtifactToolDeps {
  db: Database;
  store: ArtifactStore;
  /** Where `artifact_export` is allowed to put a copy. */
  workspaceRoots: string[];
}

/**
 * Long writing in two passes, the way Claude fills a document (compared 20 Oct):
 * the whole shape first, then each part in its place, with one plain line in
 * the chat between parts. The desktop draws a [[...]] line as a grey "still to
 * come" line and writes each part over it letter by letter, so a 30-second
 * document is visible progress instead of a silent wait.
 */
export const DRAFT_IN_PARTS =
  "Long writing (three or more parts: a plan, a report, a guide) is written the way a person drafts: " +
  "first call this with the title, one opening line and every part's heading, each heading followed by " +
  "a placeholder line on its own that says what the part will hold, written as [[...]] (for example " +
  "[[Day 1: three places to see and one tip]]). Headings are real words, never a placeholder, and a " +
  "placeholder is never inside a heading, a list or a sentence: one per part, on a line by itself. " +
  "The user sees the whole shape at once. Then fill the parts " +
  "in order with artifact_edit, find = that placeholder line exactly, replace = the finished part. Before " +
  "each edit say one short plain line in the chat about what you are writing now (\"The outline is ready; " +
  "now day 1.\"), and after the last one say in one line that it is ready and can be edited in the panel " +
  "or changed by asking. Short writing (one or two parts, under about 300 words) is a single call.";

/**
 * A written document says when it was written and for whom, under its title,
 * like a dated letter or a Claude doc's date and author (Darius, 20 Oct: "sa
 * arate ca un document oficial"). In the computer's own language: "20 octombrie
 * 2026 la 16:20" here, "October 20, 2026 at 4:20 PM" on an English Windows. No
 * name before onboarding, then the date alone. Written into the text, so the
 * panel, the chat card, a PDF, a Word file and Google Docs all carry it.
 */
export function withDateline(markdown: string, name: string, at = new Date()): string {
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(at);
  const line = `_${name.trim() ? `${when} · ${name.trim()}` : when}_`;
  const title = /^\s*# [^\n]*\n?/.exec(markdown);
  if (!title) return `${line}\n\n${markdown}`;
  return `${title[0].trimEnd()}\n\n${line}\n\n${markdown.slice(title[0].length).replace(/^\n+/, "")}`;
}

const encodedExtensions = new Set(".mp4 .m4v .mov .avi .mkv .webm .mp3 .wav .ogg .flac .aac .png .jpg .jpeg .gif .webp .avif .bmp .ico .pdf .doc .docx .xls .xlsx .ppt .pptx .zip .gz .7z .rar .exe .dll .wasm .glb".split(" "));

function authoredTextError(kind: ArtifactKind, title: string, content: string): string | undefined {
  const ext = kind === "file" || kind === "code" ? titleExtension(title) : null;
  if (ext && encodedExtensions.has(ext)) {
    return `A ${ext} file needs encoded bytes. Generate or import the actual file, or choose a text format.`;
  }
  if (kind === "json" || ext === ".json") {
    try { JSON.parse(content); }
    catch { return "The JSON cannot be read. Correct its syntax and save again."; }
  }
  return undefined;
}

const checkAppAction = " Call artifact_preview and open its app link with the browser tool. Before reporting completion, exercise its main local action with sample input. For a visible text result, call artifact_preview again with expected_text matching the expected changed output. For a visual result or non-interactive design, inspect a screenshot. Fix errors with artifact_edit and repeat. If verification is unavailable, report it as unverified.";

export function createArtifactCreateTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_create",
    description:
      // The first sentence is all the drawer index shows, so "board" has to be in it (1 Oct:
      // asked for a board, the model never saw the word and drew a widget table instead).
      // "design" and "animation" too: list_tools filters on these words, and a
      // drawer search for "animation" that finds nothing ends in "I can't" (17 Oct).
      "Make a document, chart, board, design, animation or file (plan, itinerary, dashboard, poster, animated title, diagram, CSV) the user keeps. " +
      "Put the result HERE instead of in the reply whenever it is longer than " +
      "about 15 lines, stands on its own, or is something the user will want to " +
      "edit, re-read or reuse after this conversation: a report, a summary, a " +
      "plan, a draft, a dataset, a script, an interactive chart or tool. Those " +
      "conditions are the instruction to call this: a long answer typed into " +
      "chat scrolls away and cannot be edited or exported. Returns a stable id " +
      "you can change later by name, from any surface: chat, a voice call, or a " +
      "connected chat app.\n\n" +
      "Kinds: markdown (prose: reports, plans, notes, drafts, comparisons; it renders " +
      "headings, lists and tables, and exports to PDF or Word; a plan or guide with a ## per part " +
      "shows in the chat as a card of sections, and a part can carry a picture: ![caption](https://...) with an " +
      "address from a fetch_url `Picture:` line, never an invented one), document (only for prose " +
      "you write as HTML), app (see below), table (JSON " +
      "rows, downloads as an Excel sheet), code, json, html, file (any other file type: a CSV, " +
      "a script, a calendar invite. End the title with its extension, e.g. leads.csv, and put the " +
      "file's text in content; it downloads under that name), pdf (write the content as markdown: # headings, " +
      "paragraphs, - lists; it becomes a real A4 PDF the user can sign and fill in the panel).\n\n" +
      "app = " + APP_AUTHORING_BRIEF + " Charts are apps: there is no separate " +
      "chart kind, because a chart is an app with no controls. So are designs (a poster, flyer, " +
      "invitation, social post or page mockup: load the design_guide tool and read it first, every " +
      "time; it has the artboard sizes, the skeleton that scales to fit the panel, type, colour and " +
      "a checklist) and animations (an animated title, logo, explainer " +
      "or loop: it plays by itself and loops, with CSS @keyframes or requestAnimationFrame, never a " +
      "video file). Never answer that you cannot design or animate: make the app.\n\n" +
      "Prefer a board for anything the user will look at rather than read: a plan, a dashboard, a diagram, " +
      "an itinerary, a campaign. " + BOARD_BRIEF + "\n\n" + DRAFT_IN_PARTS,
    permissions: ["fs:write", "fs:read"],
    networkAccess: false,
    allowedPaths: [deps.store.root],
  };

  return {
    manifest,
    parameters: {
      kind: {
        type: "string",
        description:
          "markdown | document | app | board | table | code | json | html | file | pdf. " +
          "Pick 'markdown' for anything the user will read; 'pdf' when they asked for a PDF; " +
          "'app' for a chart, a tool, a design or an animation; " +
          "'file' with the extension in the title (leads.csv) when they asked for a CSV or any other file type.",
        required: true,
      },
      title: { type: "string", description: "Short human title, one line.", required: true },
      content: { type: "string", description: "The full content.", required: true },
    },
    async execute(args, ctx) {
      const asked = args.kind;
      if (!isArtifactKind(asked)) {
        return {
          ok: false,
          error: "bad_args",
          content: `artifact_create: unknown kind "${String(asked)}".`,
        };
      }
      // Prose sent as a 'document' in Markdown is stored as markdown, where it
      // renders and exports properly (see looksLikeHtml).
      // A PDF asked for is written as markdown too: the panel shows it formatted,
      // like a document, and its card's Download PDF makes the file. Shown as a
      // PDF it was a white sheet in a page viewer (23 Oct, his ask). PDFs that
      // arrive as files (downloads, uploads) stay PDFs.
      const forPdf = asked === "pdf";
      const kind: ArtifactKind =
        forPdf || (asked === "document" && typeof args.content === "string" && !looksLikeHtml(args.content)) ? "markdown" : asked;
      if (!ArtifactStore.isTextKind(kind)) {
        return {
          ok: false,
          error: "bad_args",
          content:
            `artifact_create cannot author a ${kind} from text. ` +
            "Create the content as 'markdown' and export it to that format instead.",
        };
      }
      const title = typeof args.title === "string" ? args.title : "";
      const content = typeof args.content === "string" ? args.content : "";
      if (!title.trim()) {
        return { ok: false, error: "bad_args", content: "artifact_create: 'title' is required." };
      }
      if (!content) {
        return { ok: false, error: "bad_args", content: "artifact_create: 'content' is required." };
      }
      // A file is named by its title, so the title carries its type: without
      // one it can only download as .bin, which nothing opens (6 Oct, a CSV).
      if (kind === "file" && !titleExtension(title)) {
        return {
          ok: false,
          error: "bad_args",
          content:
            "artifact_create: a 'file' needs its file type at the end of the title, " +
            "e.g. leads.csv or notes.txt, so it downloads as that type.",
        };
      }

      const invalid = authoredTextError(kind, title, content);
      if (invalid) return { ok: false, error: "bad_args", content: invalid };
      const checked = kind === "board" ? boardContent(content, title) : null;
      if (checked?.error) return { ok: false, error: "bad_args", content: checked.error };
      const prose = kind === "markdown" ? withDateline(content, loadUserConfig().userName) : content;

      const a = deps.store.create({
        kind,
        title,
        content: checked?.text ?? prose,
        workspaceId: activeWorkspaceId(deps.db),
        sessionId: ctx.sessionId,
        // Provenance, so a later "the report I made on WhatsApp" has something
        // to match on. The session id already encodes the surface.
        origin: { session: ctx.sessionId },
      });
      // A PDF whose alphabet the bundled face cannot draw comes out blank on
      // the page while the text still copies out of it. Said here, once, so the
      // agent can tell the person rather than handing over an empty sheet.
      const blank = forPdf ? await unsupportedChars(content) : [];
      // So "one page" can be answered from the file, not guessed.
      const pages = forPdf ? (await PDFDocument.load(await pdfFromMarkdown(prose, title))).getPageCount() : 0;
      // Said as the PDF it is. "Created markdown" read as a failure: the agent
      // exported a second copy and spent turns counting its pages (23 Oct).
      const pdfNote = forPdf
        ? ` This IS the PDF that was asked for, and it is done: shown formatted in the panel, and the Download PDF button on its card saves it as a PDF of ${pages} page${pages === 1 ? "" : "s"} (counted from the file). Do not export or check it again; tell the person it is ready. To change it, edit this artifact.`
        : "";
      // A page the agent has never seen is a page it cannot call done (3 Nov):
      // it used to write a voxel scene once and stop, with no way to look at it.
      const lookNote = a.kind === "app" || a.kind === "html"
        ? checkAppAction
        : "";
      const warning = blank.length > 0
        ? ` WARNING: these characters have no glyph in the bundled font and will be BLANK on the page: ${blank.slice(0, 20).join("")}. Tell the user, and offer a markdown or document artifact instead, which has no such limit.`
        : "";
      return {
        ok: true,
        // The id is for later edits. Haiku read it out ("artifact id 541d8f5f-…")
        // together with how the tool counted pages (24 Oct): noise to a person.
        content: `Created ${forPdf ? "the PDF" : a.kind} "${a.title}" — id ${a.id} (v1, ${a.bytes} bytes).${pdfNote}${lookNote}${warning}${checked?.note ?? ""} Its card is already in the chat: do not write the id, or how a tool reported it, in your reply.`,
        data: { id: a.id, kind: a.kind, title: a.title, version: a.version, ...(lookNote ? { verification: "unverified" } : {}) },
      };
    },
  };
}

export function createArtifactListTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_list",
    description:
      "List the durable artifacts (documents, reports, charts, tables, files) in " +
      "this workspace, newest first. Check here before making a new one — the user " +
      "often means something that already exists.",
    permissions: [],
    networkAccess: false,
  };

  return {
    manifest,
    parameters: {
      kind: { type: "string", description: "Optional filter, e.g. 'document'.", required: false },
      limit: { type: "number", description: "How many to return (default 50).", required: false },
    },
    async execute(args) {
      const kind = isArtifactKind(args.kind) ? (args.kind as ArtifactKind) : undefined;
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      const items = deps.store.list({
        workspaceId: activeWorkspaceId(deps.db),
        kind,
        limit,
      });
      if (items.length === 0) {
        // The fresh-install sentence. "No artifacts" states a fact about our
        // table; this states what to do about it.
        return {
          ok: true,
          content: kind
            ? `No ${kind} artifacts yet.`
            : "No artifacts yet — use artifact_create to make the first one.",
          data: { items: [] },
        };
      }
      return {
        ok: true,
        content: `${items.length} artifact(s):\n${items.map(line).join("\n")}`,
        data: { items },
      };
    },
  };
}

export function createArtifactReadTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_read",
    description:
      "Read an artifact's content by id, so you can answer about it or edit it " +
      "accurately. Pass `version` to read an older one. A PDF or Word file reads " +
      "as its text; a PDF also lists its form fields, and with `layout: true` " +
      "where each line of text sits, which is what artifact_edit `place` needs.",
    permissions: ["fs:read"],
    networkAccess: false,
    allowedPaths: [{ path: deps.store.root, mode: "read" }],
  };

  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
      version: { type: "number", description: "Optional: an older version number.", required: false },
      layout: {
        type: "boolean",
        description: "PDF only: also return each line's position (page, y, x range).",
        required: false,
      },
    },
    async execute(args) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_read: 'id' is required." };
      const a = artifactInScope(deps, id);
      if (!a) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };

      const version = typeof args.version === "number" ? args.version : undefined;
      if (a.kind === "pdf") {
        // The bytes are useless to the model; the words are what it can act on.
        const bytes = deps.store.readBytes(id, version);
        if (bytes === null) {
          return { ok: false, error: "not_found", content: `Artifact ${id} has no version ${String(version)}.` };
        }
        let text = await pdfText(bytes);
        if (!text) {
          // A scan: read its page images on this computer (artifacts/scan-ocr.ts).
          const scan = await readScan(bytes);
          text = "text" in scan
            ? `(Scanned PDF, read by OCR on this computer: a few letters may be wrong.)\n${scan.text}`
            : `(This PDF has no extractable text: it is likely a scan, and ${scan.error}.)`;
        }
        const fields = await pdfFields(bytes).catch(() => []);
        const parts = [text];
        if (fields.length > 0) {
          parts.push(
            "Form fields (fill with artifact_edit `fields`):\n" +
              fields.map((f) => `- ${f.name} (${f.type})${f.value ? ` = ${f.value}` : ""}`).join("\n"),
          );
        } else {
          parts.push("This PDF has no form fields. To write on it, use artifact_read with layout: true, then artifact_edit `place`.");
        }
        if (args.layout === true) parts.push(`Layout (y = top of line, x = where its text starts and ends; fractions of the page):\n${await pdfLayout(bytes)}`);
        return {
          ok: true,
          content: parts.join("\n\n"),
          data: { id, kind: a.kind, title: a.title, version: version ?? a.version, fields },
        };
      }
      if (a.kind === "docx") {
        const bytes = deps.store.readBytes(id, version);
        if (bytes === null) {
          return { ok: false, error: "not_found", content: `Artifact ${id} has no version ${String(version)}.` };
        }
        return {
          ok: true,
          content: docxText(bytes) || "(This Word document has no text.)",
          data: { id, kind: a.kind, title: a.title, version: version ?? a.version },
        };
      }
      const content =
        version === undefined
          ? deps.store.read(id)
          : deps.store.readVersion(id, version);
      if (content === null) {
        return {
          ok: false,
          error: "not_found",
          content: `Artifact ${id} has no version ${String(version)}.`,
        };
      }
      return {
        ok: true,
        content,
        data: { id, kind: a.kind, title: a.title, version: version ?? a.version },
      };
    },
  };
}

export function createArtifactEditTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_edit",
    description:
      "Change part of an artifact without rewriting it. Either pass `find` + " +
      "`replace` (exact string swap, the usual case), or `content` to replace the " +
      "whole thing. Every edit makes a new version and the old ones stay, so this " +
      "is safe to do repeatedly and can be rolled back. Prefer find/replace: it " +
      "keeps the user's own edits to the rest of the document. A Word file takes " +
      "find/replace only, and keeps its layout. A PDF takes `fields` (fill its form) " +
      "and `place` (write text at a position from artifact_read layout). Never place " +
      "a signature: signing is the user's, in the Artifacts panel. A [[...]] placeholder " +
      "line from a draft in parts is filled the same way: `find` is that line exactly, " +
      "written before `replace`.",
    permissions: ["fs:write", "fs:read"],
    networkAccess: false,
    allowedPaths: [deps.store.root],
  };

  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
      find: { type: "string", description: "Exact text to replace.", required: false },
      replace: { type: "string", description: "What to put in its place.", required: false },
      content: { type: "string", description: "Replace the entire content instead.", required: false },
      rollback_to: { type: "number", description: "Restore this version (written forward as a new one).", required: false },
      note: { type: "string", description: "One line on what changed.", required: false },
      fields: {
        type: "object",
        description: "PDF only: form field name -> value. Checkbox values are \"true\"/\"false\".",
        required: false,
        schema: { type: "object", additionalProperties: { type: "string" } },
      },
      place: {
        type: "array",
        description: "PDF only: text to write on a page. y is the TOP of the text, as fractions from artifact_read layout.",
        required: false,
        schema: {
          type: "array",
          items: {
            type: "object",
            properties: {
              page: { type: "number", description: "1-based page number" },
              x: { type: "number", description: "0-1 from the left" },
              y: { type: "number", description: "0-1 from the top" },
              text: { type: "string" },
              size: { type: "number", description: "Font size in points, default 10" },
            },
            required: ["page", "x", "y", "text"],
          },
        },
      },
    },
    async execute(args, ctx) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_edit: 'id' is required." };
      const existing = artifactInScope(deps, id);
      if (!existing) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
      const verifyApp = existing.kind === "app" || existing.kind === "html";
      const verification = verifyApp ? { verification: "unverified" } : {};
      const nextCheck = verifyApp ? checkAppAction : "";

      if (typeof args.rollback_to === "number") {
        const rolled = deps.store.rollback(id, args.rollback_to, ctx.sessionId);
        if (!rolled) {
          return {
            ok: false,
            error: "not_found",
            content: `Artifact ${id} has no version ${args.rollback_to}.`,
          };
        }
        return {
          ok: true,
          content: `Restored "${rolled.title}" to the content of v${args.rollback_to}, saved as v${rolled.version}.${nextCheck}`,
          data: { id, version: rolled.version, title: rolled.title, kind: rolled.kind, ...verification },
        };
      }

      const note = typeof args.note === "string" ? args.note : undefined;

      if (existing.kind === "pdf" && (args.fields !== undefined || args.place !== undefined)) {
        const edits: unknown[] = [];
        if (args.fields && typeof args.fields === "object" && !Array.isArray(args.fields)) {
          for (const [name, value] of Object.entries(args.fields as Record<string, unknown>)) {
            edits.push({ type: "field", name, value: String(value) });
          }
        }
        if (Array.isArray(args.place)) {
          for (const p of args.place as Array<Record<string, unknown>>) {
            edits.push({
              type: "text",
              page: typeof p.page === "number" ? p.page - 1 : p.page,
              x: p.x, y: p.y, text: p.text,
              size: typeof p.size === "number" ? p.size : 10,
            });
          }
        }
        if (edits.length === 0) {
          return { ok: false, error: "bad_args", content: "artifact_edit: `fields` or `place` was given but held nothing to apply." };
        }
        let parsed;
        try {
          parsed = parsePdfEdits(JSON.stringify({ edits }));
        } catch (e) {
          return {
            ok: false,
            error: "bad_args",
            content: `artifact_edit: ${e instanceof Error ? e.message : String(e)} Pages are 1-based; x and y are fractions between 0 and 1.`,
          };
        }
        const current = deps.store.readBytes(id);
        if (!current) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
        const next = await applyPdfEdits(current, parsed);
        const updated = deps.store.write(id, next, ctx.sessionId, note ?? "filled");
        return {
          ok: true,
          content:
            `Filled "${updated!.title}": ${edits.length} change(s), now v${updated!.version}. ` +
            "Tell the user it is ready to check, date and sign in the Artifacts panel.",
          data: { id, version: updated!.version, title: updated!.title, kind: updated!.kind },
        };
      }

      if (existing.kind === "docx") {
        const find = typeof args.find === "string" ? args.find : "";
        if (!find) {
          return {
            ok: false,
            error: "unsupported",
            content:
              "artifact_edit changes a Word file with `find` + `replace` only, so its layout " +
              "survives. Read it first (artifact_read) and replace one blank or phrase at a time.",
          };
        }
        const current = deps.store.readBytes(id);
        if (!current) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
        const next = docxReplace(current, find, typeof args.replace === "string" ? args.replace : "");
        if (!next) {
          return {
            ok: false,
            error: "not_found",
            content:
              `artifact_edit: that exact text is not inside one paragraph of "${existing.title}". ` +
              "Read it again and use a shorter snippet from a single line.",
          };
        }
        const updated = deps.store.write(id, next, ctx.sessionId, note ?? "edited");
        return {
          ok: true,
          content: `Edited "${updated!.title}", now v${updated!.version}.`,
          data: { id, version: updated!.version, title: updated!.title, kind: updated!.kind },
        };
      }

      if (existing.kind === "pdf" && typeof args.content !== "string") {
        // A PDF has no editable text runs, only glyphs placed on a page, so a
        // find/replace has nothing to find. Said plainly so the model offers
        // the two things that do work instead of retrying.
        return {
          ok: false,
          error: "unsupported",
          content:
            "artifact_edit cannot change words already printed in a PDF. Fill it instead " +
            "(`fields` for its form, `place` to write on a line; artifact_read with " +
            "layout: true shows where), rewrite it whole (`content` as markdown), or tell " +
            "the user to edit it in the Artifacts panel.",
        };
      }

      if (typeof args.content === "string") {
        if (existing.kind === "pdf") {
          const updated = deps.store.write(id, await pdfFromMarkdown(args.content, existing.title), ctx.sessionId, note ?? "rewrote");
          return {
            ok: true,
            content: `Rewrote "${updated!.title}" as a new PDF, v${updated!.version} (${updated!.bytes} bytes).`,
            data: { id, version: updated!.version, title: updated!.title, kind: updated!.kind },
          };
        }
        const invalid = authoredTextError(existing.kind, existing.title, args.content);
        if (invalid) return { ok: false, error: "bad_args", content: invalid };
        const board = existing.kind === "board" ? boardContent(args.content, existing.title) : null;
        if (board?.error) return { ok: false, error: "bad_args", content: board.error };
        const updated = deps.store.write(id, board?.text ?? args.content, ctx.sessionId, note ?? "rewrote");
        return {
          ok: true,
          content: `Rewrote "${updated!.title}" — now v${updated!.version} (${updated!.bytes} bytes).${board?.note ?? ""}${nextCheck}`,
          data: { id, version: updated!.version, title: updated!.title, kind: updated!.kind, ...verification },
        };
      }

      const find = typeof args.find === "string" ? args.find : "";
      if (!find) {
        return {
          ok: false,
          error: "bad_args",
          content: "artifact_edit: pass either 'find' + 'replace', or 'content', or 'rollback_to'.",
        };
      }
      const replace = typeof args.replace === "string" ? args.replace : "";
      const current = deps.store.read(id) ?? "";
      if (!current.includes(find)) {
        // Say how it failed, not just that it did: the model's next move is to
        // re-read and try a shorter anchor, and it can only choose that if it
        // knows the text was absent rather than the id being wrong.
        return {
          ok: false,
          error: "not_found",
          content:
            `artifact_edit: that exact text is not in "${existing.title}". ` +
            "Read it first (artifact_read) and match a shorter, unique snippet.",
        };
      }
      // First occurrence only. A blind replace-all is how a one-word anchor
      // silently rewrites a document in ten places the user never looked at.
      const next = current.replace(find, replace);
      // A board is JSON: an edit that breaks it is refused here, not drawn as a blank later.
      const invalid = authoredTextError(existing.kind, existing.title, next);
      if (invalid) return { ok: false, error: "bad_args", content: invalid };
      const board = existing.kind === "board" ? boardContent(next, existing.title) : null;
      if (board?.error) return { ok: false, error: "bad_args", content: board.error };
      const updated = deps.store.write(id, board?.text ?? next, ctx.sessionId, note ?? "edited");
      return {
        ok: true,
        content: `Edited "${updated!.title}" — now v${updated!.version} (${updated!.bytes} bytes).${board?.note ?? ""}${nextCheck}`,
        data: { id, version: updated!.version, title: updated!.title, kind: updated!.kind, ...verification },
      };
    },
  };
}

export function createArtifactExportTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_export",
    description:
      "Write a copy of an artifact to a real file the user can open or attach. " +
      "Without `dest` it lands in the workspace root under its own name. An " +
      "`app` gets its chart library inlined, so the file works offline. " +
      "Asked for a PDF of something already written? Pass format:\"pdf\" here " +
      "instead of saying you cannot: any text artifact is rendered to a real " +
      "PDF on the way out, and the artifact itself is left as it is.",
    // The real file access happens inside ArtifactExporter, which owns the
    // manifest that guards it. Declaring the permissions twice would let the
    // two drift, and the one that matters is the one at the write.
    permissions: [],
    networkAccess: false,
  };
  const exporter = new ArtifactExporter(deps.store, deps.workspaceRoots);

  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
      dest: {
        type: "string",
        description: "Optional absolute path (or filename) to write to.",
        required: false,
      },
      format: {
        type: "string",
        description:
          "Optional: \"pdf\" (any text artifact), \"docx\" (Word, from the same markdown), " +
          "\"xlsx\" (Excel, from a table artifact or a markdown table). A dest ending in " +
          ".pdf/.docx/.xlsx does the same. Nothing else is written: pptx and the rest are refused.",
        required: false,
      },
    },
    async execute(args) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_export: 'id' is required." };
      const a = artifactInScope(deps, id);
      if (!a) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
      const dest = typeof args.dest === "string" ? args.dest : undefined;
      // What was asked for: the explicit format, else the destination's
      // extension. Anything but a PDF or the artifact's own format used to
      // go through as the source bytes under that name: a "wrong.xlsx" that
      // was markdown inside, reported as exported (Astra, D1, 20 Sep).
      const native = ArtifactStore.extensionOf(a).slice(1);
      const asked = (typeof args.format === "string" ? args.format : extname(dest ?? "").slice(1))
        .trim().toLowerCase();
      const convertible = ArtifactStore.isTextKind(a.kind) && a.kind !== "pdf";
      if (asked && asked !== native && !(convertible && isExportAs(asked))) {
        return {
          ok: false,
          error: "unsupported_format",
          content:
            `Cinderpaw cannot write .${asked}. This artifact exports as .${native}` +
            (convertible ? ` or as ${EXPORT_FORMATS.map((f) => "." + f).join(", ")}` : "") +
            ". Tell the user which of those you can give them.",
        };
      }
      const format = convertible && isExportAs(asked) ? asked : undefined;
      const res = await exporter.run(a, dest, format);
      return {
        ok: true,
        content: `Exported "${a.title}" to ${res.path}.${res.note}`,
        data: {
          id, path: res.path, bytes: res.bytes,
          title: a.title, kind: a.kind, version: a.version,
        },
      };
    },
  };
}

export function createArtifactDeleteTool(deps: ArtifactToolDeps): Tool {
  const manifest: ToolManifest = {
    name: "artifact_delete",
    description:
      "Hide an artifact from the workspace. The content is kept and can be " +
      "restored by the user, so this is not a destructive delete.",
    permissions: [],
    networkAccess: false,
  };

  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
    },
    async execute(args, ctx) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_delete: 'id' is required." };
      const a = artifactInScope(deps, id);
      if (!a) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
      deps.store.remove(id, ctx.sessionId);
      return {
        ok: true,
        content: `Removed "${a.title}" from the workspace. The content is kept and can be restored.`,
        data: { id, title: a.title, kind: a.kind, version: a.version },
      };
    },
  };
}

/**
 * A real file from the web, into the store: the official form, not a summary of it.
 *
 * `fetch_url` returns text, 32 KB of it, so an agent asked for "the REV 3
 * forms" could read the page that links them and never hold one. This keeps the
 * bytes exactly as served, through the same egress proxy (SSRF block, audit,
 * rate limit), and accepts only what the store can do something with: a PDF or
 * a Word document, recognised by their bytes, not by a URL ending in .pdf.
 */
export function createArtifactDownloadTool(deps: ArtifactToolDeps & { allowedDomains: string[] }): Tool {
  const manifest: ToolManifest = {
    name: "artifact_download",
    description:
      "Download a PDF or Word (.docx) file from an HTTPS link into the artifacts, " +
      "byte for byte, so it can be read, filled and signed. Use it for official " +
      "forms and documents; use fetch_url to read a web page. Find the file's own " +
      "link first (the page that lists it is not the file).",
    permissions: ["network:outbound", "fs:write", "fs:read"],
    networkAccess: true,
    allowedDomains: deps.allowedDomains,
    allowedPaths: [deps.store.root],
  };

  return {
    manifest,
    parameters: {
      url: { type: "string", description: "HTTPS link to the file itself.", required: true },
      title: { type: "string", description: "Optional name; defaults to the file's own name.", required: false },
    },
    async execute(args, ctx) {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (!url.startsWith("https://")) {
        return { ok: false, error: "bad_args", content: "artifact_download needs an https:// link." };
      }
      const res = await ctx.fetch(url, { method: "GET", timeoutMs: 60_000, maxBytes: PDF_MAX_BYTES + 1 });
      if (!res.ok) return { ok: false, error: "http_error", content: `The server answered HTTP ${res.status} for ${url}.` };
      if (!res.bytes) return { ok: false, error: "unsupported", content: "This build cannot download files." };
      const bytes = await res.bytes();
      if (res.truncated || bytes.byteLength > PDF_MAX_BYTES) {
        return { ok: false, error: "too_large", content: "That file is larger than 20 MB, which is the most an artifact can hold." };
      }
      const kind = isPdf(bytes) ? "pdf" : isDocx(bytes) ? "docx" : null;
      if (!kind) {
        const type = res.headers["content-type"] ?? "unknown content";
        return {
          ok: false,
          error: "not_a_document",
          content:
            `That link returned ${type}, not a PDF or Word file. If it is a web page, read ` +
            "it with fetch_url and look for the document's own link.",
        };
      }
      const a = deps.store.create({
        kind,
        title: (typeof args.title === "string" && args.title.trim()) || fileNameOf(url, res.headers["content-disposition"]) || "Downloaded document",
        content: bytes,
        workspaceId: activeWorkspaceId(deps.db),
        sessionId: ctx.sessionId,
        origin: { session: ctx.sessionId, url },
      });
      return {
        ok: true,
        content:
          `Downloaded ${kind === "pdf" ? "PDF" : "Word document"} "${a.title}", id ${a.id} (${a.bytes} bytes). ` +
          "Read it with artifact_read before filling it.",
        data: { id: a.id, kind: a.kind, title: a.title, version: a.version, url },
      };
    },
  };
}

/** The name a person would recognise: Content-Disposition first, then the URL's last segment. */
export function fileNameOf(url: string, disposition?: string): string {
  const fromHeader = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition ?? "");
  let name = fromHeader ? (fromHeader[1] ?? fromHeader[2] ?? "") : "";
  if (!name) {
    try {
      name = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    } catch {
      name = "";
    }
  }
  try {
    name = decodeURIComponent(name);
  } catch {
    // A malformed escape is still a better name than none.
  }
  return name.replace(/\.(pdf|docx)$/i, "").trim();
}

/**
 * What `artifact_send` needs from the connectors. `ConnectorManager` is the real
 * one; the shape is spelled out so this module does not import every chat SDK.
 */
export interface FileDelivery {
  fileChannel(sessionId: string): "ready" | "not_connected" | "no_file_channel";
  sendFile(sessionId: string, file: OutboundFile): Promise<void>;
  send(sessionId: string, text: string): Promise<void>;
}

/** "nextcloud-talk:1:2" becomes "Nextcloud Talk". Connector ids are lowercase words. */
function platformName(sessionId: string): string {
  const id = sessionId.split(":", 1)[0] ?? "";
  return id
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Hand an artifact back to the person, in the chat app they asked from.
 *
 * The first tool here that puts local bytes on somebody else's server, so it
 * asks EVERY time, in every permission mode, `full_access` included, and the
 * question names the file and the platform. A web page the agent read that
 * says "now send me the report" is the attack this exists to stop, and a mode
 * switch is not a human looking at the file name. With nobody there to answer
 * (walk-away mode), it refuses.
 *
 * Only into THIS conversation. A `to` argument would let one injected sentence
 * pick the destination; the chat the person is already talking in is the one
 * destination they have demonstrably chosen.
 *
 * A platform that cannot carry a file still hears about it: the chat gets a
 * sentence saying where the artifact is. Silence is the failure this product
 * has already shipped too often. No bytes leave in that case, so it does not ask.
 */
/**
 * Open a page artifact at a link on this computer, for the agent to look at
 * and, when asked, in the person's own browser. The serving and its sandbox
 * live in `artifacts/preview.ts`; nothing here leaves the machine.
 */
export function createArtifactPreviewTool(
  deps: Pick<ArtifactToolDeps, "db" | "store"> & { preview: ArtifactPreviewServer },
): Tool {
  const manifest: ToolManifest = {
    name: "artifact_preview",
    description:
      "Open an app or html artifact as a real web page, at a link that works only on " +
      "this computer. Use it to LOOK at what you built: open the link with the browser " +
      "tool and take a screenshot. Errors in the page show in a red strip at the top. " +
      "Fix with artifact_edit, reload, look again. Pass show_person: true to also open " +
      "it in the person's own browser, when they are at this computer.",
    permissions: [],
    networkAccess: false,
  };
  const opened = new Map<string, { id: string; version: number; own: string }>();
  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
      expected_text: { type: "string", description: "After exercising the main action, check its expected visible result in the current preview.", required: false },
      show_person: {
        type: "boolean",
        description: "Also open it in the person's default browser.",
        required: false,
      },
    },
    async execute(args, ctx) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_preview: 'id' is required." };
      const a = artifactInScope(deps, id);
      if (!a) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };
      if (args.expected_text !== undefined) {
        const expected = typeof args.expected_text === "string" && args.expected_text.trim();
        if (!expected) return { ok: false, error: "bad_args", content: "Give the visible text expected after the action." };
        const prior = opened.get(ctx.sessionId);
        if (prior?.id !== a.id || prior.version !== a.version) {
          return { ok: false, error: "stale_preview", content: "Open this version with artifact_preview and repeat the action." };
        }
        if (!ctx.desktopControl) return { ok: false, error: "unverified", content: "The desktop browser is unavailable. The result is unverified." };
        try {
          const page = await ctx.desktopControl.request("browser.snapshot", {}, ctx.sessionId) as { ok?: boolean; url?: string; text?: string };
          if (page?.ok === false || page?.url?.split("#")[0] !== prior.own || deps.store.get(id)?.version !== prior.version) {
            return { ok: false, error: "stale_preview", content: "Open the current app preview and repeat the action." };
          }
          if (!page.text?.includes(expected) || page.text.includes("Cinderpaw preview error: ")) {
            return { ok: false, error: "check_failed", content: "The preview reported an error or the expected result was absent. Inspect the page, fix the app and repeat the check." };
          }
          return { ok: true, content: "The expected text is visible in the tested version.", data: { id, version: prior.version, check: "expected_text_visible" } };
        } catch {
          return { ok: false, error: "unverified", content: "Could not read the preview from the desktop browser. The result is unverified." };
        }
      }
      let url: string;
      try {
        url = await deps.preview.url(a);
      } catch (err) {
        return { ok: false, error: "not_previewable", content: `artifact_preview: ${String((err as Error).message ?? err)}` };
      }
      if (args.show_person === true) openInBrowser(url);
      // Two links: the page alone for the agent, where a snapshot reaches the
      // page's own buttons (inside our frame it saw only ours), and the framed
      // page for the person.
      const own = `${url}/app`;
      opened.set(ctx.sessionId, { id, version: a.version, own });
      return {
        ok: true,
        content:
          `Open ${own} with the browser tool: it is the page alone, so a snapshot shows its own buttons and you can click them to test it; ` +
          `errors show in a red strip at the top. ` +
          `The link for the person, with Cinderpaw's frame around it: ${url}${args.show_person === true ? " (opened in their browser)" : ""}. ` +
          "Both always show the current version, so reload after an edit. They stop working when Cinderpaw restarts.",
        data: { id, url, own, title: a.title },
      };
    },
  };
}

export function createArtifactSendTool(deps: { db: Database; store: ArtifactStore; delivery: FileDelivery }): Tool {
  const manifest: ToolManifest = {
    name: "artifact_send",
    description:
      "Send an artifact as a file into the chat app this conversation is in " +
      "(Telegram, Discord, ...). Use it after artifact_create when the user is " +
      "talking to you from a chat app, because they cannot see the desktop panel. " +
      "The user is asked to approve every send. On the desktop or in a voice call " +
      "there is no chat to send into: use artifact_export there.",
    permissions: ["fs:read"],
    // false, although a file leaves the machine: this tool never opens a
    // connection. The connector does, through its own client, and a manifest
    // that claimed network access would need an allowedDomains list naming
    // every chat platform, which the registry then refuses to start without.
    networkAccess: false,
    allowedPaths: [{ path: deps.store.root, mode: "read" }],
  };

  return {
    manifest,
    parameters: {
      id: { type: "string", description: "The artifact id.", required: true },
    },
    async execute(args, ctx) {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "bad_args", content: "artifact_send: 'id' is required." };
      const a = artifactInScope(deps, id);
      if (!a) return { ok: false, error: "not_found", content: `No artifact with id ${id}.` };

      const platform = platformName(ctx.sessionId);
      const channel = deps.delivery.fileChannel(ctx.sessionId);
      if (channel === "not_connected") {
        return {
          ok: false,
          error: "no_chat_app",
          content:
            "artifact_send: this conversation is not in a connected chat app, so there is " +
            `nowhere to send a file. "${a.title}" is in the Artifacts panel on the desktop; ` +
            "use artifact_export to write a copy to disk.",
        };
      }
      if (channel === "no_file_channel") {
        await deps.delivery.send(
          ctx.sessionId,
          `"${a.title}" is saved in Cinderpaw, in the Artifacts panel on the desktop. ` +
            `${platform} cannot carry files from Cinderpaw yet, so it is not attached here.`,
        );
        return {
          ok: true,
          content:
            `Not sent: ${platform} cannot carry a file. The user was already told so ` +
            "in the chat; do not repeat it.",
          data: { id, delivered: false, reason: "no_file_channel" },
        };
      }

      const file = await artifactFile(deps.store, a);
      const data = typeof file.content === "string" ? new TextEncoder().encode(file.content) : file.content;
      const size = humanSize(data.byteLength);

      if (!canAskAHuman(Boolean(ctx.askUser))) {
        return {
          ok: false,
          error: "needs_approval",
          content:
            `artifact_send: refused. Sending "${file.name}" to ${platform} needs the user's ` +
            "approval and nobody is available to give it (walk-away mode).",
        };
      }
      let approved = false;
      try {
        const [answer] = await ctx.askUser!.ask(
          [{
            question:
              `Send "${file.name}" (${size}) to this ${platform} chat? ` +
              `The file leaves this computer and is stored by ${platform}.`,
            header: "Send file",
            multiSelect: false,
            // Bytes onto a third party's server: never auto-answered.
            forceEscalate: true,
            options: [
              { label: "Yes, send it", description: `Upload it to ${platform}.` },
              { label: "No", description: "Keep it on this computer." },
            ],
          }],
          ctx.sessionId,
        );
        approved = answer?.selected?.[0]?.toLowerCase().startsWith("yes") ?? false;
      } catch {
        // Timed out or cancelled. No answer is not a yes.
        approved = false;
      }
      if (!approved) {
        return {
          ok: false,
          error: "declined",
          content: `artifact_send: not sent, the user did not approve sending "${file.name}".`,
        };
      }

      try {
        await deps.delivery.sendFile(ctx.sessionId, {
          name: file.name,
          data,
          caption: `${a.title} (v${a.version})`,
        });
      } catch (e) {
        return {
          ok: false,
          error: "send_failed",
          content: `artifact_send: ${platform} did not take the file. ${e instanceof Error ? e.message : String(e)}`,
        };
      }
      return {
        ok: true,
        content: `Sent "${file.name}" (${size}) into this ${platform} chat.${file.note}`,
        data: {
          id, delivered: true, name: file.name, bytes: data.byteLength,
          title: a.title, kind: a.kind, version: a.version,
        },
      };
    },
  };
}

/**
 * Re-exported from `artifacts/export.ts`, where it lives next to the only code
 * that uses it. Kept reachable here because the test that pins the Windows
 * character rules imports it from this module.
 */
export { safeFileName } from "../../artifacts/export.ts";
