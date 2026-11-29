import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Outlet } from 'react-router-dom';
import { Minus, Square, X } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useUI, useSystemThemeSync } from '@/stores/ui';
import { useUpdater } from '@/stores/updater';
import { useGlobalHotkeys } from '@/hooks/useGlobalHotkeys';
import { useDreamCycle } from '@/hooks/useDreamCycle';
import { DownloadStatus } from './DownloadStatus';
import { SideNav, NAV_W, NAV_COLLAPSED_W } from './SideNav';
import { TeamFlow } from '@/components/team/TeamFlow';
import { SearchOverlay } from '@/components/chat/SearchOverlay';
import { CinderpawGlobalMount } from '@/components/chat/CinderpawGlobalMount';
import { UpdateToast } from '@/components/UpdateToast';
import { ShareUsageCard } from '@/components/usage/ShareUsageCard';
import { ConnectPhoneCard } from '@/components/ConnectPhoneCard';
import { WhatsNew } from '@/components/WhatsNew';
import { ConnectedDialog } from '@/components/ConnectedDialog';
import { PageQuestionDialog } from '@/components/browser/PageQuestionDialog';
import { Toasts } from '@/components/Toasts';
import { CoworkApprovalDock } from '@/components/CoworkApprovalDock';
import { SkillHubDrawer } from '@/components/SkillHubDrawer';
import { OnboardingOrchestrator } from '@/components/onboarding/OnboardingWizard';
import { cn, readLocal } from '@/lib/utils';
import { useBrowser } from '@/stores/browser';

// The `/40` these three carried never actually rendered: an opacity modifier on
// a hex-in-a-var compiled to an unparseable colour, the declaration was dropped,
// and they inherited full-strength text instead. Fixing the tokens made the 40%
// real and turned the minimise / maximise / close controls into ghosts. Window
// chrome is the one thing that must always be findable.
function WinControls() {
  return (
    <div className="flex items-center shrink-0">
      <button
        type="button"
        onClick={() => void getCurrentWindow().minimize()}
        className="h-8 w-10 flex items-center justify-center text-text-muted/70 hover:text-text-primary hover:bg-bg-hover transition-colors"
        aria-label="Minimize"
      >
        <Minus size={14} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={() => void getCurrentWindow().toggleMaximize()}
        className="h-8 w-10 flex items-center justify-center text-text-muted/70 hover:text-text-primary hover:bg-bg-hover transition-colors"
        aria-label="Maximize"
      >
        <Square size={12} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={() => void getCurrentWindow().close()}
        className={cn(
          'h-8 w-10 flex items-center justify-center text-text-muted/70 transition-colors',
          'hover:text-primary-foreground hover:bg-error/80',
        )}
        aria-label="Close"
      >
        <X size={14} strokeWidth={1.5} />
      </button>
    </div>
  );
}

export function AppShell() {
  useSystemThemeSync();
  useGlobalHotkeys();
  useDreamCycle();

  const navCollapsed = useUI((s) => s.navCollapsed);
  // The native page, when one is showing (the start page is React, not native).
  const page = useBrowser((s) => (s.url ? s.pageRect : null));
  const searchOpen   = useUI((s) => s.searchOpen);
  const navRight = (navCollapsed ? NAV_COLLAPSED_W : NAV_W) + 16;
  // Room for the 320px column between the nav and the page?
  const besidePage = !!page && page.x - navRight >= 320 + 16;
  const overPage = !!page && !besidePage;

  // Silent update check once on startup; the toast appears only if one is available.
  // Opt-out via Settings → General (privacy: the check contacts GitHub Releases).
  const checkForUpdate = useUpdater((s) => s.check);
  useEffect(() => {
    if (readLocal('cinderpaw.autoUpdateCheck') !== 'off') void checkForUpdate();
  }, [checkForUpdate]);

  // Below 1400 px the right panel closes on its own, so the chat keeps its width (Darius, 24 Nov:
  // three columns were cramped). Only when the window starts narrow or becomes narrow: opened by
  // hand on a narrow window, it stays open, and a wider window never opens it uninvited.
  useEffect(() => {
    const NARROW = 1400;
    let wasNarrow = false;
    const check = () => {
      const narrow = window.innerWidth < NARROW;
      if (narrow && !wasNarrow) useUI.getState().setContextOpen(false);
      wasNarrow = narrow;
    };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  return (
    <div className="app-pane h-screen w-screen relative bg-bg-primary text-text-primary overflow-hidden">
      <SideNav />
      {/* The engine's own events (ready, stopped, artifacts, scheduled tasks)
          on every page. It lived in the chat page: on the Artifacts page the
          list never came back and the gallery loaded for good (20 Oct). */}
      <CinderpawGlobalMount />
      {/* Teamwork you can see: drops between the chat and the teammates (TeamFlow). */}
      <TeamFlow />
      <WhatsNew />
      <ConnectedDialog />
      {/* A web page's alert, confirm, prompt or "Leave site?", on every page:
          a tab's question must be seen even with the browser panel closed. */}
      <PageQuestionDialog />
      {/* pt-14 on main clears the floating nav. The nav is translucent and sits
          over the page by design, but "over" must not mean "on top of the chat
          title": the page starts below it, so what shows through the glass is
          the page's own background rather than text the nav is covering. */}
      <main
        // Collapsed leaves only room for the button that brings it back. The
        // padding glides with the nav's own slide (MOTION.base, SideNav).
        // It moved in one step from 17 Sep, when every frame of layout also
        // re-ran the glass's displacement filter; the nav now drops that for
        // its slide. The step left the page jumping right before the nav had
        // arrived (his "loose screws", 29 Oct, recording 02).
        style={{
          paddingLeft: navCollapsed ? NAV_COLLAPSED_W + 60 : NAV_W + 24,
          transition: 'padding-left var(--motion-base) var(--motion-ease)',
        }}
        className="absolute inset-0 flex flex-col overflow-hidden pt-3 pr-4"
      >
        <Outlet />
      </main>
      {/* The window's drag handle, once, for every page there is and every page
          there will be.
          Each page used to bring its own strip, which meant each page could
          forget — and two had: Connectors and Extensions could not be dragged at
          all, and Chat lost its handle entirely while the agent onboarding was
          on screen, because the header that carried it was not rendered. A
          frameless window that cannot be moved is not a small bug.

          Deliberately placed after `main` and given no z-index: both are
          positioned, so DOM order puts this above the page content and it
          receives the drag. Everything that must stay clickable already sits
          higher — the sidebar at z-30 (its collapse button lives in this band),
          the call overlay at z-100 with a strip of its own, and the window
          controls at z-200.

          Only the element carrying the attribute drags, so a button that ends up
          under this band is still a button: Tauri looks at the event target, not
          at the ancestors. */}
      <div
        data-tauri-drag-region
        aria-hidden
        className="fixed top-0 inset-x-0 h-8"
      />
      {/* Window controls — fixed top-right, above EVERYTHING including
          full-screen overlays and modals. Window chrome is the one layer a page
          must never be able to cover.

          Portalled to <body>, and raising the z-index is why that is necessary
          rather than tidy. This band lives inside `.app-pane`, which has a
          `backdrop-filter`, and inside `#root`, which sets `z-index: 1`. Both
          open a stacking context, so `z-200` here is 200 WITHIN a layer whose
          own value is 1 — and the call overlay is portalled to <body> at z-40,
          outside all of it. 40 beats 1, whatever the number inside says. The
          controls were raised from z-40 to z-200 once already to fix exactly
          this, and could not have worked: the comparison was never between 200
          and 40. Leaving the context is the only thing that does. */}
      {/* Download status rides in the same strip: it is transient application
          state, like the toasts below it, and the sidebar it used to live in
          hid it whenever the rail was collapsed. */}
      {createPortal(
        <div className="fixed top-0 right-0 z-200 flex items-center">
          <DownloadStatus />
          <WinControls />
        </div>,
        document.body,
      )}
      {searchOpen && <SearchOverlay />}
      {/* Notification layer — one column, top-right, tucked under the window
          controls (h-8 = 32px, so top-11 clears them with air to spare). Toasts
          and the update card used to be two separate `fixed` elements: one in
          the bottom-right, colliding with the chat composer, the other in the
          corner beneath it. They now stack together where the eye already goes.
          pointer-events-none so the empty column never swallows clicks meant
          for the page; each card re-enables them. */}
      {/* Portalled for the same reason as the controls above: z-200 inside
          `#root`'s z-index-1 stacking context lost to the call overlay's z-40
          outside it, so the errors that explain a failed call were invisible
          exactly when they were needed. */}
      {/* The browser panel is a native page, and a native page is on top of
          anything React draws: a toast over it went under it (21 Sep, and again
          in wide mode on 23 Sep, where the old rule sent the stack right back
          over the page). The column goes beside the page when there is room,
          and when the page fills the canvas only the newest toast is shown, in
          the toolbar band above the page. */}
      {createPortal(
        <div
          className={cn('fixed top-11 z-200 w-80 flex flex-col gap-2 pointer-events-none', besidePage ? 'left-0' : 'right-4')}
          style={besidePage ? { left: navRight } : undefined}
        >
          {/* A teammate blocked on the person, from any screen. Shown even over
              a page: it expires in minutes, and a missed one is lost work. */}
          <CoworkApprovalDock />
          {/* Persistent cards wait until the page stops covering; they are not lost. */}
          {!overPage && <UpdateToast />}
          {/* Offered once, after a first conversation: the phone (13 Nov). */}
          {!overPage && <ConnectPhoneCard />}
          {/* The usage question, in the same card and place as the update (21 Oct). */}
          {!overPage && <ShareUsageCard />}
          <Toasts compact={overPage} />
        </div>,
        document.body,
      )}
      <SkillHubDrawer />
      <OnboardingOrchestrator />
    </div>
  );
}
