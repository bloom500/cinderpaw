import { describe, expect, it, vi } from 'vitest';
import { markSendOrigin, takeSendOrigin } from '../sendOrigin';

describe('sendOrigin', () => {
  it('a bubble right after a send gets where the words were, once', () => {
    const el = document.createElement('textarea');
    el.getBoundingClientRect = () => ({ left: 300, top: 650 } as DOMRect);
    markSendOrigin(el);
    expect(takeSendOrigin()).toEqual({ left: 300, top: 650 });
    expect(takeSendOrigin()).toBeNull();
  });

  it('a bubble that mounts later (history, a reload) gets nothing and keeps its plain entrance', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    const el = document.createElement('textarea');
    el.getBoundingClientRect = () => ({ left: 1, top: 2 } as DOMRect);
    markSendOrigin(el);
    now.mockReturnValue(4000);
    expect(takeSendOrigin()).toBeNull();
    now.mockRestore();
  });
});
