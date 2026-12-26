import { useSyncExternalStore } from 'react';
import type { Camera, Doc, Light, LightRole, SceneSettings, UIState } from './types';
import { DEFAULT_FSTOP_INDEX, DEFAULT_SHUTTER_INDEX } from '../util/camera';

export const defaultCamera = (): Camera => ({
  shutterStops: 0,
  fstopIndex: DEFAULT_FSTOP_INDEX,
  iso: 100,
  shotShutterIndex: DEFAULT_SHUTTER_INDEX,
  baseFstopIndex: DEFAULT_FSTOP_INDEX,
  shotIso: 100,
  focalLength: 50,
  focusDistance: 2,
  grain: true,
  dof: true,
  sourceAllInFocus: false,
  nearDistance: 1,
  farDistance: 15,
});

export const defaultScene = (): SceneSettings => ({
  ambient: 1,
  subject: { u: 0.5, v: 0.45 },
  lightScale: 1,
  recover: 0.35,
  shadows: true,
  shadowThickness: 0.25,
  water: null,
  shine: 0.15,
  relief: 0.65,
  normalSmoothing: 1,
  detail: 0.5,
  toneCurve: 'filmic',
});

let idCounter = 0;
export const newId = () => `L${Date.now().toString(36)}${(idCounter++).toString(36)}`;

/** Classic three-point presets. Key 45° to one side and up; fill opposite, lower and ~2 stops weaker; back behind. */
export const PRESETS: Record<LightRole, Omit<Light, 'id' | 'enabled'>> = {
  key: { name: 'Key', role: 'key', angle: -45, height: 35, distance: 1.5, intensity: 2.8, softness: 0.5, kelvin: 5600, spread: 180 },
  fill: { name: 'Fill', role: 'fill', angle: 50, height: 10, distance: 2, intensity: 1, softness: 0.85, kelvin: 5600, spread: 180 },
  back: { name: 'Back', role: 'back', angle: 155, height: 40, distance: 1.5, intensity: 4, softness: 0.2, kelvin: 5600, spread: 180 },
  extra: { name: 'Light', role: 'extra', angle: 0, height: 20, distance: 2, intensity: 1.5, softness: 0.5, kelvin: 5600, spread: 180 },
};

export function makeLight(role: LightRole): Light {
  return { id: newId(), enabled: true, ...PRESETS[role] };
}

export const defaultDoc = (): Doc => ({ lights: [], camera: defaultCamera(), scene: defaultScene() });

const defaultUI = (): UIState => ({
  selectedId: null,
  showOriginal: false,
  view: 'final',
  interacting: false,
  image: null,
  depth: { state: 'none', message: '' },
  shot: null,
  candidates: [],
  guides: true,
  panel: 'light',
  toast: null,
  samples: false,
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
