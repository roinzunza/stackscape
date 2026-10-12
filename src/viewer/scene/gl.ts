// GPU building blocks shared by the looks: each connection kind is one instanced draw, and a layout transition is one uniform (uP).
import * as THREE from 'three';

export interface SharedUniforms {
  uP: THREE.IUniform<number>;        // layout transition progress 0..1
  uTime: THREE.IUniform<number>;     // flow clock (slowed for prefers-reduced-motion)
  uFade: THREE.IUniform<number>;     // fade-in 0..1 (first paint, new look)
  uPx: THREE.IUniform<number>;       // pixels per world unit at distance 1 (perspective) or absolute (ortho)
  uOrtho: THREE.IUniform<number>;
}
export const sharedUniforms = (): SharedUniforms => ({ uP: { value: 1 }, uTime: { value: 0 }, uFade: { value: 1 }, uPx: { value: 400 }, uOrtho: { value: 0 } });

/** Quadratic arcs; aLift separates parallel arcs between the same pair. */
export const ARC = /* glsl */`
uniform float uP; uniform float uY; uniform float uPlugY; uniform float uLift0; uniform float uLiftK;
attribute vec3 aA0; attribute vec3 aB0; attribute vec3 aA1; attribute vec3 aB1; attribute float aLift; attribute float aPlug;
void arcEnds(out vec3 a, out vec3 b, out vec3 m) {
  a = mix(aA0, aA1, uP); b = mix(aB0, aB1, uP); a.y = mix(uY, uPlugY, aPlug); b.y = a.y;      // bundle pipes end on their plugs
  m = (a + b) * 0.5; m.y += aLift * (uLift0 + uLiftK * distance(a, b));
}
vec3 arcAt(vec3 a, vec3 b, vec3 m, float t) { return mix(mix(a, m, t), mix(m, b, t), t); }
vec3 arcTan(vec3 a, vec3 b, vec3 m, float t) { return mix(m - a, b - m, t); }
`;

export function patch<M extends THREE.Material>(mat: M, key: string, uniforms: Record<string, THREE.IUniform>,
  vert: { head: string; chunks: Record<string, string> }, frag?: { head: string; chunks: Record<string, string> }): M {
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + vert.head);
    for (const [k, v] of Object.entries(vert.chunks)) sh.vertexShader = sh.vertexShader.replace(`#include <${k}>`, v);
    if (frag) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + frag.head);
      for (const [k, v] of Object.entries(frag.chunks)) sh.fragmentShader = sh.fragmentShader.replace(`#include <${k}>`, v);
    }
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}
/** Shadow depth material that displaces vertices like the visible one. */
export const depthFor = (key: string, uniforms: Record<string, THREE.IUniform>, head: string, beginVertex: string) =>
  patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), key + ':depth', uniforms, { head, chunks: { begin_vertex: beginVertex } });

export const COLOR_FRAG = { head: 'varying vec3 vCol;', chunks: { color_fragment: '#include <color_fragment>\ndiffuseColor.rgb *= vCol;' } };

/** A unit tube along x = t in [0, 1]; y/z hold the ring direction (cos, sin). */
export function tubeTemplate(seg: number, rad: number) {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= seg; i++) for (let j = 0; j <= rad; j++) { const a = (j / rad) * Math.PI * 2; pos.push(i / seg, Math.cos(a), Math.sin(a)); }
  for (let i = 0; i < seg; i++) for (let j = 0; j < rad; j++) {
    const a = i * (rad + 1) + j, b = a + rad + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((v, k) => (k % 3 ? v : 0)), 3));
  g.setIndex(idx);
  return g;
}
export function lineTemplate(seg: number) {
  const pos: number[] = [];
  for (let i = 0; i < seg; i++) pos.push(i / seg, 0, 0, (i + 1) / seg, 0, 0);
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); return g;
}
/** count comets x trail points: x = trail index, y = comet index. */
export function cometTemplate(count: number, trail: number) {
  const pos: number[] = [];
  for (let c = 0; c < count; c++) for (let k = 0; k < trail; k++) pos.push(k, c, 0);
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); return g;
}
export function asTemplate(src: THREE.BufferGeometry) {
  const g = new THREE.InstancedBufferGeometry();
  g.index = src.index;
  for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
  return g;
}
export function instanceAttrs(g: THREE.InstancedBufferGeometry, n: number, spec: Record<string, number>) {
  const out: Record<string, THREE.InstancedBufferAttribute> = {};
  for (const [k, size] of Object.entries(spec)) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * size), size);
    g.setAttribute(k, a); out[k] = a;
  }
  g.instanceCount = n;
  return out;
}

export function pointScale(camera: THREE.Camera, heightPx: number) {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const c = camera as THREE.OrthographicCamera; return { px: heightPx / ((c.top - c.bottom) / c.zoom), ortho: 1 };
  }
  const c = camera as THREE.PerspectiveCamera; return { px: heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)), ortho: 0 };
}
