import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Landmark } from 'lucide-react';
import { cn, SECONDARY_BUTTON } from '@/lib/utils';
import './team-example.css';

const scenes = [
  { tab: 'Your question', speaker: 'You ask Cubby', title: 'A little help for tomorrow', text: '“What should I pack? And when does the bus leave?”', next: 'Ask Cubby' },
  { tab: 'The team', speaker: 'Cubby → Atlas', title: 'One job each', text: '“Atlas, check the times. I’ll make the packing list.”', next: 'See what Atlas found' },
  { tab: 'The source', speaker: 'Atlas → Cubby', title: 'Two times, two places', text: '“Meet at school at 8:30. The bus leaves at 9.”', next: 'Read Cubby’s answer' },
  { tab: 'The answer', speaker: 'Cubby → You', title: 'You’re ready to go', text: 'Pack water, lunch and a raincoat. Meet at school at 8:30. The bus leaves at 9.', next: 'Back to welcome' },
] as const;

export function TeamExample({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const scene = scenes[index];
  return (
    <section aria-label="Try the team" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 id="onboarding-title" tabIndex={-1} ref={title} className="font-display text-3xl text-text-primary">Try the team</h1>
        <button type="button" onClick={onClose} className={cn(SECONDARY_BUTTON, 'inline-flex items-center gap-2')}><ArrowLeft size={16} /> Back to film</button>
      </div>
      <p className="text-text-muted">A sample chat you can explore offline.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Explore the example">
        {scenes.map(({ tab }, i) => <button type="button" key={tab} aria-pressed={index === i}
          className={cn(SECONDARY_BUTTON, index === i && 'border-brand text-brand')} onClick={() => setIndex(i)}>{tab}</button>)}
      </div>
      <article aria-label="Museum trip example" className="trip-example" aria-live="polite">
        <div className="trip-paper">
          <div className="trip-paper-label"><Landmark size={20} aria-hidden /> School trip note</div>
          <h2>Museum day</h2>
          <div className="trip-rule" />
          <p className={index === 2 ? 'trip-mark' : ''}>Meet at school at 8:30.<br />The bus leaves at 9.</p>
          <p>Bring water, lunch and a raincoat.</p>
        </div>
        <div className="trip-chat">
          <div className="trip-speaker">{scene.speaker}</div>
          <h2>{scene.title}</h2>
          <p>{scene.text}</p>
        </div>
      </article>
      <button type="button" className={cn(SECONDARY_BUTTON, 'inline-flex items-center gap-2')} onClick={() => index === scenes.length - 1 ? onClose() : setIndex(index + 1)}>
        {scene.next} {index === scenes.length - 1 ? <Check size={16} /> : <ArrowRight size={16} />}
      </button>
    </section>
  );
}
