// Tiny external store (no dependency): React subscribes with useSyncExternalStore.
import { useSyncExternalStore } from 'react';
import type { NodeKind } from '../../shared/graph.ts';
import type { Look, Scheme } from './theme.ts';
import type { GroupBy } from '../model/grouping.ts';

import type { Transfer } from '../model/playback.ts';

export interface Anchor {
  transfer: Transfer;
  from?: string;
  to?: string;
  pinned: boolean;
  element?: HTMLDivElement | null;
}
export interface Playback {
  spot: Spot;
  anchors: Anchor[];
  clock: { t:number };
  frame: string;
  inspect: (anchor:Anchor) => void;
}
export interface UIState {
  minimap:boolean;
  tool: 'lab'|'service'|'ask'|null;
  entryId: string;
  serviceId: string;
  explorer: boolean;
  flowPanel: boolean;
  playback: Playback | null;
  selected: string | null;          // display node id
  hovered: string | null;            // a node id, or 'bundle:…' for a pipe
  hoverGroup: string | null;         // tab under the pointer (a shelf also shows its edges)
  traceMode: boolean;
  traceFrom: string | null;
  path: string[] | null;
  view: '3d' | '2d';
  look: Look;
  scheme: Scheme;
  hiddenKinds: Set<NodeKind>;
  showDeploy: boolean;
  lowConfidence: boolean;           // show edges below 0.6 confidence
  collapsed: Set<string>;
  flow: boolean;                    // animated request flow
  focusTick: number;                // bump to re-run camera focus
  fitTick: number;
  search: string;
  /** Screen space the floating panels cover; the camera frames the map in what's left. */
  insets: { l: number; r: number; t: number; b: number };
  /** A shown finding (pinned until clicked again or Esc) and a hovered request-flow column. */
  spot: Spot | null;
  hoverSpot: Spot | null;
  history: string[];
  /** Docked on wide screens, a drawer on narrow ones. */
  outlineOpen: boolean;
  hiddenGroups: Set<string>;
  groupBy: GroupBy;
}
/** Nodes and edges to isolate on the map (a finding, a flow column). */
export interface Spot { key: string; nodes: string[]; edges: string[] }

type Listener = () => void;
export function createStore<T extends object>(init: T) {
  let state = init; const ls = new Set<Listener>();
  return {
    get: () => state,
    set(patch: Partial<T> | ((s: T) => Partial<T>)) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p }; ls.forEach(l => l());
    },
    subscribe(l: Listener) { ls.add(l); return () => ls.delete(l); },
  };
}

export const ui = createStore<UIState>({
  minimap:false, tool:null,entryId:'',serviceId:'', explorer: false, flowPanel: false, playback: null, selected: null, hovered: null, hoverGroup: null, traceMode: false, traceFrom: null, path: null, view: '3d', look: 'clay', scheme: 'light',
  hiddenKinds: new Set(), showDeploy: false, lowConfidence: true, collapsed: new Set(), flow: true,
  focusTick: 0, fitTick: 0, search: '',
  insets: { l: 0, r: 0, t: 0, b: 0 }, spot: null, hoverSpot: null, history: [],
  outlineOpen: typeof window === 'undefined' || window.innerWidth >= 1100, hiddenGroups: new Set(), groupBy: 'service',
});

export function useUI<K>(sel: (s: UIState) => K): K {
  return useSyncExternalStore(ui.subscribe, () => sel(ui.get()), () => sel(ui.get()));
}
