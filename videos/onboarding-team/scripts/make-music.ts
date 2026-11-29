// The music bed for team-at-work.tsx (Darius, 24 Nov: "nu are muzica"), as a composition plan whose sections sit
// on the film's own seconds. Run through the key wrapper (the key never touches this file):
//   & "C:/Users/Darius/.claude/scripts/with-elevenlabs-key.ps1" bun "D:/Cinderpaw Agent/videos/onboarding-team/scripts/make-music.ts"
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEY = process.env.ELEVENLABS_API_KEY ?? '';
if (!KEY) throw new Error('ELEVENLABS_API_KEY missing: run through the key wrapper');
const H = { 'xi-api-key': KEY };
const out = join(import.meta.dir, '..', 'music', 'team-at-work.mp3');
if (existsSync(out)) throw new Error(`${out} exists already: move it away first, so a paid track is never overwritten`);

async function credits() {
  const r = await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: H });
  const s: any = await r.json();
  if (!r.ok) throw new Error(`subscription ${r.status}: ${JSON.stringify(s).slice(0, 200)}`);
  return { tier: s.tier, used: s.character_count, limit: s.character_limit };
}

const section = (section_name: string, duration_ms: number, positive_local_styles: string[], negative_local_styles: string[] = []) =>
  ({ section_name, duration_ms, positive_local_styles, negative_local_styles, lines: [] });

// Film times (s): typing 0-3.7, sent 3.7, handoffs 6.4-7.6, team at work to 16.3, answers back 16.3-20.9,
// the "Your AI team" card 20.9-25. The app's own UI sounds play on top, so the bed leaves them room.
const composition_plan = {
  positive_global_styles: ['warm cozy premium instrumental', 'modern product film', 'felt piano', 'soft mallets',
    'round warm synth bass', 'light brushed percussion', 'airy pads', '100 BPM', 'calm and confident'],
  negative_global_styles: ['vocals', 'cheesy', 'EDM drop', 'heavy drums', 'distorted guitar', 'whistling', 'ukulele'],
  sections: [
    // Every section must last at least 3 s (the API refuses less), so the lift starts just before the send.
    section('Typing', 3400, ['soft felt piano notes, curious and light', 'starts immediately, no silence', 'sparse']),
    section('Sent', 3000, ['a gentle lift', 'warm bass and a soft pulse come in']),
    section('The team works', 9900, ['steady friendly groove, busy but calm', 'mallet motif over the pulse', 'builds a little, never loud'], ['big build', 'drop']),
    section('The answer', 4600, ['the groove settles warmer', 'a satisfied small rise']),
    section('Your AI team', 4100, ['one warm full chord with a soft shimmer', 'rings to the very end', 'no fade out before the last second']),
  ],
};

const before = await credits();
console.log('before', before);
const r = await fetch('https://api.elevenlabs.io/v1/music?output_format=mp3_44100_192', {
  method: 'POST',
  headers: { ...H, 'Content-Type': 'application/json' },
  body: JSON.stringify({ composition_plan }),
});
if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('audio/')) {
  console.log('music', r.status, (await r.text()).slice(0, 600));
  process.exit(1);
}
mkdirSync(join(out, '..'), { recursive: true });
writeFileSync(out, Buffer.from(await r.arrayBuffer()));
console.log('saved', out);
const after = await credits();
console.log('after', after, 'spent', after.used - before.used);
