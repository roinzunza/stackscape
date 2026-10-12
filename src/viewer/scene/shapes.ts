// Node geometry per look at size 1, base at y = 0; one geometry per kind so each kind is one InstancedMesh.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type ShapeSet = Record<string, () => THREE.BufferGeometry>;

/** `aTint` = 1 marks parts drawn in the look's accent (the phone's screen). */
function parts(...ps: [THREE.BufferGeometry, number?][]) {
  const gs = ps.map(([g, tint = 0]) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k);
    n.setAttribute('aTint', new THREE.Float32BufferAttribute(new Float32Array(n.attributes.position.count).fill(tint), 1));
    return n;
  });
  return mergeGeometries(gs)!;
}
const up = (g: THREE.BufferGeometry, y: number) => g.translate(0, y, 0);

export const CLAY_SHAPES: ShapeSet = {
  client: () => parts(
    [up(new RoundedBoxGeometry(1, 1.8, 0.34, 3, 0.14), 0.9)],
    [new RoundedBoxGeometry(0.78, 1.4, 0.05, 2, 0.04).translate(0, 0.95, 0.17), 1],
  ).rotateY(0.5),
  service: () => parts([up(new RoundedBoxGeometry(1.5, 1.5, 1.5, 3, 0.3), 0.75)]),
  worker: () => parts([up(new RoundedBoxGeometry(1.25, 1.0, 1.25, 3, 0.26), 0.5)]),
  database: () => parts(...[0, 1, 2].map(k => [up(new THREE.CylinderGeometry(0.68, 0.68, 0.4, 24), 0.22 + k * 0.48)] as [THREE.BufferGeometry])),
  cache: () => parts([up(new THREE.CylinderGeometry(0.8, 0.8, 0.42, 24), 0.21)], [up(new THREE.CylinderGeometry(0.5, 0.5, 0.2, 24), 0.5)]),
  queue: () => parts([up(new THREE.CapsuleGeometry(0.34, 1.1, 4, 12).rotateZ(Math.PI / 2), 0.34)]),
  storage: () => parts([up(new THREE.CylinderGeometry(0.75, 0.55, 1, 24), 0.5)]),
  function: () => parts([up(new THREE.ConeGeometry(0.85, 1.5, 4).rotateY(Math.PI / 4), 0.75)]),
  edge: () => parts([up(new THREE.CylinderGeometry(0.9, 0.9, 0.6, 6), 0.3)]),
  external: () => parts([up(new THREE.SphereGeometry(0.45, 20, 14), 0.45)]),
  pipeline: () => parts([up(new THREE.TorusGeometry(0.5, 0.16, 8, 20).rotateX(Math.PI / 2), 0.16)]),
  cluster: () => parts([up(new RoundedBoxGeometry(2.2, 1.2, 2.2, 3, 0.32), 0.6)]),
};
export const CLAY_LABEL_Y: Record<string, number> = { client: 2.1, external: 1.05, cache: 1.1, pipeline: 0.8, queue: 1.1, cluster: 1.9 };   // others: 1.7

const flat = (s: THREE.Shape) => new THREE.ShapeGeometry(s, 32).rotateX(-Math.PI / 2);
const rect = (w: number, d: number) => { const s = new THREE.Shape(); s.moveTo(-w / 2, -d / 2); s.lineTo(w / 2, -d / 2); s.lineTo(w / 2, d / 2); s.lineTo(-w / 2, d / 2); return s; };
const circ = (r: number, a0 = 0, a1 = Math.PI * 2, wedge = false) => { const s = new THREE.Shape(); if (wedge) s.moveTo(0, 0); s.absarc(0, 0, r, a0, a1, false); if (wedge) s.lineTo(0, 0); return s; };
const tri = (r: number) => { const s = new THREE.Shape(); for (let k = 0; k < 3; k++) { const a = Math.PI / 2 + k * Math.PI * 2 / 3; if (k) s.lineTo(Math.cos(a) * r, Math.sin(a) * r); else s.moveTo(Math.cos(a) * r, Math.sin(a) * r); } return s; };
const ring = (r: number, w: number) => { const s = circ(r); s.holes.push(new THREE.Path().absarc(0, 0, r - w, 0, Math.PI * 2, true)); return s; };

export const BAUHAUS_SHAPES: ShapeSet = {
  client: () => flat(circ(0.8)),
  edge: () => flat(circ(1.1, 0, Math.PI, true)),
  function: () => flat(tri(1.1)),
  service: () => flat(rect(1.7, 1.7)),
  worker: () => flat(rect(1.25, 1.25)).rotateY(Math.PI / 4),
  database: () => flat(circ(0.85)),
  cache: () => flat(ring(0.8, 0.28)),
  queue: () => flat(rect(2.1, 0.6)),
  storage: () => flat(circ(1.3, 0, Math.PI / 2, true)),
  external: () => flat(circ(0.7)),
  'external-hook': () => flat(rect(1.3, 1.3)),                      // a third party that calls us (webhooks)
  pipeline: () => flat(rect(1.2, 0.4)),
  cluster: () => flat(rect(2.6, 2.6)),
};
export const BAUHAUS_PIECES = {
  block: () => flat(rect(1, 1)),
  round: () => flat(circ(0.5)),
};
