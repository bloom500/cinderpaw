/**
 * The startup skeleton: public/cinderpaw-prepaint.js chooses it, public/cinderpaw-skeleton.js
 * draws it, src/lib/startupSkeleton.ts measures it. Same execution order as the app: the
 * prepaint script first, the DOM after, the skeleton script once the scene exists, React last.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import PREPAINT from '../../public/cinderpaw-prepaint.js?raw';
import SKELETON from '../../public/cinderpaw-skeleton.js?raw';
import { barFor, measureStartScreen, withFreshSidebar, type Snapshot } from '../lib/startupSkeleton';

// eslint-disable-next-line no-new-func
const run = (code: string) => new Function(code)();

const snapshot = (w = window.innerWidth, h = window.innerHeight): Snapshot => ({
  v: 1, w, h,
  bones: [
    { x: 24, y: 60, w: 72, h: 8, r: 4, l: 0 },
    { x: 400, y: 300, w: 260, h: 20, r: 10, l: 1 },
    { x: 300, y: 650, w: 600, h: 56, r: -28, l: 2 },
    { x: 320, y: 668, w: 90, h: 8, r: 4, l: 2 },
  ],
});

function startScene() {
  document.body.innerHTML = '<div id="root"></div><div id="cinderpaw-startup"><div class="cinderpaw-startup-mascot"></div></div>';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  run(SKELETON);
}

describe('startup skeleton', () => {
  beforeEach(() => {
    document.documentElement.className = '';
    document.body.innerHTML = '';
    localStorage.clear();
    delete (window as { __cinderpawSkeleton?: unknown }).__cinderpawSkeleton;
    vi.useFakeTimers();
  });

  test('a returning person at the same window size gets the skeleton, in three layers', () => {
    localStorage.setItem('cinderpaw.onboarding', JSON.stringify({ completed: true }));
    localStorage.setItem('cinderpaw.skeleton', JSON.stringify(snapshot()));
    run(PREPAINT);
    startScene();
    expect(document.documentElement.classList.contains('cinderpaw-skeleton')).toBe(true);
    const layers = document.querySelectorAll('#cinderpaw-startup .cp-sk-layer');
    expect(layers).toHaveLength(3);
    expect(layers[0]!.querySelectorAll('.cp-bone')).toHaveLength(1);
    expect(layers[2]!.querySelector('.cp-bone-box')).not.toBeNull();
    // Positions are relative to the layer: the composer layer starts 10 px before the box.
    expect((layers[2]!.querySelector('.cp-bone-box') as HTMLElement).style.left).toBe('10px');
  });

  test('the layers leave one after another once the app has mounted, then the scene goes', async () => {
    localStorage.setItem('cinderpaw.onboarding', JSON.stringify({ completed: true }));
    localStorage.setItem('cinderpaw.skeleton', JSON.stringify(snapshot()));
    run(PREPAINT);
    startScene();
    document.getElementById('root')!.appendChild(document.createElement('div'));
    const layers = () => [...document.querySelectorAll('.cp-sk-layer')];
    await vi.advanceTimersByTimeAsync(360);
    expect(layers().map((l) => l.classList.contains('cp-sk-gone'))).toEqual([true, false, false]);
    await vi.advanceTimersByTimeAsync(140);
    expect(layers().map((l) => l.classList.contains('cp-sk-gone'))).toEqual([true, true, false]);
    await vi.advanceTimersByTimeAsync(900);
    expect(document.getElementById('cinderpaw-startup')).toBeNull();
  });

  test('a first start, or one before onboarding is finished, keeps the sleeping Cubby', () => {
    localStorage.setItem('cinderpaw.skeleton', JSON.stringify(snapshot()));
    run(PREPAINT);
    startScene();
    expect(document.documentElement.classList.contains('cinderpaw-skeleton')).toBe(false);
    expect(document.querySelectorAll('.cp-sk-layer')).toHaveLength(0);
  });

  test('a different window size keeps the sleeping Cubby: the bars would land in the wrong places', () => {
    localStorage.setItem('cinderpaw.onboarding', JSON.stringify({ completed: true }));
    localStorage.setItem('cinderpaw.skeleton', JSON.stringify(snapshot(window.innerWidth + 200)));
    run(PREPAINT);
    expect(document.documentElement.classList.contains('cinderpaw-skeleton')).toBe(false);
  });

  test('a broken snapshot never breaks the start', () => {
    localStorage.setItem('cinderpaw.onboarding', JSON.stringify({ completed: true }));
    localStorage.setItem('cinderpaw.skeleton', '{not json');
    run(PREPAINT);
    expect(document.documentElement.classList.contains('cinderpaw-skeleton')).toBe(false);
  });

  test('a line of text becomes a rounded bar centred on it; no text is kept', () => {
    const bone = barFor({ left: 10, top: 100, width: 80, height: 20 }, 1);
    expect(bone).toEqual({ x: 10, y: 104.4, w: 80, h: 11.2, r: 5.6, l: 1 }); // 100 + (20 - 11.2) / 2
    expect(Object.values(bone).some((v) => typeof v === 'string')).toBe(false);
  });

  test('only the empty chat it opens on is measured', () => {
    document.body.innerHTML = '<div id="root"><main><p>Settings</p></main></div>';
    expect(measureStartScreen()).toBeNull();
  });

  test('a refresh at a new window size keeps the old snapshot as it was', () => {
    const old = snapshot(window.innerWidth + 300);
    expect(withFreshSidebar(old)).toBe(old);
  });

  test('a refresh with no sidebar on screen (an error page) keeps the old sidebar instead of wiping it', () => {
    document.body.innerHTML = '<div id="root"><main></main></div>';
    const old = snapshot();
    expect(withFreshSidebar(old)).toBe(old);
  });

  test('a collapsed sidebar is kept collapsed: no sidebar bones', () => {
    document.body.innerHTML = '<div id="root"><nav class="fixed inset-y-0 left-0" aria-hidden="true"><span>Chats</span></nav></div>';
    expect(withFreshSidebar(snapshot()).bones.filter((b) => b.l === 0)).toHaveLength(0);
  });
});
