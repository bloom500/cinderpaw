import { describe, expect, it, vi } from 'vitest';

const calls: Array<number | undefined> = [];
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setBadgeCount: async (n?: number) => { calls.push(n); },
    setOverlayIcon: async () => {},
  }),
}));
vi.mock('@tauri-apps/api/image', () => ({ Image: { new: async () => ({}) } }));

import { badgeLabel, bumpTaskbarBadge } from '../taskbarBadge';

describe('taskbar badge', () => {
  it('says 1 to 9, then 9+', () => {
    expect(badgeLabel(1)).toBe('1');
    expect(badgeLabel(9)).toBe('9');
    expect(badgeLabel(12)).toBe('9+');
  });

  it('counts while away and clears when the window gets focus back', async () => {
    expect(bumpTaskbarBadge()).toBe(1);
    expect(bumpTaskbarBadge()).toBe(2);
    window.dispatchEvent(new Event('focus'));
    expect(bumpTaskbarBadge()).toBe(1);
    await Promise.resolve();
    // jsdom is not Windows: the number goes to setBadgeCount, and 0 clears it.
    expect(calls).toContain(undefined);
  });
});
