import { tauri } from '@/lib/tauri';
import { listen } from '@tauri-apps/api/event';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import { useChat } from '@/stores/chat';
import { useConversations } from '@/stores/conversations';
import { useModel } from '@/stores/model';
import { useProjects } from '@/stores/projects';
import { useUI } from '@/stores/ui';
import { useAgent } from '@/stores/agent';
import { ChatHeader } from '@/components/chat/ChatHeader';
import { HomeGreeting } from '@/components/shell/HomeGreeting';
import { HomeIntents, TeamSetup } from '@/components/shell/HomeIntents';
import { MessageList } from '@/components/chat/MessageList';
import { ChatInput, type ChatInputHandle } from '@/components/chat/ChatInput';
import { ArtifactsPanel } from '@/components/artifacts/ArtifactsPanel';
import { ContextColumn, contextShove, useContextVisible } from '@/components/artifacts/ContextColumn';
import { useArtifacts } from '@/stores/artifacts';
import { useBrowser } from '@/stores/browser';
import { cn } from '@/lib/utils';
import { BrowserPanel } from '@/components/browser/BrowserPanel';
import { AgentOfflineBanner } from '@/components/chat/AgentOfflineBanner';
import { HeadsUpCard } from '@/components/chat/HeadsUpCard';
import { FollowUpCard } from '@/components/chat/FollowUpCard';
import { ProviderWaitNotice, StreamErrorNotice } from '@/components/chat/StreamErrorNotice';
import { WorkersCard } from '@/components/chat/WorkersCard';
import { ComposerTip, TEACH_PROMPT } from '@/components/chat/ComposerTip';
import { AgentsOnboarding } from '@/components/agents/onboarding/AgentsOnboarding';
import { useOnboarding } from '@/stores/onboarding';
import { LiveIsland } from '@/components/chat/LiveIsland';
import { useCoworkTranscript } from '@/stores/coworkTranscript';
import { useCinderpawSendMessage } from '@/hooks/useCinderpaw';
import { useCinderpawStore } from '@/stores/cinderpaw';
import { setChatDockHeight } from '@/lib/chatDock';
import { localApiBase } from '@/lib/localApi';
import { MOTION, SPRING_CSS, cssMs } from '@/lib/motion';

export function ChatPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const loaded      = useModel((s) => s.loaded);
  // Only whether there is a transcript: the page does not re-render on every
  // streamed token (the transcript itself subscribes in MessageList).
  const isEmpty     = useChat((s) => s.messages.length === 0);
  const hasOnlyGreeting = useChat((s) => s.messages.length === 1 && s.messages[0]?.role === 'assistant');
  const isWelcomeChat = useConversations((s) => s.list.some((chat) => chat.id === s.currentId && chat.title === 'Welcome'));
  const loadingConversation = useConversations((s) => s.loadingConversation);

  const sessionId    = useChat((s) => s.sessionId);
  const cinderpawSend    = useCinderpawSendMessage(sessionId);
  const conversationId = useConversations((s) => s.currentId);
  const coworkThreadId = conversationId ?? sessionId ?? null;
  useEffect(() => {
    useCoworkTranscript.getState().setThread(coworkThreadId);
  }, [coworkThreadId]);

  // The composer is always live. Cinderpaw used to gate the whole screen on
  // `hasModel`, which meant a fresh install — the one machine that has no
  // model by definition — met a dead end instead of a product. When there
  // is no model, ChatInput answers the first message itself and offers the
  // two ways forward.

  const containerRef    = useRef<HTMLDivElement>(null);
  const inputWrapperRef = useRef<HTMLDivElement>(null);
  const chatInputRef    = useRef<ChatInputHandle>(null);
  // Alt+Space (the host's global shortcut) brings the window up and lands the
  // cursor here, so the next keystroke is the question.
  useEffect(() => {
    const focus = () => chatInputRef.current?.focus();
    window.addEventListener('cinderpaw-focus-composer', focus);
    return () => window.removeEventListener('cinderpaw-focus-composer', focus);
  }, []);
  // Another screen (Settings > Team) can open a chat with words already in the
  // box: `navigate('/chat', { state: { compose } })`. Settings > Agent opens it
  // on the agent-creation steps the same way: `{ newAgent: true }`. Read once,
  // then dropped from the history entry so Back does not do it a second time.
  const location = useLocation();
  useEffect(() => {
    const state = location.state as { compose?: string; newAgent?: boolean } | null;
    if (!state?.compose && !state?.newAgent) return;
    if (state.compose) chatInputRef.current?.setText(state.compose);
    if (state.newAgent) setShowAgentOnboarding(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);
  // Explorer's Send to > Cinderpaw: files the app was started with, and files
  // sent while it is already open, land in the composer as attachments.
  useEffect(() => {
    const attach = (paths: string[]) => { if (paths.length) chatInputRef.current?.attachPaths(paths); };
    // Through a promise so a host (or a test double) without the command rejects instead of throwing.
    void Promise.resolve().then(() => tauri.raw.takeLaunchFiles()).then(attach).catch(() => {});
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void listen<string[]>('cinderpaw://attach-files', (e) => attach(e.payload))
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);
  const [dropping, setDropping] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setCompact(el.clientWidth < 820);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const panelOpen       = useArtifacts((s) => s.panelOpen);
  const togglePanel     = useArtifacts((s) => s.togglePanel);
  const panelTab        = useArtifacts((s) => s.panelTab);
  const contextVisible  = useContextVisible();
  const contextOpen     = useUI((s) => s.contextOpen);
  // How far the transcript steps aside for the Context cards (contextShove),
  // from the chat column's measured width: the nav, the window and the zoom
  // all change it. Written straight onto the container as --cards-shove, not
  // kept in React state: the column resizes on every frame of the sidebar's
  // slide, and a state update per frame re-rendered the whole chat each time
  // (4 frames of ~100 ms on a production build, 30 Oct). Only whether the
  // cards fit at all is state, and that changes once, not per frame.
  const columnRef = useRef<HTMLDivElement>(null);
  const [cardsFit, setCardsFit] = useState(true);
  const shoveFor = useRef<() => void>(() => {});
  shoveFor.current = () => {
    const width = columnRef.current?.clientWidth ?? 0;
    const shove = contextVisible && !isEmpty && width > 0 ? contextShove(width) : 0;
    containerRef.current?.style.setProperty('--cards-shove', `${shove ?? 0}px`);
    setCardsFit(shove !== null);
  };
  useLayoutEffect(() => {
    const el = columnRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => shoveFor.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const browserOpen     = useBrowser((s) => s.panelOpen);
  const artifactsOnly   = compact && panelOpen && !browserOpen;
  // A side panel opening or closing changes the chat's width in that same
  // frame. Waiting for the ResizeObserver left one painted frame with the old
  // width, so the Context cards came back a step after the chat did (29 Oct,
  // recording C5). Measured here, before the paint.
  useLayoutEffect(() => shoveFor.current(), [panelOpen, panelTab, browserOpen, contextVisible, isEmpty]);
  // Everything a side panel moves, moves together (his "totul impreuna", 29
  // Oct): the layout changes in one frame, then the reading column and the
  // composer glide from where they were to where they are, in the panels' own
  // time (MOTION.base). Measured before and after, so it is right for any window, nav and
  // panel width; `translate`, so the dock's own transform is left alone.
  useEffect(() => {
    const glide = () => {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const wrap = inputWrapperRef.current;
      const pairs: [HTMLElement | null | undefined, HTMLElement | null | undefined][] = [
        [containerRef.current?.querySelector<HTMLElement>('[data-reading-column]'), undefined],
        [wrap?.querySelector<HTMLElement>('[data-composer]'), wrap],
      ];
      const before = pairs.map(([probe]) => probe?.getBoundingClientRect().left);
      requestAnimationFrame(() => pairs.forEach(([probe, moved], i) => {
        const was = before[i];
        if (!probe || was === undefined || !probe.isConnected) return;
        const dx = was - probe.getBoundingClientRect().left;
        if (Math.abs(dx) < 1) return;
        (moved ?? probe).animate?.([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: cssMs(MOTION.base), easing: SPRING_CSS });
      }));
    };
    const offArtifacts = useArtifacts.subscribe((s, p) => {
      if (s.panelOpen !== p.panelOpen || s.panelTab !== p.panelTab) glide();
    });
    const offUI = useUI.subscribe((s, p) => { if (s.contextOpen !== p.contextOpen) glide(); });
    return () => { offArtifacts(); offUI(); };
  }, []);
  // Words or files put into the composer from the panel: narrow, the composer
  // is hidden behind the panel, so the panel steps aside to show them.
  const backToChat = () => { if (artifactsOnly) togglePanel(); };
  const preferredBrowserWide = useBrowser((s) => s.wide);
  const browserWide = preferredBrowserWide || compact;
  const browserChatOpen = useBrowser((s) => s.chatOpen);
  // True from the moment the browser is closed until its slide-out has
  // finished. In wide mode the panel is `flex-1`, and putting the chat column
  // back the instant the store flipped made the panel share the row with it
  // for the length of the exit: it halved, then faded (20 Sep).
  const [browserLeaving, setBrowserLeaving] = useState(false);
  const wasBrowserOpen = useRef(browserOpen);
  useEffect(() => {
    if (wasBrowserOpen.current && !browserOpen) setBrowserLeaving(true);
    wasBrowserOpen.current = browserOpen;
  }, [browserOpen]);
  const [translateY, setTranslateY] = useState(0);
  // #17: agent-creation onboarding. Only when asked for, from Settings > Agent:
  // a new install meets the composer, not a second wizard after the first one
  // (15 Oct 2026, Darius). Never while the first-run wizard is on screen.
  const [showAgentOnboarding, setShowAgentOnboarding] = useState(false);
  const wizardActive = useOnboarding((s) => s.active);
  // The job picked on the wizard's last card goes in the composer once the
  // wizard closes, and stops there: pressing Enter is the person's.
  useEffect(() => {
    if (wizardActive) return;
    const task = useOnboarding.getState().firstTask;
    if (!task) return;
    useOnboarding.getState().setFirstTask(null);
    chatInputRef.current?.setText(task);
  }, [wizardActive]);

  // Recompute centering offset whenever isEmpty or onboarding visibility changes.
  // Without showAgentOnboarding in deps, the effect fires while the container
  // has near-zero height (onboarding dominates), leaving translateY ≈ 0 after
  // the onboarding exits even though isEmpty is still true.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const wrapper   = inputWrapperRef.current;
    if (!container || !wrapper) return;

    if (isEmpty && !showAgentOnboarding) {
      const containerH = container.offsetHeight;
      const inputH     = wrapper.offsetHeight;
      // Never push the composer DOWN. When the window is short enough that the
      // composer is taller than the space it sits in — a narrow window with
      // attachments and a few lines typed — the centring maths goes positive
      // and moves the input toward the bottom edge, half of it off screen. In
      // that case there is nothing to centre: leave it where it is.
      const offset = containerH / 2 - inputH / 2;
      setTranslateY(offset > 0 ? -offset : 0);
    } else {
      setTranslateY(0);
    }
  }, [isEmpty, showAgentOnboarding]);

  // Publish the composer's real height (lib/chatDock.ts), so anything floating
  // above the composer can clear it instead of guessing.
  //
  // The guess is the bug this removes. "Jump to bottom" cleared a hard-coded
  // 80px, the cowork panel used to clear a hard-coded 88px, and the dock is
  // neither: it grows with a multi-line draft, attachments, the error notice
  // and the greeting. Every future floating element would have picked its own
  // wrong number, so the number is published once, by the element that knows
  // it.
  //
  // `offsetHeight`, not `getBoundingClientRect()`: the dock is translated
  // upward while centring an empty chat, and the layout height is what a
  // sibling needs to clear. Nothing floats over an empty chat anyway — the
  // transcript is not rendered until there is a message.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const wrapper   = inputWrapperRef.current;
    if (!container || !wrapper) return;
    const publish = () => setChatDockHeight(wrapper.offsetHeight);
    publish();
    // Guarded: jsdom and older WebViews have no ResizeObserver, and a missing
    // one must leave the initial measurement standing rather than throw.
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(publish);
    ro.observe(wrapper);
    return () => ro.disconnect();
    // The column moves between the page and the browser's drawer, which
    // remounts it under a new container; measured only on first mount, the
    // drawer's container had no value and "Jump to bottom" sat under the
    // composer there. `browserLeaving` is the moment it comes back.
  }, [browserWide, browserChatOpen, browserLeaving]);

  // The offset above is measured once per state change, so resizing the
  // window left the composer parked at the offset of a window size that
  // no longer exists — visibly off centre until something else in the
  // page happened to re-render. An observer on the container is what
  // makes the centring survive a resize, a sidebar collapse, or a
  // composer that grows as you type.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const wrapper   = inputWrapperRef.current;
    if (!container || !wrapper) return;
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!isEmpty || showAgentOnboarding) return;
      const offset = container.offsetHeight / 2 - wrapper.offsetHeight / 2;
      setTranslateY(offset > 0 ? -offset : 0);
    });
    ro.observe(container);
    ro.observe(wrapper);
    return () => ro.disconnect();
    // The same remounts as above: the column coming back from the browser's
    // drawer is a new container, and an observer left on the old one kept the
    // composer parked at the drawer's bottom (20 Sep).
  }, [isEmpty, showAgentOnboarding, browserWide, browserChatOpen, browserLeaving]);

  // Initial data hydration
  useEffect(() => {
    void useConversations.getState().refresh();
    void useProjects.getState().refresh();
    void useModel.getState().refresh();
  }, []);

  // The teach offer belongs to the task it was made on: a different
  // conversation starts without it.
  const setSkillTip = useUI((s) => s.setSkillTip);
  useEffect(() => { setSkillTip(false); }, [id, setSkillTip]);

  // Open conversation when route changes, and select the agent it was
  // created under.
  useEffect(() => {
    if (!id) return;
    const targetId = id;
    // Arm reopen flag SYNCHRONOUSLY before any await so effects that
    // fire immediately see it set.
    useAgent.getState().setReopenSessionId(targetId);
    void (async () => {
      await useConversations.getState().open(targetId);
      // Guard: bail if navigation moved on before this await resolved.
      if (useAgent.getState().reopenSessionId !== targetId) return;
      const meta = useConversations.getState().list.find((c) => c.id === targetId);
      if (!meta?.agent_id) {
        useAgent.getState().setReopenSessionId(null);
        return;
      }
      await useAgent.getState().refresh();
      // Guard again after second await.
      if (useAgent.getState().reopenSessionId !== targetId) return;
      const agent = useAgent.getState().list.find((a) => a.id === meta.agent_id);
      if (agent?.id) useAgent.getState().setCurrent(agent.id);
    })();
    return () => {
      useAgent.getState().setReopenSessionId(null);
    };
  }, [id]);

  // Clear the reopen flag once the target conversation is active.
  const reopenSessionId = useAgent((s) => s.reopenSessionId);
  useEffect(() => {
    if (reopenSessionId && useChat.getState().sessionId === reopenSessionId) {
      useAgent.getState().setReopenSessionId(null);
    }
  }, [reopenSessionId, sessionId]);

  // 1. Ensure an agent is selected, when one exists, so cinderpawSend can tag
  //    conversations. Sending works without one.
  // 2. Hot-swap the Cinderpaw sidecar to the currently loaded local model.
  //    The sidecar persists its own model config and may be pointing at
  //    an Ollama model name that doesn't match what's loaded in the
  //    Cinderpaw inference backend (port 11435). Without this sync, all
  //    sidecar requests fail silently.
  useEffect(() => {
    if (!useAgent.getState().current) {
      void useAgent.getState().refresh().then(() => {
        const first = useAgent.getState().list[0];
        if (first?.id) useAgent.getState().setCurrent(first.id);
      });
    }

    // Sync the sidecar to the loaded local model — BUT never clobber an
    // explicit cloud/BYOK choice. A BYOK selection sets modelConfig.provider to
    // the provider id (e.g. "openai"); local uses "openai_compatible" and
    // external Ollama uses "ollama". If the user already picked a cloud model
    // via CinderpawModelSelector, leave it; only auto-sync when on a local target.
    if (loaded) {
      const cfg = useCinderpawStore.getState().modelConfig;
      const onCloud = !!cfg && cfg.provider !== 'openai_compatible' && cfg.provider !== 'ollama';
      if (!onCloud) {
        void localApiBase().then((baseUrl) => useCinderpawStore.getState().setModel({
          source: 'openai_compatible',
          model: loaded.name,
          baseUrl,
          providerId: 'cinderpaw-local',
        })).catch(console.error);
      }
    }
  }, [loaded]);

  const handleSuggestion = (text: string) => {
    chatInputRef.current?.setText(text);
  };
  // A follow-up chip fills the composer and stops, like the Home intents (spec 7.5).
  const handleFollowUp = useCallback((text: string) => {
    chatInputRef.current?.setText(text);
    chatInputRef.current?.focus();
  }, []);
  // A next-step card's answer is the person's reply, sent at once (like Claude's box).
  const handleAnswer = useCallback((text: string) => { void cinderpawSend(text); }, [cinderpawSend]);

  // The conversation column is a value so it can be placed either beside the
  // panels or, in the browser's wide mode, inside the panel's own drawer,
  // without two copies of it in the tree.
  const chatColumn = (
    // Narrow, the artifacts panel takes the whole row; the chat stays mounted
    // (hidden) so its draft, queue and composer ref survive the switch.
    <div ref={columnRef} className={cn('flex flex-col h-full flex-1', compact ? 'min-w-0' : 'min-w-[28rem]', artifactsOnly && 'hidden')}>
      {showAgentOnboarding && !wizardActive && (
        <AgentsOnboarding
          onDone={() => setShowAgentOnboarding(false)}
          onSkip={() => setShowAgentOnboarding(false)}
        />
      )}
      {!showAgentOnboarding && <ChatHeader />}

      <AgentOfflineBanner />
      {/* No teammate cards above the chat (Darius, 24 Nov): the live island says who is working,
          and answers wait in Team activity and the sidebar. */}

      {/* Positioning context for absolute children */}
      {/* The step aside for the Context cards is padding INSIDE the transcript
          and the dock (--cards-shove), not a margin on this box: a margin
          narrowed the scroller with it, and its scrollbar walked left beside
          the cards (his "loose screws", 29 Oct). It changes in one frame and
          the glide above carries the column there. A transition on the padding
          itself squeezed the text to one letter a line while an artifact
          opened: the column narrowed at once, the padding only slowly. */}
      <div ref={containerRef} className="relative flex-1 overflow-hidden">
        {/* The top fade is gone. It faded to `--bg-primary`, the app's opaque
            base — which was the right colour back when the page behind it was
            that colour too. On glass it is a dark band painted across the top
            of a see-through pane: a shadow with nothing casting it, and the
            only hard edge in the whole window. The transcript scrolling under
            the header reads fine without it now that the header is glass. */}
        {loadingConversation && (
          <div className="absolute inset-x-0 top-0 h-0.5 bg-brand animate-pulse z-10" />
        )}

        {/* Content: the messages. A new chat's notes live in the composer's
            wrapper below, under the intent cards. */}
        {!isEmpty && <MessageList onFollowUp={handleFollowUp} onAnswer={handleAnswer} />}

        {/* Input — always visible so the toggle is accessible even without a
            model. ChatInput handles the disabled state internally. */}
        <div
          ref={inputWrapperRef}
          style={{
            transform: `translateY(${translateY}px)`,
            paddingRight: 'var(--cards-shove, 0px)',
            transition: 'transform var(--motion-slow) var(--motion-ease)',
          }}
          // No fade behind the composer at all. It was meant to let the
          // transcript slide out of sight, but once the theme tokens started
          // honouring opacity it rendered as a black wash around the field —
          // a shadow with no object casting it. The transcript's own top fade
          // does the "there is more" job now, and the composer sits on the
          // scene like everything else.
          // Named so the floating cowork panel can measure where the composer
          // actually starts. It was clearing a hard-coded 88px, and this dock
          // is not 88px tall — it grows with a multi-line draft, the error
          // notice and the greeting.
          // pointer-events-none on the wrapper: it spans the full width over
          // the transcript, and its empty padding (pt-8 above, gaps between
          // cards) used to swallow clicks meant for the scrollbar behind it —
          // the pill could not be grabbed wherever the dock covered the track
          // (4 Oct 2026). The inner box must not exist AS a box either: it is
          // also full width while every control inside it is a centred
          // max-w column, so its dead side bands sat over the scrollbar's
          // bottom dockH pixels (z-20, above the viewport) and the pill stayed
          // ungrabbable exactly where it sits in follow mode — only the rail
          // above the dock answered, hence "it works only near chapter
          // lines". `contents` (display: contents) removes the box while the
          // children keep their own boxes and events, so the dead bands are
          // gone and every control stays clickable with no child file
          // touched.
          data-chat-input-dock=""
          className={cn('absolute inset-x-0 bottom-0 z-20 pointer-events-none', isEmpty ? 'pt-8' : 'pt-24')}
        >
          <div className="contents pointer-events-auto">
          {isEmpty && !showAgentOnboarding && <HomeGreeting />}
          {/* Who is working for this chat, who asked whom, for how long. First in the stack so it
              floats above the cards below (Heads up, follow-ups), never on top of one (24 Nov). */}
          <LiveIsland />
          {/* Workers the agent spawned with rlm(). They run after the reply
              that started them, so the reply cannot show them. */}
          <WorkersCard />
          {/* #10: humanized inference errors with a fix-it action */}
          <StreamErrorNotice />
          <ProviderWaitNotice />
          {/* "Something you should know", found while the agent works. */}
          <HeadsUpCard />
          <FollowUpCard />
          <ComposerTip
            isEmpty={isEmpty}
            // A new chat with the request typed in and the caret after it.
            // Not sent: sending is theirs, and it costs money.
            onTry={() => {
              useConversations.getState().newChat();
              navigate('/chat');
              chatInputRef.current?.setText(TEACH_PROMPT);
              chatInputRef.current?.focus();
            }}
          />
          <ChatInput
            ref={chatInputRef}
            isEmpty={isEmpty}
            sendFn={cinderpawSend}
          />
          {/* Inside the composer's wrapper, not floating near it: the wrapper
              is what gets centred, and its measured height is what the centring
              uses. Anything placed outside it would need the composer's height
              guessed a second time, and would drift the first time the field
              grew a line. */}
          {isEmpty && !showAgentOnboarding && <HomeIntents onPick={handleSuggestion} />}
          {hasOnlyGreeting && isWelcomeChat && !showAgentOnboarding && <TeamSetup onPick={handleSuggestion} />}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    // A row, so the workspace can sit BESIDE the conversation rather than over
    // it. `min-w-0` on the column is what stops a long code line in a message
    // from pushing the panel off the edge instead of wrapping.
    // A file dropped anywhere on the page is attached, not only one aimed at
    // the composer: the page is the target people actually aim at. The
    // composer's own handler stops propagation by handling the drop first.
    <div
      ref={workspaceRef}
      className="relative flex h-full"
      data-chat-drop-target=""
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      // Leaving a child fires too; only a real exit of the page clears it.
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => {
        setDropping(false);
        if (e.defaultPrevented || !Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        chatInputRef.current?.attach(e.dataTransfer);
      }}
    >
    {/* One overlay for a drop anywhere on the chat (spec 6), the composer
        included. It takes no pointer, so the drop lands where it always did. */}
    {dropping && (
      <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-3xl border-2 border-dashed border-brand bg-bg-primary/70 backdrop-blur-xs">
        <span className="rounded-full bg-bg-elevated px-4 py-2 text-sm font-medium text-brand shadow-sm">Drop to add to this chat</span>
      </div>
    )}
    {/* min-w-[28rem]: the artifacts panel may widen only until the chat is this
        wide (CHAT_MIN_WIDTH in ArtifactsPanel). */}
    {/* In wide mode the column lives in the browser panel (from `chat`). */}
    {!((browserOpen || browserLeaving) && browserWide) && chatColumn}
      <AnimatePresence onExitComplete={() => setBrowserLeaving(false)}>
        {/* One side panel at a time, and the browser wins: when the agent is
            working in it, an artifact it saves must not cover the page. The
            artifact is still one click away in the sidebar. */}
        {browserOpen && (
          <BrowserPanel key="browser-panel" compact={compact} chat={chatColumn} onCompose={(text) => chatInputRef.current?.setText(text)}
            onContinue={() => void cinderpawSend("I'm done in the browser. Please continue where you left off.")} />
        )}
        {/* Kept under an open artifact, not taken away: the panel slides in over
            the cards and slides off them again, one move each way. Taken away,
            they faded out over the arriving panel and came back after it left
            (29 Oct, recordings C4 and C5). */}
        {contextOpen && !browserOpen && !isEmpty && cardsFit && (
          <ContextColumn
            key="context-column"
            covered={!contextVisible}
            onCompose={(text) => chatInputRef.current?.setText(text)}
            onAttach={() => {
              void openFileDialog({ multiple: true }).then((picked) => {
                if (picked) chatInputRef.current?.attachPaths(Array.isArray(picked) ? picked : [picked]);
              });
            }}
          />
        )}
        {panelOpen && !browserOpen && panelTab !== 'context' && (
          <ArtifactsPanel
            key="artifacts-panel"
            compact={compact}
            onClose={togglePanel}
            // Not "send this to the agent": it fills the composer and leaves the
            // person holding the sentence, so they can say what they actually
            // want before spending a turn.
            onAsk={(row) => {
              backToChat();
              chatInputRef.current?.setText(`About the artifact "${row.title}" (${row.id}): `);
              setTimeout(() => chatInputRef.current?.focus());
            }}
            // Context's "Add": the same two gestures, words or files into the
            // composer, and they go with the next message.
            onCompose={(text) => { backToChat(); chatInputRef.current?.setText(text); }}
            onAttach={() => {
              void openFileDialog({ multiple: true }).then((picked) => {
                if (!picked) return;
                backToChat();
                chatInputRef.current?.attachPaths(Array.isArray(picked) ? picked : [picked]);
              });
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
