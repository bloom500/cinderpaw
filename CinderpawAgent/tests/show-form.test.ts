/**
 * show_form with OpenUI's whole chat library. What must hold on every surface:
 * a broken form is refused in words the model can fix, a good one waits for
 * the person, a field nobody touched still answers with what it showed, and an
 * answer typed on a phone counts as much as a click.
 */

import { describe, expect, it } from "bun:test";
import { createShowFormTool, formText, parseForm } from "../src/tools/builtin/show-form.ts";
import { formatQuestionsForChat } from "../src/core/ask-user-channel.ts";
import type { AskUserAnswer, AskUserQuestion, ToolContext } from "../src/types.ts";

const INVOICE = [
  "root = Card([head, form])",
  'head = CardHeader("Check the invoice before I send it", "Invoice #12 for Lions")',
  '$amount = "450"',
  'form = Form("invoice", buttons, [amount, due, when, copy])',
  'amount = FormControl("Amount (EUR)", Input("amount", "0", "number", null, $amount))',
  'due = FormControl("Due date", DatePicker("due", "single"))',
  'when = FormControl("Send it", RadioGroup("when", [RadioItem("Now", "", "now"), RadioItem("Monday 9:00", "", "monday")], "now"))',
  'copy = FormControl("Copy", SwitchGroup("copy", [SwitchItem("Send me a copy", "", "me", true)]))',
  'buttons = Buttons([Button("Send invoice", @ToAssistant("Send invoice"), "primary"), Button("Not now", @ToAssistant("Not now"), "secondary")])',
].join("\n");

const SLOT = [
  "root = Card([head, form])",
  'head = CardHeader("Pick a time with the dentist")',
  'form = Form("slot", buttons, [slot])',
  'slot = FormControl("Free on Tuesday", Chips("slot", "single", [ChipItem("09:00", "9:00"), ChipItem("11:30", "11:30"), ChipItem("15:00", "15:00")], null, "11:30"))',
  'buttons = Buttons([Button("Book it", @ToAssistant("Book it"), "primary")])',
].join("\n");

const APPROVAL = [
  "root = Card([head, note, form])",
  'head = CardHeader("Rook asks for your yes")',
  'note = TextContent("Change the price on the home page from 49 to 59 EUR.")',
  'form = Form("approve", buttons, [notify])',
  'notify = FormControl("After", CheckBoxGroup("notify", [CheckBoxItem("Tell the newsletter list", "", "list", false)]))',
  'buttons = Buttons([Button("Approve", @ToAssistant("Approve"), "primary"), Button("Not now", @ToAssistant("Not now"), "secondary")])',
].join("\n");

/** A tool context whose person answers with `reply`, recording what was asked. */
function ctxAnswering(reply: AskUserAnswer[], asked: AskUserQuestion[][] = []): ToolContext {
  return {
    sessionId: "s1",
    askUser: { ask: async (q: AskUserQuestion[]) => { asked.push(q); return reply; }, cancel() {} },
  } as unknown as ToolContext;
}

const errorOf = (ui: string) => { const r = parseForm(ui); return "error" in r ? r.error : null; };

describe("parseForm", () => {
  it("accepts the three real cases: invoice, time slot, approval", () => {
    for (const ui of [INVOICE, SLOT, APPROVAL]) expect(errorOf(ui)).toBeNull();
  });

  it("names a piece that does not exist, and a reference never defined", () => {
    expect(errorOf('root = Card([s])\ns = Spaceship("go")')).toContain("Spaceship");
    expect(errorOf("root = Card([nope])")).toContain("nope");
  });

  it("refuses text that is not a program, and a form nobody can send", () => {
    expect(errorOf("this is not a program")).not.toBeNull();
    expect(errorOf('root = Card([t])\nt = TextContent("hi")')).toContain("Button");
  });

  it("rejects forms whose fields or buttons cannot be told apart (Sol)", () => {
    const repeatedField = [
      "root = Card([form])",
      'form = Form("visit", b, [start, end])',
      'start = FormControl("Start", Input("time", "10:00"))',
      'end = FormControl("End", Select("time", [SelectItem("11:00", "11:00")]))',
      'b = Buttons([Button("Book", @ToAssistant("Book"))])',
    ].join("\n");
    const repeatedButton = 'root = Card([b])\nb = Buttons([Button("Book", @ToAssistant("Book"), "primary"), Button("Book", @ToAssistant("Book"), "secondary")])';
    expect(errorOf(repeatedField)).toContain("time");
    expect(errorOf(repeatedButton)).toContain("Book");
  });

  it("rejects a blank button label (Sol)", () => {
    expect(errorOf('root = Card([b])\nb = Buttons([Button("   ", @ToAssistant("x"))])')).toContain("Button");
  });

  it("takes a big form: there is no size cap", () => {
    const fields = Array.from({ length: 150 }, (_, i) => `f${i}`);
    const ui = [
      "root = Card([form])",
      `form = Form("big", b, [${fields.join(", ")}])`,
      ...fields.map((f) => `${f} = FormControl("Field ${f}", Input("${f}", "x"))`),
      'b = Buttons([Button("Send", @ToAssistant("Send"))])',
    ].join("\n");
    expect(errorOf(ui)).toBeNull();
  });
});

describe("show_form tool", () => {
  it("refuses a broken form without asking anyone", async () => {
    const asked: AskUserQuestion[][] = [];
    const r = await createShowFormTool().execute({ ui: 'root = Card([s])\ns = Spaceship("go")' }, ctxAnswering([], asked));
    expect(r.ok).toBe(false);
    expect(r.content).toContain("Spaceship");
    expect(asked).toHaveLength(0);
  });

  it("sends the form as one question; untouched fields answer with what they showed", async () => {
    const asked: AskUserQuestion[][] = [];
    // What the desktop sends: OpenUI's raw state after the person changed the amount and "when" only.
    const raw = { $amount: "480", invoice: { when: { value: "monday" } } };
    const r = await createShowFormTool().execute(
      { ui: INVOICE },
      ctxAnswering([{ question: "x", selected: ["Send invoice"], customText: JSON.stringify(raw) }], asked),
    );
    expect(asked[0]?.[0]?.form?.ui).toBe(INVOICE);
    expect(asked[0]?.[0]?.question).toContain("Check the invoice before I send it");
    // Phones, the terminal and the web app show only `preview`: the form as words.
    expect(asked[0]?.[0]?.preview).toContain("- Amount (EUR): 450");
    expect(r.ok).toBe(true);
    expect(r.content).toContain('"Send invoice"');
    expect(JSON.parse(r.content.slice(r.content.indexOf("{")))).toEqual({ amount: "480", when: "monday", copy: { me: true } });
  });

  it("reads the raw state the desktop really sent (captured in the app's renderer, 28 Nov)", async () => {
    const ui = [
      "root = Card([form])",
      '$amount = "450"',
      'form = Form("invoice", buttons, [amount, when, kind, copy])',
      'amount = FormControl("Amount (EUR)", Input("amount", "0", "number", null, $amount))',
      'when = FormControl("Send it", Chips("when", "single", [ChipItem("now", "Now"), ChipItem("monday", "Monday 9:00")], null, "now"))',
      'kind = FormControl("Format", OptionCards("kind", "single", [OptionCard("pdf", "PDF"), OptionCard("link", "Payment link")], null, "pdf"))',
      'copy = FormControl("Copy", SwitchGroup("copy", [SwitchItem("Send me a copy", "", "me", true)]))',
      'buttons = Buttons([Button("Send invoice", @ToAssistant("Send invoice"), "primary"), Button("Not now", @ToAssistant("Not now"), "secondary")])',
    ].join("\n");
    const sent = '{"invoice":{"when":{"value":"monday","componentType":"Chips"},"kind":{"value":"link","componentType":"OptionCards"}},"$amount":"480"}';
    const r = await createShowFormTool().execute({ ui }, ctxAnswering([{ question: "x", selected: ["Send invoice"], customText: sent }]));
    expect(JSON.parse(r.content.slice(r.content.indexOf("{")))).toEqual({ amount: "480", when: "monday", kind: "link", copy: { me: true } });
  });

  it("never leaves an unattended form pending even when a bridge exists (Sol)", async () => {
    const previous = process.env.CINDERPAW_AUTONOMOUS;
    process.env.CINDERPAW_AUTONOMOUS = "true";
    try {
      const asked: AskUserQuestion[][] = [];
      const result = await createShowFormTool().execute({ ui: INVOICE }, ctxAnswering([], asked));
      expect(asked).toHaveLength(0);
      expect(result).toMatchObject({ ok: false, error: "no_ask_user_bridge" });
    } finally {
      if (previous === undefined) delete process.env.CINDERPAW_AUTONOMOUS;
      else process.env.CINDERPAW_AUTONOMOUS = previous;
    }
  });

  it("takes an answer typed in words (a phone) as the answer", async () => {
    const r = await createShowFormTool().execute({ ui: INVOICE }, ctxAnswering([{ question: "x", selected: [], customText: "make it 500" }]));
    expect(r.ok).toBe(true);
    expect(r.content).toContain("make it 500");
  });
});

describe("the form as text", () => {
  it("lists the header, the fields with their values and the buttons; the phone shows it plainly", () => {
    const parsed = parseForm(APPROVAL);
    if ("error" in parsed) throw new Error(parsed.error);
    const text = formText(parsed);
    expect(text).toContain("Rook asks for your yes");
    expect(text).toContain("Change the price on the home page from 49 to 59 EUR.");
    expect(text).toContain("- After: none");
    expect(text).toContain("[button] Approve");
    const chat = formatQuestionsForChat([{ question: "Rook asks for your yes", options: [], multiSelect: false, form: { ui: APPROVAL }, preview: text }]);
    expect(chat).toContain("[button] Not now");
    expect(chat).not.toContain("```");
  });
});
