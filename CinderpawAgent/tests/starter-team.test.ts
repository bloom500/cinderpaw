import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STARTER_TEAM, WEBSITE_TOOLS } from "../src/cowork/starter-team.ts";

// The names every built-in tool registers under.
const builtin = join(import.meta.dir, "../src/tools/builtin");
const TOOL_NAMES = new Set(
  readdirSync(builtin).filter((f) => f.endsWith(".ts"))
    .flatMap((f) => [...readFileSync(join(builtin, f), "utf8").matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1])),
);

// Tools that send, post, book, delete or run commands: a starter teammate never gets them.
const NEVER = ["shell_exec", "write_file", "edit_file", "http_request", "schedule_meeting", "browser", "computer_use", "connectors_manage"];

test("eight specialists, each a real job with real tools, none that acts outside the computer", () => {
  expect(STARTER_TEAM.length).toBe(8);
  expect(new Set(STARTER_TEAM.map((s) => s.id)).size).toBe(8);
  expect(new Set(STARTER_TEAM.map((s) => s.role)).size).toBe(8);
  for (const s of STARTER_TEAM) {
    expect(s.name.length).toBeLessThanOrEqual(32);
    expect(s.role.length).toBeLessThanOrEqual(80);
    expect(s.instructions.length).toBeLessThanOrEqual(600);
    expect(s.tools.length).toBeGreaterThan(0);
    for (const tool of s.tools) {
      if (tool === WEBSITE_TOOLS) continue; // the connected site's tools, gated per call
      expect(TOOL_NAMES.has(tool)).toBe(true);
      expect(NEVER).not.toContain(tool);
    }
  }
});
