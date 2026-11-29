/**
 * useOnboarding — first-run wizard state.
 *
 * Three cards (31 Oct 2026, Darius's release gate: "almost Apple intuitive"):
 * what it does (the "Your AI team" film), a brain, and the first task with
 * the names. Connections and the workspace tour left the wizard: they are
 * met where they are used. The names are written to this record on finish
 * and read by the agent's system prompt; the user's name can be changed in
 * Settings.
 *
 * Persistence: on `finish()` or `skip()`, the state is written to
 * `~/.cinderpaw/onboarding.json` via the Tauri fs API. On next launch the
 * file is read and the wizard is hidden when `completed === true`.
 *
 * The user/agent names are also written there and consumed by the
 * agent-side system prompt (USER block — see CinderpawAgent/system-prompt
 * integration). The user can re-open the wizard from Settings to
 * rename themselves or the agent.
 *
 * Step model (audit M-R1 fix, 2026-07-07):
 *   The wizard's steps live in `STEP_IDS` below. `totalSteps` is
 *   derived from its length, so adding/removing/reordering a step
 *   updates the progress bar, the nav buttons, and the gate logic
 *   in one place. The previous design used a hand-managed
 *   `totalSteps: 5` constant which broke silently when a step was
 *   added or removed (`Math.min(s.step + 1, s.totalSteps - 1)`).
 *
 * Defer-vs-finish split (audit M-R2 fix, 2026-07-07):
 *   Footer links in the Provider step ("Browse other models",
 *   "More providers in Settings") used to call `finish()`, which
 *   persisted a `completed: true` record and closed the wizard
 *   forever. Any in-flight download or key test was silently
 *   abandoned. They now call `defer()`: the wizard hides, nothing
 *   is written to disk, and the wizard can re-open on next app
 *   launch (`loadPersisted()` finds no record and starts fresh).
 *   `finish()` remains the only path that writes `completed:true`.
 */

import { create } from 'zustand';
import { tauri } from '@/lib/tauri';
import { useSettings } from '@/stores/settings';

/**
 * Wizard steps in render order. The provider step currently branches
 * internally on `local` vs `cloud`; if we ever split that into two
 * distinct wizard steps, add them here — `totalSteps`, the progress
 * dots, and the next/prev bounds all derive from this list.
 */
export const STEP_IDS = ['welcome', 'provider', 'done'] as const;
const TOTAL_STEPS: number = STEP_IDS.length;
const FIRST_STEP: number = 0;
const LAST_STEP: number = STEP_IDS.length - 1;

export interface OnboardingState {
  active: boolean;
  step: number;
  /** The user's chosen display name. Used by the agent to address them. */
  userName: string;
  /** The user's chosen name for the agent. Used by the agent for self-reference. */
  agentName: string;
  /** True if the user explicitly dismissed the wizard without completing. */
  skipped: boolean;
  /** Epoch ms when the wizard finished or was skipped. Null = still pending. */
  completedAt: number | null;
  /**
   * Whether this install may be counted, once, when the wizard finishes.
   * Default on, which is the ruling this was built under, and the reason the
   * notice sits on the same screen as the switch rather than in Settings: an
   * opt-out somebody finds afterwards is not one.
   */
  countInstall: boolean;
  setCountInstall: (on: boolean) => void;
  /**
   * Where the person heard about Cinderpaw, if they picked a button on the
   * last screen. Nothing is picked for them; it rides on the install count,
   * once, and only when that box is ticked.
   */
  heardFrom: string | null;
  setHeardFrom: (source: string | null) => void;
  /**
   * Whether to share the daily usage summary. Default OFF, unlike the install
   * count: it repeats every day, so it is asked, never assumed ("if we ever
   * want your data, we'll ask", 3 Oct). Recorded either way at finish, so the
   * one-time home card does not ask again.
   */
  shareUsage: boolean;
  setShareUsage: (on: boolean) => void;
  /** True when the persisted record says "this user has already onboarded". */
  hasOnboardedBefore: boolean;
  /**
   * Set when neither storage layer accepted the completion record. The wizard
   * shows it rather than closing on a lie: without it the person's chosen name
   * vanishes and the wizard reopens on every launch with nothing explaining
   * why. Cleared whenever a write succeeds.
   */
  persistFailed: boolean;
  /**
   * The job picked on the last card. The chat puts it in the composer once the
   * wizard closes, and stops there: the person presses Enter, like the Home
   * intents (sending on their behalf would be guessing their sentence).
   */
  firstTask: string | null;
  setFirstTask: (task: string | null) => void;
  /** Starter teammates ticked on the last card (none by default), hired on finish. */
  team: string[];
  toggleTeammate: (id: string) => void;
  /**
   * A brain found on this machine passed a real completion on the brain card
   * ("Use this"). Some of those (a model on disk, Ollama) leave no trace in
   * the model or key stores the card's Continue reads, so it is said here.
   */
  brainVerified: boolean;
  /** The other way open on the brain card ("I have a key" or "This computer"),
   *  so the footer under it says the next step instead of "pick one" again. */
  brainWay: 'key' | 'local' | null;
  /** Total number of steps in the wizard (used by progress bar + next/prev).
   *  Derived from STEP_IDS.length — see audit M-R1 fix. */
  totalSteps: number;

  start: () => void;
  next: () => void;
  prev: () => void;
  setUserName: (name: string) => void;
  /** Settings > General: change the name later, and keep it. Persisted only once
   *  onboarding is done, so it never writes a completed record early. */
  saveUserName: (name: string) => void;
  setAgentName: (name: string) => void;
  skip: () => void;
  finish: () => Promise<void>;
  /** Close the wizard without persisting a completion record (audit M-R2
   *  fix). Footer links in the Provider step use this so an in-flight
   *  download or key test is preserved across the navigation — the user
   *  can come back to it on next launch (no `completed: true` on disk
   *  means the wizard re-opens on its own). For the user to make the
   *  "done" state permanent, they must still hit "Open chat" on the
   *  Done step (which calls `finish()`). */
  defer: () => void;
  /** Programmatically re-open the wizard (e.g. from Settings → "Show welcome"). */
  reopen: () => void;
  /** Load the persisted record from disk and decide whether to show the wizard. */
  loadPersisted: () => Promise<boolean>;
}

/**
 * Exported for the store's tests, which used to keep their own hand-written
 * copy of this object in a `reset()` helper. A field added here and forgotten
 * there does not fail: the tests just keep resetting to a state the product no
 * longer has, which is how `countInstall` was asserted as `false` by a suite
 * that was testing its own helper.
 */
export const DEFAULTS = {
  userName: '',
  agentName: 'Cinderpaw',
  hasOnboardedBefore: false,
  persistFailed: false,
  skipped: false,
  completedAt: null,
  countInstall: true,
  heardFrom: null,
  shareUsage: false,
  firstTask: null,
  team: [] as string[],
  brainVerified: false,
  brainWay: null,
  active: false,
  step: FIRST_STEP,
  totalSteps: TOTAL_STEPS,
} as const;

export const useOnboarding = create<OnboardingState>((set, get) => ({
  ...DEFAULTS,

  start: () => set({ active: true, step: FIRST_STEP, completedAt: null, skipped: false }),

  // The share box starts from the saved answer: finish() writes it back, so an
  // unticked box here would turn sharing off for someone who only wanted to rename.
  reopen: () => {
    set({ active: true, step: FIRST_STEP });
    const seed = () => set({ shareUsage: useSettings.getState().settings?.usage_sharing === true });
    // Settings > General can be clicked before the page has loaded settings.
    if (useSettings.getState().settings) seed();
    else void useSettings.getState().fetchSettings().then(seed);
  },

  // Audit M-R1 fix: derive next/prev bounds from STEP_IDS instead of the
  // hand-managed `totalSteps` constant. Adding a step means inserting a
  // string in STEP_IDS — every consumer (progress dots, nav buttons,
  // bounds) follows automatically.
  next: () =>
    set((s) => ({
      step: s.step >= LAST_STEP ? LAST_STEP : s.step + 1,
    })),

  prev: () =>
    set((s) => ({
      step: s.step <= FIRST_STEP ? FIRST_STEP : s.step - 1,
    })),

  // Only the front is trimmed while typing: trimming the end on every key ate
  // the space before a second word, so nobody could type "Ana Maria" (UX lab,
  // 20 Oct). The end is trimmed when the name is saved.
  setUserName: (name) => set({ userName: name.trimStart() }),
  saveUserName: (name) => {
    set({ userName: name.trim() });
    const s = get();
    if (!s.hasOnboardedBefore) return;
    void persistAsync({
      completed: true,
      completedAt: s.completedAt ?? Date.now(),
      userName: s.userName,
      agentName: s.agentName || 'Cinderpaw',
    }).then((stored) => set({ persistFailed: !stored }));
  },
  // Note: we do NOT fall back to "Cinderpaw" on empty input here — the user
  // must be able to fully clear the field to retype. The "Cinderpaw" default
  // is applied at the use sites (Preview, DoneStep, agent prompt) via
  // `agentName.trim() || "Cinderpaw"`. Storing the raw value also means a
  // half-typed name ("F") doesn't get clobbered to "Cinderpaw".
  setAgentName: (name) => set({ agentName: name.trimStart() }),

  skip: () => {
    const completedAt = Date.now();
    set({
      active: false,
      skipped: true,
      completedAt,
      hasOnboardedBefore: true,
    });
    set({ userName: get().userName.trim(), agentName: get().agentName.trim() });
    const s = get();
    void persistAsync({
      completed: true,
      completedAt,
      userName: s.userName,
      agentName: s.agentName || 'Cinderpaw',
    }).then((stored) => set({ persistFailed: !stored }));
  },

  // Audit M-R2 fix. The Provider step's footer links ("Browse other
  // models", "More providers in Settings") used to call `finish()`,
  // which persisted a `completed: true` record. That closed the wizard
  // forever and abandoned any in-flight download / key test. `defer()`
  // closes the wizard without writing anything — the user can resume
  // by re-opening from Settings (or the wizard will auto-show again on
  // next launch since no completion record exists).
  //
  // We intentionally do NOT set `hasOnboardedBefore: true` here. The
  // orchestrator at OnboardingOrchestrator.tsx checks
  // `hasOnboardedBefore && !active` to hide on subsequent visits; if we
  // flipped that flag, a deferred user would never see the wizard again
  // — defeating the point of "I'll come back to this later." The
  // `loadPersisted()` path remains the only thing that flips
  // `hasOnboardedBefore` to true, and it only does so when a record
  // with `completed: true` is found.
  defer: () => set({ active: false }),

  // (no helper functions below — the persistence layer lives in
  // onboardingPersistence.ts and is invoked through the actions above.)

  finish: async () => {
    set({ userName: get().userName.trim(), agentName: get().agentName.trim() });
    const s = get();
    const record: PersistedOnboarding = {
      completed: true,
      completedAt: Date.now(),
      userName: s.userName,
      agentName: s.agentName || 'Cinderpaw',
    };
    // Update in-memory state FIRST so the UI closes the wizard immediately,
    // regardless of how long the disk write takes (or whether it succeeds).
    set({
      active: false,
      skipped: false,
      completedAt: record.completedAt,
      hasOnboardedBefore: true,
      persistFailed: false,
    });
    // Persist to BOTH localStorage (sync) and the Tauri command
    // (async, survives uninstall + auto-updates). The function is
    // idempotent — calling it twice writes the same record.
    //
    // The result is no longer discarded. Closing the wizard first is still
    // right — the UI must not wait on disk — but if neither layer took the
    // record we have to say so, or the person's name is gone and the wizard
    // simply reappears next launch with no explanation.
    void persistAsync(record).then((stored) => set({ persistFailed: !stored }));
    // The one and only moment this install is counted, and only because the
    // notice explaining it is on the screen the person is looking at right
    // now. Anything that pinged earlier — at launch, at install — would have
    // sent it before they could say no. Failures are the counter's problem:
    // nothing about it belongs in front of the user.
    void tauri.system.countInstall(get().countInstall, get().countInstall ? get().heardFrom : null).catch(() => {});
    // Opt-in: false unless ticked. Recorded either way, and the settings store
    // reloaded, so the home card (already mounted under the wizard with "never
    // asked") does not ask again the moment the wizard closes.
    void tauri.system.setUsageSharing(get().shareUsage).then(() => useSettings.getState().fetchSettings()).catch(() => {});
  },

  setCountInstall: (on: boolean) => set({ countInstall: on }),
  setHeardFrom: (source: string | null) => set({ heardFrom: source }),
  setShareUsage: (on: boolean) => set({ shareUsage: on }),
  setFirstTask: (task: string | null) => set({ firstTask: task }),
  toggleTeammate: (id: string) => set((s) => ({ team: s.team.includes(id) ? s.team.filter((t) => t !== id) : [...s.team, id] })),

  loadPersisted: async () => {
    // Try the layered persistence: localStorage first (sync, no I/O,
    // always available), then the Tauri command (async, survives
    // uninstall + auto-updates because the record lives in ~/).
    const record = await loadPersistedAsync();
    if (record?.completed) {
      set({
        hasOnboardedBefore: true,
        persistFailed: false,
        userName: record.userName ?? '',
        agentName: record.agentName ?? 'Cinderpaw',
        completedAt: record.completedAt ?? null,
      });
      return true;
    }
    set({ hasOnboardedBefore: false });
    return false;
  },
}));

// ---------------------------------------------------------------------------
// Persistence — localStorage + Tauri command (see onboardingPersistence.ts)
// ---------------------------------------------------------------------------

import { loadPersistedAsync, persistAsync } from './onboardingPersistence';

export interface PersistedOnboarding {
  completed: boolean;
  completedAt: number;
  userName: string;
  agentName: string;
}

// (All persistence I/O lives in ./onboardingPersistence.ts. This file
// only declares the store actions.)
