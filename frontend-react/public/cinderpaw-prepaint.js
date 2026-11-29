/* Cinderpaw pre-paint.
 *
 * Runs BEFORE the React module (plain blocking script in <head> — no
 * defer/async) and before any external stylesheet arrives, so the first
 * paint is theme-correct and never the old white frame.
 *
 * Jobs:
 *   1. Read the persisted theme from the same `cinderpaw-ui` key the zustand
 *      store uses (`{ state: { theme: 'dark' | 'light' | 'system' } }`),
 *      resolve `system` against the OS preference, and stamp `data-theme`
 *      on <html> before first paint.
 *   2. Observe #root; when React mounts real content, fade the startup
 *      surface out (CSS owns the fade via `html.cinderpaw-ready`) and then
 *      remove it from accessibility and pointer flow.
 *
 * Same-origin by design: the Tauri CSP is `script-src 'self'`, so this
 * file is served from the application's own origin. No inline script is
 * used anywhere. If the store is missing or corrupt, the fallback is the
 * OS preference, which matches the store's default ('system').
 */
(function () {
  'use strict';

  /* The small windows on this bundle (the call pill, the browser's downloads
   * card) are transparent and must never show the loading scene. main.tsx
   * adds `call-pill` too, but only once the app's JavaScript has run, and by
   * then the window had already painted the sleeping bear for a beat
   * (downloads card, 24 Sep). Here it lands before the first paint. */
  if (location.hash === '#call-pill' || location.hash === '#downloads-card') {
    document.documentElement.classList.add('call-pill');
  }

  /* This script runs BEFORE the app's JavaScript, which means before the
   * storage-key migration in `lib/localStorageMigration.ts`. On the first
   * launch after the rename the value is still under the old key, so reading
   * only the new one would show a returning user the wrong theme for half a
   * second — the very flash this file exists to prevent. Read both, new first. */
  var THEME_KEY = 'cinderpaw-ui';
  var LEGACY_THEME_KEY = 'feral-ui';
  /* No preference stored, or one we cannot read: follow the OS, like the
   * store's own default. A fixed 'dark' here painted a light-mode stranger's
   * first frame dark. */
  var FALLBACK_PREF = 'system';
  /* Must stay >= the `transition: opacity` duration in index.html. */
  var FADE_MS = 500;
  /* Minimum time the startup surface stays visible. The app on this machine
   * mounts in well under a second, which meant the loading screen flashed by
   * unreadable — nobody could ever see what was on it (Darius, 2026-08-24).
   * One hold window is enough for the bear to breathe once and the Zzz to
   * float; the app underneath is ready either way, so this is presentation
   * floor, not artificial waiting on work. */
  var MIN_HOLD_MS = 1600;
  var SEEN_AT = Date.now();
  /* Safety-net poll interval; the MutationObserver normally wins long
   * before the first tick. */
  var POLL_MS = 250;

  function readThemePref() {
    try {
      var raw = window.localStorage.getItem(THEME_KEY)
        || window.localStorage.getItem(LEGACY_THEME_KEY);
      if (!raw) return FALLBACK_PREF;
      var parsed = JSON.parse(raw);
      var pref = parsed && parsed.state && parsed.state.theme;
      if (pref === 'light' || pref === 'dark' || pref === 'system') return pref;
      return FALLBACK_PREF;
    } catch (_err) {
      return FALLBACK_PREF;
    }
  }

  function resolveTheme(pref) {
    if (pref !== 'system') return pref;
    var mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    return mq && mq.matches ? 'dark' : 'light';
  }

  var resolved = resolveTheme(readThemePref());
  var rootEl = document.documentElement;
  rootEl.setAttribute('data-theme', resolved);
  /* Native widgets (selects, checkboxes, scrollbars) follow the theme too. */
  rootEl.style.colorScheme = resolved;

  /* The startup skeleton (22 Nov). When the app has measured its own first
   * screen before (src/lib/startupSkeleton.ts), that shape is drawn instead of
   * the sleeping Cubby, by public/cinderpaw-skeleton.js, and handed over layer
   * by layer, for a returning person who finished onboarding, at the same
   * window size. Anyone else gets the skeleton drawn from the known layout
   * (fallbackSkeleton below), so the sleeping Cubby no longer shows at start. */
  var SKELETON_KEY = 'cinderpaw.skeleton';
  var ONBOARDING_KEY = 'cinderpaw.onboarding';
  /* After React mounts, the first data (the chat list) gets this long to paint. */
  var SKELETON_SETTLE_MS = 350;
  /* The gap between the layers leaving: sidebar, page, composer. */
  var SKELETON_LAYER_GAP_MS = 130;
  function readSkeleton() {
    try {
      var onboarding = JSON.parse(window.localStorage.getItem(ONBOARDING_KEY) || 'null');
      if (!onboarding || onboarding.completed !== true) return null;
      var snap = JSON.parse(window.localStorage.getItem(SKELETON_KEY) || 'null');
      if (!snap || snap.v !== 1 || !snap.bones || !snap.bones.length) return null;
      if (Math.abs(snap.w - window.innerWidth) > 24 || Math.abs(snap.h - window.innerHeight) > 24) return null;
      return snap;
    } catch (_err) {
      return null;
    }
  }
  /* With no measured shape (the first start, a new window size) the skeleton is drawn from the
   * known layout instead: the onboarding card before onboarding, the empty chat after it
   * (Darius, 24 Nov: always the skeleton, never the sleeping Cubby). */
  function fallbackSkeleton() {
    var done = false;
    try { done = (JSON.parse(window.localStorage.getItem(ONBOARDING_KEY) || 'null') || {}).completed === true; } catch (_err) { /* no storage: onboarding */ }
    return { v: 1, w: window.innerWidth, h: window.innerHeight, bones: null, fallback: done ? 'app' : 'wizard' };
  }
  /* The small windows on this bundle all carry a hash; only the app window draws a skeleton. */
  var skeleton = location.hash ? null : (readSkeleton() || fallbackSkeleton());
  if (skeleton) {
    rootEl.classList.add('cinderpaw-skeleton');
    window.__cinderpawSkeleton = skeleton;
  }

  /* Everything below needs the DOM. This script is a BLOCKING script in
   * <head> — by design, so `data-theme` above is stamped before the first
   * paint — which means <body> has not been parsed yet and both lookups
   * return null at this point.
   *
   * That is exactly how this shipped broken: the original code looked the
   * elements up here and bailed on `if (!startup || !appRoot) return;`. The
   * theme still applied (it runs earlier), so there was no white flash and
   * the bug looked like success — but the observer was never attached, the
   * startup surface was never dismissed, and it sat on top of the mounted
   * app swallowing every click, including the window controls. The app was
   * unusable and could not even be closed.
   */
  function watchForMount() {
    var startup = document.getElementById('cinderpaw-startup');
    var appRoot = document.getElementById('root');
    /* Not parsed yet. Report failure so the caller keeps waiting instead of
     * giving up — giving up here is precisely the bug this file is fixing. */
    if (!startup || !appRoot) return false;

    var poll = 0;
    var dismissed = false;
    function dismissStartup() {
      if (dismissed) return;
      dismissed = true;
      if (poll) window.clearInterval(poll);
      startup.setAttribute('aria-hidden', 'true');
      if (skeleton) {
        /* No presentation floor: the skeleton IS the app's shape, so it leaves
         * as soon as the first data has painted, one layer after another. */
        window.setTimeout(function () {
          rootEl.classList.add('cinderpaw-ready');
          var layers = startup.querySelectorAll('.cp-sk-layer');
          for (var i = 0; i < layers.length; i++) {
            (function (layer, delay) {
              window.setTimeout(function () { layer.classList.add('cp-sk-gone'); }, delay);
            })(layers[i], i * SKELETON_LAYER_GAP_MS);
          }
          window.setTimeout(function () {
            if (startup.parentNode) startup.parentNode.removeChild(startup);
          }, layers.length * SKELETON_LAYER_GAP_MS + FADE_MS);
        }, SKELETON_SETTLE_MS);
        return;
      }
      /* Hold the surface for MIN_HOLD_MS from first script run, whatever the
       * mount speed — the fade itself stays FADE_MS. */
      var wait = Math.max(0, MIN_HOLD_MS - (Date.now() - SEEN_AT));
      window.setTimeout(function () {
        rootEl.classList.add('cinderpaw-ready');
        window.setTimeout(function () {
          if (startup.parentNode) startup.parentNode.removeChild(startup);
        }, FADE_MS);
      }, wait);
    }

    function mounted() {
      return appRoot.childElementCount > 0;
    }

    if (mounted()) {
      dismissStartup();
      return true;
    }

    var observer = new MutationObserver(function () {
      if (mounted()) {
        observer.disconnect();
        dismissStartup();
      }
    });
    observer.observe(appRoot, { childList: true });

    /* Belt and braces. The observer is the fast path; this is the promise
     * that a mounted app can NEVER be left under an unclickable overlay,
     * whatever goes wrong with the event. It checks the same condition, so
     * the deliberate behaviour is preserved: if React never mounts, the
     * startup surface stays up rather than revealing a blank window. */
    poll = window.setInterval(function () {
      if (mounted()) {
        observer.disconnect();
        dismissStartup();
      }
    }, POLL_MS);
    return true;
  }

  /* Try now, and if the document is not ready, try again when it is.
   * Deliberately NOT keyed on `document.readyState`: this script's whole
   * job is to run before the document exists, and any single moment we pick
   * can be the wrong one. Missing that moment used to leave the startup
   * surface permanently on top of the app, so the retry is unconditional. */
  if (!watchForMount()) {
    document.addEventListener('DOMContentLoaded', watchForMount);
  }
})();

// The call pill window (see main.tsx): mark it before the first paint, so the
// inline base colours above never show as a rectangle around the pill.
if (location.hash === '#call-pill') document.documentElement.classList.add('call-pill');
