/** Third-stop f-numbers from f/1.4 to f/22. Exact values are sqrt(2)^(k/3); labels are the marked values. */
const LABELS = [
  '1.4', '1.6', '1.8', '2', '2.2', '2.5', '2.8', '3.2', '3.5', '4', '4.5', '5', '5.6', '6.3', '7.1',
  '8', '9', '10', '11', '13', '14', '16', '18', '20', '22',
];
export const FSTOPS = LABELS.map((label, i) => ({ label, value: Math.pow(Math.SQRT2, (i + 3) / 3) }));
export const FULL_STOP_INDICES = FSTOPS.map((_, i) => i).filter((i) => i % 3 === 0);
export const DEFAULT_FSTOP_INDEX = 6; // f/2.8
export const fstop = (i: number) => FSTOPS[clampIdx(i, FSTOPS.length)].value;
export const fstopLabel = (i: number) => 'f/' + FSTOPS[clampIdx(i, FSTOPS.length)].label;
const clampIdx = (i: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(i)));

/** Full-stop shutter speeds; each step is exactly one stop. */
export const SHUTTERS = ['1/8000', '1/4000', '1/2000', '1/1000', '1/500', '1/250', '1/125', '1/60', '1/30', '1/15', '1/8', '1/4', '1/2', '1"', '2"'];
export const DEFAULT_SHUTTER_INDEX = 6; // 1/125
export const shutterLabel = (i: number) => SHUTTERS[clampIdx(i, SHUTTERS.length)];

export const ISO_VALUES = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800];

export interface ExposureBreakdown {
  shutterStops: number;
  apertureStops: number;
  isoStops: number;
  totalStops: number;
  multiplier: number;
}

/** The exposure triangle: linear brightness multiplier relative to the photo as shot. */
export function exposure(cam: {
  shutterStops: number;
  fstopIndex: number;
  baseFstopIndex: number;
  iso: number;
  shotIso: number;
}): ExposureBreakdown {
  const apertureStops = 2 * Math.log2(fstop(cam.baseFstopIndex) / fstop(cam.fstopIndex)); // (N0/N)^2
  const isoStops = Math.log2(cam.iso / cam.shotIso);
  const totalStops = cam.shutterStops + apertureStops + isoStops;
  return { shutterStops: cam.shutterStops, apertureStops, isoStops, totalStops, multiplier: Math.pow(2, totalStops) };
}

/** Depth map nearness (0 far .. 1 near) to metres, interpolating inverse depth between far and near. */
export function nearnessToMetres(n: number, near: number, far: number): number {
  return 1 / ((1 / far) * (1 - n) + (1 / near) * n);
}
