import { describe, expect, it } from 'vitest';
import type { CoworkExchange } from '@/stores/coworkTranscript';
import { islandFor, newFlowEvents, newReports, relaysFor, roundFor } from '../teamFlow';

const NOW = 1_000_000;
const ex = (over: Partial<CoworkExchange>): CoworkExchange => ({
  id: 'msg:1', threadId: 'chat-1', kind: 'message', fromAgentId: 'human', toAgentId: 'atlas',
  requestText: 'Find flights', responseText: null, status: 'running', at: NOW, startedAt: NOW, ...over,
});

describe('teamFlow', () => {
  it('Cubby handing a job to a teammate from a chat is a handoff, shown once', () => {
    const seen = new Set<string>();
    const list = [ex({})];
    expect(newFlowEvents(list, seen, NOW)).toEqual([{ type: 'handoff', to: 'atlas', threadId: 'chat-1', exchangeId: 'msg:1' }]);
    expect(newFlowEvents(list, seen, NOW)).toEqual([]);
  });

  it('a teammate asking another one is a relay', () => {
    const events = newFlowEvents([ex({ id: 'msg:2', fromAgentId: 'atlas', toAgentId: 'vega' })], new Set(), NOW);
    expect(events).toEqual([{ type: 'relay', from: 'atlas', to: 'vega', threadId: 'chat-1', exchangeId: 'msg:2' }]);
  });

  it('the person typing in a teammate\'s own chat is not a handoff from Cubby', () => {
    expect(newFlowEvents([ex({ threadId: 'cowork:atlas' })], new Set(), NOW)).toEqual([]);
  });

  it('history, approvals and finished work are never replayed', () => {
    const list = [
      ex({ id: 'old', startedAt: undefined }),
      ex({ id: 'stale', startedAt: NOW - 60_000 }),
      ex({ id: 'ask', kind: 'approval', toAgentId: 'human' }),
      ex({ id: 'done', status: 'done' }),
    ];
    expect(newFlowEvents(list, new Set(), NOW)).toEqual([]);
  });

  it('the island says who asked whom, for this chat only, from the first start', () => {
    const list = [
      ex({ id: 'a', toName: 'Atlas', startedAt: NOW - 5000 }),
      ex({ id: 'b', fromAgentId: 'atlas', fromName: 'Atlas', toAgentId: 'vega', toName: 'Vega', startedAt: NOW - 1000 }),
      ex({ id: 'c', threadId: 'other-chat', toAgentId: 'pip' }),
    ];
    const island = islandFor(list, 'chat-1')!;
    expect(island.text).toBe('Atlas asked Vega');
    expect(island.agents.map((a) => a.id)).toEqual(['atlas', 'vega']);
    expect(island.since).toBe(NOW - 5000);
    expect(islandFor(list, 'quiet-chat')).toBeNull();
  });
});

describe('teamFlow: answers, rounds and the conversation', () => {
  it('an answer to Cubby goes back to Cubby; an answer to a teammate goes back to it; each once', () => {
    const finished = new Set<string>();
    const list = [
      ex({ id: 'a', status: 'done', responseAt: NOW }),
      ex({ id: 'b', fromAgentId: 'atlas', toAgentId: 'vega', status: 'done', responseAt: NOW }),
    ];
    expect(newReports(list, finished, NOW).map((e) => [e.type, 'from' in e ? e.from : '', e.to])).toEqual([['report', 'atlas', 'cubby'], ['report', 'vega', 'atlas']]);
    expect(newReports(list, finished, NOW)).toEqual([]);
  });

  it('no report for history, for work it did not see start, or for the person\'s own chat with it', () => {
    const list = [
      ex({ id: 'old', status: 'done', responseAt: NOW - 60_000 }),
      ex({ id: 'unseen', status: 'done', startedAt: undefined, responseAt: NOW }),
      ex({ id: 'own', status: 'done', threadId: 'cowork:atlas', responseAt: NOW }),
    ];
    expect(newReports(list, new Set(), NOW)).toEqual([]);
  });

  it('counts the rounds Cubby sent the same teammate in one chat, and the island says so', () => {
    const list = [
      ex({ id: '1', status: 'done', toName: 'Atlas' }),
      ex({ id: '2', toName: 'Atlas' }),
      ex({ id: '3', threadId: 'other', toName: 'Atlas' }),
    ];
    expect(roundFor(list, 'chat-1', 'atlas')).toBe(2);
    expect(islandFor(list, 'chat-1', NOW)!.text).toBe('Round 2 · Atlas is working on it');
  });

  it('says who answered for a moment after the last answer, then closes', () => {
    const list = [ex({ id: '1', status: 'done', toName: 'Atlas', responseAt: NOW })];
    expect(islandFor(list, 'chat-1', NOW + 1000)).toMatchObject({ done: true, text: 'Atlas answered' });
    expect(islandFor(list, 'chat-1', NOW + 5000)).toBeNull();
  });

  it('the conversation between teammates, oldest first, only theirs', () => {
    const list = [
      ex({ id: 'late', fromAgentId: 'vega', toAgentId: 'atlas', at: NOW + 2 }),
      ex({ id: 'early', fromAgentId: 'atlas', toAgentId: 'vega', at: NOW + 1 }),
      ex({ id: 'cubby', at: NOW }),
      ex({ id: 'pip', fromAgentId: 'pip', toAgentId: 'vega', at: NOW + 3 }),
    ];
    expect(relaysFor(list, 'chat-1', 'atlas').map((e) => e.id)).toEqual(['early', 'late']);
    // The whole chat's, for Team activity (28 Nov: the teammate cards that held it are gone).
    expect(relaysFor(list, 'chat-1').map((e) => e.id)).toEqual(['early', 'late', 'pip']);
  });
});
