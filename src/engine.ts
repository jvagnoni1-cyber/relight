// Glue between the store, the WebGL renderer and the depth model. Lives outside React.
import { Renderer } from './gl/renderer';
import { defaultCamera, defaultDoc, defaultScene, store } from './state/store';
import type { DepthStatus, ProjectFile } from './state/types';
import { sha256Hex } from './util/hash';
import { estimateDepth, MODELS, resolveModel } from './depth/depthModel';
import { getCachedDepth, putCachedDepth } from './depth/depthCache';
import { nearnessToMetres } from './util/camera';

let renderer: Renderer | null = null;
let pendingProject: ProjectFile | null = null;
let depthRun = 0;
export let modelId = localStorage.getItem('relight.model') ?? MODELS[0].id;

export const getRenderer = () => renderer;

export function attachCanvas(canvas: HTMLCanvasElement): Renderer {
  if (renderer) return renderer;
  renderer = new Renderer(canvas);
  renderer.setState(store.doc, store.ui);
  store.subscribe(() => renderer!.setState(store.doc, store.ui));
  // Expose for diagnostics and automated acceptance checks.
  (window as unknown as { relight: unknown }).relight = { store, renderer, focusAt, runDepth };
  return renderer;
}

const setDepth = (d: DepthStatus) => {
  store.setUI({ depth: d });
  if ((d.state === 'ready' || d.state === 'fallback') && autoSubject) void pickSubject();
};

/** Set by opening a new photo: once its depth is known, the subject is placed automatically. */
let autoSubject = false;

/**
 * Pick a subject for a fresh photo: the nearest solid region, favouring the centre. Samples a coarse grid
 * of the depth map (a few hundred reads, not a per-pixel loop) and scores each point by the *minimum*
 * nearness of its neighbours, so thin things (wires, net strands, hair) in front of a far background lose.
 */
async function pickSubject() {
  autoSubject = false;
  const r = renderer;
  if (!r) return;
  // let the renderer draw with the new depth first (until then it still holds the placeholder)
  const frame = () => new Promise((res) => requestAnimationFrame(res));
  for (let i = 0; i < 3; i++) await frame();
  for (let i = 0; i < 120 && r.depthAt(0.5, 0.5) === null; i++) await frame();
  if (!store.ui.image) return;
  const G = 15;
  const near: number[] = [];
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) near.push(r.depthAt((i + 0.5) / G, (j + 0.5) / G) ?? 0);
  let best = { score: -Infinity, u: 0.5, v: 0.45 };
  for (let j = 1; j < G - 1; j++)
    for (let i = 1; i < G - 1; i++) {
      let m = Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) m = Math.min(m, near[(j + dj) * G + i + di]);
      const u = (i + 0.5) / G, v = (j + 0.5) / G;
      const score = m - 0.5 * Math.hypot(u - 0.5, (v - 0.45) * 1.2);
      if (score > best.score) best = { score, u, v };
    }
  const n = r.depthAt(best.u, best.v);
  if (n === null) return;
  const c = store.doc.camera;
  const focusDistance = Math.max(0.3, Math.min(200, +nearnessToMetres(n, c.nearDistance, c.farDistance).toFixed(3)));
  const d = store.doc;
  store.replaceDoc({ ...d, camera: { ...d.camera, focusDistance }, scene: { ...d.scene, subject: { u: +best.u.toFixed(4), v: +best.v.toFixed(4) } } }, true);
}

export async function openImageFile(file: File | Blob, name = (file as File).name ?? 'image') {
  if (!renderer) return;
  store.setUI({ busy: 'Loading image…' });
  try {
    const buf = await file.arrayBuffer();
    const hash = await sha256Hex(buf);
    const bitmap = await createImageBitmap(new Blob([buf], { type: file.type }), { imageOrientation: 'from-image' });
    renderer.setImage(bitmap);
    const info = { name, hash, width: bitmap.width, height: bitmap.height };
    bitmap.close();
    const keep = store.ui.image != null; // keep lights/camera when swapping photos
    autoSubject = true;
    if (pendingProject && pendingProject.image.hash === hash) {
      applyProject(pendingProject);
      pendingProject = null;
      store.setUI({ toast: 'Project applied to the matching image.' });
    } else if (!keep) {
      store.replaceDoc({ ...defaultDoc() }, true);
    }
    store.setUI({
      image: info,
      busy: null,
      selectedId: store.doc.lights[0]?.id ?? null,
      depth: { state: 'running', message: 'Estimating depth…' },
    });
    void runDepth();
  } catch (e) {
    console.error(e);
    store.setUI({ busy: null, toast: 'Could not open image: ' + (e as Error).message });
  }
}

export function setModel(id: string) {
  modelId = id;
  localStorage.setItem('relight.model', id);
  void runDepth();
}

/** Depth for the current image: IndexedDB cache, else the ONNX model, else the fallback guess. */
export async function runDepth(force = false) {
  const r = renderer;
  const img = store.ui.image;
  if (!r || !img) return;
  const run = ++depthRun;
  const model = resolveModel(modelId);
  const key = `${img.hash}|${model.id}`;
  if (!force) {
    const cached = await getCachedDepth(key);
    if (run !== depthRun) return;
    if (cached) {
      r.setDepthData(cached.data, cached.w, cached.h);
      setDepth({ state: 'ready', message: `Depth from cache (${cached.w}×${cached.h})`, source: 'cache' });
      return;
    }
  }
  setDepth({ state: 'loading-model', message: 'Preparing depth model…' });
  try {
    const res = await estimateDepth({
      model,
      imageW: img.width,
      imageH: img.height,
      makeInput: (w, h) => r.modelInput(w, h),
      onStatus: (message, progress) => run === depthRun && setDepth({ state: progress === undefined ? 'running' : 'loading-model', message, progress }),
    });
    if (run !== depthRun || store.ui.image?.hash !== img.hash) return;
    r.setDepthData(res.data, res.w, res.h);
    setDepth({
      state: 'ready',
      message: `Depth Anything V2 · ${res.w}×${res.h} · ${res.ep} · ${(res.ms / 1000).toFixed(1)} s`,
      source: 'model',
    });
    void putCachedDepth(key, { w: res.w, h: res.h, data: res.data });
  } catch (e) {
    if (run !== depthRun) return;
    console.warn('Depth model unavailable:', e);
    r.useFallbackDepth();
    setDepth({
      state: 'fallback',
      message: `Depth model unavailable (${(e as Error).message}). Using a rough top-to-bottom depth guess; load a depth map for better results.`,
      source: 'fallback',
    });
  }
}

export async function loadDepthMapFile(file: File, invert: boolean) {
  if (!renderer || !store.ui.image) return;
  depthRun++;
  const bmp = await createImageBitmap(file);
  renderer.setDepthImage(bmp, invert);
  bmp.close();
  setDepth({ state: 'ready', message: `Depth map from ${file.name}`, source: 'file' });
}

/** Click on the photo: that point becomes the subject the lights are arranged around, and the focus point. */
export function focusAt(u: number, v: number): number | null {
  if (!renderer) return null;
  const n = renderer.depthAt(u, v);
  if (n === null) return null;
  const c = store.doc.camera;
  const m = nearnessToMetres(n, c.nearDistance, c.farDistance);
  const focusDistance = Math.max(0.3, Math.min(200, +m.toFixed(3)));
  store.update((d) => ({
    ...d,
    camera: { ...d.camera, focusDistance },
    scene: { ...d.scene, subject: { u: +u.toFixed(4), v: +v.toFixed(4) } },
  }));
  store.commit();
  store.setUI({ toast: `Subject set · focus ${focusDistance < 10 ? focusDistance.toFixed(2) : focusDistance.toFixed(0)} m` });
  return focusDistance;
}

// ------------------------------------------------------------------ project files

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const baseName = () => (store.ui.image?.name ?? 'relight').replace(/\.[^.]+$/, '');

export function saveProject() {
  const img = store.ui.image;
  if (!img) return;
  const p: ProjectFile = { app: 'relight', version: 2, image: img, ...store.doc };
  download(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), `${baseName()}.relight.json`);
}

function applyProject(p: ProjectFile) {
  autoSubject = false;
  store.replaceDoc({
    lights: p.lights.map((l) => ({ ...l })),
    camera: { ...defaultCamera(), ...p.camera },
    scene: { ...defaultScene(), ...p.scene },
  });
  store.setUI({ selectedId: p.lights[0]?.id ?? null });
}

export async function loadProjectFile(file: File) {
  try {
    const p = JSON.parse(await file.text()) as ProjectFile;
    if (p.app !== 'relight' || !Array.isArray(p.lights)) throw new Error('not a Relight project');
    if (p.version !== 2) throw new Error('made with an older version of Relight');
    const img = store.ui.image;
    if (img && img.hash === p.image.hash) {
      applyProject(p);
      store.setUI({ toast: 'Project loaded.' });
    } else {
      pendingProject = p;
      store.setUI({
        toast: `This project belongs to "${p.image.name}" (${p.image.width}×${p.image.height}). Open that photo and it will be applied.`,
      });
    }
  } catch (e) {
    store.setUI({ toast: 'Could not load project: ' + (e as Error).message });
  }
}

export async function exportPNG() {
  if (!renderer || !store.ui.image) return;
  const { w, h, limited } = renderer.exportSize();
  store.setUI({ busy: `Rendering ${w}×${h}…` });
  await new Promise((r) => setTimeout(r, 30)); // let the busy indicator paint
  try {
    const blob = await renderer.exportPNG(store.doc);
    download(blob, `${baseName()}-relit.png`);
    store.setUI({ toast: `Exported ${w}×${h} PNG${limited ? ' (reduced to the GPU size limit)' : ''}.` });
  } catch (e) {
    console.error(e);
    store.setUI({ toast: 'Export failed: ' + (e as Error).message });
  } finally {
    store.setUI({ busy: null });
  }
}
