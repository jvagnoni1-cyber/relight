// Glue between the store, the WebGL renderer and the depth model. Lives outside React.
import { Renderer } from './gl/renderer';
import { defaultCamera, defaultDoc, defaultScene, store } from './state/store';
import type { Camera, Candidate, DepthStatus, ProjectFile, ShotInfo } from './state/types';
import { sha256Hex } from './util/hash';
import { estimateDepth, MODELS, resolveModel } from './depth/depthModel';
import { getCachedDepth, putCachedDepth } from './depth/depthCache';
import { fstopFromNumber, ISO_VALUES, isoIndex, nearnessToMetres, shutterFromSeconds } from './util/camera';
import { readShot } from './scene/exif';
import { detect, type Detection } from './scene/detect';
import { blackShare, calibrate, findWater, isBlack, readCandidates, type Grid } from './scene/read';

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
  (window as unknown as { relight: unknown }).relight = { store, renderer, focusAt, runDepth, chooseSubject };
  return renderer;
}

const setDepth = (d: DepthStatus) => {
  store.setUI({ depth: d });
  if ((d.state === 'ready' || d.state === 'fallback') && autoSubject) void pickSubject();
};

/** Set by opening a new photo: once its depth is known, the subject and scale are worked out automatically. */
let autoSubject = false;
let lastGrid: Grid | null = null;
let detections: Promise<Detection[]> = Promise.resolve([]);

const round3 = (v: number) => +v.toFixed(3);
const clampFocus = (m: number) => Math.max(0.3, Math.min(500, round3(m)));

/** Work out what the photo is of, then set the focus, the scene's real scale and the size of the lighting set. */
async function pickSubject() {
  autoSubject = false;
  const r = renderer;
  const hash = store.ui.image?.hash;
  if (!r || !hash) return;
  const found = await detections;
  if (store.ui.image?.hash !== hash) return;
  const grid = r.analyse(40);
  if (!grid) return;
  lastGrid = grid;
  const candidates = readCandidates(grid, found);
  store.replaceDoc({ ...store.doc, scene: { ...store.doc.scene, water: findWater(found) } }, true);
  store.setUI({ candidates });
  if (candidates[0]) chooseSubject(candidates[0], true);
  if (blackShare(grid) > 0.3) store.setUI({ toast: "Large parts of this photo are pure black. Lights can't bring out detail the camera didn't record." });
}

function warnIfBlack(u: number, v: number) {
  if (lastGrid && isBlack(lastGrid, u, v)) store.setUI({ toast: 'This spot is pure black in the photo, so there is almost nothing to light. Try a brighter one.' });
}

/** Make a detected object the subject. `fresh` = part of opening a photo, so it is not an undo step. */
export function chooseSubject(c: Candidate, fresh = false) {
  const r = renderer;
  const img = store.ui.image;
  const n = r?.depthAt(c.u, c.v);
  if (!img || n == null) return;
  const d = store.doc;
  const { near, far } = calibrate(c, n, d.camera.focalLength, img.height / img.width);
  const next = {
    ...d,
    camera: { ...d.camera, nearDistance: near, farDistance: far, focusDistance: clampFocus(nearnessToMetres(n, near, far)) },
    scene: { ...d.scene, subject: { u: round3(c.u), v: round3(c.v) }, lightScale: c.scale, shine: c.shine },
  };
  if (fresh) store.replaceDoc(next, true);
  else {
    store.update(() => next);
    warnIfBlack(c.u, c.v);
  }
}

/** The camera as it was when the photo was taken: from the file if it says, else common defaults. */
function shotCamera(shot: ShotInfo | null): Camera {
  const c = defaultCamera();
  if (shot?.shutter) c.shotShutterIndex = shutterFromSeconds(shot.shutter);
  if (shot?.fnumber) c.fstopIndex = c.baseFstopIndex = fstopFromNumber(shot.fnumber);
  if (shot?.iso) c.iso = c.shotIso = ISO_VALUES[isoIndex(shot.iso)];
  if (shot?.focal) c.focalLength = Math.max(14, Math.min(200, Math.round(shot.focal)));
  return c;
}

export async function openImageFile(file: File | Blob, name = (file as File).name ?? 'image') {
  if (!renderer) return;
  store.setUI({ busy: 'Loading image…' });
  try {
    const buf = await file.arrayBuffer();
    const hash = await sha256Hex(buf);
    const bitmap = await createImageBitmap(new Blob([buf], { type: file.type }), { imageOrientation: 'from-image' });
    renderer.setImage(bitmap);
    const shot = readShot(buf);
    detections = detect(bitmap);
    void detections.finally(() => bitmap.close());
    const info = { name, hash, width: bitmap.width, height: bitmap.height };
    const keep = store.ui.image != null; // keep lights/camera when swapping photos
    autoSubject = true;
    lastGrid = null;
    if (pendingProject && pendingProject.image.hash === hash) {
      applyProject(pendingProject);
      pendingProject = null;
      store.setUI({ toast: 'Project applied to the matching image.' });
    } else {
      const base = keep ? store.doc : defaultDoc();
      store.replaceDoc({ ...base, camera: shotCamera(shot) }, true);
    }
    store.setUI({
      image: info,
      busy: null,
      shot,
      candidates: [],
      showOriginal: false,
      view: 'final',
      selectedId: store.doc.lights[0]?.id ?? null,
      depth: { state: 'running', message: 'Reading the photo…' },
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
  setDepth({ state: 'loading-model', message: 'Reading the photo…' });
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
  const focusDistance = clampFocus(m);
  store.update((d) => ({
    ...d,
    camera: { ...d.camera, focusDistance },
    scene: { ...d.scene, subject: { u: +u.toFixed(4), v: +v.toFixed(4) } },
  }));
  store.commit();
  warnIfBlack(u, v);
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
  const p: ProjectFile = { app: 'relight', version: 3, image: img, ...store.doc };
  download(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), `${baseName()}.relight.json`);
}

function applyProject(p: ProjectFile) {
  autoSubject = false;
  store.replaceDoc({
    lights: p.lights.map((l) => ({ ...l, spread: l.spread ?? 180 })),
    camera: { ...defaultCamera(), ...p.camera },
    scene: { ...defaultScene(), ...p.scene },
  });
  store.setUI({ selectedId: p.lights[0]?.id ?? null });
}

export async function loadProjectFile(file: File) {
  try {
    const p = JSON.parse(await file.text()) as ProjectFile;
    if (p.app !== 'relight' || !Array.isArray(p.lights)) throw new Error('not a Relight setup');
    if ((p.version as number) === 2) {
      // v2 counted shutter speeds in full stops and used a different shape scale
      p.camera.shotShutterIndex *= 3;
      const { relief, normalSmoothing, ...rest } = p.scene;
      void relief, normalSmoothing;
      p.scene = rest as ProjectFile['scene'];
    } else if (p.version !== 3) throw new Error('made with a different version of Relight');
    const img = store.ui.image;
    if (img && img.hash === p.image.hash) {
      applyProject(p);
      store.setUI({ toast: 'Setup loaded.' });
    } else {
      pendingProject = p;
      store.setUI({
        toast: `This setup belongs to "${p.image.name}" (${p.image.width}×${p.image.height}). Open that photo and it will be applied.`,
      });
    }
  } catch (e) {
    store.setUI({ toast: 'Could not load the setup: ' + (e as Error).message });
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
