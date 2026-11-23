import { expect, test } from "bun:test";
import { STARTER_TEAM } from "../src/cowork/starter-team.ts";
import { TEAMMATE_DEFAULT_TOOLS } from "../src/tools/builtin/cowork-create.ts";

// The onboarding team card hires these by id; each must be a teammate cowork_create accepts,
// and none may write, send or run anything.
test("eight starter teammates, read-only, within the create limits", () => {
  expect(STARTER_TEAM.length).toBe(8);
  expect(new Set(STARTER_TEAM.map((s) => s.id)).size).toBe(8);
  for (const s of STARTER_TEAM) {
    expect(s.name.length).toBeLessThanOrEqual(32);
    expect(s.role.length).toBeLessThanOrEqual(80);
    expect(s.instructions.length).toBeLessThanOrEqual(600);
    for (const tool of s.tools) expect(TEAMMATE_DEFAULT_TOOLS).toContain(tool);
  }
});
