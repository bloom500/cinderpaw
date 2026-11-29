import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { takeSendOrigin } from '@/lib/sendOrigin';
import { MOTION, SPRING_CSS, cssMs } from '@/lib/motion';
import { RememberedChips } from './RememberedChips';
import { isVideoName, videoPreviewUrl } from '@/lib/attachments';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, FileText, File as FileIcon, Image as ImageIcon, ThumbsUp, ThumbsDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { parseUserAttachments, type DisplayAttachment } from '@/lib/attachmentDisplay';
import { Markdown } from '@/lib/markdown';
import { AskUserCard } from './AskUserCard';
import { MessageToolWidgets } from './MessageToolWidgets';
import { ChatWidget } from './ChatWidget';
import { TaskSuggestionCard } from './TaskSuggestionCard';
import { SourcesContext, SourcesList } from './Sources';
import { WrittenFiles, writtenFiles } from './WrittenFiles';
import { MemoryPeek } from './MemoryPeek';
import { FollowUps } from './FollowUps';
import { NextStepCard } from './NextStepCard';
import { citedSources, sourcesOf } from '@/lib/sources';
import { MessageChain, firstLooks } from './MessageChain';
import { ZoomableImage } from './ZoomableImage';
import { MessageActions, WHILE_IDLE } from './MessageActions';
import { VoiceBubble } from './VoiceBubble';
import { LinkChip } from './LinkChip';
import { VideoLinkCard } from './VideoLinkCard';
import { isVideoLink } from '@/lib/videoLinks';
import { splitLinks } from '@/lib/linkLabel';
import { timeline } from '@/lib/timeline';
import type { ChatMessage } from '@/stores/chat';
import { useChatView as useChat } from '@/stores/chatScope';
import { useAskUser } from '@/stores/askUser';
import { useRlmWorkers, workersFor, type RlmWorker } from '@/stores/rlmWorkers';
import { useT } from '@/lib/i18n';

/** Read-only file chip shown in a sent user message (no remove button). */
/**
 * A sent video plays in the bubble, from the path its note carries; full screen
 * is the player's own button. The asset scope forgets the file on a restart, so
 * it is opened again here. A file that is gone or cannot be decoded stays a chip.
 */
function MessageVideo({ attachment }: { attachment: DisplayAttachment }) {
  const [src, setSrc] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let live = true;
    void videoPreviewUrl(attachment.path!).then((u) => { if (live) u ? setSrc(u) : setBroken(true); });
    return () => { live = false; };
  }, [attachment.path]);
  if (broken) return <MessageAttachmentChip attachment={attachment} />;
  if (!src) return <span className="block h-40 w-72 rounded-xl bg-bg-surface" aria-label={attachment.name} />;
  return (
    <video src={src} controls preload="metadata" playsInline aria-label={attachment.name} title={attachment.name}
      onError={() => setBroken(true)} className="max-h-80 w-72 rounded-xl bg-black object-contain" />
  );
}

function MessageAttachmentChip({ attachment }: { attachment: DisplayAttachment }) {
  const Icon =
    attachment.kind === 'image' ? ImageIcon : attachment.kind === 'binary' ? FileIcon : FileText;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border-default bg-bg-surface px-2 py-0.5 text-xs text-text-secondary">
      <Icon size={12} className="shrink-0 text-text-muted" />
      <span className="max-w-[160px] truncate">{attachment.name}</span>
    </span>
  );
}

const NO_HELPERS: RlmWorker[] = [];
/** The artifact tools whose result is something the reply made; the rest of them are steps. */
const MAKES = new Set(['artifact_create', 'artifact_edit']);

// Memoized: the store rebuilds only the last (streaming) message object each
// token, so completed messages keep their reference and skip the expensive
// markdown re-parse + re-highlight on every streamed token.
export const MessageItem = memo(function MessageItem({
  message,
  streaming = false,
  onRetry,
  onEdit,
  head,
  onFollowUp,
  onAnswer,
  answered,
}: {
  message: ChatMessage;
  streaming?: boolean;
  /** Set on the latest reply only, which carries the chat's helpers. (It drew a
   *  logo head under the reply until 1 Nov: one Cubby too many on screen.) */
  head?: 'writing' | 'still';
  /** Put a follow-up chip's words in the composer. Only the latest reply gets it. */
  onFollowUp?: (text: string) => void;
  /** Send a next-step card's answer as the person's message. Only the latest reply gets it. */
  onAnswer?: (text: string) => void;
  /** What the person wrote next, when this reply is no longer the latest: its card stays, answered. */
  answered?: string;
  /** Send this turn again. Absent while a reply is still arriving. */
  onRetry?: () => void;
  /** Send this user turn again with different words. */
  onEdit?: (text: string) => void;
}) {
  const isUser = message.role === 'user';
  const [draft, setDraft] = useState<string | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  // Yours rises out of the composer: a bubble mounted right after a send starts where its
  // words were typed and flies to its place (FLIP, transform only). Anything else keeps the
  // row's plain entrance.
  useLayoutEffect(() => {
    if (!isUser || !bubbleRef.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const from = takeSendOrigin();
    if (!from) return;
    const bubble = bubbleRef.current, to = bubble.getBoundingClientRect();
    if (typeof bubble.animate !== 'function') return;
    const row = bubble.closest<HTMLElement>('.message-row');
    if (row) row.style.animation = 'none'; // one motion, not the row's slide on top of the flight
    // Moved only, never resized or faded: a scale makes the browser stretch a picture of the text and
    // opacity drops its sharp (ClearType) letters, so the words looked blurred until they landed (his
    // catch, 29 Nov). Whole pixels, so the flight starts on the pixel grid.
    bubble.animate([
      { transform: `translate(${Math.round(from.left - to.left - 16)}px, ${Math.round(from.top - to.top - 12)}px)` },
      { transform: 'none' },
    ], { duration: cssMs(MOTION.slow), easing: SPRING_CSS });
  }, [isUser]);
  const t = useT();
  const navigate = useNavigate();

  if (isUser) {
    // Voice message: render the playable audio bubble + transcript instead of
    // the plain text body (the transcript also lives in `content`).
    if (message.voice) {
      return (
        <div className="flex justify-end">
          <VoiceBubble voice={message.voice} pending={message.voicePending} />
        </div>
      );
    }
    const images = message.images ?? [];
    // Pull the inlined attachment blocks back out so we show compact chips
    // ("Cinderpaw.pdf") instead of dumping the whole extracted file content into
    // the bubble. The model still received the full text — this is display
    // only, and works off persisted content so it survives a reload.
    const { attachments, text: visibleText } = parseUserAttachments(message.content);
    // When real pixels are in memory we render thumbnails; the image chips are
    // only the post-reload fallback, so drop them while thumbnails are shown.
    const videoLinks = [...new Set(splitLinks(visibleText).flatMap((p) => (p.kind === 'link' && isVideoLink(p.href) ? [p.href] : [])))];
    const fileChips =
      images.length > 0 ? attachments.filter((a) => a.kind !== 'image') : attachments;
    return (
      // One rule for the whole transcript: every message says when it was sent.
      // The reply carried a time and the question did not, which read as an
      // oversight because it was one.
      <div className="group flex flex-col items-end gap-1">
        {/* --bubble-user (globals.css) is the spec's `active` tint: the shape
            reads, and the eye stays on the reply. Solid brand shouted over
            every reply; `bg-bg-elevated` was a faint rectangle. */}
        {draft !== null ? (
          <div className="w-full max-w-[78%] flex flex-col gap-2">
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setDraft(null);
                // Enter sends, Shift+Enter breaks the line: the same contract as
                // the composer, because this IS the composer for this message.
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  const next = draft.trim();
                  setDraft(null);
                  if (next && next !== visibleText) onEdit?.(next);
                }
              }}
              className="w-full min-h-20 rounded-xl border border-border-default bg-bg-elevated px-3 py-2
                         text-sm text-text-primary outline-hidden focus-visible:border-brand resize-y"
            />
            <div className="flex justify-end gap-2 text-xs">
              <button type="button" className="px-2 py-1 rounded-md text-text-muted hover:text-text-secondary"
                      onClick={() => setDraft(null)}>Cancel</button>
              <button type="button" className="px-2 py-1 rounded-md bg-brand text-brand-foreground disabled:opacity-40"
                      disabled={!draft.trim() || draft.trim() === visibleText}
                      onClick={() => { const next = draft.trim(); setDraft(null); onEdit?.(next); }}>
                Send
              </button>
            </div>
          </div>
        ) : (
        // The canvas's 20 20 6 20, on the radius steps (18 and 6): no tail and
        // no shadow, the fill alone makes the shape.
        <div ref={bubbleRef} data-user-bubble="" className="max-w-[78%] rounded-2xl rounded-br-sm px-4 py-3 bg-(--bubble-user) text-text-primary">
          {images.length > 0 && (
            <div className={cn('flex flex-wrap gap-2', (visibleText || fileChips.length > 0) && 'mb-2')}>
              {images.map((src, i) => (
                <ZoomableImage key={i} src={src} alt={`Attached image ${i + 1}`} />
              ))}
            </div>
          )}
          {fileChips.length > 0 && (
            <div className={cn('flex flex-wrap gap-1', visibleText && 'mb-2')}>
              {fileChips.map((a, i) => (
                a.path && isVideoName(a.name)
                  ? <MessageVideo key={`${a.name}-${i}`} attachment={a} />
                  : <MessageAttachmentChip key={`${a.name}-${i}`} attachment={a} />
              ))}
            </div>
          )}
          {visibleText && (
            <p className="text-base whitespace-pre-wrap wrap-break-word">
              {splitLinks(visibleText).map((part, i) =>
                part.kind === 'link' ? <LinkChip key={i} href={part.href} /> : part.text,
              )}
            </p>
          )}
          {/* A video link is also shown as the video, under the words that carry it. */}
          {videoLinks.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {videoLinks.map((href) => <VideoLinkCard key={href} href={href} />)}
            </div>
          )}
        </div>
        )}
        {draft === null && (
          <div className="flex items-center gap-1">
            <MessageMeta message={message} className={QUIET} />
            <MessageActions
              text={visibleText}
              onEdit={onEdit ? () => setDraft(visibleText) : undefined}
            />
          </div>
        )}
      </div>
    );
  }

  const showThinking = message.thinking != null;
  const pieces = timeline(message.content, message.toolActivity ?? [], message.steered);
  const isTruncated = message.truncated === true;
  const askUser = message.askUser;
  const submitAskUser = useAskUser((s) => s.submit);
  const cancelAskUser = useAskUser((s) => s.cancel);
  // The chat's rlm() helpers go in the latest reply's last strip. Read only
  // there, so a helper's progress does not re-render every older reply.
  const sessionId = useChat((s) => s.sessionId);
  const allWorkers = useRlmWorkers((s) => (head ? s.workers : NO_HELPERS));
  const helpers = useMemo(() => workersFor(allWorkers, sessionId), [allWorkers, sessionId]);
  // Widgets are drawn in place of their step: every show_widget, and only the
  // LAST todo_write plan of the reply (the agent updates it step by step, and
  // five copies of one plan are noise). Earlier plan updates stay steps.
  const activity = message.toolActivity ?? [];
  const lastPlan = activity.map((a) => a.tool === 'todo_write' && !!a.widget).lastIndexOf(true);
  // Follow-ups are neither a step nor drawn in place: the last set closes the reply.
  // A task card closes the reply too, after the answer it came with.
  const isFollowUps = (a: (typeof activity)[number]) => a.widget?.kind === 'followups' || a.widget?.kind === 'task';
  const drawn = new Set(activity.filter((a, i) => a.widget && !isFollowUps(a) && (a.tool !== 'todo_write' || i === lastPlan)).map((a) => a.id));
  // A card is what the reply MADE: one per artifact, its last create or edit.
  // Reading, listing or exporting one is a step (every artifact tool returns
  // an id and a title, so a read used to draw a big card of a document the
  // person never asked for), and a board created then edited is one card.
  const lastMade = new Map<string, string>();
  for (const a of activity) {
    if (MAKES.has(a.tool) && a.artifact && a.status === 'done' && !a.error) lastMade.set(a.artifact.id, a.id);
  }
  const cards = new Set(lastMade.values());
  // A create or edit still running, or failed, stays a tool row beside the cards: that is where progress and the error are drawn.
  const isMade = (a: (typeof activity)[number]) => cards.has(a.id) || (MAKES.has(a.tool) && (a.status !== 'done' || !!a.error));
  const made = activity.filter(isMade);
  const isStep = (a: (typeof activity)[number]) => !isMade(a) && !drawn.has(a.id) && !isFollowUps(a);
  const followUps = activity.filter((a) => a.widget?.kind === 'followups').at(-1)?.widget;
  const taskCards = activity.flatMap((a) => (a.widget?.kind === 'task' ? [a.widget.card] : []));
  // The pages this turn's searches found: a link to one is a source chip, and
  // the ones the answer cited close it as a list once it is done.
  const sources = useMemo(() => sourcesOf(activity), [activity]);
  // Decided over the whole reply: one first look at a site, not one per line.
  const looks = useMemo(() => firstLooks(activity), [activity]);
  const cited = useMemo(() => (streaming ? [] : citedSources(message.content, sources)), [streaming, message.content, sources]);
  const lastGroup = pieces
    ? pieces.reduce((k, p, i) => (p.kind === 'tools' && p.tools.some(isStep) ? i : k), -1)
    : -1;

  return (
    <SourcesContext.Provider value={sources}>
    <div className="group flex flex-col gap-2">
      <MessageChain
        helpers={lastGroup === -1 ? helpers : NO_HELPERS}
        thinking={showThinking ? message.thinking! : null}
        thinkingComplete={message.thinkingComplete === true}
        // Seconds, or undefined when nobody measured it (a reopened chat has no
        // duration saved), which the header reads as 'Reasoning' rather than a time.
        durationSec={message.thinkingDurationMs ? Math.max(1, Math.ceil(message.thinkingDurationMs / 1000)) : undefined}
        // In the timeline the tools sit in the text instead; this keeps the reasoning.
        steps={pieces ? [] : activity.filter(isStep)}
        streaming={streaming}
        looks={looks}
      />
      {pieces ? (
        // The reply in the order it happened: what it said, the tools it then
        // ran, what it said next. Each group is the same collapsible chain,
        // open while its tool runs and folded once it is done.
        pieces.map((p, i) => {
          if (p.kind === 'steer') return <SteerBubble key={`s${i}`} text={p.text} />;
          if (p.kind === 'text') {
            return (
              <div key={`t${i}`} className="text-base leading-relaxed">
                <Markdown animateWords={streaming && i === pieces.length - 1}>{p.text}</Markdown>
              </div>
            );
          }
          const plain = p.tools.filter(isStep);
          const widgets = p.tools.filter((a) => drawn.has(a.id));
          const artifacts = p.tools.filter(isMade);
          return (
            <div key={p.tools[0]!.id} className="flex flex-col gap-2">
              {plain.length > 0 && (
                <MessageChain
                  thinking={null}
                  thinkingComplete
                  durationSec={undefined}
                  steps={plain}
                  streaming={streaming && plain.some((a) => a.status === 'running')}
                  helpers={i === lastGroup ? helpers : NO_HELPERS}
                  looks={looks}
                />
              )}
              {widgets.map((a) => <ChatWidget key={a.id} w={a.widget!} onPick={onFollowUp} />)}
              {artifacts.length > 0 && <MessageToolWidgets activity={artifacts} streaming={streaming} />}
            </div>
          );
        })
      ) : (
        <>
          {/* What the turn MADE stays outside the steps: folding the steps away must
              not fold away the report or chart the person asked for. */}
          {made.length > 0 && <MessageToolWidgets activity={made} streaming={streaming} />}
          {activity.filter((a) => drawn.has(a.id)).map((a) => <ChatWidget key={a.id} w={a.widget!} onPick={onFollowUp} />)}
          <div className={cn('text-base leading-relaxed', !message.content && 'hidden')}>
            <Markdown animateWords={streaming}>{message.content}</Markdown>
          </div>
        </>
      )}
      <RememberedChips activity={activity} live={streaming} />
      <SourcesList hits={cited} />
      {!streaming && <WrittenFiles paths={writtenFiles(activity, message.content)} />}
      {/* The injected memories, then what a recall lookup found (no Forget:
          its facts arrive as sentences, with no edge to remove). */}
      {!streaming && (
        <MemoryPeek items={[
          ...(message.memoryUsed ?? []),
          ...activity.filter((a) => a.kind === 'memory').flatMap((a) => a.facts.map((text) => ({ kind: 'fact' as const, text }))),
        ]} />
      )}
      {!streaming && taskCards.map((c) => <TaskSuggestionCard key={c.id} card={c} sessionId={sessionId} />)}
      {!streaming && followUps?.kind === 'followups' && (followUps.ask
        ? (onAnswer || answered !== undefined) && <NextStepCard ask={followUps.ask} next={followUps.next} onAnswer={onAnswer} answered={answered} />
        : onFollowUp && <FollowUps next={followUps.next} onPick={onFollowUp} />
      )}
      {/* Faded until the model reads it, as a message about to go in (his
          design, 4 Nov). Only while it works: a turn stopped before its next
          step never reads it, and the bubble goes with the turn. */}
      {streaming && message.steerPending?.map((t, i) => <SteerBubble key={`p${i}`} text={t} waiting />)}
      {message.answeredBy && !streaming && (
        <div className="flex items-center gap-1.5 text-xs text-text-muted">
          <span aria-hidden className="size-1.5 rounded-full bg-success" />
          Automatic · answered by {message.answeredBy}
        </div>
      )}
      {/* Only on a finished reply: a copy button beside text that is still
          arriving would copy half of it. */}
      {!streaming && (
        <div className="flex items-center gap-1 min-h-7">
          <MessageActions text={message.content} onRetry={onRetry} />
          {!askUser && message.content.trim().length > 0 && (
            <>
              <FeedbackButtons messageId={message.id} />
              <MessageMeta message={message} className={cn('ml-1', QUIET)} />
            </>
          )}
        </div>
      )}
      {askUser && (
        <AskUserCard
          // Force a fresh component instance per request so internal submit
          // guards / answer slots never leak from a previous question (the
          // ask_user-in-succession hang — see AskUserCard).
          key={askUser.requestId}
          requestId={askUser.requestId}
          questions={askUser.questions}
          answered={askUser.answers}
          onSubmit={(answers) => {
            // The store's submit() resolves the promise that the
            // cinderpawAgentStream manager is awaiting, which is what
            // actually dispatches `cinderpaw_ask_user_response` to Rust.
            // Keep it as the single source of truth for the dispatch.
            submitAskUser(answers);
          }}
          onCancel={() => {
            // Same single-source-of-truth pattern: the store's cancel()
            // rejects the promise; the stream manager catches it and
            // invokes `cinderpaw_ask_user_cancel` for us.
            cancelAskUser('user dismissed');
          }}
        />
      )}
      {!streaming && message.ended?.kind === 'stopped' && (
        // Report item 10: a stopped reply used to end on a green check, as if done.
        <div className="flex items-center gap-2 text-sm text-text-muted" role="status">
          <span>You stopped this reply.</span>
          {onRetry && (
            <button type="button" onClick={onRetry}
              className={cn('rounded-lg border border-border-default px-2.5 py-1 text-xs text-text-primary hover:bg-text-primary/5', WHILE_IDLE)}>
              Try again
            </button>
          )}
        </div>
      )}
      {isTruncated && (
        <div
          className="flex items-start gap-2 mt-1 px-3 py-2 rounded-md bg-warning/10 border border-warning/30 text-warning"
          role="status"
        >
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <span className="font-medium">{t('chat.truncated.title')}</span>{' '}
            {t('chat.truncated.body')} ({message.truncatedReason ?? 'length'}).
          </div>
        </div>
      )}
      {/* Actions attached by the product (not the model) — currently only the
          zero-model reply, which offers the two real ways forward instead of
          leaving the user at a dead end. */}
      {message.actions && message.actions.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-2">
          {message.actions.map((a) => (
            <button
              key={a.route}
              type="button"
              onClick={() => navigate(a.route)}
              className="px-3 py-1.5 rounded-full border border-border-default bg-bg-surface
                         hover:bg-bg-hover text-sm text-text-secondary transition-colors"
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
    </SourcesContext.Provider>
  );
});

/**
 * The one-line receipt under a finished reply: when it landed, how much it
 * generated, how fast.
 *
 * These four fields have been recorded on every message since the store was
 * written and displayed nowhere, so "what did that turn actually cost me"
 * had no answer short of opening the database.
 *
 * A leading `~` marks a token count we guessed (chars/4) rather than one the
 * provider reported — local models never send usage. The tilde is the whole
 * point of showing the number at all: an estimate that looks measured is
 * worse than no number, because it is the one people quote back at you.
 *
 * ponytail: no money here. Dollars need a per-model price table that goes
 * stale silently, and a stale price is a worse lie than a missing one. Add it
 * when someone owns keeping that table current — see docs/marketing HOOK.md's
 * "$0 per token" claim, which is what this footer proves for local models.
 */
/**
 * "1 scratchpad edit +71" — what the agent wrote in its OWN workspace this turn.
 *
 * Null when it wrote nothing there, which is most turns. A permanent "0 edits"
 * is noise, and noise is how a status line stops being read at all.
 *
 * Removals are dropped when there are none: "+71" is the whole story for an
 * append, while "+71 -0" makes the reader stop and look for a zero that means
 * nothing. Same reason the token count omits `tok/s` when it has none.
 */
export function scratchLabel(
  scratch: { edits: number; added: number; removed: number } | undefined,
): string | null {
  if (!scratch || scratch.edits <= 0) return null;
  const churn = scratch.removed > 0 ? `+${scratch.added} -${scratch.removed}` : `+${scratch.added}`;
  return `${scratch.edits} scratchpad edit${scratch.edits === 1 ? '' : 's'} ${churn}`;
}

/**
 * Hidden at rest, shown on hover or keyboard focus, always on touch. The time
 * and the counts sat on a line of their own under every message, below an
 * invisible row of buttons that still took its space: each reply ended in a
 * gap and a lone "00:16" (24 Sep screenshot). A transcript you read for hours
 * should be text at rest; the receipts are one hover away.
 */
const QUIET = 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100 transition-opacity';

// Made once: building a date format is the slow part, and every message drew
// two each time the transcript was drawn (~0.1 s at 300 turns, 26 Oct). The
// second is what toLocaleString() prints with no options.
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const FULL = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });

/** A message the person added while the reply was written: their own bubble,
 *  faded while it waits for the model's current step to end. */
function SteerBubble({ text, waiting }: { text: string; waiting?: boolean }) {
  return (
    <div className={cn('flex justify-end transition-opacity', waiting && 'opacity-50')} title={waiting ? 'It reads this when its current step is done' : undefined}>
      <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-(--bubble-user) px-4 py-3 text-text-primary">{text}</div>
    </div>
  );
}

function MessageMeta({ message, className }: { message: ChatMessage; className?: string }) {
  const at = message.completedAt ?? message.createdAt;
  const parts = [TIME.format(at)];
  const scratch = scratchLabel(message.scratch);
  if (scratch) parts.push(scratch);
  // "412 tok · 48 tok/s" under every reply was engine talk for a person who
  // only wants the answer (28 Oct). The numbers stay, on hover, for whoever asks.
  const details = [FULL.format(at)];
  if (message.tokenCount) {
    details.push(`${message.tokensEstimated ? '~' : ''}${message.tokenCount.toLocaleString()} tokens`);
  }
  if (message.tokensPerSec) details.push(`${message.tokensPerSec} tokens/s`);
  return (
    <div className={cn('text-xs text-text-muted tabular-nums select-text cursor-text', className)} title={details.join(' · ')}>{parts.join(' · ')}</div>
  );
}

/**
 * Thumbs 👍/👎 under an assistant reply. The click forwards to the sidecar's
 * audit log (the §2.10 `acceptance` personal-fitness signal) via the chat
 * store; the highlighted state is in-memory courtesy feedback. Clicking the
 * active vote again toggles it off.
 */
function FeedbackButtons({ messageId }: { messageId: string }) {
  const vote = useChat((s) => s.feedback[messageId]);
  const setFeedback = useChat((s) => s.setFeedback);
  const [toast, setToast] = useState<string | null>(null);
  const handleVote = (v: 'up' | 'down') => {
    const next = vote === v ? null : v;
    // Zustand setFeedback toggles off when same vote clicked again — pass undefined to clear
    // The store's setFeedback expects 'up' | 'down', but toggle-off is done by clicking same again
    // We mimic by passing the opposite then clearing? Simpler: just call with v and let store toggle
    setFeedback(messageId, v as any);
    const msg = next ? (v === 'up' ? 'Thanks!' : 'Noted') : 'Removed';
    setToast(msg);
    setTimeout(() => setToast(null), 2000);
  };
  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-1 opacity-60 hover:opacity-100 focus-within:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
        <button
          type="button"
          aria-label="Good response"
          aria-pressed={vote === 'up'}
          onClick={() => handleVote('up')}
          className={cn(
            'p-1 rounded hover:bg-bg-hover transition-colors',
            vote === 'up' ? 'text-brand' : 'text-text-muted hover:text-text-secondary',
          )}
        >
          <ThumbsUp size={14} />
        </button>
        <button
          type="button"
          aria-label="Bad response"
          aria-pressed={vote === 'down'}
          onClick={() => handleVote('down')}
          className={cn(
            'p-1 rounded hover:bg-bg-hover transition-colors',
            vote === 'down' ? 'text-error' : 'text-text-muted hover:text-text-secondary',
          )}
        >
          <ThumbsDown size={14} />
        </button>
      </div>
      {toast && (
        <span className="text-2xs text-text-secondary bg-bg-elevated border border-border-subtle rounded-full px-2 py-0.5 animate-in fade-in">
          {toast}
        </span>
      )}
    </div>
  );
}
