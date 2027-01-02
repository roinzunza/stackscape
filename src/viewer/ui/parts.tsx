import { repositoryUrl } from '../../shared/graph.ts';
// Small pieces shared by the top bar, the Stack outline and the Inspector.
import { useEffect, useState } from 'react';
import type { ArchGraph, Evidence, NodeKind } from '../../shared/graph.ts';
import { displayIdOf, type View } from '../model/view.ts';
import { ui } from '../state/store.ts';
import { useLookDef } from '../state/theme.ts';

export function Icon({ d, size = 16, stroke = 2 }: { d: string; size?: number; stroke?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}
export const I = {
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  trace: 'M5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 17l10-10', x: 'M18 6 6 18M6 6l12 12',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5', chev: 'M6 9l6 6 6-6', sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
  outline: 'M4 5h16M4 10h10M4 15h12M4 20h8', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3.2 3.8M6.4 6.5C3.6 8.3 2 12 2 12s4 7 10 7c1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  sun: 'M12 3v2M12 19v2M5 5l1.5 1.5M17.5 17.5 19 19M3 12h2M19 12h2M5 19l1.5-1.5M17.5 6.5 19 5M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', back: 'M15 18l-6-6 6-6',
};

export function KindDot({ kind, size = 10 }: { kind: NodeKind; size?: number }) {
  const { colors } = useLookDef();
  return <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="kdot"><rect x="1" y="1" width="10" height="10" rx={kind === 'service' || kind === 'worker' ? 2.5 : 5} fill={colors.kinds[kind]} /></svg>;
}

export function evidenceUrl(g: ArchGraph, e: Evidence) {
  if (e.file.split('/').some(p => !p || p==='.' || p==='..') || e.file.includes('\\') || ['.','..'].includes(g.repo.ref ?? '')) return;
  if (!g.repo.url || !repositoryUrl(g.repo.url)) return undefined;
  const base = g.repo.url.replace(/\.git$/, '').replace(/\/$/, '');
  return `${base}/blob/${encodeURIComponent(g.repo.ref ?? 'HEAD')}/${e.file.split('/').map(encodeURIComponent).join('/')}${e.line ? `#L${e.line}` : ''}`;
}

export function relTime(iso: string, now = Date.now()) {
  const t = Date.parse(iso); if (!isFinite(t)) return '';
  const s = Math.max(0, (now - t) / 1000);
  const [n, u] = s < 60 ? [0, 'just now'] : s < 3600 ? [Math.round(s / 60), 'min'] : s < 86400 ? [Math.round(s / 3600), 'hour'] : s < 86400 * 30 ? [Math.round(s / 86400), 'day'] : [Math.round(s / 86400 / 30), 'month'];
  if (!n) return 'just now';
  return `${n} ${u}${n > 1 && u !== 'min' ? 's' : ''} ago`;
}

/**
 * Unfolds a folded group first (in place, so nothing else moves). `push` keeps the Inspector's back stack;
 * `fly` moves the camera (for search results, which may be off-screen).
 */
export function select(view: View, graph: ArchGraph, id: string, push = true, fly = false) {
  const node = graph.nodes.find(n => n.id === id);
  const s = ui.get();
  const history = push && s.selected && s.selected !== id ? [...s.history, s.selected].slice(-30) : s.history;
  const group = node && view.nodes.find(n => n.members?.includes(id))?.group;
  if (group) {
    const c = new Set(s.collapsed); c.delete(group);
    ui.set({ collapsed: c, selected: id, path: null, spot: null, history, focusTick: s.focusTick + (fly ? 1 : 0) });
  } else ui.set({ selected: displayIdOf(view, id) ?? id, path: null, spot: null, history, focusTick: s.focusTick + (fly ? 1 : 0) });
}
export function selectGroupId(gid: string, push = true) {
  const s = ui.get(), id = 'group:' + gid;
  ui.set({ selected: s.selected === id ? null : id, path: null, spot: null, history: push && s.selected && s.selected !== id ? [...s.history, s.selected] : s.history });
}
export function back() {
  const s = ui.get(), prev = s.history[s.history.length - 1];
  ui.set({ selected: prev ?? null, history: s.history.slice(0, -1), spot: null });
}

export function useWindowSize() {
  const get = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [s, set] = useState(get);
  useEffect(() => { const on = () => set(get()); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  return s;
}
export function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', down); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', down); window.removeEventListener('keydown', key); };
  }, [open, close, ref]);
}
