/**
 * AskUserCard — Claude.ai-style interactive question card.
 *
 * Renders 1-4 AskUserQuestion blocks, each with 2-4 options. The user
 * picks one (or many, for multiSelect), optionally types an "Other"
 * custom answer, and the answers are submitted back to the agent once
 * EVERY question has an answer.
 *
 * Why "wait for all questions" instead of auto-submitting on the first
 * click of a single-select option:
 *   - When the model asks 2-4 questions at once, the user must be able
 *     to answer all of them before the answer goes back. Auto-submitting
 *     on the first click of Q1 (the previous behaviour) meant the agent
 *     saw an answer of length 1, the pending Promise resolved, and Q2-Q4
 *     were never visible / answerable.
 *   - For the common 1-question case the behaviour is identical: there
 *     is only one slot, so it is "filled" on the first click and the
 *     auto-submit effect fires the same way it did before.
 *
 * The component is fully keyboard navigable: Tab between options, 1-9
 * to quick-select, Enter to submit multi-select.
 *
 * Once the user has submitted (or the request was cancelled), the card
 * collapses into a compact "Answered" summary so it does not keep
 * re-rendering in the message scroll.
 *
 * Props:
 *   - questions:  the questions to render
 *   - answered:   the user's answers, or undefined while pending
 *   - onSubmit:   called with the assembled answers when every question
 *                 has been answered. Called exactly once per card.
 *   - onCancel:   called when the user dismisses the card without answering
 */

import { Suspense, lazy, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { tauri } from '@/lib/tauri';
import type { AskUserAnswer, AskUserOption, AskUserQuestion } from '@/stores/askUser';
import { GooeyCard } from './GooeyCard';
import { PhoneField } from './PhoneField';

// show_form: OpenUI's library loads only when a form arrives.
const OpenUiView = lazy(() => import('./OpenUiView'));

interface AskUserCardProps {
  requestId: string;
  questions: AskUserQuestion[];
  answered?: AskUserAnswer[];
  onSubmit: (answers: AskUserAnswer[]) => void;
  onCancel?: () => void;
}

export function AskUserCard({
  requestId,
  questions,
  answered,
  onSubmit,
  onCancel,
}: AskUserCardProps) {
  const isAnswered = answered !== undefined;
  const canSkip = onCancel && !questions.every((question) => question.fixedOptions);

  // One slot per question, in the same order. null = unanswered.
  // After every slot is filled, the auto-submit effect below calls
  // onSubmit(answers) exactly once. Using a sparse array (rather than
  // appending/popping) keeps question order stable when the user
  // changes an earlier answer before finishing.
  const [answers, setAnswers] = useState<(AskUserAnswer | null)[]>(() =>
    new Array(questions.length).fill(null),
  );
  // Guard against double-submit (React StrictMode runs effects twice in
  // dev, and the parent may pass a fresh onSubmit closure on every
  // re-render which would otherwise re-fire the effect).
  const submittedRef = useRef(false);

  // CRITICAL for ask_user-in-succession (e.g. computer_use's per-click
  // confirmations): when this card instance is REUSED for a new request
  // (same DOM position, different `requestId`), reset the submit guard and
  // the answer slots. Without this, `submittedRef` stayed `true` from the
  // previous question, so the auto-submit effect below bailed out and the
  // second "Approve" did nothing — the card hung and the agent waited
  // forever. (MessageItem also passes `key={requestId}` to force a fresh
  // instance; this effect makes the component correct even without it.)
  useEffect(() => {
    submittedRef.current = false;
    setAnswers(new Array(questions.length).fill(null));
    // questions.length is included so a request with a different number of
    // questions also gets correctly-sized slots.
  }, [requestId, questions.length]);

  const handleAnswer = useCallback((index: number, answer: AskUserAnswer) => {
    setAnswers((prev) => {
      const existing = prev[index];
      // No-op if the answer is identical (same labels + customText) so we
      // do not re-run the auto-submit effect on no-op clicks.
      if (
        existing &&
        existing.question === answer.question &&
        existing.customText === answer.customText &&
        existing.selected.length === answer.selected.length &&
        existing.selected.every((s, i) => s === answer.selected[i])
      ) {
        return prev;
      }
      const next = [...prev];
      next[index] = answer;
      return next;
    });
  }, []);

  const allAnswered = answers.length === questions.length && answers.every((a) => a !== null);
  const send = useCallback(() => {
    if (isAnswered || submittedRef.current || !allAnswered) return;
    submittedRef.current = true;
    onSubmit(answers as AskUserAnswer[]);
  }, [allAnswered, answers, isAnswered, onSubmit]);

  // Auto-submit a ONE-question card on its answer: a single click is the whole
  // decision. A card with several questions waits for "Send answers" instead.
  // Sending on the last click folded the card away the moment it was full, so
  // someone who answered three questions and wanted to re-read the first saw
  // them vanish, with no way to check what had been sent (17 Sep).
  useEffect(() => {
    if (questions.length > 1) return;
    if (isAnswered || submittedRef.current) return;
    if (answers.length !== questions.length) return;
    if (answers.some((a) => a === null)) return;
    submittedRef.current = true;
    onSubmit(answers as AskUserAnswer[]);
  }, [answers, isAnswered, onSubmit, questions.length]);

  const isForm = questions.length === 1 && !!questions[0]?.form;
  const body = (
    <div
      className="space-y-4"
      data-ask-user-card={requestId}
      role="group"
      aria-label="Agent question"
    >
      {/* A quiet line, not a banner (28 Nov, "prea invaziv"). A form says what
          it needs in its own header, so it has none: the title would show twice. */}
      {!isForm && <div className="flex items-center text-xs text-text-muted">
        {/* Waiting on the person, not working: the Claude app's "Needs your
            input" (20 Oct) has a mark of its own, and so does this. */}
        {!isAnswered && (
          <span data-waiting aria-hidden className="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand animate-pulse motion-reduce:animate-none" />
        )}
        Cinderpaw needs your input
        {questions.length > 1 && (
          <span className="ml-2 font-mono text-text-muted/70 normal-case tracking-normal">
            {answers.filter((a) => a !== null).length} / {questions.length}
          </span>
        )}
      </div>}
      {questions.map((q, i) => (
        <QuestionBlock
          key={i}
          index={i}
          question={q}
          // Prefer the parent's authoritative answer (post-submit); fall
          // back to the in-progress local answer while the user is still
          // filling the card.
          answer={answered?.[i] ?? answers[i] ?? undefined}
          disabled={isAnswered}
          onAnswerSingle={(selection) => {
            handleAnswer(i, { question: q.question, selected: [selection] });
          }}
          onAnswerMulti={(selections) => {
            handleAnswer(i, { question: q.question, selected: selections });
          }}
          onAnswerForm={(name, values) => {
            handleAnswer(i, { question: q.question, selected: [name], customText: JSON.stringify(values) });
          }}
        />
      ))}
      {!isAnswered && (canSkip || questions.length > 1) && (
        <div className="flex justify-end gap-2">
          {canSkip && (
            <button
              type="button"
              onClick={onCancel}
              className="text-xs text-text-muted hover:text-text-primary px-2 py-1 rounded transition-colors"
            >
              Skip
            </button>
          )}
          {questions.length > 1 && (
            <button
              type="button"
              onClick={send}
              disabled={!allAnswered}
              className="rounded-md border border-border-default px-3 py-1 text-xs text-text-primary transition-colors hover:bg-bg-hover disabled:opacity-50"
            >
              Send answers
            </button>
          )}
        </div>
      )}
    </div>
  );
  // While it waits on the person it pours in like the other cards that do
  // (Sileo, GooeyCard); answered, it settles into the plain card.
  return isAnswered
    ? <div className="rounded-xl border border-border-default bg-bg-elevated/40 p-4 my-2">{body}</div>
    : <GooeyCard className="my-2">{body}</GooeyCard>;
}

interface QuestionBlockProps {
  index: number;
  question: AskUserQuestion;
  /** Authoritative answer from the parent. Drives the visual "selected" state. */
  answer?: AskUserAnswer;
  /** When true, render the compact "Answered" summary instead of options. */
  disabled: boolean;
  /** Single-select: one label. Updates the parent's answer slot only. */
  onAnswerSingle: (label: string) => void;
  /** Multi-select: N labels. Updates the parent's answer slot only. */
  onAnswerMulti: (labels: string[]) => void;
  /** show_form: the button's message and OpenUI's raw form state (the engine reads the values out of it). */
  onAnswerForm: (name: string, values: Record<string, unknown>) => void;
}

function QuestionBlock({
  index,
  question,
  answer,
  disabled,
  onAnswerSingle,
  onAnswerMulti,
  onAnswerForm,
}: QuestionBlockProps) {
  // Local multi-select state — the selection the user is currently
  // building. Single-select questions are fully controlled by the
  // parent's `answer` prop (a click is the answer; no in-progress
  // state is needed).
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(answer?.selected ?? []),
  );
  const [otherText, setOtherText] = useState(answer?.customText ?? '');
  const [otherOpen, setOtherOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // When the parent hands us a new answer (e.g. the user re-answered
  // this question), keep the in-progress multi-select state in sync so
  // the option highlights reflect the latest answer.
  useEffect(() => {
    if (question.multiSelect) {
      setSelected(new Set(answer?.selected ?? []));
      setOtherText(answer?.customText ?? '');
    }
  }, [answer, question.multiSelect]);

  // Auto-submit the first question when the user has not yet selected
  // anything. The agent loop is blocked until the user answers, so a
  // single click should feel instant for single-select questions.
  const handleSelect = (opt: AskUserOption) => {
    if (disabled) return;
    if (question.multiSelect) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(opt.label)) next.delete(opt.label);
        else next.add(opt.label);
        return next;
      });
    } else {
      // Single-select: hand the answer up to the parent. The parent
      // decides when the full card is ready to submit (see useEffect
      // in AskUserCard) — for a 1-question card this fires immediately,
      // for a multi-question card it waits for every slot to fill.
      onAnswerSingle(opt.label);
    }
  };

  const handleSubmitMulti = () => {
    const labels = Array.from(selected);
    if (otherText.trim()) {
      labels.push(otherText.trim());
    }
    if (labels.length === 0) return;
    onAnswerMulti(labels);
  };

  // Keyboard nav: 1-9 quick-select, Arrows + Space for single-select; Enter submits multi.
  const handleKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    // Keys typed into a text box belong to the text. Without this, the "2" in
    // "20 euro" typed into Other picked option 2, and the card sent itself with
    // an answer the person never chose (17 Sep); the arrows moved focus instead
    // of the caret for the same reason.
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
    if (e.key === 'Enter' && question.multiSelect) {
      e.preventDefault();
      handleSubmitMulti();
      return;
    }
    if (e.key === 'Escape' && !question.multiSelect && !question.fixedOptions) {
      e.preventDefault();
      setOtherOpen(true);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !question.multiSelect) {
      e.preventDefault();
      const nodes = containerRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
      if (!nodes || nodes.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      let idx = Array.from(nodes).findIndex((n) => n === active);
      if (idx === -1) idx = e.key === 'ArrowDown' ? -1 : 0;
      const next = e.key === 'ArrowDown' ? (idx + 1) % nodes.length : (idx - 1 + nodes.length) % nodes.length;
      nodes[next]?.focus();
      return;
    }
    if (e.key === ' ' && !question.multiSelect) {
      const active = document.activeElement as HTMLElement | null;
      const label = active?.getAttribute('data-option-label');
      const opt = question.options.find((o) => o.label === label);
      if (opt) {
        e.preventDefault();
        handleSelect(opt);
      }
      return;
    }
    const num = Number(e.key);
    if (Number.isInteger(num) && num >= 1 && num <= question.options.length) {
      const opt = question.options[num - 1];
      if (opt) handleSelect(opt);
    }
  };

  // For multi-select, the "Other" input is inline.
  return (
    <div
      ref={containerRef}
      onKeyDown={handleKey}
      role={question.multiSelect ? 'group' : 'radiogroup'}
      aria-label={question.question}
      className="space-y-2 outline-hidden"
      data-question-index={index}
    >
      {/* The label above, not beside: beside it, every line of the question
          wrapped in a narrow column under nothing (26 Oct, the install card). */}
      {/* A form draws its own title (its CardHeader); the question is that same line. */}
      {!question.form && <div className="space-y-1">
        {question.header && (
          <span className="block text-micro uppercase tracking-wider text-text-muted font-mono">
            {question.header}
          </span>
        )}
        <p className="text-sm text-text-primary font-medium">{question.question}</p>
      </div>}

      {question.preview && !question.form && (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-default bg-bg-primary p-2 text-xs font-mono text-text-secondary">
          {question.preview}
        </pre>
      )}

      {/* Answered: compact summary */}
      {disabled && answer && (
        <div className="text-xs text-text-muted flex items-center gap-1.5">
          <Check size={12} className="text-success shrink-0" />
          <span>
            {answer.selected.join(', ')}
            {answer.customText && !question.form ? ` (${answer.customText})` : ''}
          </span>
        </div>
      )}

      {/* request_secret: a password field; the value never reaches the chat. */}
      {!disabled && question.secret && (
        <SecretField secret={question.secret} onDone={onAnswerSingle} />
      )}

      {/* show_form: the agent's form in place of the options. */}
      {!disabled && question.form && (
        <Suspense fallback={<p className="text-xs text-text-muted">Opening the form…</p>}>
          <OpenUiView ui={question.form.ui} onAction={(a) => onAnswerForm(a.message, a.state)} />
        </Suspense>
      )}

      {/* Pending: render options */}
      {!disabled && !question.secret && !question.form && (
        <div className="space-y-1.5">
          {question.input === 'phone' && <PhoneField initial={question.value} onSubmit={onAnswerSingle} />}
          {question.options.map((opt, i) => {
            // For single-select, the visual highlight is driven by the
            // parent (so the user sees their pick even before the card
            // is fully submitted). For multi-select, the in-progress
            // selection is local until Submit.
            const isSelected = question.multiSelect
              ? selected.has(opt.label)
              : answer?.selected.includes(opt.label) ?? false;
            const isAnswer = answer?.selected.includes(opt.label) ?? false;
            return (
              <button
                key={opt.label}
                type="button"
                role={question.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={isSelected || isAnswer}
                data-option-label={opt.label}
                onClick={() => handleSelect(opt)}
                disabled={disabled}
                className={cn(
                  'w-full text-left px-3 py-2 rounded-lg border transition-all',
                  'flex items-start gap-2.5 group',
                  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-brand/50',
                  'border-border-default bg-bg-primary hover:bg-bg-elevated hover:border-brand/50',
                  isSelected && 'border-brand bg-brand/10',
                  'disabled:opacity-50 disabled:cursor-default',
                )}
              >
                <span className="mt-0.5 shrink-0 text-text-muted">
                  {question.multiSelect ? (
                    isSelected || isAnswer ? (
                      <Check size={14} className="text-brand" />
                    ) : (
                      <Circle size={14} />
                    )
                  ) : (
                    <span className="text-micro font-mono">{i + 1}</span>
                  )}
                </span>
                <span className="flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-sm text-text-primary">{opt.label}</span>
                    {opt.recommended && (
                      <span className="text-micro uppercase tracking-wider text-success font-medium">
                        recommended
                      </span>
                    )}
                  </span>
                  {opt.description && (
                    <span className="block text-xs text-text-muted mt-0.5 leading-snug">
                      {opt.description}
                    </span>
                  )}
                </span>
              </button>
            );
          })}

          {/* "Other" — implicit 5th option. Opens a text input. */}
          {!question.multiSelect && !question.input && !question.fixedOptions && (
            <OtherInput
              open={otherOpen}
              value={otherText}
              onChange={setOtherText}
              onOpen={() => setOtherOpen(true)}
              onSubmit={() => {
                const text = otherText.trim();
                if (!text) return;
                onAnswerSingle(text);
              }}
            />
          )}

          {/* Multi-select: submit + Other text inline */}
          {question.multiSelect && (
            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                placeholder="Other (optional)…"
                value={otherText}
                onChange={(e) => setOtherText(e.target.value)}
                className="flex-1 text-xs px-2 py-1.5 rounded border border-border-default bg-bg-primary text-text-primary placeholder:text-text-muted focus:outline-hidden focus:ring-1 focus:ring-brand/50"
              />
              <button
                type="button"
                onClick={handleSubmitMulti}
                disabled={selected.size === 0 && otherText.trim().length === 0}
                className="text-xs px-3 py-1.5 rounded bg-brand text-on-brand font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand/90 transition-colors"
              >
                Submit
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Saves the value straight from this field (a connector's secret, or the key
 * of a service added by its link), then answers "Saved". The words match
 * `request_secret` in the sidecar; the agent checks the value really landed.
 */
export function SecretField({
  secret,
  onDone,
}: {
  secret: NonNullable<AskUserQuestion['secret']>;
  onDone: (label: 'Saved' | 'Cancel') => void;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      if ('connector' in secret) await tauri.connectors.saveSecret(secret.connector, secret.field, value);
      else await tauri.mcp.installCustom(secret.extensionName ?? '', secret.extensionUrl, value);
      onDone('Saved');
    } catch (e) {
      // A key the service refuses stays here to be fixed, not sent on.
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && !busy) void save();
      }}
      className="space-y-2"
    >
      <input
        type="password"
        autoFocus
        autoComplete="off"
        aria-label="Secret value"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-full text-sm px-2 py-1.5 rounded border border-border-default bg-bg-primary text-text-primary focus:outline-hidden focus:ring-1 focus:ring-brand/50"
      />
      <p className="text-xs text-text-muted">Saved on this computer. The assistant never sees it.</p>
      {err && <p className="text-xs text-error bg-error/10 border border-error/30 rounded px-2 py-1.5">{err}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => onDone('Cancel')}
          className="text-xs text-text-muted hover:text-text-primary px-2 py-1 rounded transition-colors"
        >
          Not now
        </button>
        <button
          type="submit"
          disabled={!value.trim() || busy}
          className="text-xs px-3 py-1.5 rounded bg-brand text-on-brand font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand/90 transition-colors"
        >
          {busy ? 'Connecting…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

interface OtherInputProps {
  open: boolean;
  value: string;
  onChange: (v: string) => void;
  onOpen: () => void;
  onSubmit: () => void;
}

function OtherInput({ open, value, onChange, onOpen, onSubmit }: OtherInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  if (!open) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="w-full text-left px-3 py-1.5 rounded-lg border border-dashed border-border-subtle text-xs text-text-muted hover:border-text-muted hover:text-text-primary transition-colors"
      >
        Other…
      </button>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="flex items-center gap-2"
    >
      <input
        ref={inputRef}
        type="text"
        placeholder="Type your answer…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="flex-1 text-sm px-2 py-1.5 rounded border border-border-default bg-bg-primary text-text-primary placeholder:text-text-muted focus:outline-hidden focus:ring-1 focus:ring-brand/50"
      />
      <button
        type="submit"
        disabled={!value.trim()}
        className="text-xs px-3 py-1.5 rounded bg-brand text-on-brand font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand/90 transition-colors"
      >
        Send <ChevronDown size={12} className="inline -mt-0.5" />
      </button>
    </form>
  );
}
