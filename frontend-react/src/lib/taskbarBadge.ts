/**
 * The taskbar badge (Darius, 22 Nov, docs/design/agent-handoff/feedback-tour.html, moment 6):
 * while the window is in the background, each finished task or question adds one to a small
 * orange dot on Cinderpaw's taskbar icon. Coming back to the window clears it.
 *
 * Windows has no badge count, so there the dot is an overlay icon drawn here; macOS and
 * Linux take the number directly. It needs no setup and no notification permission: someone
 * who turned notifications off still sees that something finished.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Image } from '@tauri-apps/api/image';

const SIZE = 32;
let count = 0;
let listening = false;

/** What the dot says: 1 to 9, then "9+". */
export function badgeLabel(n: number): string {
  return n > 9 ? '9+' : String(n);
}

const onWindows = () => typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

async function overlay(n: number): Promise<Image | undefined> {
  if (n <= 0) return undefined;
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const g = c.getContext('2d');
  if (!g) return undefined;
  g.fillStyle = '#D2410F';
  g.beginPath();
  g.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#FFFFFF';
  g.font = `600 ${n > 9 ? 15 : 20}px Inter, system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(badgeLabel(n), SIZE / 2, SIZE / 2 + 1);
  return Image.new(g.getImageData(0, 0, SIZE, SIZE).data.buffer, SIZE, SIZE);
}

async function show(n: number): Promise<void> {
  try {
    const w = getCurrentWindow();
    if (onWindows()) await w.setOverlayIcon(await overlay(n));
    else await w.setBadgeCount(n > 0 ? n : undefined);
  } catch {
    // A browser build or a test: no taskbar to badge.
  }
}

function clear(): void {
  if (count === 0) return;
  count = 0;
  void show(0);
}

/** One more thing finished while nobody was looking. Never throws. */
export function bumpTaskbarBadge(): number {
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener('focus', clear);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && document.hasFocus()) clear(); });
  }
  count += 1;
  void show(count);
  return count;
}
