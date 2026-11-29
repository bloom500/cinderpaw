/**
 * Cron scheduler — the timer loop that fires due jobs.
 *
 * Design notes (P0-3):
 *   - The scheduler is constructed with a `runJob` function injected
 *     from index.ts. V1 implementation calls `InferenceRouter.complete()`
 *     with a system-prompted "you are a scheduled task" message. V2
 *     (P0-1) will replace this with a subagent run for tool-using jobs.
 *   - A single setTimeout fires `tick()` at a fixed interval
 *     (default 30s, co-operates with the heartbeat). The tick walks
 *     the job list, picks every enabled job whose `nextRunMs <= now`,
 *     and runs them in series (parallel would complicate budget
 *     accounting and is rarely needed for user-schedulable jobs).
 *   - Failed runs increment `retryCount`. Successful runs reset it to 0.
 *     When `retryCount >= maxRetries`, the job is left in the DB but
 *     the run is recorded as `failed` and the user can see the
 *     pattern in the history. We don't auto-disable — the user might
 *     want a noisy reminder of a recurring failure.
 *   - One-shot `at` jobs are disabled after a successful run so the
 *     scheduler doesn't keep checking them.
 */

import { nextRunAt } from "./schedule.ts";
import { checkWatch } from "./watch.ts";
import { quietHour } from "../core/nudges.ts";
import { deliverCron, type CronDeliveryContext } from "./delivery.ts";
import type {
  CronJob,
  CronRunRecord,
  DeliveryTarget,
  OutboundEvent,
} from "../types.ts";
import type { CronJobsRepo } from "./jobs.ts";

/**
 * The function the scheduler calls to actually execute a job's task.
 * Injected so tests can stub the inference path; the production wiring
 * lives in index.ts and routes through `InferenceRouter`.
 */
export type CronRunFn = (job: CronJob) => Promise<CronRunOutcome>;

/**
 * What a job run produced, and whether the task actually got done.
 *
 * `finished` used to be implicit: `runJob` returned a string, and any string
 * meant success. A task the turn budget cut in half therefore reset the retry
 * streak and delivered its partial output as the answer, with nothing anywhere
 * recording that the work was incomplete. Making it an explicit field is the
 * point — an unattended run has no user to notice.
 */
export interface CronRunOutcome {
  costUsd?: number;
  budgetExceeded?: boolean;
  /** Text to deliver. Present for incomplete runs too — partial work is worth seeing. */
  text: string;
  /** The task reached a natural end. False = stopped with work outstanding. */
  finished: boolean;
}

export interface CronSchedulerConfig {
  /** Apply restart safety to overdue occurrences. Enabled by production boot. */
  catchUpOnStart?: boolean;
  stopJob?: (job: CronJob) => void;
  /** The one weekly limit over all agent tasks (cron/limit.ts). Absent = none. */
  limit?: { blockedReason(): string | null; record(usd: number): void };
  watchFetch?: (job: CronJob) => import("../types.ts").CinderpawFetch;
  repo: CronJobsRepo;
  runJob: CronRunFn;
  /** Delivery dispatcher. The default uses the chat/webhook/tool helper. */
  deliver?: (
    target: DeliveryTarget,
    content: string,
    job: CronJob,
    ctx: CronDeliveryContext,
  ) => Promise<void> | void;
  /** How often the timer tick runs. Default 30s (matches heartbeat). */
  tickIntervalMs?: number;
  /**
   * Wall-clock cap for a single job, INCLUDING any automatic continuations.
   * Must exceed the agent's own per-turn budget or this timer fires first and
   * every long job is recorded as a timeout — see DEFAULT_JOB_TIMEOUT_MS.
   */
  jobTimeoutMs?: number;
  /** Override the clock (for tests). */
  now?: () => Date;
  /**
   * X3: called when a job run fails or times out, AFTER the run record is
   * persisted. The production wiring forwards this to the UI as a
   * `cron_error` event — without it, failures were only visible by querying
   * the run-history table.
   */
  onJobError?: (job: CronJob, message: string) => void;
  /** Runs at the start of every tick: work that must happen while the person is away rides it. */
  onTick?: (now: number) => void;
  /** When watches do not check. Default 22:00-08:00 local; tests on the real clock pin it. */
  watchQuiet?: (at: number) => boolean;
}

const DEFAULT_TICK_MS = 30_000;
/**
 * Default wall-clock cap for one job.
 *
 * Was 5 minutes, against a default per-turn budget of 20 — so this timer always
 * fired first and any job doing real work was recorded as a `timeout` it had no
 * way to avoid. An hour comfortably covers a full turn plus its continuations;
 * the production wiring sizes it from the actual budget (see boot.ts).
 */
const DEFAULT_JOB_TIMEOUT_MS = 60 * 60_000;

export class CronScheduler {
  readonly #repo: CronJobsRepo;
  readonly #runJob: CronRunFn;
  readonly #deliver: NonNullable<CronSchedulerConfig["deliver"]>;
  readonly #tickMs: number;
  readonly #jobTimeoutMs: number;
  readonly #now: () => Date;
  readonly #onJobError: ((job: CronJob, message: string) => void) | undefined;
  readonly #watchFetch: CronSchedulerConfig["watchFetch"];
  readonly #startedAt: number;
  readonly #catchUpOnStart: boolean;
  readonly #stopJob: CronSchedulerConfig["stopJob"];
  readonly #limit: CronSchedulerConfig["limit"];
  readonly #onTick: CronSchedulerConfig["onTick"];
  readonly #watchQuiet: (at: number) => boolean;

  #timer: ReturnType<typeof setTimeout> | null = null;
  #running = false;
  #inflight = false;

  constructor(config: CronSchedulerConfig) {
    this.#repo = config.repo;
    this.#runJob = config.runJob;
    this.#deliver = config.deliver ?? deliverCron;
    this.#tickMs = config.tickIntervalMs ?? DEFAULT_TICK_MS;
    this.#jobTimeoutMs = config.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    this.#now = config.now ?? (() => new Date());
    this.#onJobError = config.onJobError;
    this.#watchFetch = config.watchFetch;
    this.#startedAt = this.#now().getTime();
    this.#catchUpOnStart = config.catchUpOnStart ?? false;
    this.#stopJob = config.stopJob;
    this.#limit = config.limit;
    this.#onTick = config.onTick;
    this.#watchQuiet = config.watchQuiet ?? quietHour;
  }

  /** Start the timer. Idempotent. */
  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#schedule();
  }

  /**
   * Stop the timer, and wait for a tick already in progress to finish.
   *
   * `clearTimeout` only cancels the NEXT tick. A job running right now — and a
   * cron job can run for minutes — kept going while the caller moved straight
   * on to `db.close()` and `process.exit()`: the job's next query hit a closed
   * database, so the last thing a shutdown produced was an error from work that
   * was otherwise fine.
   *
   * Bounded, because shutdown must not hang on a job that will not end. Past
   * the deadline we leave anyway, which is where we were before — just no
   * longer as the default path.
   */
  async stop(timeoutMs = 5_000): Promise<void> {
    this.#running = false;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const deadline = Date.now() + timeoutMs;
    while (this.#inflight && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /**
   * Run one tick synchronously. Public for tests and for an
   * explicit "fire now" tool (V2). Walks all enabled jobs whose
   * `nextRunMs <= now` and runs them in series.
   */
  async tick(): Promise<void> {
    if (this.#inflight) return; // never overlap ticks
    this.#inflight = true;
    try {
      const now = this.#now();
      try { this.#onTick?.(now.getTime()); } catch { /* never stops the tasks */ }
      for (const job of this.#repo.list()) {
        if (!job.enabled) continue;
        const at = this.#now().getTime();
        if (job.expiresAt !== undefined && at >= job.expiresAt) {
          this.#skip(job, "expired", "Watch expired. Renew it to continue checking.");
          continue;
        }
        if (job.nextRunMs == null) {
          // Older builds left incomplete one-shots enabled with no next run.
          // Surface the existing Resume action without replaying past work at boot.
          if (job.schedule.kind === "at" && job.history.at(-1)?.status === "incomplete") {
            this.#skip(job, "skipped", "The previous attempt was incomplete. Resume to run it again.");
          }
          continue;
        }
        if (job.nextRunMs > at) continue;
        if (job.kind === "watch" && this.#watchQuiet(at)) continue;
        if (this.#catchUpOnStart && (job.kind === "agent" || job.delivery.kind !== "chat") && job.nextRunMs <= this.#startedAt) {
          // A repeating task just waits for its next time: closing the app at
          // night must not switch "every weekday at 9" off (24 Oct review). A
          // one-off is never replayed on its own; Resume runs it.
          const once = job.schedule.kind === "at";
          this.#skip(job, "skipped", once
            ? "Missed while Cinderpaw was closed. Resume to run it now; past actions are never replayed on their own."
            : "Missed while Cinderpaw was closed. It runs again at its next time.", once);
          continue;
        }
        const overLimit = job.kind === "agent" ? this.#limit?.blockedReason() : null;
        if (overLimit) {
          // Only this occurrence: the limit frees up within the week.
          this.#skip(job, "budget_exceeded", overLimit, false);
          continue;
        }
        await this.#runOne(job);
      }
    } finally {
      this.#inflight = false;
    }
  }

  #skip(job: CronJob, status: "expired" | "skipped" | "budget_exceeded", detail: string, disable = true): void {
    const at = this.#now().getTime();
    // A one-off skipped only for now (the weekly limit) has no "next" time of
    // its own: try again in an hour instead of losing it.
    const next = !disable && job.schedule.kind === "at" ? at + 3_600_000 : nextRunAt(job.schedule, new Date(at));
    if (!this.#repo.updateAfterRun(job.id, at, next, {runAt:at,status,durationMs:0,result:detail}, job.retryCount, job.updatedAt)) return;
    if (disable) this.#repo.setEnabled(job.id, false);
    try { this.#onJobError?.(job, detail); } catch { /* reporter is best effort */ }
  }

  #schedule(): void {
    if (!this.#running) return;
    this.#timer = setTimeout(() => {
      this.tick()
        .catch((err) => {
          // Last-resort visibility — the scheduler must never crash the sidecar.
          process.stderr.write(`[cron] tick failed: ${String(err)}\n`);
        })
        .finally(() => this.#schedule());
    }, this.#tickMs);
    // `unref` is absent in some runtimes (browsers, certain test shims). Where
    // it is missing the interval keeps the process alive, so shutdown hangs on
    // a tick nobody is waiting for — `stop()` is what actually clears it, and
    // it is called on shutdown.
    this.#timer.unref?.();
  }

  async #runOne(job: CronJob): Promise<void> {
    const startedAt = this.#now().getTime();
    const from = this.#now();
    let record: CronRunRecord;
    let content: string | undefined;
    let running: Promise<CronRunOutcome> | undefined;
    let watchProof: CronRunRecord["proof"];
    // A one-shot that will try again says nothing yet: its last try reports and delivers.
    let retrying = false;
    if (!this.#repo.claimRun(job, startedAt, computeNext(job, from))) return;

    try {
      if (job.kind === "watch") {
        if (!job.watch || !this.#watchFetch) throw new Error("Watch source verification is unavailable");
        const { proof, result, price } = await checkWatch(job.watch, this.#watchFetch(job), startedAt);
        watchProof = proof;
        if (this.#repo.get(job.id)?.updatedAt === job.updatedAt) {
          if (price !== undefined) this.#repo.addPrice(job.id, startedAt, price);
          if (proof) await this.#deliver(job.delivery, result, job, {emit:()=>{},fetch:globalThis.fetch});
        }
        const current = this.#repo.updateAfterRun(job.id, startedAt, computeNext(job, this.#now()), {
          runAt: startedAt, status: proof ? "success" : "waiting", durationMs: this.#now().getTime()-startedAt,
          result, proof, costUsd: 0,
        }, 0, job.updatedAt);
        if (current && proof) this.#repo.setEnabled(job.id, false);
        return;
      }
      running = this.#runJob(job);
      const outcome = await this.#withTimeout(running, this.#jobTimeoutMs);
      this.#repo.settleSpend(job.id, (job.spentUsd ?? 0) + Math.max(0, outcome.costUsd ?? 0));
      this.#limit?.record(Math.max(0, outcome.costUsd ?? 0));
      content = outcome.text;
      // An unfinished run is NOT a success. It keeps the retry streak climbing
      // (so a job that never completes eventually reads as stuck instead of
      // quietly producing half-answers forever) and it is surfaced through the
      // same error channel as a failure — while still delivering the partial
      // work below, which is the part the user can actually use.
      record = {
        runAt: startedAt,
        status: outcome.budgetExceeded ? "budget_exceeded" : outcome.finished ? "success" : "incomplete",
        durationMs: this.#now().getTime() - startedAt,
        result: content.slice(0, 2_000),
        costUsd: outcome.costUsd ?? 0,
      };
      const completedAt = this.#now();
      const once = job.schedule.kind === "at";
      // Not after the weekly limit stopped it: the limit is still reached (28 Nov).
      const retryOnce = once && !outcome.finished && !outcome.budgetExceeded && job.retryCount < job.maxRetries;
      retrying = retryOnce;
      const current = this.#repo.updateAfterRun(
        job.id,
        startedAt,
        retryOnce ? completedAt.getTime() + Math.max(1, this.#tickMs) : computeNext(job, completedAt),
        record,
        outcome.finished ? 0 : job.retryCount + 1,
        job.updatedAt,
      );
      if (!current) return;
      if (once && !retryOnce) {
        this.#repo.setEnabled(job.id, false);
      }
      if (!outcome.finished && !retryOnce) {
        try {
          this.#onJobError?.(job, `run did not finish — the task is incomplete`);
        } catch {
          // An error reporter must never take down the scheduler.
        }
      }
    } catch (err) {
      let charged = (err as {costUsd?:number})?.costUsd;
      if (err instanceof CronTimeoutError) {
        this.#stopJob?.(job);
        // The stopped run still says what it spent; wait briefly for it, so a
        // timeout counts against the weekly limit like any other run.
        charged = await Promise.race([
          running!.then((o) => o.costUsd, (e) => (e as {costUsd?:number})?.costUsd),
          new Promise<undefined>((r) => setTimeout(r, 30_000)),
        ]);
      }
      if (typeof charged === "number" && charged > 0) {
        this.#repo.settleSpend(job.id,(job.spentUsd ?? 0)+charged);
        this.#limit?.record(charged);
      }
      const newRetry = job.retryCount + 1;
      record = {
        runAt: startedAt,
        status: err instanceof CronTimeoutError ? "timeout" : "failed",
        durationMs: this.#now().getTime() - startedAt,
        error: String(err).slice(0, 500),
        ...(watchProof && { proof: watchProof }),
      };
      const current = this.#repo.updateAfterRun(
        job.id,
        startedAt,
        computeNext(job, this.#now()),
        record,
        newRetry,
        job.updatedAt,
      );
      if (!current) return;
      // A slow run is not a reason to switch a repeating task off for good.
      // X3: surface the failure beyond the run-history table.
      try {
        this.#onJobError?.(job, record.error ?? String(err));
      } catch {
        // An error reporter must never take down the scheduler.
      }
    }

    // Deliver on success AND on an incomplete run: partial work the user can
    // read and act on beats silence. A `failed`/`timeout` run has no meaningful
    // content — its text is an error string, already surfaced via onJobError.
    if ((record.status === "success" || record.status === "incomplete") && content != null && !retrying) {
      // Delivery is fire-and-forget here; failures update the run
      // record via the deliver helper (it emits an error event).
      try {
        await this.#deliver(job.delivery, content, job, {
          emit: (_e: OutboundEvent) => {
            // The production wiring in index.ts overrides this with
            // `transport.send`. Tests inject their own deliver that
            // bypasses emit entirely.
          },
          fetch: globalThis.fetch,
        });
      } catch (err) {
        // Also reported through `onJobError`, which is what actually reaches
        // the user. A cron job whose delivery fails produced its answer and
        // then dropped it: the history says "success", nothing arrives, and
        // the only trace was a line on a stderr stream nobody has open.
        const detail = `delivery failed: ${String(err)}`;
        process.stderr.write(`[cron] ${detail} for "${job.name}"\n`);
        try {
          this.#onJobError?.(job, detail);
        } catch {
          /* a broken error reporter must not break the run */
        }
      }
    }
  }

  async #withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new CronTimeoutError(`job exceeded ${ms}ms`)),
        ms,
      );
    });
    try {
      return await Promise.race([p, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export class CronTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronTimeoutError";
  }
}

/** Next run timestamp for a job, or null when the schedule is exhausted. */
function computeNext(job: CronJob, from: Date = new Date()): number | null {
  if (job.schedule.kind === "at") {
    const target = Date.parse(job.schedule.isoTimestamp);
    if (Number.isNaN(target) || target <= from.getTime()) return null;
    return target;
  }
  return nextRunAt(job.schedule, from);
}
