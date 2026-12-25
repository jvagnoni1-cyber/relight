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

/** Shutter speeds in third stops, as on a camera dial. Each step is exactly 1/3 stop. */
export const SHUTTERS = [
  '1/8000', '1/6400', '1/5000', '1/4000', '1/3200', '1/2500', '1/2000', '1/1600', '1/1250', '1/1000', '1/800', '1/640',
  '1/500', '1/400', '1/320', '1/250', '1/200', '1/160', '1/125', '1/100', '1/80', '1/60', '1/50', '1/40', '1/30', '1/25',
  '1/20', '1/15', '1/13', '1/10', '1/8', '1/6', '1/5', '1/4', '0.3"', '0.4"', '0.5"', '0.6"', '0.8"', '1"', '1.3"', '1.6"',
  '2"', '2.5"', '3.2"', '4"', '5"', '6"', '8"', '10"', '13"', '15"', '20"', '25"', '30"',
];
export const DEFAULT_SHUTTER_INDEX = 18; // 1/125
export const shutterLabel = (i: number) => SHUTTERS[clampIdx(i, SHUTTERS.length)];
export const shutterIndex = (cam: { shotShutterIndex: number; shutterStops: number }) =>
  clampIdx(cam.shotShutterIndex + cam.shutterStops * 3, SHUTTERS.length);
/** Nearest dial position for a time in seconds (1/125 s is index 18). */
export const shutterFromSeconds = (s: number) => clampIdx(18 + 3 * Math.log2(s * 128), SHUTTERS.length);
export const fstopFromNumber = (n: number) => clampIdx(6 * Math.log2(n) - 3, FSTOPS.length);

export const ISO_VALUES = [
  50, 64, 80, 100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400,
  8000, 10000, 12800, 16000, 20000, 25600,
];
export const isoIndex = (iso: number) =>
  ISO_VALUES.reduce((best, v, i) => (Math.abs(Math.log(v / iso)) < Math.abs(Math.log(ISO_VALUES[best] / iso)) ? i : best), 0);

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
  const isoStops = (isoIndex(cam.iso) - isoIndex(cam.shotIso)) / 3; // dial steps are exact third stops
  const totalStops = cam.shutterStops + apertureStops + isoStops;
  return { shutterStops: cam.shutterStops, apertureStops, isoStops, totalStops, multiplier: Math.pow(2, totalStops) };
}

/** Depth map nearness (0 far .. 1 near) to metres, interpolating inverse depth between far and near. */
export function nearnessToMetres(n: number, near: number, far: number): number {
  return 1 / ((1 / far) * (1 - n) + (1 / near) * n);
}
