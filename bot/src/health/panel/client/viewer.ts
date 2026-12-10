// The Designs screen's 3D view (docs/dev/design.md "The 3D view"): three.js (the module boot.ts loads when Designs first
// opens, health/panel/vendor.ts serves it) draws a design's view data: one instanced mesh per kind of block (the
// boxes of its shape as one geometry, its colour), the site work tinted, the kept ground dim and see-through, the dug
// cells and what changed as line boxes. Drawn only when something changed (a drag, a toggle, the layer slider), never
// in a loop. Orbit with one finger or the left button, zoom with a pinch or the wheel, pan with two fingers or the right
// button (or shift). The pure half (what shows) is scene.ts. With the device's "game textures" switch on and an atlas in
// the view (decision 0061 addendum 2), a kind with faces in it is drawn white under its tiles (nearest texels, no
// mipmaps, the see-through texels cut by an alpha test), the rest in their colours.
import type { DesignView } from '../shared.ts';
import type { El, Ev } from './dom.ts';
import { boxGeometry, boxUv, cellEdges, focusBox, mix, sceneCells, type SceneOpts } from './scene.ts';

// ---- the slice of three.js this file uses (three ships no types; these are its documented shapes) ----
interface V3 {
  x: number;
  y: number;
  z: number;
  set(x: number, y: number, z: number): V3;
}
interface Obj3 {
  position: V3;
  visible: boolean;
  add(o: Obj3): void;
  remove(o: Obj3): void;
}
interface Disposable {
  dispose(): void;
}
interface Geo extends Disposable {
  setAttribute(name: string, a: unknown): void;
}
interface Mat extends Disposable {
  color: { setHex(c: number): void };
}
interface IMesh extends Obj3 {
  count: number;
  instanceMatrix: { needsUpdate: boolean };
  setMatrixAt(i: number, m: unknown): void;
  computeBoundingSphere?(): void;
  frustumCulled: boolean;
}
interface Cam extends Obj3 {
  aspect: number;
  near: number;
  far: number;
  updateProjectionMatrix(): void;
  lookAt(x: number, y: number, z: number): void;
}
interface Renderer extends Disposable {
  setPixelRatio(r: number): void;
  setSize(w: number, h: number, style?: boolean): void;
  render(s: unknown, c: unknown): void;
  setClearColor(c: number, a: number): void;
}
interface Tex extends Disposable {
  magFilter: unknown;
  minFilter: unknown;
  generateMipmaps: boolean;
  flipY: boolean;
  colorSpace: unknown;
  needsUpdate: boolean;
}
interface M4 {
  makeTranslation(x: number, y: number, z: number): M4;
}
/** The constructors used (`import * as THREE from three.module.js`). */
export interface ThreeLike {
  Scene: new () => Obj3;
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => Cam;
  WebGLRenderer: new (o: { canvas: unknown; antialias: boolean; alpha: boolean }) => Renderer;
  BufferGeometry: new () => Geo;
  BufferAttribute: new (a: Float32Array, n: number) => unknown;
  MeshLambertMaterial: new (o: Record<string, unknown>) => Mat;
  LineBasicMaterial: new (o: Record<string, unknown>) => Mat;
  InstancedMesh: new (g: Geo, m: Mat, n: number) => IMesh;
  LineSegments: new (g: Geo, m: Mat) => Obj3;
  HemisphereLight: new (sky: number, ground: number, i: number) => Obj3;
  DirectionalLight: new (c: number, i: number) => Obj3;
  Matrix4: new () => M4;
  Texture: new (image: unknown) => Tex;
  NearestFilter: unknown;
  SRGBColorSpace: unknown;
}

export interface View3D {
  /** Show a view (its kinds, cells and what changed); keeps the camera when `keep` (another version of the same). */
  show(v: DesignView, o: SceneOpts, keep?: boolean): void;
  /** Show the same view with other switches or another layer cut. */
  set(o: SceneOpts): void;
  /** The next view's atlas image (loaded), or null: the colours alone; show() or set() draws with it. */
  texture(img: unknown): void;
  /** The canvas changed size (the screen resized, the view opened). */
  resize(): void;
  dispose(): void;
}

const SITE_TINT = 0xffc861;
const GROUND_DIM = 0x8a8f98;
const COLOURS = { dig: 0x9fd3ff, added: 0x2fd47a, removed: 0xff5a4e, changed: 0xffb020, mark: 0xff3df0 };

export function createView3D(T: ThreeLike, canvas: El, raf: (fn: () => void) => unknown, dpr: number): View3D {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, dpr || 1));
  renderer.setClearColor(0x000000, 0);
  const scene = new T.Scene();
  const cam = new T.PerspectiveCamera(45, 1, 0.1, 2000);
  const sky = new T.HemisphereLight(0xffffff, 0x50505a, 1.6);
  const sun = new T.DirectionalLight(0xffffff, 1.6);
  sun.position.set(0.6, 1, 0.35);
  scene.add(sky);
  scene.add(sun);
  let parts: Obj3[] = [];
  const own: Disposable[] = [];
  let view: DesignView | undefined;
  let atlas: Tex | null = null;
  // the orbit: the point looked at, the distance, the turn round y and the height angle
  const at = { x: 0, y: 0, z: 0 };
  let dist = 30;
  let yaw = Math.PI / 4;
  let pitch = 0.6;
  let queued = false;
  const draw = (): void => {
    if (queued) return;
    queued = true;
    raf(() => {
      queued = false;
      const c = Math.cos(pitch);
      cam.position.set(at.x + dist * c * Math.sin(yaw), at.y + dist * Math.sin(pitch), at.z + dist * c * Math.cos(yaw));
      cam.lookAt(at.x, at.y, at.z);
      renderer.render(scene, cam);
    });
  };
  const clear = (): void => {
    for (const p of parts) scene.remove(p);
    parts = [];
    for (const d of own.splice(0)) d.dispose();
  };
  const geometry = (pos: Float32Array, nrm?: Float32Array): Geo => {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    if (nrm) g.setAttribute('normal', new T.BufferAttribute(nrm, 3));
    own.push(g);
    return g;
  };
  const lines = (pos: Float32Array, colour: number, opacity: number): void => {
    if (!pos.length) return;
    const m = new T.LineBasicMaterial({ color: colour, transparent: opacity < 1, opacity, depthWrite: false });
    own.push(m);
    const l = new T.LineSegments(geometry(pos), m);
    scene.add(l);
    parts.push(l);
  };
  const build = (o: SceneOpts): void => {
    clear();
    const v = view;
    if (!v) return draw();
    const shapes = new Map<number, Geo>();
    const m4 = new T.Matrix4();
    // Track DG6: a tapped bill row's kinds stand out (outlined), the rest of the design faint
    const marked = o.mark?.length ? new Set(o.mark) : null;
    for (const kc of sceneCells(v, o)) {
      const k = v.kinds[kc.kind];
      if (!k?.b.length || !kc.cells.length) continue;
      const faces = atlas && v.tex ? v.tex.faces[kc.kind] : null;
      let g = shapes.get(kc.kind);
      if (!g) {
        const b = boxGeometry(k.b);
        g = geometry(b.pos, b.nrm);
        if (faces && v.tex) g.setAttribute('uv', new T.BufferAttribute(boxUv(k.b, faces, v.tex.cols, v.tex.rows), 2));
        shapes.set(kc.kind, g);
      }
      const ground = kc.part === 2;
      const base = faces ? 0xffffff : k.c;
      const colour = kc.part === 1 ? mix(base, SITE_TINT, 0.4) : ground ? mix(base, GROUND_DIM, 0.35) : base;
      const faint = !!marked && !ground && !marked.has(kc.kind);
      const see = ground || k.t === 1 || faint;
      const mat = new T.MeshLambertMaterial(
        faces
          ? { map: atlas, color: colour, alphaTest: see ? 0.05 : 0.5, transparent: see, opacity: ground ? 0.3 : faint ? 0.12 : 1, depthWrite: !see } // glass's texels say how clear it is
          : { color: colour, transparent: see, opacity: ground ? 0.3 : faint ? 0.12 : see ? 0.55 : 1, depthWrite: !see },
      );
      if (marked?.has(kc.kind) && !ground) lines(cellEdges(kc.cells, 3, o.cut, 0.03), COLOURS.mark, 1);
      own.push(mat);
      const n = kc.cells.length / 3;
      const mesh = new T.InstancedMesh(g, mat, n);
      for (let i = 0; i < n; i++) mesh.setMatrixAt(i, m4.makeTranslation(kc.cells[i * 3]!, kc.cells[i * 3 + 1]!, kc.cells[i * 3 + 2]!));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      scene.add(mesh);
      parts.push(mesh);
    }
    if (o.site) lines(cellEdges(v.digs, 3, o.cut, 0.01), COLOURS.dig, 0.45);
    if (o.changes && v.diff) {
      lines(cellEdges(v.diff.added, 3, o.cut), COLOURS.added, 1);
      lines(cellEdges(v.diff.changed, 3, o.cut), COLOURS.changed, 1);
      lines(cellEdges(v.diff.removed, 4, o.cut, 0.06), COLOURS.removed, 1);
    }
    draw();
  };

  // ---- the orbit, by touch and mouse (pointer events)
  const ptrs = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  let mid = { x: 0, y: 0 };
  const two = (): { d: number; m: { x: number; y: number } } => {
    const [a, b] = [...ptrs.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };
  const pan = (dx: number, dy: number): void => {
    const s = (dist * 0.0018) / Math.max(0.5, Math.min(2, dpr || 1));
    // the camera's right is (cos yaw, 0, -sin yaw); its up on the ground plane moves along y
    at.x -= dx * s * Math.cos(yaw);
    at.z += dx * s * Math.sin(yaw);
    at.y += dy * s;
  };
  const zoom = (f: number): void => {
    dist = Math.max(3, Math.min(400, dist * f));
  };
  let panning = false;
  canvas.addEventListener('pointerdown', (e?: Ev) => {
    if (e?.pointerId === undefined) return;
    canvas.setPointerCapture?.(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX ?? 0, y: e.clientY ?? 0 });
    panning = e.button === 2 || e.shiftKey === true;
    if (ptrs.size === 2) ({ d: pinch, m: mid } = two());
    e.preventDefault?.();
  });
  canvas.addEventListener('pointermove', (e?: Ev) => {
    if (e?.pointerId === undefined) return;
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const x = e.clientX ?? 0;
    const y = e.clientY ?? 0;
    if (ptrs.size === 1) {
      if (panning) pan(x - p.x, y - p.y);
      else {
        yaw -= (x - p.x) * 0.008;
        pitch = Math.max(-1.2, Math.min(1.45, pitch + (y - p.y) * 0.006));
      }
    }
    p.x = x;
    p.y = y;
    if (ptrs.size === 2) {
      const t = two();
      if (pinch > 0 && t.d > 0) zoom(pinch / t.d);
      pan(t.m.x - mid.x, t.m.y - mid.y);
      pinch = t.d;
      mid = t.m;
    }
    draw();
  });
  const up = (e?: Ev): void => {
    if (e?.pointerId !== undefined) ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = 0;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', (e?: Ev) => e?.preventDefault?.());
  canvas.addEventListener(
    'wheel',
    (e?: Ev) => {
      e?.preventDefault?.();
      zoom(Math.exp((e?.deltaY ?? 0) * 0.0012));
      draw();
    },
    { passive: false },
  );

  const resize = (): void => {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
    draw();
  };

  return {
    show(v, o, keep) {
      view = v;
      if (!keep) {
        const [x1, y1, z1, x2, y2, z2] = focusBox(v);
        at.x = (x1 + x2) / 2;
        at.y = (y1 + y2) / 2;
        at.z = (z1 + z2) / 2;
        dist = Math.max(8, Math.hypot(x2 - x1, y2 - y1, z2 - z1) * 1.35);
        yaw = Math.PI / 4;
        pitch = 0.55;
      }
      cam.far = Math.max(200, dist * 8 + Math.hypot(...v.size) * 2);
      resize();
      build(o);
    },
    set: build,
    texture(img) {
      atlas?.dispose();
      atlas = null;
      if (img) {
        const t = new T.Texture(img);
        t.magFilter = T.NearestFilter;
        t.minFilter = T.NearestFilter;
        t.generateMipmaps = false;
        t.flipY = false;
        t.colorSpace = T.SRGBColorSpace;
        t.needsUpdate = true;
        atlas = t;
      }
    },
    resize,
    dispose() {
      clear();
      atlas?.dispose();
      atlas = null;
      renderer.dispose();
    },
  };
}
