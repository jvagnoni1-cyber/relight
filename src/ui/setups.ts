import { makeLight, store } from '../state/store';
import { MAX_LIGHTS, type Light, type LightRole } from '../state/types';

export const ROLES: { role: LightRole; name: string; what: string }[] = [
  { role: 'key', name: 'Key', what: 'The main light. It sets the direction and mood.' },
  { role: 'fill', name: 'Fill', what: 'Softens the shadows the key leaves. Keep it weaker than the key.' },
  { role: 'back', name: 'Back', what: 'From behind. Draws a bright edge that lifts the subject off the background.' },
];

type Patch = Partial<Omit<Light, 'id' | 'role'>>;
export interface Setup {
  id: string;
  name: string;
  hint: string;
  ambient: number;
  lights: Partial<Record<LightRole, Patch>>;
}

export const SETUPS: Setup[] = [
  { id: 'three', name: 'Three-point', hint: 'Key, a weaker fill opposite, and a back light. The standard starting point.', ambient: 0.22, lights: { key: {}, fill: {}, back: {} } },
  { id: 'rembrandt', name: 'Rembrandt', hint: 'One high key well to the side. Look for a triangle of light on the far cheek.', ambient: 0.15, lights: { key: { angle: -55, height: 45, softness: 0.35, intensity: 3.4 } } },
  { id: 'butterfly', name: 'Butterfly', hint: 'Key high above the camera, for a small shadow under the nose. A classic beauty light.', ambient: 0.2, lights: { key: { angle: 0, height: 50, softness: 0.55 }, fill: { angle: 0, height: -20, intensity: 0.6 } } },
  { id: 'split', name: 'Split', hint: 'Key straight from the side. Half lit, half dark: high drama.', ambient: 0.12, lights: { key: { angle: -90, height: 10, softness: 0.3, intensity: 3.6 } } },
  { id: 'rim', name: 'Rim', hint: 'Light only from behind, so just the outline glows.', ambient: 0.12, lights: { back: { angle: 150, height: 30, intensity: 7, softness: 0.3 }, key: { angle: -150, height: 30, intensity: 7, softness: 0.3 } } },
];

export function applySetup(s: Setup) {
  const lights = (Object.keys(s.lights) as LightRole[]).map((r) => ({ ...makeLight(r), ...s.lights[r] }));
  store.update((d) => ({ ...d, lights, scene: { ...d.scene, ambient: s.ambient } }));
  store.setUI({ selectedId: lights[0].id });
}

export function clearLights() {
  store.update((d) => ({ ...d, lights: [], scene: { ...d.scene, ambient: 1 } }));
  store.setUI({ selectedId: null });
}

export function addLight(role: LightRole) {
  if (store.doc.lights.length >= MAX_LIGHTS) {
    store.setUI({ toast: `That's the limit: ${MAX_LIGHTS} lights.` });
    return;
  }
  const l = makeLight(role);
  if (role === 'extra') l.name = `Light ${store.doc.lights.length + 1}`;
  // The first light only shows if the photo's own light steps back a little.
  store.update((d) => ({ ...d, lights: [...d.lights, l], scene: { ...d.scene, ambient: d.lights.length || d.scene.ambient !== 1 ? d.scene.ambient : 0.5 } }));
  store.setUI({ selectedId: l.id });
}

export function deleteLight(id: string) {
  store.update((d) => ({ ...d, lights: d.lights.filter((l) => l.id !== id) }));
  if (store.ui.selectedId === id) store.setUI({ selectedId: store.doc.lights[0]?.id ?? null });
}

export function duplicateLight(id: string) {
  const src = store.doc.lights.find((l) => l.id === id);
  if (!src || store.doc.lights.length >= MAX_LIGHTS) return;
  const copy: Light = { ...src, id: makeLight('extra').id, role: 'extra', name: `Light ${store.doc.lights.length + 1}`, angle: wrap(src.angle + 25) };
  store.update((d) => ({ ...d, lights: [...d.lights, copy] }));
  store.setUI({ selectedId: copy.id });
}

export const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Illumination a light delivers at the subject (inverse-square law), ignoring which way the surface faces. */
export const atSubject = (l: Light) => l.intensity / (l.distance * l.distance);
