export type LightRole = 'key' | 'fill' | 'back' | 'extra';
export type ToneCurve = 'filmic' | 'reinhard' | 'linear';
export type ViewMode = 'final' | 'depth' | 'normals' | 'shading' | 'focus' | 'surface';

/**
 * One kind of light: a soft photographic light placed around the subject, as on a lighting diagram.
 * angle: degrees around the subject seen from above. 0 = beside the camera, +90 = right of frame,
 * -90 = left of frame, ±180 = directly behind the subject.
 */
export interface Light {
  id: string;
  name: string;
  role: LightRole;
  enabled: boolean;
  angle: number; // degrees, -180..180
  height: number; // elevation in degrees above the subject, -30..80
  distance: number; // metres from the subject
  intensity: number; // power; illumination at the subject = intensity / distance²
  softness: number; // 0 = bare bulb, 1 = large softbox
  kelvin: number;
  spread: number; // beam angle in degrees: 180 = open light, 20 = tight spot
}

export interface Camera {
  shutterStops: number; // stops of shutter time relative to the photo as shot (+1 = twice as long)
  fstopIndex: number; // index into FSTOPS
  iso: number;
  // the photo as shot (the reference that reproduces it exactly)
  shotShutterIndex: number; // index into SHUTTERS (third stops)
  baseFstopIndex: number;
  shotIso: number;
  focalLength: number; // mm, full-frame equivalent
  focusDistance: number; // metres
  grain: boolean;
  dof: boolean;
  sourceAllInFocus: boolean;
  nearDistance: number; // metres, nearest thing in the photo
  farDistance: number; // metres, farthest thing in the photo
}

export interface SceneSettings {
  ambient: number; // existing light kept (1 = as shot)
  subject: { u: number; v: number }; // point the lights are arranged around (also the focus point)
  lightScale: number; // size of the lighting set: 1 = person-sized, 4 = boat-sized; light distances scale with it
  recover: number; // how much of the photo's own light is evened out before new light is added, 0..1
  shadows: boolean;
  shadowThickness: number; // how deep objects are assumed to be, as a fraction of subject distance
  water: { u: number; v: number } | null; // a point on open water, which mirrors light away instead of catching it
  shine: number; // strength of reflections on glossy surfaces, 0..1
  relief: number; // shape strength: 1 = as measured from depth
  normalSmoothing: number;
  detail: number; // fine surface detail from the photo's texture
  toneCurve: ToneCurve;
}

export interface Doc {
  lights: Light[];
  camera: Camera;
  scene: SceneSettings;
}

export interface ImageInfo {
  name: string;
  hash: string;
  width: number;
  height: number;
}

/** Something in the photo the lights and focus can be aimed at. */
export interface Candidate {
  label: string;
  u: number;
  v: number;
  box: { x: number; y: number; w: number; h: number }; // 0..1
  size: number; // assumed real size (m) of the box's `along` side
  along: 'w' | 'h';
  scale: number;
  shine: number; // lighting set size that suits it
  score: number;
}

/** Camera settings stored in the photo file. */
export interface ShotInfo {
  camera?: string;
  shutter?: number; // seconds
  fnumber?: number;
  iso?: number;
  focal?: number; // mm, full-frame equivalent
}

export interface DepthStatus {
  state: 'none' | 'loading-model' | 'running' | 'ready' | 'fallback' | 'error';
  message: string;
  progress?: number;
  source?: 'model' | 'cache' | 'fallback' | 'file';
}

export interface UIState {
  selectedId: string | null;
  showOriginal: boolean;
  view: ViewMode;
  interacting: boolean;
  image: ImageInfo | null;
  depth: DepthStatus;
  shot: ShotInfo | null;
  candidates: Candidate[];
  guides: boolean; // markers over the photo
  panel: 'light' | 'camera'; // which panel a small screen shows
  toast: string | null;
  samples: boolean; // the sample photo picker is open
  busy: string | null;
}

export interface ProjectFile {
  app: 'relight';
  version: 3;
  image: ImageInfo;
  lights: Light[];
  camera: Camera;
  scene: SceneSettings;
}

export const MAX_LIGHTS = 6;
