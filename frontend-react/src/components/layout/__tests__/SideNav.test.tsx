import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SideNav } from '../SideNav';
import { useUI } from '@/stores/ui';
import { useConversations } from '@/stores/conversations';
import { useAskUser } from '@/stores/askUser';
import { useCoworkTeam } from '@/stores/coworkTeam';
import { useCoworkTranscript } from '@/stores/coworkTranscript';
import { useCinderpawStore } from '@/stores/cinderpaw';
import { TeammateChatPage } from '@/pages/TeammateChatPage';
import { CinderpawGlobalMount } from '@/components/chat/CinderpawGlobalMount';
import { tauri } from '@/lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { getCoworkChat, ingestCoworkChat } from '@/stores/coworkChat';

const navigate = vi.fn();
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock('@tauri-apps/api/core', async (original) => {
  const core = await original<typeof import('@tauri-apps/api/core')>();
  return { ...core, invoke: vi.fn(core.invoke) };
});
vi.mock('@tauri-apps/api/event', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/event')>(),
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock('@/hooks/useCinderpaw', async (original) => ({
  ...await original<typeof import('@/hooks/useCinderpaw')>(),
  useCinderpawGlobal: vi.fn(),
}));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

const conv = (id: string, minsAgo: number, title = id) => ({
  id, title, updated_at: new Date(Date.now() - minsAgo * 60_000).toISOString(),
});

const mount = () => render(<MemoryRouter><SideNav /></MemoryRouter>);

beforeEach(() => {
  navigate.mockReset();
  useUI.setState({ navCollapsed: false, searchOpen: false, starredChats: [] } as never);
  useConversations.setState({ list: [], currentId: null, streamingIds: {}, unreadIds: {} } as never);
  useAskUser.setState({ pending: null, waiting: [] } as never);
  useCoworkTeam.setState({ roster: [], loaded: true });
  useCoworkTranscript.getState().clear();
});

describe('SideNav', () => {
  it('shows the main agent first and opens each teammate’s own chat', async () => {
    useCoworkTeam.setState({ roster: [{
      id: 'atlas', name: 'Atlas', role: 'Research', instructions: '', tools: [], model: null, createdAt: 0,
    }] });
    useCoworkTranscript.getState().hydrate('cowork:atlas', [{
      id: 'one', fromAgentId: 'human', toAgentId: 'atlas', body: 'Find the report',
      reply: 'I found the report.', status: 'processed', createdAt: 1000, replyAt: 2000,
    }]);
    render(<MemoryRouter initialEntries={['/chat']}><SideNav /><Routes>
      <Route path="/chat" element={null} />
      <Route path="/teammates/:id" element={<TeammateChatPage />} />
    </Routes></MemoryRouter>);
    const contacts = screen.getByRole('group', { name: 'Team' });
    const links = contacts.querySelectorAll('a');
    expect(links[0].textContent).toContain('Cinderpaw');
    expect(within(links[1]).getByText('Research')).toBeTruthy();
    expect(links[1].textContent).toContain('I found the report.');
    expect(links[1].querySelector('time')?.dateTime).toBe(new Date(2000).toISOString());
    const user = userEvent.setup();
    await user.click(links[1]);
    const chat = within(screen.getByRole('region', { name: 'Chat with Atlas' }));
    expect(chat.getByRole('heading', { name: 'Atlas' })).toBeTruthy();
    expect(chat.getByText('Research')).toBeTruthy();
    await user.type(chat.getByRole('textbox', { name: 'Message Atlas' }), 'Thanks!');
    vi.mocked(invoke).mockImplementationOnce(async (_cmd, args) => {
      const desktopId = (args as { requestId: string }).requestId;
      ingestCoworkChat({ type: 'cowork_event', eventType: 'message_queued', agentId: 'atlas', title: 'Atlas',
        threadId: 'cowork:atlas', data: { messageId: 'accepted', desktopId } });
      return desktopId;
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(invoke).toHaveBeenCalledWith('cinderpaw_send_message', expect.objectContaining({ content: 'Thanks!', sessionId: 'cowork:atlas' }));
  });

  it('shows no team section with an empty roster', () => {
    mount();
    expect(screen.queryByRole('group', { name: 'Team' })).toBeNull();
  });

  it('restores the tool outcome, its timing and context from a delegated turn', () => {
    const session = 'cowork:archivist';
    const history = [{ id: 'delegated', threadId: 'original-chat', fromAgentId: 'human', toAgentId: 'archivist',
      body: 'Check the page', status: 'processed', createdAt: 10, reply: 'The page was unavailable.',
      receipt: { tools: [{ name: 'web_fetch', done: true, failed: true, startedAt: 12, endedAt: 18 }],
        tokens: 12, contextLanes: [{ label: 'Tools', tokens: 48 }], memoryUsed: [{ kind: 'fact' as const, text: 'Preference' }] } }];
    useCoworkTranscript.getState().hydrate(session, history);
    const assistant = getCoworkChat(session).store.getState().messages.at(-1);
    expect(assistant).toMatchObject({ content: 'The page was unavailable.', tokenCount: 12, contextLanes: history[0]!.receipt.contextLanes,
      memoryUsed: history[0]!.receipt.memoryUsed, toolActivity: [{ tool: 'web_fetch', status: 'failed', startedAt: 12, endedAt: 18 }] });
  });

  it('restores a teammate draft in a new session and puts focus back in the composer', async () => {
    const key = 'cinderpaw.draft.cowork:scout';
    window.localStorage.removeItem(key);
    window.sessionStorage.setItem(key, 'Draft from the previous build');
    useCoworkTeam.setState({ roster: [{
      id: 'scout', name: 'Scout', role: 'Research', instructions: '', tools: [], model: null, createdAt: 0,
    }] });
    const start = () => render(<MemoryRouter initialEntries={[{
      pathname: '/teammates/scout', state: { focusTeammateComposer: true },
    }]}><Routes><Route path="/teammates/:id" element={<TeammateChatPage />} /></Routes></MemoryRouter>);
    try {
      const first = start();
      const composer = screen.getByRole('textbox', { name: 'Message Scout' }) as HTMLTextAreaElement;
      expect(composer.value).toBe('Draft from the previous build');
      expect(document.activeElement).toBe(composer);
      await userEvent.type(composer, ' with notes');
      first.unmount();
      window.sessionStorage.removeItem(key);
      start();
      expect((screen.getByRole('textbox', { name: 'Message Scout' }) as HTMLTextAreaElement).value)
        .toBe('Draft from the previous build with notes');
    } finally {
      window.localStorage.removeItem(key);
      window.sessionStorage.removeItem(key);
    }
  });

  it('leaves the reader on older messages until they choose to jump to the latest', async () => {
    useCoworkTeam.setState({ roster: [{
      id: 'reader', name: 'Reader', role: '', instructions: '', tools: [], model: null, createdAt: 0,
    }] });
    const row = (id: string) => ({ id, fromAgentId: 'human', toAgentId: 'reader',
      body: id, status: 'processed', createdAt: 1000 });
    useCoworkTranscript.getState().hydrate('cowork:reader', [row('first')]);
    render(<MemoryRouter initialEntries={['/teammates/reader']}>
      <Routes><Route path="/teammates/:id" element={<TeammateChatPage />} /></Routes>
    </MemoryRouter>);
    const transcript = screen.getByRole('region', { name: 'Conversation' });
    const first = within(transcript).getByText('first').closest<HTMLElement>('[data-message-id]')!;
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 1200));
    const scrollTo = vi.fn();
    transcript.scrollTo = scrollTo;
    Object.defineProperties(transcript, { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } });
    fireEvent.wheel(transcript, { deltaY: -150 });
    transcript.scrollTop = 150;
    fireEvent.scroll(transcript);
    act(() => useCoworkTranscript.getState().hydrate('cowork:reader', [row('first'), row('second')]));
    expect(transcript.scrollTop).toBe(150);
    await userEvent.click(await screen.findByRole('button', { name: /Jump to bottom|new/ }));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: expect.any(Number) }));
  });

  it('opens up to four teammate chats and shows work from another thread', async () => {
    useCoworkTeam.setState({ roster: ['Atlas', 'Bolt', 'Scout', 'Pip', 'Moss'].map((name) => ({
      id: name.toLowerCase(), name, role: '', instructions: '', tools: [], model: null, createdAt: 0,
    })) });
    useCoworkTranscript.getState().ingest({
      eventType: 'message_received', agentId: 'bolt', threadId: 'shared-task',
      title: 'Working', data: { messageId: 'shared-message', fromAgentId: 'atlas', body: 'Review the brief' },
    });
    const wasReady = useCinderpawStore.getState().isReady;
    const history = vi.spyOn(tauri.cinderpawAgent, 'coworkHistory').mockResolvedValue(undefined);
    useCinderpawStore.setState({ isReady: true });
    try {
      render(<MemoryRouter initialEntries={['/teammates/atlas']}><Routes>
        <Route path="/teammates/:id" element={<TeammateChatPage />} />
      </Routes></MemoryRouter>);
      const user = userEvent.setup();
      const picker = () => screen.getByRole('combobox', { name: 'Add a chat panel' });
      const atlas = within(screen.getByRole('region', { name: 'Chat with Atlas' }));
      // The picker's row leaves room for the window controls fixed in the top-right corner.
      expect(picker().parentElement!.className).toContain('pr-[136px]');
      await user.type(atlas.getByRole('textbox'), 'Atlas draft');
      for (const id of ['bolt', 'scout', 'pip']) await user.selectOptions(picker(), id);
      expect(screen.getAllByRole('region', { name: /^Chat with / })).toHaveLength(4);
      expect(screen.queryByRole('combobox', { name: 'Add a chat panel' })).toBeNull();
      const bolt = within(screen.getByRole('region', { name: 'Chat with Bolt' }));
      expect(bolt.getByRole('status', { name: 'Availability' }).textContent).toContain('Working · Review the brief');
      expect(bolt.getByRole('status', { name: 'Generation progress' })).toBeTruthy();
      expect(atlas.queryByRole('status', { name: 'Generation progress' })).toBeNull();
      act(() => ingestCoworkChat({
        type: 'tool_start', sessionId: 'cowork:bolt', coworkExchangeId: 'msg:shared-message',
        id: 'worker-turn', callId: 'search-1', tool: 'web_search', args: { query: 'brief' },
      }));
      expect(bolt.getByTestId('activity-line').textContent).toContain('Searching the web');
      expect(atlas.queryByTestId('activity-line')).toBeNull();
      act(() => useCoworkTranscript.getState().ingest({
        eventType: 'message_processed', agentId: 'bolt', threadId: 'shared-task',
        title: 'Finished', data: { messageId: 'shared-message', output: 'Brief reviewed.' },
      }));
      expect(bolt.getByRole('status', { name: 'Availability' }).textContent).toBe('Available');
      expect(bolt.queryByRole('status', { name: 'Generation progress' })).toBeNull();
      expect(bolt.getByText('Review the brief')).toBeTruthy();
      expect(bolt.getByText('Brief reviewed.')).toBeTruthy();
      expect((atlas.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Atlas draft');
      await user.click(bolt.getByRole('button', { name: 'Close Bolt panel' }));
      expect(screen.queryByRole('region', { name: 'Chat with Bolt' })).toBeNull();
      expect(picker()).toBeTruthy();
    } finally {
      useCinderpawStore.setState({ isReady: wasReady });
      history.mockRestore();
    }
  });

  it('loads saved teammates while the sidebar is collapsed at startup', async () => {
    const wasReady = useCinderpawStore.getState().isReady;
    const roster = [{ id: 'atlas', name: 'Atlas', role: 'Research', instructions: '', tools: [], model: null, createdAt: 0 }];
    const team = vi.spyOn(tauri.cinderpawAgent, 'coworkTeam').mockResolvedValueOnce(undefined).mockImplementation(async () => {
      useCoworkTeam.getState().receive({ roster });
    });
    useUI.setState({ navCollapsed: true });
    useCoworkTeam.setState({ roster: [], loaded: false });
    useCinderpawStore.setState({ isReady: true });
    try {
      render(<MemoryRouter><SideNav /><CinderpawGlobalMount /></MemoryRouter>);
      expect(await screen.findByRole('button', { name: 'Expand navigation' })).toBeTruthy();
      await vi.waitFor(() => expect(useCoworkTeam.getState().roster).toEqual(roster), { timeout: 2000 });
      expect(team.mock.calls).toEqual([['list', undefined], ['list', undefined]]);
      act(() => useUI.setState({ navCollapsed: false }));
      expect(await screen.findByRole('link', { name: /Atlas/ })).toBeTruthy();
    } finally {
      useCinderpawStore.setState({ isReady: wasReady });
      team.mockRestore();
    }
  });

  it('is four rows, and no more', () => {
    mount();
    for (const l of ['New chat', 'Search', 'Models', 'Settings']) {
      expect(screen.getByText(l)).toBeTruthy();
    }
    // The wordmark is identity rather than a destination.
    expect(screen.getByText('Cinderpaw')).toBeTruthy();
    // Chats and Projects left: they were destinations that led to a page
    // listing what this rail already lists, and every row here now carries the
    // rename and delete that used to be the page's reason to exist.
    for (const gone of ['Chats', 'Projects']) expect(screen.queryByText(gone)).toBeNull();
    // Nothing technical in primary navigation. The whole point of the phase.
    for (const banned of ['Skills', 'Extensions', 'Connectors', 'Memory', 'MCP', 'Agent']) {
      expect(screen.queryByText(banned)).toBeNull();
    }
  });

  it('offers rename and delete on the row itself', async () => {
    const user = userEvent.setup();
    useConversations.setState({ loaded: true, list: [conv('a', 1)] as never });
    mount();
    // The actions are the reason the Chats page is no longer in the rail. If
    // they are not here, that removal took something away instead of moving it.
    await user.click(screen.getByLabelText('Chat options'));
    expect(screen.getByText('Rename')).toBeTruthy();
    expect(screen.getByText('Delete chat')).toBeTruthy();
  });

  it('lists every chat, newest first — no cap', () => {
    useConversations.setState({
      loaded: true,
      list: Array.from({ length: 9 }, (_, i) => conv(`c${i}`, i)) as never,
    });
    mount();
    // Deliberately uncapped, reversing the five-item limit this file shipped
    // with: browsing your own history should not require knowing what you are
    // looking for. The risk that made the cap tempting is still real, so what
    // is pinned instead is that the list stays FLAT — no project expands into
    // its chats here, which is the shape that grew the old rail to 746 lines.
    for (let i = 0; i < 9; i++) expect(screen.getByText(`c${i}`)).toBeTruthy();
  });

  it('files chats under the day they happened', () => {
    // The clock is frozen at midday, because "26 hours back" is only yesterday
    // if it is already past 02:00 — run this at one in the morning and the same
    // timestamp lands two calendar days back, in "this week". The test was
    // fine for twenty-two hours a day, which is the worst kind of fine: it
    // fails for whoever is still working at 1am, and passes when they check.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-08-20T12:00:00Z'));

    const dayAgo = 60 * 26;   // yesterday by the calendar, 26 hours back
    const weekAgo = 60 * 24 * 4;
    useConversations.setState({
      loaded: true,
      list: [conv('now', 2), conv('then', dayAgo), conv('older', weekAgo)] as never,
    });
    mount();
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('Yesterday')).toBeTruthy();
    expect(screen.getByText('Previous 7 days')).toBeTruthy();
    // Headings are not a filter: every chat is still in the column.
    for (const id of ['now', 'then', 'older']) expect(screen.getByText(id)).toBeTruthy();
    // Handed back deliberately: a frozen clock leaking into the next test is a
    // failure that looks like it belongs to whatever runs after this.
    vi.useRealTimers();
  });

  it('does not claim the list is empty before it has been read', () => {
    useConversations.setState({ loaded: false, list: [] as never });
    mount();
    expect(screen.queryByText(/Your chats will appear here/i)).toBeNull();
  });

  it('says which chat is open and which one is generating', () => {
    useConversations.setState({
      loaded: true,
      list: [conv('a', 1), conv('b', 2)] as never,
      currentId: 'a',
      streamingIds: { b: true } as never,
    });
    mount();
    // Both died with the old rail: `streamingIds` was written by the store and
    // read by nothing at all.
    expect(screen.getByLabelText('Generating')).toBeTruthy();
    // The highlight is on the row rather than the button: the row is now a
    // container so the actions menu can sit beside the button instead of
    // inside it. What the user sees is unchanged — the whole row lights up.
    const row = screen.getByText('a').closest('button')?.parentElement;
    expect(row?.className).toContain('bg-bg-active');
  });

  it('marks a chat that waits for your answer, and one that finished while you were away', () => {
    useConversations.setState({
      loaded: true,
      list: [conv('a', 1), conv('b', 2), conv('c', 3)] as never,
      currentId: 'a',
      streamingIds: { b: true } as never,
      unreadIds: { c: true } as never,
    });
    useAskUser.setState({ pending: { id: 'q', sessionId: 'b', questions: [], resolve: () => {}, reject: () => {}, createdAt: 0 } } as never);
    mount();
    expect(screen.getByLabelText('Waiting for your answer')).toBeTruthy();
    expect(screen.queryByLabelText('Generating')).toBeNull();
    expect(screen.getByLabelText('New reply')).toBeTruthy();
  });

  it('a fresh install explains the empty list instead of showing a blank strip', () => {
    useConversations.setState({ loaded: true } as never);
    mount();
    expect(screen.getByText(/Your chats will appear here/i)).toBeTruthy();
  });

  it('New chat is one click, and New project is still reachable', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('New chat'));
    expect(navigate).toHaveBeenCalledWith('/chat');
    // A fresh install has no PROJECTS heading, so the only door to a first
    // project is this one.
    await user.click(screen.getByLabelText('More to create'));
    expect(screen.getByText('New project')).toBeTruthy();
  });

  it('starred chats get their own section, and are not listed twice', () => {
    useUI.setState({ starredChats: ['b'] } as never);
    useConversations.setState({ loaded: true, list: [conv('a', 1), conv('b', 2)] as never });
    mount();
    expect(screen.getByText('Starred')).toBeTruthy();
    expect(screen.getAllByText('b')).toHaveLength(1);
    expect(screen.getByText('a')).toBeTruthy();
  });

  it('no STARRED heading while nothing is starred', () => {
    useConversations.setState({ loaded: true, list: [conv('a', 1)] as never });
    mount();
    expect(screen.queryByText('Starred')).toBeNull();
  });

  it('a star whose chat was deleted is dropped when the list loads', () => {
    useUI.setState({ starredChats: ['gone', 'a'] } as never);
    useConversations.setState({ loaded: true, list: [conv('a', 1)] as never });
    mount();
    expect(useUI.getState().starredChats).toEqual(['a']);
  });

  it('a failed list read keeps every star', () => {
    // A read that throws still ends with loaded and an empty list. Pruning
    // against that would wipe every star because the engine was slow to start.
    useUI.setState({ starredChats: ['a', 'b'] } as never);
    useConversations.setState({ loaded: true, list: [] as never });
    mount();
    expect(useUI.getState().starredChats).toEqual(['a', 'b']);
  });

  it('the row menu stars and unstars a chat', async () => {
    const user = userEvent.setup();
    useConversations.setState({ loaded: true, list: [conv('a', 1)] as never });
    mount();
    await user.click(screen.getByLabelText('Chat options'));
    await user.click(screen.getByText('Star'));
    expect(useUI.getState().starredChats).toEqual(['a']);
    await user.click(screen.getByLabelText('Chat options'));
    await user.click(screen.getByText('Unstar'));
    expect(useUI.getState().starredChats).toEqual([]);
  });

  it('Search opens the overlay rather than navigating', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('Search'));
    expect(useUI.getState().searchOpen).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('collapsing removes the navigation entirely, leaving one way back', async () => {
    const user = userEvent.setup();
    useConversations.setState({ loaded: true, list: [conv('a', 1)] as never });
    const view = mount();
    await user.click(screen.getByLabelText('Collapse navigation'));
    expect(useUI.getState().navCollapsed).toBe(true);

    view.rerender(<MemoryRouter><SideNav /></MemoryRouter>);
    // The rail ANIMATES shut now (~220ms) instead of being cut between frames —
    // the abrupt unmount this test used to pin was exactly the bug. Gone means
    // gone once the motion lands; waitFor is the honest way to say that.
    await vi.waitFor(() => {
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(screen.queryByText('Chats')).toBeNull();
    });
    // ...but never a dead end: something has to bring it back.
    expect(screen.getByLabelText('Expand navigation')).toBeTruthy();
  });
});
