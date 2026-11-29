/**
 * AskUserCard — component tests.
 *
 * The bug we're guarding against: when ask_user is called with >1
 * question, the user could only answer the first one — clicking an
 * option on Q1 immediately resolved the store Promise and the
 * answer went back to the agent before Q2 was ever visible. The fix
 * tracks every question's answer in local state and only calls
 * onSubmit once all slots are filled.
 *
 * These tests pin the multi-question contract:
 *   1. Single-question, single-select → still auto-submits on click
 *      (the old, snappy UX is preserved for the common case).
 *   2. Multi-question, single-select → only submits after every
 *      question is answered.
 *   3. Mixed multi/single-select → Submit on multi advances the
 *      card; final click on the last single-select submits.
 *   4. Re-answering a question updates the final answer (the user
 *      can change their mind before submitting).
 *   5. Skip calls onCancel without submitting.
 *   6. React.StrictMode does not cause a double-submit.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AskUserCard } from '../AskUserCard';
import type { AskUserQuestion } from '@/stores/askUser';

it('shows just Yes and Not now for a team proposal', async () => {
  const question = 'Make these teammates?';
  const submit = vi.fn();
  render(<AskUserCard requestId="team" questions={[{
    question, multiSelect: false, fixedOptions: true, options: [{ label: 'Yes' }, { label: 'Not now' }],
  }]} onSubmit={submit} onCancel={vi.fn()} />);
  expect(screen.queryByText('Other…')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
  await userEvent.click(screen.getByRole('radio', { name: /Not now/ }));
  expect(submit).toHaveBeenCalledWith([{ question, selected: ['Not now'] }]);
});

const SINGLE_Q: AskUserQuestion[] = [
  {
    question: 'Pick a database',
    options: [
      { label: 'PostgreSQL', recommended: true },
      { label: 'SQLite' },
    ],
    multiSelect: false,
  },
];

const TWO_SINGLE_Q: AskUserQuestion[] = [
  {
    question: 'Pick a database',
    options: [{ label: 'PostgreSQL' }, { label: 'SQLite' }],
    multiSelect: false,
  },
  {
    question: 'Include migrations?',
    options: [{ label: 'Yes' }, { label: 'No' }],
    multiSelect: false,
  },
];

const MIXED_Q: AskUserQuestion[] = [
  {
    question: 'Pick frameworks (multi)',
    options: [{ label: 'React' }, { label: 'Vue' }, { label: 'Svelte' }],
    multiSelect: true,
  },
  {
    question: 'Use TypeScript?',
    options: [{ label: 'Yes' }, { label: 'No' }],
    multiSelect: false,
  },
];

describe('AskUserCard', () => {
  beforeEach(() => {
    // No-op; the component is fully self-contained.
  });

  it('auto-submits immediately for a single single-select question (preserves old UX)', async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-1"
        questions={SINGLE_Q}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { question: 'Pick a database', selected: ['PostgreSQL'] },
    ]);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does NOT submit after the first question of a multi-question card', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-2"
        questions={TWO_SINGLE_Q}
        onSubmit={onSubmit}
      />,
    );

    // Click the first option of Q1.
    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));

    // Bug regression: previously this would have resolved the store
    // Promise with an answers array of length 1, kicking the user out
    // before they could answer Q2. Now we wait.
    expect(onSubmit).not.toHaveBeenCalled();

    // The Q1 pick should still be visible (highlighted).
    const pgButton = screen.getByRole('radio', { name: /PostgreSQL/ });
    expect(pgButton).toHaveAttribute('aria-checked', 'true');
  });

  it('submits with all answers only after every question is answered (multi-question)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-3"
        questions={TWO_SINGLE_Q}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));
    expect(onSubmit).not.toHaveBeenCalled();

    // Accessible name is "1Yes" (single-select prepends the index number),
    // so a substring match is what we need.
    await user.click(screen.getByRole('radio', { name: /Yes/ }));
    // Full, but not sent: the person reviews, then sends.
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { question: 'Pick a database', selected: ['PostgreSQL'] },
      { question: 'Include migrations?', selected: ['Yes'] },
    ]);
  });

  it('allows changing a single-select answer before the card is submitted', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-4"
        questions={TWO_SINGLE_Q}
        onSubmit={onSubmit}
      />,
    );

    // Pick PostgreSQL, then change to SQLite on Q1.
    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));
    await user.click(screen.getByRole('radio', { name: /SQLite/ }));
    expect(onSubmit).not.toHaveBeenCalled();

    // Finish Q2 — the submitted answers must reflect the LATEST Q1 pick.
    // Accessible name is "2No" (index + label), so use a substring match.
    await user.click(screen.getByRole('radio', { name: /No/ }));
    await user.click(screen.getByRole('button', { name: 'Send answers' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { question: 'Pick a database', selected: ['SQLite'] },
      { question: 'Include migrations?', selected: ['No'] },
    ]);
  });

  it('handles mixed multi-select + single-select: submit advances, click finishes', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-5"
        questions={MIXED_Q}
        onSubmit={onSubmit}
      />,
    );

    // Q1 is multi-select: click React and Vue, then Submit.
    await user.click(screen.getByRole('checkbox', { name: /React/ }));
    await user.click(screen.getByRole('checkbox', { name: /Vue/ }));
    await user.click(screen.getByRole('button', { name: /^Submit$/ }));
    expect(onSubmit).not.toHaveBeenCalled();

    // Q2 is single-select: click Yes (accessible name "1Yes" — index + label).
    await user.click(screen.getByRole('radio', { name: /Yes/ }));
    await user.click(screen.getByRole('button', { name: 'Send answers' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { question: 'Pick frameworks (multi)', selected: ['React', 'Vue'] },
      { question: 'Use TypeScript?', selected: ['Yes'] },
    ]);
  });

  it('Skip calls onCancel without submitting', async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-6"
        questions={TWO_SINGLE_Q}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Skip/ }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows a progress counter for multi-question cards', () => {
    render(
      <AskUserCard
        requestId="req-7"
        questions={TWO_SINGLE_Q}
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByText('0 / 2')).toBeInTheDocument();
  });

  it('does not show a progress counter for a single-question card', () => {
    render(
      <AskUserCard
        requestId="req-8"
        questions={SINGLE_Q}
        onSubmit={() => {}}
      />,
    );
    expect(screen.queryByText(/\/ 1/)).not.toBeInTheDocument();
  });

  // 26 Oct: a card that waits on the person pours in like the other cards that
  // do (Sileo), and says it is waiting; answered, it settles into the plain one.
  it('pours in while it waits for an answer, and is the plain card once answered', () => {
    const { container, rerender } = render(<AskUserCard requestId="req-1" questions={SINGLE_Q} onSubmit={() => {}} />);
    expect(container.querySelector('[data-gooey-card]')).not.toBeNull();
    expect(container.querySelector('[data-waiting]')).not.toBeNull();
    rerender(<AskUserCard requestId="req-1" questions={SINGLE_Q} answered={[{ question: 'Pick a database', selected: ['SQLite'] }]} onSubmit={() => {}} />);
    expect(container.querySelector('[data-gooey-card]')).toBeNull();
    expect(container.querySelector('[data-waiting]')).toBeNull();
    expect(container.querySelector('[data-ask-user-card="req-1"]')).not.toBeNull();
  });

  it('renders the compact "answered" summary once `answered` is provided', () => {
    render(
      <AskUserCard
        requestId="req-9"
        questions={TWO_SINGLE_Q}
        answered={[
          { question: 'Pick a database', selected: ['PostgreSQL'] },
          { question: 'Include migrations?', selected: ['Yes'] },
        ]}
        onSubmit={() => {}}
      />,
    );

    // Option buttons are gone (replaced by the summary line).
    expect(screen.queryByRole('radio', { name: /PostgreSQL/ })).toBeNull();
    // Both summary lines are visible.
    expect(screen.getByText(/PostgreSQL/)).toBeInTheDocument();
    expect(screen.getByText(/Yes/)).toBeInTheDocument();
  });

  it('does not double-submit when rendered inside React.StrictMode', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <StrictMode>
        <AskUserCard
          requestId="req-10"
          questions={SINGLE_Q}
          onSubmit={onSubmit}
        />
      </StrictMode>,
    );

    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));

    // StrictMode mounts → unmounts → re-mounts in dev. Without the
    // submittedRef guard, the auto-submit effect could fire twice
    // (once for each mount), sending two answers back to the agent.
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('keeps "Send answers" disabled until every question has an answer', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<AskUserCard requestId="req-send" questions={TWO_SINGLE_Q} onSubmit={onSubmit} />);
    const sendButton = screen.getByRole('button', { name: 'Send answers' });
    expect(sendButton).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));
    expect(sendButton).toBeDisabled();
    await user.click(sendButton);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('typing a number into Other does not pick that option (17 Sep: "20 euro" chose option 2)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<AskUserCard requestId="req-other" questions={SINGLE_Q} onSubmit={onSubmit} />);
    await user.click(screen.getByRole('button', { name: /Other/ }));
    const input = screen.getByPlaceholderText('Type your answer…');
    await user.type(input, 'fixed 20 euro, 1st of month');
    expect(onSubmit).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('fixed 20 euro, 1st of month');
    await user.click(screen.getByRole('button', { name: /Send/ }));
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Pick a database', selected: ['fixed 20 euro, 1st of month'] }]);
  });

  it('does not submit when every question is unanswered (no clicks)', () => {
    const onSubmit = vi.fn();
    render(
      <AskUserCard
        requestId="req-11"
        questions={TWO_SINGLE_Q}
        onSubmit={onSubmit}
      />,
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('re-submits when the SAME card instance is reused for a new requestId (succession hang regression)', async () => {
    // Reproduces the control_app per-click-confirmation hang: the parent
    // reuses one AskUserCard instance (no remount) for a second request.
    // Without the requestId-reset effect, `submittedRef` stayed true from the
    // first answer and the second "Approve" silently did nothing.
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <AskUserCard requestId="req-A" questions={SINGLE_Q} onSubmit={onSubmit} />,
    );
    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Same component position, NEW request (deliberately no `key` so the
    // instance is reused — this is the worst case the reset effect guards).
    rerender(
      <AskUserCard requestId="req-B" questions={SINGLE_Q} onSubmit={onSubmit} />,
    );
    await user.click(screen.getByRole('radio', { name: /SQLite/ }));

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenLastCalledWith([
      { question: 'Pick a database', selected: ['SQLite'] },
    ]);
  });

  it('ignores no-op clicks (same single-select option twice)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();

    render(
      <AskUserCard
        requestId="req-12"
        questions={SINGLE_Q}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));
    await user.click(screen.getByRole('radio', { name: /PostgreSQL/ }));

    // The dedup in handleAnswer means the second click is a no-op;
    // submit still fires exactly once.
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('AskUserCard preview', () => {
  it('shows the text the person must read before answering', () => {
    render(
      <AskUserCard
        requestId="req-p"
        questions={[{ ...SINGLE_Q[0]!, preview: '---\nname: PDF Tools\n---\nUse qpdf.' }]}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/Use qpdf\./)).toBeTruthy();
  });
});

// 31 Oct + 1 Nov, Darius: the WhatsApp number on a card, with its country; a
// number of the wrong length for that country cannot be sent.
describe('AskUserCard phone field', () => {
  const PHONE_Q = (value?: string): AskUserQuestion[] => [
    { question: 'Which WhatsApp number should I link?', input: 'phone', ...(value ? { value } : {}), options: [{ label: 'Use a QR code' }, { label: 'Not now' }], multiSelect: false },
  ];

  it('keeps Continue locked until the number fits the country, then sends it with its prefix', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<AskUserCard requestId="req-tel" questions={PHONE_Q()} onSubmit={onSubmit} />);
    const country = screen.getByRole('combobox', { name: 'Country' }) as HTMLSelectElement;
    const field = screen.getByRole('textbox', { name: 'Phone number' });
    const go = screen.getByRole('button', { name: 'Continue' });
    // The prefix is picked by the person, never guessed from the computer's language.
    expect(country.value).toBe('');
    await user.type(field, '0712 345 678');
    expect((go as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Choose the country first/)).toBeTruthy();
    await user.clear(field);
    await user.selectOptions(country, 'RO');
    // 11 digits where Romania has 9 (after the 0): locked, and it says why.
    await user.type(field, '07123456789');
    expect((go as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Too long for a Romania number/)).toBeTruthy();
    await user.clear(field);
    // Digits typed into the field are the number, not quick picks of option 1 or 2.
    await user.type(field, '0712 345 678');
    expect((go as HTMLButtonElement).disabled).toBe(false);
    await user.click(go);
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which WhatsApp number should I link?', selected: ['+40712345678'] }]);
    expect(screen.queryByText('Other…')).toBeNull();
  });

  it('starts from the number saved last time, so a wrong one can be fixed', () => {
    render(<AskUserCard requestId="req-tel2" questions={PHONE_Q('+40712345678')} onSubmit={vi.fn()} />);
    expect((screen.getByRole('combobox', { name: 'Country' }) as HTMLSelectElement).value).toBe('RO');
    expect((screen.getByRole('textbox', { name: 'Phone number' }) as HTMLInputElement).value).toBe('0712 345 678');
  });
});

// OpenUI loads cold in 9-10 s under jsdom and went past the 20 s wait below in the full run on a busy machine
// (29 Nov). Loaded once here (a file-wide hook), the form tests wait only for the form to draw.
beforeAll(async () => { await import('../OpenUiView'); }, 120_000);

it('draws a show_form form and answers with its button and the edited values', async () => {
  const question = 'Check the invoice before I send it';
  const submit = vi.fn();
  render(<AskUserCard requestId="form" questions={[{
    question, multiSelect: false, options: [], preview: '- Amount (EUR): 450',
    form: {
      ui: [
        'root = Card([form])',
        '$amount = "450"',
        'form = Form("invoice", buttons, [amount])',
        'amount = FormControl("Amount (EUR)", Input("amount", "0", "number", null, $amount))',
        'buttons = Buttons([Button("Send invoice", @ToAssistant("Send invoice"), "primary")])',
      ].join('\n'),
    },
  }]} onSubmit={submit} onCancel={vi.fn()} />);
  const send = await screen.findByRole('button', { name: 'Send invoice' }, { timeout: 20_000 });
  // The words-only copy is for the web app and phones, not shown next to the form.
  expect(screen.queryByText('- Amount (EUR): 450')).toBeNull();
  expect(screen.queryByText('Other…')).toBeNull();
  await userEvent.click(send);
  expect(submit).toHaveBeenCalledTimes(1);
  const [[answers]] = submit.mock.calls;
  expect(answers[0].selected).toEqual(['Send invoice']);
  // OpenUI's raw state goes back whole; the engine reads each field out of it
  // against the program (show-form.ts), untouched prefilled values included.
  expect(JSON.parse(answers[0].customText)).toMatchObject({ $amount: '450' });
  // OpenUI's library takes ~9 s to load under jsdom (88 s once in a full parallel run on a
  // busy machine, 28 Nov); in the app it is a lazy chunk.
}, 120_000);

it('sends a form with a required date once a day is picked, as that calendar day', async () => {
  // Darius, 28 Nov: the date was filled and "This field is required" stayed, so the form could not go.
  // The calendar floats with floating-ui, which watches its size; jsdom has no ResizeObserver.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const submit = vi.fn();
  render(<AskUserCard requestId="date" questions={[{
    question: 'Pick a delivery day', multiSelect: false, options: [],
    form: {
      ui: [
        'root = Card([form])',
        'form = Form("order", buttons, [due])',
        'due = FormControl("Delivery day", DatePicker("due", "single", {required: true}))',
        'buttons = Buttons([Button("Send", @ToAssistant("Send"), "primary")])',
      ].join('\n'),
    },
  }]} onSubmit={submit} onCancel={vi.fn()} />);
  await userEvent.click(await screen.findByText('Select a date', {}, { timeout: 20_000 }));
  await userEvent.click(screen.getAllByRole('button').find((b) => b.textContent === '16')!);
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.queryByText('This field is required')).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(submit.mock.calls[0][0][0].customText);
  // The day on the calendar, not a UTC instant (which reads as the 15th east of London).
  expect(JSON.stringify(sent)).toMatch(/"\d{4}-\d{2}-16"/);
}, 60_000);
