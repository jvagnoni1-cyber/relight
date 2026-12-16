export type LightType = 'point' | 'spot' | 'directional';
export type ToneCurve = 'filmic' | 'reinhard' | 'linear';
export type ViewMode = 'final' | 'depth' | 'normals' | 'albedo' | 'shading' | 'focus';

export interface Light {
  id: string;
  name: string;
  type: LightType;
  enabled: boolean;
  /** Position in image coordinates: 0..1 spans the photo (may go outside). y grows downward. */
  x: number;
  y: number;
  /** Height above the background plane, in image widths. */
  height: number;
  colorMode: 'kelvin' | 'rgb';
  kelvin: number;
  rgb: string; // #rrggbb, sRGB
  intensity: number;
  /** 0 = no falloff (constant), 1 = strong inverse-square falloff. */
  falloff: number;
  /** Emitter radius as a fraction of 0.15 image widths; softens terminator, shadows and specular. */
  size: number;
  /** Per-light specular multiplier. */
  specular: number;
  castShadows: boolean;
  // spot only
  targetX: number;
  targetY: number;
  coneAngle: number; // half angle, degrees
  coneSoftness: number; // 0..1
}

export interface Camera {
  ev: number; // exposure compensation in stops, -5..+5
  fstopIndex: number; // index into FSTOPS
  baseFstopIndex: number; // aperture the photo is assumed to be shot at (brightness + DoF reference)
  focalLength: number; // mm, full-frame equivalent
  focusDistance: number; // metres
  iso: number;
  grain: boolean;
  grainAmount: number;
  dof: boolean;
  sourceAllInFocus: boolean; // if true the photo has no DoF of its own and blur is not referenced to the base aperture
  nearDistance: number; // metres: distance of the nearest depth value
  farDistance: number; // metres: distance of the farthest depth value
  aperturePriority: boolean; // auto-compensate brightness when aperture changes
  blurScale: number; // artistic multiplier on CoC
}

export interface SceneSettings {
  ambient: number; // how much of the original light is kept (1 = photo as shot)
  shadingRemoval: number; // crude low-frequency shading flattening for the albedo proxy
  relief: number; // depth-to-height scale, image widths
  normalSmoothing: number; // mip level for normal derivatives
  roughness: number;
  specular: boolean;
  shadows: boolean;
  shadowSoftness: number; // global multiplier on light size for shadows
  shadowThickness: number; // assumed occluder thickness, as a fraction of relief
  toneCurve: ToneCurve;
  strength: number; // 0..1 blend of relit result with original
}

export interface Doc {
  lights: Light[];
  camera: Camera;
  scene: SceneSettings;
}

export interface ImageInfo {
  name: string;
  hash: string; // sha-256 hex of the file bytes
  width: number;
  height: number;
}

export interface DepthStatus {
  state: 'none' | 'loading-model' | 'running' | 'ready' | 'fallback' | 'error';
  message: string;
  progress?: number; // 0..1 for downloads
  source?: 'model' | 'cache' | 'fallback' | 'file';
}

export interface UIState {
  selectedId: string | null;
  showOriginal: boolean;
  view: ViewMode;
  interacting: boolean;
  image: ImageInfo | null;
  depth: DepthStatus;
  toast: string | null;
  renderMs: number;
  busy: string | null;
}

export interface ProjectFile {
  app: 'relight';
  version: 1;
  image: ImageInfo;
  lights: Light[];
  camera: Camera;
  scene: SceneSettings;
}

export const MAX_LIGHTS = 8;
