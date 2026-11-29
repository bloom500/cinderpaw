import type { ToolActivity } from '@/hooks/useLiveToolActivity';

/**
 * What Cubby just saved to memory, from the `remember` tool's own report
 * ("Remembered — key: value", CinderpawAgent/src/tools/builtin/remember.ts). Keys starting
 * `note:` are Cubby's private notebook, not facts about the person, so they are not shown.
 */
export function rememberedFact(a: Pick<ToolActivity, 'tool' | 'status' | 'output'>): string | null {
  if (a.tool !== 'remember' || a.status !== 'done') return null;
  // The key can hold colons itself ('note:plan'): the separator is a colon AND a space.
  // The engine's separator is a long dash; matched as any one non-space character, so no dash
  // character sits in the app's own text (i18n-typography test).
  const m = /^Remembered\s+\S\s+(.+?):\s([\s\S]+)$/.exec(a.output.trim());
  if (!m || m[1]!.trim().startsWith('note:')) return null;
  return m[2]!.trim();
}

/** A turn's price, said simply: under a cent in cents, then in dollars. Nothing when it was free or unknown. */
export function priceLabel(usd: number): string | null {
  if (!(usd > 0.00005)) return null;
  return usd < 0.01 ? `${(usd * 100).toFixed(1)}¢` : `$${usd.toFixed(2)}`;
}
