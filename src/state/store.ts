import { useSyncExternalStore } from 'react';
import type { Camera, Doc, Light, LightType, SceneSettings, UIState } from './types';
import { DEFAULT_FSTOP_INDEX } from '../util/camera';

export const defaultCamera = (): Camera => ({
  ev: 0,
  fstopIndex: DEFAULT_FSTOP_INDEX,
  baseFstopIndex: DEFAULT_FSTOP_INDEX,
  focalLength: 50,
  focusDistance: 3,
  iso: 100,
  grain: true,
  grainAmount: 1,
  dof: true,
  sourceAllInFocus: false,
  nearDistance: 1,
  farDistance: 30,
  aperturePriority: false,
  blurScale: 1,
});

export const defaultScene = (): SceneSettings => ({
  ambient: 1,
  shadingRemoval: 0,
  relief: 0.25,
  normalSmoothing: 1.5,
  roughness: 0.45,
  specular: true,
  shadows: true,
  shadowSoftness: 1,
  shadowThickness: 0.3,
  toneCurve: 'filmic',
  strength: 1,
});

let idCounter = 0;
const newId = () => `L${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export function makeLight(type: LightType, index: number, at?: { x: number; y: number }): Light {
  const presets: Record<LightType, Partial<Light>> = {
    point: { intensity: 1.2, height: 0.35, falloff: 0.5, kelvin: 4500 },
    spot: { intensity: 2, height: 0.5, falloff: 0.3, kelvin: 5600 },
    directional: { intensity: 0.8, height: 0.6, falloff: 0, kelvin: 6500 },
  };
  const x = at?.x ?? 0.3 + 0.12 * (index % 4);
  const y = at?.y ?? 0.35;
  return {
    id: newId(),
    name: `${type[0].toUpperCase()}${type.slice(1)} ${index + 1}`,
    type,
    enabled: true,
    x,
    y,
    height: 0.35,
    colorMode: 'kelvin',
    kelvin: 5000,
    rgb: '#ffd9a0',
    intensity: 1,
    falloff: 0.5,
    size: 0.2,
    specular: 1,
    castShadows: true,
    targetX: x + 0.1,
    targetY: y + 0.25,
    coneAngle: 30,
    coneSoftness: 0.4,
    ...presets[type],
  };
}

export const defaultDoc = (): Doc => ({ lights: [], camera: defaultCamera(), scene: defaultScene() });

const defaultUI = (): UIState => ({
  selectedId: null,
  showOriginal: false,
  view: 'final',
  interacting: false,
  image: null,
  depth: { state: 'none', message: '' },
  toast: null,
  renderMs: 0,
  busy: null,
});

type Listener = () => void;

/**
 * Tiny store: `doc` is the undoable project document, `ui` is transient.
 * Rapid edits that share a coalesce key (slider drags) merge into one undo step.
 */
class Store {
  doc: Doc = defaultDoc();
  ui: UIState = defaultUI();
  private past: Doc[] = [];
  private future: Doc[] = [];
  private lastKey: string | null = null;
  private lastTime = 0;
  private listeners = new Set<Listener>();
  private snapshot = { doc: this.doc, ui: this.ui, canUndo: false, canRedo: false };

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = { doc: this.doc, ui: this.ui, canUndo: this.past.length > 0, canRedo: this.future.length > 0 };
    this.listeners.forEach((l) => l());
  }

  /** Apply an undoable change. `key` groups continuous edits (e.g. one slider drag) into a single undo step. */
  update(fn: (d: Doc) => Doc, key?: string) {
    const next = fn(this.doc);
    if (next === this.doc) return;
    const now = performance.now();
    const merge = key != null && key === this.lastKey && now - this.lastTime < 1200;
    if (!merge) {
      this.past.push(this.doc);
      if (this.past.length > 200) this.past.shift();
    }
    this.future = [];
    this.lastKey = key ?? null;
    this.lastTime = now;
    this.doc = next;
    this.emit();
  }

  /** End the current coalescing group (call on pointer up). */
  commit() {
    this.lastKey = null;
  }

  replaceDoc(doc: Doc, resetHistory = false) {
    if (resetHistory) {
      this.past = [];
      this.future = [];
    } else {
      this.past.push(this.doc);
      this.future = [];
    }
    this.lastKey = null;
    this.doc = doc;
    this.emit();
  }

  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.doc);
    this.doc = prev;
    this.lastKey = null;
    this.emit();
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.doc);
    this.doc = next;
    this.lastKey = null;
    this.emit();
  }

  setUI(patch: Partial<UIState>) {
    this.ui = { ...this.ui, ...patch };
    this.emit();
  }

  // ---- convenience mutators ----
  updateLight(id: string, patch: Partial<Light>, key?: string) {
    this.update((d) => ({ ...d, lights: d.lights.map((l) => (l.id === id ? { ...l, ...patch } : l)) }), key);
  }
  updateCamera(patch: Partial<Camera>, key?: string) {
    this.update((d) => ({ ...d, camera: { ...d.camera, ...patch } }), key);
  }
  updateScene(patch: Partial<SceneSettings>, key?: string) {
    this.update((d) => ({ ...d, scene: { ...d.scene, ...patch } }), key);
  }
}

export const store = new Store();
export const useStore = () => useSyncExternalStore(store.subscribe, store.getSnapshot);
