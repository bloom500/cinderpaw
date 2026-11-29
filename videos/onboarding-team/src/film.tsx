import React, { type CSSProperties, type ReactNode } from 'react';
import { AbsoluteFill, Audio, Composition, Easing, Img, interpolate, registerRoot, Sequence, staticFile, useCurrentFrame } from 'remotion';
import logo from '../../../frontend-react/src/assets/logo.svg';
import typingA from '../../../scripts/mascot/v3/frames/focused/000.png';
import typingB from '../../../scripts/mascot/v3/frames/focused/003.png';
import typingC from '../../../scripts/mascot/v3/frames/focused/006.png';
import typingD from '../../../scripts/mascot/v3/frames/focused/009.png';
import teammates from '../../../frontend-react/src/assets/cowork-mascots.webp';
import send from '../../../frontend-react/src/assets/sounds/message-send.wav';
import turn from '../../../frontend-react/src/assets/sounds/panel-open.wav';
import done from '../../../frontend-react/src/assets/sounds/task-done.wav';

const ink = '#173b38', cream = '#fff4d9', apricot = '#ffc786';
const serif = 'Georgia, serif';
const width = 1280, height = 720, fps = 24;
const stops = [0, 6, 12, 19, 29].map(s => s * fps);
const position = (left: number, top: number): CSSProperties => ({ position: 'absolute', left, top });
function progress(frame: number, end: number) {
  return interpolate(frame, [0, end], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
}

function Brand({ dark = false }: { dark?: boolean }) {
  return <div style={{ ...position(66, 42), display: 'flex', alignItems: 'center', gap: 14, fontSize: 29, fontWeight: 650, color: dark ? ink : cream }}>
    <Img src={logo} style={{ width: 40, height: 40 }} />Cinderpaw
  </div>;
}

function Note({ children, title }: { children: ReactNode; title: string }) {
  return <div style={{ width: 405, padding: '34px 36px 30px', background: cream, color: ink, borderRadius: 4, boxShadow: '6px 7px #d3b487, 11px 13px #947b5c, 15px 20px 35px #0003' }}>
    <div style={{ fontSize: 23, fontWeight: 700 }}>School trip note</div>
    <div style={{ font: '52px/1.12 ' + serif, margin: '18px 0' }}>{title}</div>
    <div style={{ borderTop: '2px dashed #a79e80', paddingTop: 18, fontSize: 28, lineHeight: 1.42 }}>{children}</div>
  </div>;
}

function Scene({ n }: { n: number }) {
  const f = useCurrentFrame(), p = progress(f, 16);
  const pale = n === 1 || n === 3;
  const base = pale ? '#f8edda' : ink;
  const text = pale ? ink : cream;
  const speaker: CSSProperties = { fontSize: 27, color: pale ? '#985327' : apricot, fontWeight: 700, marginBottom: 14 };
  const title: CSSProperties = { fontFamily: serif, fontSize: 71, lineHeight: 1.04, letterSpacing: -2.4, margin: 0, fontWeight: 500 };
  return <AbsoluteFill style={{ background: base, color: text, fontFamily: '"Segoe UI", Arial, sans-serif', overflow: 'hidden' }}>
    <Brand dark={pale} />
    <div style={{ ...position(66, 104), width: 1148, height: 1, background: pale ? '#bdb6a4' : '#6b8071' }} />
    <div style={{ transform: 'translateY('+((1-p)*14)+'px)', opacity: 0.88+p*0.12 }}>
      {n === 0 && <>
        <div style={{ ...position(68, 176), width: 610 }}>
          <div style={speaker}>You ask Cubby</div>
          <h1 style={title}>What should I pack for the trip?</h1>
          <div style={{ fontSize: 38, marginTop: 24 }}>And when does the bus leave?</div>
        </div>
        <div style={{ ...position(786, 160), transform: 'rotate('+(-4+2*p)+'deg)' }}>
          <Note title="Museum day">Meet at school at 8:30.<br />The bus leaves at 9.<br /><br />Bring water, lunch and a raincoat.</Note>
        </div>
      </>}
      {n === 1 && <>
        <Img src={[typingA, typingB, typingC, typingD][Math.floor(f/5)%4]} style={{ ...position(56, 124), width: 452, height: 452 }} />
        <div style={{ ...position(530, 187), width: 668 }}>
          <div style={speaker}>Cubby asks Atlas</div>
          <h1 style={title}>“Can you check the times?”</h1>
          <div style={{ fontSize: 39, lineHeight: 1.3, marginTop: 26 }}>“I’ll make the packing list.”</div>
          <div style={{display:'flex',alignItems:'center',gap:12, marginTop:20, fontSize:27, opacity:progress(f-42,10)}}>
            <div style={{width:62,height:62,overflow:'hidden',borderRadius:'50%',background:'#e2d6bd'}}>
              <Img src={teammates} style={{display:'block',width:496,height:62,maxWidth:'none',transform:'translateX(-186px)'}} />
            </div>
            Atlas is checking the note.
          </div>
        </div>
      </>}
      {n === 2 && <>
        <div style={{ ...position(55, 155), width: 545, height: 407, overflow: 'hidden', borderRadius: 16 }}>
          <Img src={staticFile('atlas-source.png')} style={{ width: 1370, maxWidth:'none', display:'block', transformOrigin:'18% 45%', transform:'scale('+(1+0.025*progress(f,48))+')' }} />
        </div>
        <div style={{ ...position(654, 192), width: 570 }}>
          <div style={speaker}>Atlas finds the times</div>
          <h1 style={{...title, fontSize:66}}>Meet at 8:30.<br />Leave at 9.</h1>
          <div style={{fontSize:34,marginTop:26}}>“I checked the school note.”</div>
        </div>
      </>}
      {n === 3 && <>
        <div style={{ ...position(68, 139), ...speaker }}>Cubby brings it together</div>
        <h1 style={{ ...position(66, 195), ...title }}>Ready for museum day.</h1>
        <div style={{ ...position(68, 310), width: 1142, height: 245, border:'1px solid #cdbfaa', borderRadius: 20, overflow:'hidden', background:'#f7f0e5', boxShadow:'0 10px 28px #59452418' }}>
          <Img src={staticFile('chat-answer.png')} style={{display:'block',width:'100%',transform:'translateY('+(-283*progress(f-31,31))+'px)'}} />
        </div>
      </>}
    </div>
  </AbsoluteFill>;
}

function Film() {
  return <AbsoluteFill>
    {stops.slice(0,-1).map((at,n) => <Sequence key={at} from={at} durationInFrames={stops[n+1]-at}><Scene n={n}/></Sequence>)}
    {[send, turn, turn, done].map((sound,n) => <Sequence key={n} from={stops[n]+5}><Audio src={sound} volume={0.38}/></Sequence>)}
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="MuseumDay" component={Film} durationInFrames={stops[4]} fps={fps} width={width} height={height}/>);
