import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCoworkTranscript, type CoworkExchange } from '@/stores/coworkTranscript';
import { HowTheyWorked } from '../ContextColumn';

const ex = (over: Partial<CoworkExchange>): CoworkExchange => ({
  id: 'msg:1', threadId: 'chat-1', kind: 'message', fromAgentId: 'human', toAgentId: 'atlas',
  requestText: 'Find flights', responseText: null, status: 'running', at: 1, startedAt: 1, ...over,
} as CoworkExchange);

describe('"How they worked it out" in Team activity', () => {
  it("folds the teammates' own messages in this chat, and opens them", async () => {
    // 28 Nov: it lived in the teammate cards above the chat, which went on 24 Nov.
    useCoworkTranscript.setState({
      activeThreadId: 'chat-1',
      exchanges: [
        ex({ id: 'a', fromAgentId: 'atlas', toAgentId: 'vega', fromName: 'Atlas', toName: 'Vega', requestText: 'Check the prices', status: 'done', at: 2 }),
        ex({ id: 'b' }), // the person's request through Cubby: not the teammates' talk
        ex({ id: 'c', threadId: 'chat-2', fromAgentId: 'atlas', toAgentId: 'vega' }), // another chat
      ],
    });
    render(<HowTheyWorked />);
    await userEvent.click(screen.getByRole('button', { name: /How they worked it out · 1 message/ }));
    expect(screen.getByText('Atlas to Vega')).toBeTruthy();
  });
});
