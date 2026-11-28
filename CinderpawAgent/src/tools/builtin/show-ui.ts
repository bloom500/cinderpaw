/**
 * show_ui: a chart, table, cards, steps or any of OpenUI's chat pieces, drawn
 * in the reply. The model writes OpenUI Lang; openui.ts checks it against the
 * same library the desktop draws with (@openuidev/react-ui), and the app shows
 * it as a widget under the reply, kept with the chat like every widget.
 *
 * It does not wait. A button in it whose action is @ToAssistant("…") fills the
 * person's message box with that text, like the follow-up chips; nothing is
 * sent until they send it. For an answer the agent must wait for, show_form.
 *
 * The full list of pieces is long (~36,000 characters), so it is not in this
 * description: `guide: true` returns it, once, when the model needs it.
 */

import type { Tool, ToolResult } from "../../types.ts";
import { OPENUI_GUIDE, parseUi, uiText } from "./openui.ts";

const EXAMPLE = [
  "root = Card([head, chart, table])",
  'head = CardHeader("Revenue", "Last five months")',
  'chart = BarChart(["Jul", "Aug", "Sep", "Oct", "Nov"], [Series("Revenue", [900, 1200, 1500, 2100, 2480]), Series("Costs", [400, 450, 600, 700, 760])])',
  'table = Table([Col("Client", ["Lions", "Ibrix"]), Col("Unpaid (EUR)", [450, 520], "number")])',
].join("\n");

export function createShowUiTool(): Tool {
  return {
    manifest: {
      name: "show_ui",
      description:
        "Show a chart, a table, cards with numbers, steps, tabs, a callout or a small interactive piece in your " +
        "reply, drawn with OpenUI's components. Use it when a picture says it better than a paragraph: numbers " +
        "over time, a comparison, a schedule, a summary of several items. Simple answers stay text. Write it in " +
        "OpenUI Lang: one `name = Piece(...)` per line, arguments in order, first line `root = Card([...])`. " +
        "Pieces include CardHeader, TextContent, Callout, Table/Col, BarChart/LineChart/AreaChart/PieChart/" +
        "RadarChart with Series, OverviewCardBlock with MetricIndicatorInline, Steps, Tabs, TagBlock, Image, " +
        "Buttons/Button and form fields. Call show_ui with guide: true before your first one in a chat: it returns " +
        "every piece and its exact arguments. A Button with @ToAssistant(\"text\") puts that text in the person's " +
        "message box. It does not wait for an answer: to ask and wait, use show_form. Example:\n" + EXAMPLE,
      permissions: [],
      networkAccess: false,
    },
    parameters: {
      ui: { type: "string", description: "The UI, as an OpenUI Lang program starting with root = Card([...]).", required: false },
      guide: { type: "boolean", description: "true: return every piece and its arguments instead of drawing.", required: false },
    },
    async execute(args): Promise<ToolResult> {
      if (args.guide === true) {
        return { ok: true, content: `OpenUI Lang: every piece you can use in show_ui and show_form, and the rules.\n\n${OPENUI_GUIDE}` };
      }
      const parsed = parseUi(args.ui);
      if ("error" in parsed) {
        return { ok: false, content: `show_ui: ${parsed.error} Call show_ui with guide: true for every piece and its arguments.`, error: "bad_args" };
      }
      return {
        ok: true,
        content:
          "Shown under your reply. Someone reading on a phone or in the terminal sees only your words, so say what " +
          `matters in words too. It shows:\n${uiText(parsed)}`,
        data: { kind: "openui", ui: String(args.ui) },
      };
    },
  };
}
