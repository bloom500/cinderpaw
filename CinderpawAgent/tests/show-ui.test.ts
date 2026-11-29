/**
 * show_ui: OpenUI's charts, tables and cards in a reply. It must accept what
 * the library accepts, hand the app the program to draw, tell the model what
 * was shown (phones see only words), and keep the long piece list behind
 * `guide: true` instead of in every turn's tool list.
 */

import { describe, expect, it } from "bun:test";
import { createShowUiTool } from "../src/tools/builtin/show-ui.ts";
import { OPENUI_GUIDE } from "../src/tools/builtin/openui.ts";
import type { ToolContext } from "../src/types.ts";

const ctx = { sessionId: "s1" } as unknown as ToolContext;

const REPORT = [
  "root = Card([head, chart, pie, table, steps])",
  'head = CardHeader("Bloom Media, November", "Revenue and where it came from")',
  'chart = BarChart(["Jul", "Aug", "Sep", "Oct", "Nov"], [Series("Revenue", [900, 1200, 1500, 2100, 2480]), Series("Costs", [400, 450, 600, 700, 760])], "grouped")',
  'pie = PieChart(["Video ads", "Websites", "Retainers"], [1400, 680, 400], "donut")',
  'table = Table([Col("Client", ["Lions", "Ibrix"]), Col("Unpaid (EUR)", [450, 520], "number")])',
  'steps = Steps([StepsItem("Send invoice", "Lions, 450 EUR"), StepsItem("Book shoot", "Tuesday 11:30")])',
].join("\n");

describe("show_ui tool", () => {
  it("draws a chart, a pie, a table and steps, and tells the model what they show", async () => {
    const r = await createShowUiTool().execute({ ui: REPORT }, ctx);
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ kind: "openui", ui: REPORT });
    expect(r.content).toContain("Bloom Media, November");
    expect(r.content).toContain("Revenue: 900, 1200, 1500, 2100, 2480");
    expect(r.content).toContain("Client: Lions, Ibrix");
    expect(r.content).toContain("Send invoice - Lions, 450 EUR");
  });

  it("refuses a broken program and points at the guide", async () => {
    const r = await createShowUiTool().execute({ ui: 'root = Card([c])\nc = Spaceship("not a piece")' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("guide: true");
  });

  it("keeps the piece list out of the description and returns it on guide: true", async () => {
    const tool = createShowUiTool();
    expect(tool.manifest.description.length).toBeLessThan(2000);
    const r = await tool.execute({ guide: true }, ctx);
    expect(r.ok).toBe(true);
    expect(r.content).toContain(OPENUI_GUIDE);
    for (const piece of ["BarChart(", "PieChart(", "Table(", "Form(", "DatePicker(", "OptionCards("]) expect(OPENUI_GUIDE).toContain(piece);
  });
});
