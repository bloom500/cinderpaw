/**
 * show_form: a form in the chat that waits for the person's answer.
 *
 * ask_user asks one question with buttons; show_ui draws and moves on. This is
 * for a few values the person fills in or checks before the agent acts (an
 * invoice to correct, a time to pick, a teammate's change to approve).
 *
 * The model writes the form in OpenUI Lang with any of OpenUI's chat pieces
 * (openui.ts checks it against the library the desktop draws with). A button
 * answers: its label, and every field's value read back against the program,
 * so a field the person never touched still answers with what it showed.
 *
 * It rides ask_user's bridge, so it waits for the person and reaches a phone
 * the same way. A phone, the terminal and the web app cannot draw it: they get
 * the form as text in `preview`, and an answer in words is an answer too.
 */

import { cfgBool } from "../../config.ts";
import type { AskUserQuestion, Tool, ToolResult } from "../../types.ts";
import { AskUserTimeoutError } from "../../types.ts";
import { answerValues, buttonsOf, fieldsOf, parseUi, uiText, type ParsedUi } from "./openui.ts";

const EXAMPLE = [
  "root = Card([head, form])",
  'head = CardHeader("Check the invoice before I send it", "Invoice #12 for Lions")',
  '$amount = "450"',
  'form = Form("invoice", buttons, [amount, due, when])',
  'amount = FormControl("Amount (EUR)", Input("amount", "0", "number", null, $amount))',
  'due = FormControl("Due date", DatePicker("due", "single"))',
  'when = FormControl("Send it", RadioGroup("when", [RadioItem("Now", "", "now"), RadioItem("Monday 9:00", "", "monday")], "now"))',
  'buttons = Buttons([Button("Send invoice", @ToAssistant("Send invoice"), "primary"), Button("Not now", @ToAssistant("Not now"), "secondary")])',
].join("\n");

/** The parsed form, or why it cannot be shown, in words the model can fix. */
export function parseForm(ui: unknown): ParsedUi | { error: string } {
  const parsed = parseUi(ui);
  if ("error" in parsed) return parsed;
  const buttons = buttonsOf(parsed.root);
  if (buttons.length === 0) return { error: "the form has no Button, so the person could not send it." };
  if (buttons.some((b) => !b)) return { error: "each Button needs a visible label." };
  const twice = buttons.find((b, i) => buttons.indexOf(b) !== i);
  if (twice) return { error: `Button label "${twice}" is used twice. Give each button a distinct label.` };
  const names = fieldsOf(parsed.root).map((f) => f.name);
  const sameName = names.find((n, i) => names.indexOf(n) !== i);
  if (sameName) return { error: `field name "${sameName}" is used twice. Give each field a unique name.` };
  return parsed;
}

/** The form as text, for a surface that cannot draw it. */
export function formText(parsed: ParsedUi): string {
  return uiText(parsed);
}

export function createShowFormTool(): Tool {
  return {
    manifest: {
      name: "show_form",
      description:
        "Show a form in the chat and WAIT for the person's answer, when you need several values from them or " +
        "want them to check values before you act (an invoice before sending, a time for an appointment, a " +
        "change to approve). For one choice or the approval of an irreversible action, use ask_user. Write it " +
        "in OpenUI Lang with OpenUI's pieces (call show_ui with guide: true for every piece and its arguments): " +
        "root = Card([...]) holding a Form(name, buttons, [FormControl(label, field), ...]). Fields: Input, " +
        "TextArea, Select, DatePicker, Slider, RadioGroup, CheckBoxGroup, SwitchGroup, Chips, OptionCards. " +
        "Prefill a value with a $variable bound to the field, give every field a unique name and every Button a " +
        "distinct label with @ToAssistant(\"label\"). Returns the button pressed and every field's value, or " +
        "the person's reply in words. Example:\n" + EXAMPLE,
      permissions: [],
      networkAccess: false,
    },
    parameters: {
      ui: { type: "string", description: "The form, as an OpenUI Lang program starting with root = Card([...]).", required: true },
    },
    async execute(args, ctx): Promise<ToolResult> {
      const parsed = parseForm(args.ui);
      if ("error" in parsed) return { ok: false, content: `show_form: ${parsed.error} Valid example:\n${EXAMPLE}`, error: "bad_args" };
      const unattended = cfgBool("CINDERPAW_AUTONOMOUS");
      if (unattended || !ctx.askUser) {
        return {
          ok: false,
          content: unattended
            ? "show_form: this turn is in walk-away mode. Do the parts that can run unattended and report which values still need the person."
            : "show_form: this surface cannot show a form. Ask in plain words instead.",
          error: "no_ask_user_bridge",
        };
      }
      const text = formText(parsed);
      const title = text.split("\n")[0] || "A form";
      const question: AskUserQuestion = {
        question: title,
        options: [],
        multiSelect: false,
        form: { ui: String(args.ui) },
        // Phones, the terminal and the web app show only text: the form as words.
        preview: text.split("\n").slice(1).join("\n"),
      };
      let answer;
      try {
        [answer] = await ctx.askUser.ask([question], ctx.sessionId);
      } catch (e) {
        const why = e instanceof AskUserTimeoutError ? "no answer arrived" : "the person closed the form";
        return { ok: false, content: `show_form: ${why}; nothing was sent. Ask again only if it still matters.`, error: "not_answered" };
      }
      const pressed = answer?.selected?.[0];
      if (pressed) {
        let raw: unknown = {};
        try { raw = JSON.parse(answer?.customText || "{}"); } catch { /* an unreadable state still answers with the drawn values */ }
        return { ok: true, content: `The person pressed "${pressed}" with these values:\n${JSON.stringify(answerValues(parsed, raw), null, 2)}` };
      }
      const words = answer?.customText?.trim();
      return words
        ? { ok: true, content: `The person answered in words instead of the form: "${words}". Read it as their changes to the form.` }
        : { ok: false, content: "show_form: the reply was empty; nothing was sent.", error: "not_answered" };
    },
  };
}
