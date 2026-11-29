import { afterEach, expect, test } from "bun:test";
import { openDatabase } from "../src/db.ts";
import { CronJobsRepo } from "../src/cron/jobs.ts";
import { CronScheduler } from "../src/cron/scheduler.ts";
import { SemanticMemory } from "../src/memory/semantic.ts";
import type { CronJobInput } from "../src/types.ts";

test("a legacy stranded one-shot can be resumed after startup without replaying its work", async () => {
  const repo = new CronJobsRepo(db());
  const at = Date.now() + 60_000;
  const job = repo.upsert({
    ...base,
    schedule: { kind: "at", isoTimestamp: new Date(at).toISOString() },
  });
  repo.updateAfterRun(
    job.id,
    at,
    null,
    { runAt: at, status: "incomplete", durationMs: 1, result: "partial" },
    1,
  );
  let calls = 0;
  const scheduler = new CronScheduler({
    repo,
    catchUpOnStart: true,
    now: () => new Date(at + 1),
    runJob: async () => {
      calls++;
      return { text: "done", finished: true };
    },
    deliver() {},
  });
  await scheduler.tick();
  expect(calls).toBe(0);
  expect(repo.get(job.id)?.enabled).toBe(false);
  expect(repo.get(job.id)?.history.at(-1)?.result).toContain("Resume");
});
const databases: ReturnType<typeof openDatabase>[] = [];
function db() {
  const database = openDatabase(":memory:");
  databases.push(database);
  return database.raw;
}
afterEach(() => {
  while (databases.length) databases.pop()!.close();
});
const recurring = { kind: "every", intervalMs: 60_000 } as const;
const base: CronJobInput = {
  name: "Demo",
  task: "Demo",
  delivery: { kind: "chat", sessionId: "demo" },
  schedule: recurring,
};
const watch: CronJobInput = {
  ...base,
  kind: "watch",
  watch: { sourceUrl: "https://example.com/releases", contains: "Version three is available" },
};
const response = async () => ({
  ok: true,
  status: 200,
  headers: { "content-type": "text/html" },
  json: async () => null,
  text: async () => "<p>Version three is available</p>",
});

test("an unfinished one-shot has a next attempt", async () => {
  const repo = new CronJobsRepo(db());
  let now = Date.now() + 60_000;
  const job = repo.upsert({
    ...base,
    schedule: { kind: "at", isoTimestamp: new Date(now).toISOString() },
  });
  let calls = 0;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    runJob: async () => ({ text: "partial", finished: ++calls > 1 }),
    deliver() {},
  });
  await scheduler.tick();
  const first = repo.get(job.id);
  now += 7 * 86_400_000;
  await scheduler.tick();
  expect({
    enabledAfterFirst: first.enabled,
    status: first.history.at(-1).status,
    hasRetry: first.nextRunMs != null,
    calls,
  }).toEqual({ enabledAfterFirst: true, status: "incomplete", hasRetry: true, calls: 2 });
});

test("a failed watch notification reports the delivery error", async () => {
  const repo = new CronJobsRepo(db());
  const job = repo.upsert(watch);
  const errors: string[] = [];
  let attempted = 0;
  let now = job.nextRunMs!;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    watchQuiet: () => false,
    watchFetch: () => response,
    runJob: async () => {
      throw Error("unexpected model call");
    },
    deliver: () => {
      if (++attempted === 1) throw Error("notification unavailable");
    },
    onJobError: (_job, reason) => errors.push(reason),
  });
  await scheduler.tick();
  const after = repo.get(job.id);
  expect(attempted).toBe(1);
  expect({
    enabled: after.enabled,
    history: after.history.map((r) => r.status),
    errorReported: errors.some((e) => e.includes("notification unavailable")),
  }).toEqual({ enabled: true, history: ["failed"], errorReported: true });
  expect(after.history[0]?.proof?.excerpt).toBe("Version three is available");
  now = after.nextRunMs!;
  await scheduler.tick();
  expect(attempted).toBe(2);
  expect(repo.get(job.id)?.enabled).toBe(false);
});

test("a queued watch observes quiet hours when it actually starts", async () => {
  const repo = new CronJobsRepo(db());
  repo.upsert({ ...base, kind: "agent" });
  const job = repo.upsert(watch);
  const start = new Date(job.nextRunMs!);
  start.setDate(start.getDate() + 1);
  start.setHours(21, 59, 59, 0);
  let now = +start;
  let fetches = 0;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    runJob: async () => {
      now += 2_000;
      return { text: "ok", finished: true };
    },
    watchFetch: () => async () => {
      fetches++;
      return response();
    },
    deliver() {},
  });
  await scheduler.tick();
  expect(new Date(now).getHours()).toBe(22);
  expect(fetches).toBe(0);
});

test("two distinct places with the same value survive prompt selection", () => {
  const m = new SemanticMemory(db(), () => {});
  m.upsert("birthplace", "Brașov");
  m.upsert("residence", "Brașov");
  expect(m.current()).toHaveLength(2);
  expect(
    m
      .selectForPrompt("", "Where was I born and where do I live?")
      .map((f) => f.key)
      .sort(),
  ).toEqual(["birthplace", "residence"]);
});

test("current and as-of agree after correcting the category", () => {
  const m = new SemanticMemory(db(), () => {});
  m.upsert("project", "Atlas", "", "fact", 100);
  m.upsert("project", "Atlas", "", "commitment", 200);
  expect(m.current()[0].category).toBe("commitment");
  expect(m.asOf(201)[0].category).toBe("commitment");
});

test("incomplete one-shots stop when their configured retries are exhausted", async () => {
  const repo = new CronJobsRepo(db());
  let now = Date.now() + 60_000;
  const job = repo.upsert({
    ...base,
    maxRetries: 1,
    schedule: { kind: "at", isoTimestamp: new Date(now).toISOString() },
  });
  let calls = 0;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    runJob: async () => {
      calls++;
      return { text: "partial", finished: false };
    },
    deliver() {},
  });
  for (let i = 0; i < 4; i++) {
    await scheduler.tick();
    now += 3_600_000;
  }
  expect(calls).toBe(2);
  expect(repo.get(job.id)?.enabled).toBe(false);
});

test("a one-shot that will try again stays quiet; only its last try reports and delivers (28 Nov)", async () => {
  // Before: every unfinished try sent its half answer and an error, up to 8 messages in two minutes.
  const repo = new CronJobsRepo(db());
  let now = Date.now() + 60_000;
  repo.upsert({ ...base, maxRetries: 2, schedule: { kind: "at", isoTimestamp: new Date(now).toISOString() } });
  const delivered: string[] = [];
  const errors: string[] = [];
  let calls = 0;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    runJob: async () => ({ text: `partial ${++calls}`, finished: false }),
    deliver(_target, content) { delivered.push(content); },
    onJobError(_job, message) { errors.push(message); },
  });
  for (let i = 0; i < 5; i++) {
    await scheduler.tick();
    now += 3_600_000;
  }
  expect({ calls, delivered, errors: errors.length }).toEqual({ calls: 3, delivered: ["partial 3"], errors: 1 });
});

test("a one-shot stopped by the weekly limit does not try again", async () => {
  const repo = new CronJobsRepo(db());
  let now = Date.now() + 60_000;
  const job = repo.upsert({ ...base, schedule: { kind: "at", isoTimestamp: new Date(now).toISOString() } });
  let calls = 0;
  const scheduler = new CronScheduler({
    repo,
    now: () => new Date(now),
    runJob: async () => { calls++; return { text: "Stopped partway", finished: false, budgetExceeded: true }; },
    deliver() {},
  });
  for (let i = 0; i < 3; i++) {
    await scheduler.tick();
    now += 3_600_000;
  }
  expect({ calls, enabled: repo.get(job.id)?.enabled }).toEqual({ calls: 1, enabled: false });
});

test("opening an old database reconciles the current category once, preserving the earlier version", () => {
  const raw = db();
  const m = new SemanticMemory(raw, () => {});
  m.upsert("project", "Atlas", "", "fact", 100);
  raw.query("UPDATE semantic SET category='commitment', updated_at=200 WHERE key='project'").run();
  new SemanticMemory(raw, () => {});
  const reopened = new SemanticMemory(raw, () => {});
  expect(reopened.history("project").length).toBe(2);
  expect(reopened.asOf(150)[0]?.category).toBe("fact");
  expect(reopened.asOf(201)[0]?.category).toBe("commitment");
});
