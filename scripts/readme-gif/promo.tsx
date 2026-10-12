/// <reference types="vite/client" />
// The README demo: a terminal runs stackscape, then the real map (in an iframe) is driven by record.mjs.
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/fredoka/latin-600.css';
import '@fontsource/instrument-sans/latin-500.css';
import '@fontsource/instrument-sans/latin-600.css';
import '@fontsource/jetbrains-mono/latin-500.css';

type Scene = 'intro' | 'terminal' | 'map' | 'end';
interface State { scene: Scene; caption: string; cursor: { x: number; y: number; on: boolean; tap: number } }

const C = { bg: '#dcdde8', ink: '#2c2742', soft: '#6d6889', accent: '#6c4ee0', card: '#ffffff', term: '#1d1b26' };
const ease = [0.22, 1, 0.36, 1] as const;
const STACKS = ['TypeScript', 'Python', 'Go', 'Java', 'Rust', 'Ruby', 'PHP', 'C#', 'Elixir', 'Flutter', 'Kubernetes', 'Terraform', 'Pulumi', 'CDK'];

let setState: (f: (s: State) => State) => void = () => {};
declare global { interface Window { promo: { set(p: Partial<State>): void; cursor(x: number, y: number): void; tap(): void } } }
window.promo = {
  set: p => setState(s => ({ ...s, ...p })),
  cursor: (x, y) => setState(s => ({ ...s, cursor: { ...s.cursor, x, y, on: true } })),
  tap: () => setState(s => ({ ...s, cursor: { ...s.cursor, tap: s.cursor.tap + 1 } })),
};

function Typed({ text, start = 0, speed = 55 }: { text: string; start?: number; speed?: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t0 = setTimeout(() => { const id = setInterval(() => setN(k => (k >= text.length ? (clearInterval(id), k) : k + 1)), speed); }, start);
    return () => clearTimeout(t0);
  }, [text, start, speed]);
  return <>{text.slice(0, n)}<motion.span animate={{ opacity: [1, 0] }} transition={{ repeat: Infinity, duration: 0.55, repeatType: 'reverse' }} style={{ color: C.accent }}>▍</motion.span></>;
}

function Terminal() {
  const q = new URLSearchParams(location.search);
  const out = [
    { t: `  scanning acme  ·  ${q.get('files')} files`, c: '#9b97b3' },
    { t: `  ✓ ${q.get('nodes')} components  ·  ${q.get('edges')} connections`, c: '#7ee0a8' },
    { t: '  ✓ map opened in your browser', c: '#7ee0a8' },
  ];
  return <motion.div key="term" initial={{ opacity: 0, y: 24, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.9, y: -30 }}
    transition={{ duration: 0.55, ease }} style={{ width: 720, background: C.term, borderRadius: 18, padding: '18px 26px 26px', boxShadow: '0 30px 80px rgba(40,30,90,.35)', fontFamily: 'JetBrains Mono', fontSize: 22 }}>
    <Dots />
    <div style={{ color: '#efedf7', marginTop: 18 }}><span style={{ color: C.accent }}>~/code/acme $ </span><Typed text="npx stackscape" start={300} /></div>
    {out.map((l, i) => <motion.div key={i} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 1.4 + i * 0.35, duration: 0.3 }} style={{ color: l.c, marginTop: 12, fontSize: 19 }}>{l.t}</motion.div>)}
  </motion.div>;
}

const Dots = () => <div style={{ display: 'flex', gap: 8 }}>{['#ff6b5f', '#ffbd2e', '#28c840'].map(c => <span key={c} style={{ width: 13, height: 13, borderRadius: 7, background: c }} />)}</div>;

function Browser({ src, shown }: { src: string; shown: boolean }) {
  return <motion.div initial={false} animate={shown ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.86, y: 60 }}
    transition={{ duration: shown ? 0.8 : 0.4, ease }} style={{ position: 'absolute', left: 40, top: 92, width: 1200, height: 680, borderRadius: 16, overflow: 'hidden', background: C.card, boxShadow: '0 30px 90px rgba(40,30,90,.28)' }}>
    <div style={{ height: 40, display: 'flex', alignItems: 'center', gap: 16, padding: '0 16px', background: '#f1f0f7', borderBottom: '1px solid #e2e0ec' }}>
      <Dots />
      <div style={{ flex: 1, maxWidth: 420, margin: '0 auto', height: 24, borderRadius: 8, background: '#fff', color: C.soft, fontSize: 13, display: 'grid', placeItems: 'center' }}>acme · stackscape map</div>
    </div>
    {/* the viewer renders smaller and is scaled up, so its text stays readable in a README-sized GIF */}
    <iframe id="map" src={src} style={{ width: 1000, height: 534, border: 0, display: 'block', transform: 'scale(1.2)', transformOrigin: '0 0' }} />
  </motion.div>;
}

function Caption({ text }: { text: string }) {
  return <div style={{ position: 'absolute', top: 26, left: 0, right: 0, display: 'flex', justifyContent: 'center' }}>
    <AnimatePresence mode="wait">{text && <motion.div key={text} initial={{ opacity: 0, y: -14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: 0.35, ease }}
      style={{ fontFamily: 'Fredoka', fontWeight: 600, fontSize: 30, color: C.ink, letterSpacing: '-.01em' }}>{text}</motion.div>}</AnimatePresence>
  </div>;
}

function End() {
  return <motion.div key="end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ textAlign: 'center' }}>
    <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 18 }}
      style={{ width: 84, height: 84, margin: '0 auto 22px', borderRadius: 24, background: C.accent, color: '#fff', fontFamily: 'Fredoka', fontSize: 48, display: 'grid', placeItems: 'center', boxShadow: '0 16px 40px rgba(108,78,224,.4)' }}>s</motion.div>
    <motion.div initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.15, duration: 0.5, ease }} style={{ fontFamily: 'Fredoka', fontWeight: 600, fontSize: 64, color: C.ink }}>stackscape</motion.div>
    <motion.div initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.3, duration: 0.5, ease }} style={{ fontSize: 26, color: C.soft, marginTop: 6 }}>See your system, drawn from your repo.</motion.div>
    <motion.div initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.45, duration: 0.5, ease }}
      style={{ display: 'inline-block', marginTop: 30, padding: '14px 26px', borderRadius: 14, background: C.term, color: '#efedf7', fontFamily: 'JetBrains Mono', fontSize: 24 }}>
      <span style={{ color: C.accent }}>$ </span>npx stackscape</motion.div>
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 10, maxWidth: 900, margin: '34px auto 0' }}>
      {STACKS.map((s, i) => <motion.span key={s} initial={{ opacity: 0, y: 12, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.7 + i * 0.06, type: 'spring', stiffness: 300, damping: 20 }}
        style={{ padding: '7px 14px', borderRadius: 999, background: '#fff', color: C.ink, fontSize: 17, fontWeight: 600, boxShadow: '0 4px 14px rgba(40,30,90,.08)' }}>{s}</motion.span>)}
    </div>
  </motion.div>;
}

function Cursor({ x, y, on, tap }: State['cursor']) {
  return <motion.div animate={{ x, y, opacity: on ? 1 : 0 }} transition={{ type: 'spring', stiffness: 120, damping: 20, mass: 0.8 }} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', zIndex: 10 }}>
    <AnimatePresence>{tap > 0 && <motion.span key={tap} initial={{ scale: 0.2, opacity: 0.6 }} animate={{ scale: 1.6, opacity: 0 }} transition={{ duration: 0.5 }}
      style={{ position: 'absolute', left: -14, top: -14, width: 28, height: 28, borderRadius: 14, background: C.accent }} />}</AnimatePresence>
    <svg width="26" height="30" viewBox="0 0 26 30" style={{ filter: 'drop-shadow(0 3px 5px rgba(0,0,0,.3))' }}><path d="M2 2l20 12-9 2-4 9z" fill="#fff" stroke={C.ink} strokeWidth="2" strokeLinejoin="round" /></svg>
  </motion.div>;
}

function Promo() {
  const [s, set] = useState<State>({ scene: 'intro', caption: '', cursor: { x: 640, y: 520, on: false, tap: 0 } });
  setState = set;
  const src = new URLSearchParams(location.search).get('map') ?? 'map.html';
  return <div style={{ position: 'relative', width: 1280, height: 800, overflow: 'hidden', fontFamily: 'Instrument Sans', background: `radial-gradient(1200px 700px at 50% 0%, #ecebf5, ${C.bg})` }}>
    <Caption text={s.caption} />
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
      <AnimatePresence mode="wait">
        {s.scene === 'terminal' && <Terminal />}
        {s.scene === 'end' && <End />}
      </AnimatePresence>
    </div>
    {/* mounted from the start so the map is loaded when it appears */}
    <Browser src={src} shown={s.scene === 'map'} />
    <Cursor {...s.cursor} />
  </div>;
}

createRoot(document.getElementById('root')!).render(<Promo />);
