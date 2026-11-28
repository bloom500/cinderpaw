/**
 * OpenUI Lang (openui.com, MIT) in the engine: the parser, the guide the model
 * reads, the text version for surfaces that cannot draw, and the answer of a
 * form read back against the program that drew it.
 *
 * The pieces are OpenUI's whole chat library, the same ones the desktop draws
 * with @openuidev/react-ui. The engine cannot load React components, so it
 * reads a snapshot of that library's JSON Schema and prompt, written by
 * frontend-react/scripts/openui-library.ts (a test there fails when it is stale).
 */

import { createParser } from "@openuidev/lang-core";
import LIBRARY from "./openui-library.json" with { type: "json" };

const parser = createParser(LIBRARY.schema as never, LIBRARY.root);

/** Every piece and its arguments, plus OpenUI's own rules: what `guide: true` returns. */
export const OPENUI_GUIDE: string = LIBRARY.prompt;

export type UiNode = { type?: string; typeName?: string; props?: Record<string, unknown> };
export type ParsedUi = { root: UiNode; state: Record<string, unknown> };

const isNode = (v: unknown): v is UiNode => !!v && typeof v === "object" && (v as UiNode).type === "element";

/** Every piece in the tree, parents before children. */
export function piecesOf(root: UiNode): UiNode[] {
  const out: UiNode[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (!v || typeof v !== "object") return;
    if (isNode(v)) {
      out.push(v);
      Object.values(v.props ?? {}).forEach(visit);
    }
  };
  visit(root);
  return out;
}

/** The parsed program, or why it cannot be drawn, in words the model can fix. */
export function parseUi(ui: unknown): ParsedUi | { error: string } {
  if (typeof ui !== "string" || !ui.trim()) return { error: "'ui' must be an OpenUI Lang program." };
  const r = parser.parse(ui);
  const problems = [
    ...r.meta.errors.filter((e) => e.severity !== "warning").map((e) => e.message),
    ...r.meta.unresolved.map((name) => `"${name}" is used but never defined.`),
  ];
  if (problems.length) return { error: problems.join(" ") };
  if (!r.root) return { error: `the program must start with root = ${LIBRARY.root}([...]).` };
  return { root: r.root as UiNode, state: (r as { stateDeclarations?: Record<string, unknown> }).stateDeclarations ?? {} };
}

/** Pieces whose `name` is a field the person fills in. */
const FIELDS = new Set([
  "Input", "TextArea", "Select", "DatePicker", "Slider", "CheckBoxGroup", "RadioGroup",
  "Chips", "OptionCards", "SwitchGroup", "EditableTable",
]);

const stateRef = (v: unknown): string | null =>
  v && typeof v === "object" && (v as { k?: unknown }).k === "StateRef" ? String((v as { n?: unknown }).n) : null;

export type UiField = { name: string; label: string; node: UiNode };

/** The fields, each with the label of the FormControl around it. */
export function fieldsOf(root: UiNode): UiField[] {
  const labels = new Map<UiNode, string>();
  const pieces = piecesOf(root);
  for (const p of pieces) {
    if (p.typeName === "FormControl" && isNode(p.props?.input)) labels.set(p.props.input, String(p.props?.label ?? ""));
  }
  return pieces
    .filter((p) => FIELDS.has(p.typeName ?? "") && typeof p.props?.name === "string" && p.props.name.trim())
    .map((p) => ({ name: String(p.props!.name).trim(), label: labels.get(p) ?? String(p.props!.name), node: p }));
}

/** The value a field starts with: its bound $variable, its default, or its items' defaults. */
export function startValue(field: UiField, state: Record<string, unknown>): unknown {
  const p = field.node.props ?? {};
  const bound = stateRef(p.value);
  if (bound) return state[bound];
  if (p.defaultValue !== undefined && p.defaultValue !== null) return p.defaultValue;
  if (field.node.typeName === "SwitchGroup" || field.node.typeName === "CheckBoxGroup") {
    const items = (p.items as UiNode[] | undefined) ?? [];
    return Object.fromEntries(items.filter(isNode).map((i) => [String(i.props?.name ?? i.props?.label ?? ""), i.props?.defaultChecked === true]));
  }
  return undefined;
}

/**
 * What the person sent, field by field. The desktop sends OpenUI's raw state
 * ({ formName: { field: { value } }, $var: value }); a field nobody touched is
 * missing from it, so it takes the value it was drawn with.
 */
export function answerValues(parsed: ParsedUi, raw: unknown): Record<string, unknown> {
  const state = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const forms = Object.entries(state).filter(([k, v]) => !k.startsWith("$") && v && typeof v === "object").map(([, v]) => v as Record<string, { value?: unknown }>);
  const values: Record<string, unknown> = {};
  for (const field of fieldsOf(parsed.root)) {
    const sent = forms.find((f) => f[field.name] && "value" in f[field.name]!)?.[field.name]?.value;
    const bound = stateRef(field.node.props?.value);
    values[field.name] = sent ?? (bound && bound in state ? state[bound] : startValue(field, parsed.state));
  }
  return values;
}

const show = (v: unknown): string =>
  v === undefined || v === null ? "" : Array.isArray(v) ? v.join(", ")
    : typeof v === "object" ? Object.entries(v as Record<string, unknown>).filter(([, on]) => on === true).map(([k]) => k).join(", ") || "none"
      : String(v);

/** The UI as lines of text: for phones, the terminal, the web app, and the model's own record. */
export function uiText(parsed: ParsedUi): string {
  const lines: string[] = [];
  const fields = new Map(fieldsOf(parsed.root).map((f) => [f.node, f]));
  for (const p of piecesOf(parsed.root)) {
    const props = p.props ?? {};
    const say = (...parts: unknown[]) => { const s = parts.filter((x) => typeof x === "string" && x.trim()).join(" - "); if (s) lines.push(s); };
    switch (p.typeName) {
      case "CardHeader": case "InlineHeader": say(props.title ?? props.heading, props.subtitle ?? props.description); break;
      case "TextContent": say(props.text); break;
      case "MarkDownRenderer": say(props.textMarkdown); break;
      case "Callout": case "TextCallout": say(props.title, props.description); break;
      case "Col": lines.push(`${show(props.label)}: ${show(props.data)}`); break;
      case "Series": lines.push(`${show(props.category)}: ${show(props.values)}`); break;
      case "BarChart": case "LineChart": case "AreaChart": case "RadarChart": case "HorizontalBarChart":
        lines.push(`[${p.typeName.replace("Chart", " chart").toLowerCase()} over ${show(props.labels)}]`); break;
      case "PieChart": lines.push(`[pie chart] ${show(props.labels)}: ${show(props.values)}`); break;
      case "StepsItem": say(props.title, props.details); break;
      case "TagBlock": lines.push(show(props.tags)); break;
      case "Button": lines.push(`[button] ${show(props.label)}`); break;
      default: {
        const f = fields.get(p);
        if (f) lines.push(`- ${f.label}: ${show(startValue(f, parsed.state))}`);
      }
    }
  }
  return lines.join("\n");
}

/** The labels of every button, in order. */
export function buttonsOf(root: UiNode): string[] {
  return piecesOf(root).filter((p) => p.typeName === "Button").map((p) => String(p.props?.label ?? "").trim());
}
