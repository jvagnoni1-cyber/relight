/** Third-stop f-numbers from f/1.4 to f/22. Exact values are sqrt(2)^(k/3); labels are the marked values. */
const LABELS = [
  '1.4', '1.6', '1.8', '2', '2.2', '2.5', '2.8', '3.2', '3.5', '4', '4.5', '5', '5.6', '6.3', '7.1',
  '8', '9', '10', '11', '13', '14', '16', '18', '20', '22',
];
export const FSTOPS = LABELS.map((label, i) => ({ label, value: Math.pow(Math.SQRT2, (i + 3) / 3) }));
export const FULL_STOP_INDICES = FSTOPS.map((_, i) => i).filter((i) => i % 3 === 0);
export const DEFAULT_FSTOP_INDEX = 6; // f/2.8

export const fstop = (i: number) => FSTOPS[Math.max(0, Math.min(FSTOPS.length - 1, Math.round(i)))].value;
export const fstopLabel = (i: number) => 'f/' + FSTOPS[Math.max(0, Math.min(FSTOPS.length - 1, Math.round(i)))].label;

export const ISO_VALUES = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800];

export interface ExposureBreakdown {
  evStops: number;
  apertureStops: number;
  isoStops: number;
  totalStops: number;
  multiplier: number;
}

/** Linear radiance multiplier applied by the camera stage, relative to the photo as shot. */
export function exposure(cam: {
  ev: number;
  fstopIndex: number;
  baseFstopIndex: number;
  iso: number;
  aperturePriority: boolean;
}): ExposureBreakdown {
  const n = fstop(cam.fstopIndex);
  const n0 = fstop(cam.baseFstopIndex);
  const apertureStops = cam.aperturePriority ? 0 : 2 * Math.log2(n0 / n); // (N0/N)^2
  const isoStops = Math.log2(cam.iso / 100);
  const totalStops = cam.ev + apertureStops + isoStops;
  return { evStops: cam.ev, apertureStops, isoStops, totalStops, multiplier: Math.pow(2, totalStops) };
}

/** Classic exposure value EV100 at a nominal shutter speed, for the readout. */
export function shutterFor(cam: { ev: number }, baseShutter = 1 / 125): string {
  const t = baseShutter * Math.pow(2, cam.ev);
  if (t >= 1) return `${t.toFixed(t >= 10 ? 0 : 1)}s`;
  return `1/${Math.round(1 / t)}s`;
}

/** Circle of confusion diameter on a 36 mm wide sensor, in mm. Distances in metres, focal length in mm. */
export function cocMM(fNumber: number, focalMM: number, focusM: number, subjectM: number): number {
  const S = focusM * 1000;
  const z = subjectM * 1000;
  const A = focalMM / fNumber;
  if (S <= focalMM) return 0;
  return (A * focalMM * Math.abs(S - z)) / (z * (S - focalMM));
}

/** Depth map nearness (0 far .. 1 near) to metres, interpolating inverse depth between far and near. */
export function nearnessToMetres(n: number, near: number, far: number): number {
  const inv = (1 / far) * (1 - n) + (1 / near) * n;
  return 1 / inv;
}
