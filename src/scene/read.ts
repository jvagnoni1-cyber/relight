// Decides what the photo is of, and how big it is. Works on a coarse grid of statistics computed on the GPU
// (about 2,000 cells), never on individual pixels.
import type { Candidate } from '../state/types';
import type { Detection } from './detect';

export interface Grid {
  cols: number;
  rows: number;
  data: Float32Array; // brightness, fine contrast, nearness, blown-out share
}

interface Kind {
  label: string;
  weight: number;
  size: number;
  along: 'w' | 'h';
  scale: number;
  shine: number; // how glossy this kind of thing usually is
}
const k = (label: string, weight: number, size: number, along: 'w' | 'h', scale = 1, shine = 0.15): Kind => ({ label, weight, size, along, scale, shine });
const KINDS: Record<string, Kind> = {
  person: k('Person', 1, 1.7, 'h'),
  car: k('Car', 0.95, 1.5, 'h', 1, 0.6),
  motorcycle: k('Motorbike', 0.9, 1.2, 'h', 1, 0.6),
  bicycle: k('Bicycle', 0.8, 1.1, 'h'),
  bus: k('Bus', 0.8, 3, 'h', 2, 0.5),
  truck: k('Truck', 0.8, 3, 'h', 2, 0.5),
  train: k('Train', 0.8, 4, 'h', 3, 0.5),
  boat: k('Boat', 0.9, 12, 'w', 7),
  airplane: k('Plane', 0.9, 30, 'w', 10),
  dog: k('Dog', 0.95, 0.6, 'h'),
  cat: k('Cat', 0.95, 0.35, 'h', 0.5),
  bird: k('Bird', 0.9, 0.3, 'h', 0.5),
  horse: k('Horse', 0.9, 1.8, 'h'),
  cow: k('Animal', 0.6, 1.5, 'h'),
  sheep: k('Animal', 0.6, 1, 'h'),
  'potted plant': k('Plant', 0.35, 0.6, 'h'),
  vase: k('Vase', 0.5, 0.3, 'h', 0.5, 0.6),
  bottle: k('Bottle', 0.45, 0.28, 'h', 0.5, 0.8),
  cup: k('Cup', 0.45, 0.1, 'h', 0.5, 0.6),
  cake: k('Food', 0.5, 0.15, 'h', 0.5),
  bowl: k('Food', 0.45, 0.1, 'h', 0.5),
  pizza: k('Food', 0.5, 0.3, 'w', 0.5),
};

export function readCandidates(g: Grid, found: Detection[]): Candidate[] {
  const cell = (i: number, j: number, c: number) => g.data[(j * g.cols + i) * 4 + c];
  // Focus measure per cell: fine contrast, compared with the sharpest parts of this same photo.
  const sharp = new Float32Array(g.cols * g.rows);
  for (let n = 0; n < sharp.length; n++) sharp[n] = g.data[n * 4 + 1];
  const sorted = Array.from(sharp).sort((a, b) => a - b);
  const ref = Math.max(sorted[Math.floor(sorted.length * 0.95)], 1e-4);
  for (let n = 0; n < sharp.length; n++) sharp[n] = Math.min(1, sharp[n] / ref);

  const list: Candidate[] = [];
  for (const d of found) {
    const kind = KINDS[d.name];
    if (!kind) continue;
    const i0 = Math.min(g.cols - 1, Math.floor(d.x * g.cols)), i1 = Math.max(i0 + 1, Math.min(g.cols, Math.ceil((d.x + d.w) * g.cols)));
    const j0 = Math.min(g.rows - 1, Math.floor(d.y * g.rows)), j1 = Math.max(j0 + 1, Math.min(g.rows, Math.ceil((d.y + d.h) * g.rows)));
    const near: number[] = [];
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++)
        if (Math.abs((i + 0.5) / g.cols - (d.x + d.w / 2)) < Math.max(d.w * 0.2, 0.6 / g.cols)) near.push(cell(i, j, 2));
    near.sort((a, b) => a - b);
    const depth = near[Math.floor(near.length * 0.6)] ?? 0;
    // Judge focus and brightness on the object itself, not on what shows around it inside its box.
    const sh: number[] = [];
    let lum = 0;
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++)
        if (Math.abs(cell(i, j, 2) - depth) < 0.1) {
          sh.push(sharp[j * g.cols + i]);
          lum += cell(i, j, 0);
        }
    sh.sort((a, b) => a - b);
    const focus = sh[Math.floor(sh.length * 0.75)] ?? 0;
    lum /= Math.max(1, sh.length);
    // Aim at the upper body of a person, the middle of anything else, on a cell at the object's own depth.
    const ty = d.name === 'person' ? d.y + d.h * (d.h * g.rows > d.w * g.cols * 1.7 ? 0.2 : 0.28) : d.y + d.h * 0.5;
    const tx = d.x + d.w / 2;
    let best = Infinity, u = tx, v = ty;
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++) {
        const cu = (i + 0.5) / g.cols, cv = (j + 0.5) / g.rows;
        const cost = Math.abs(cell(i, j, 2) - depth) * 6 + Math.hypot((cu - tx) / d.w, (cv - ty) / d.h) + (cell(i, j, 0) < 0.004 ? 0.15 : 0);
        if (cost < best) [best, u, v] = [cost, cu, cv];
      }
    const area = Math.sqrt(d.w * d.h);
    const centre = 1 - 0.45 * Math.min(1, Math.hypot(d.x + d.w / 2 - 0.5, (d.y + d.h / 2 - 0.5) * 0.8) * 1.6);
    const silhouette = lum < 0.012 ? 0.6 : 1;
    // A person cut off at the waist or sitting is shorter than a standing one.
    const size = d.size ?? (d.name === 'person' && (d.h * g.rows) / (d.w * g.cols) < 2 ? 1.2 : kind.size);
    list.push({
      label: kind.label, u, v, box: { x: d.x, y: d.y, w: d.w, h: d.h }, size, along: kind.along, scale: d.size ? Math.max(1.5, d.size * 0.6) : kind.scale, shine: kind.shine,
      score: kind.weight * d.score * (0.12 + 0.88 * focus) * Math.min(1, 0.35 + area * 1.6) * centre * silhouette,
    });
  }

  // Fallback for photos of places and things the detector does not know: the sharp, fairly central, not blown-out area.
  let best = { s: -1, u: 0.5, v: 0.5 };
  for (let j = 2; j < g.rows - 2; j++)
    for (let i = 2; i < g.cols - 2; i++) {
      let s = 0, lum = 0, clip = 0;
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
        s += sharp[(j + b) * g.cols + i + a];
        lum += cell(i + a, j + b, 0);
        clip += cell(i + a, j + b, 3);
      }
      const u = (i + 0.5) / g.cols, v = (j + 0.5) / g.rows;
      const c = 1 - Math.min(0.85, Math.hypot(u - 0.5, v - 0.5) * 1.3);
      const score = (s / 25) * c * (1 - Math.min(1, clip / 5)) * (0.4 + 0.6 * Math.min(1, lum / 25 / 0.05)) * (0.7 + 0.3 * cell(i, j, 2));
      if (score > best.s) best = { s: score, u, v };
    }
  list.push({ label: 'Detail', u: best.u, v: best.v, box: { x: best.u - 0.15, y: best.v - 0.18, w: 0.3, h: 0.36 }, size: 4, along: 'h', scale: 2.5, shine: 0.15, score: Math.min(best.s, 1) * 0.2 });

  list.sort((a, b) => b.score - a.score);
  // Keep the strongest few that are clearly different places.
  const out: Candidate[] = [];
  for (const c of list) if (out.length < 5 && (out.length === 0 || c.score > list[0].score * 0.12) && out.every((o) => Math.hypot(o.u - c.u, o.v - c.v) > 0.09)) out.push(c);
  return out;
}

/** Boats float: if there is one, the surface just below the best of them is water. */
export function findWater(found: Detection[]): { u: number; v: number } | null {
  const b = found.filter((d) => d.name === 'boat').sort((x, y) => y.score * y.w - x.score * x.w)[0];
  return b ? { u: +(b.x + b.w / 2).toFixed(3), v: +Math.min(0.98, b.y + b.h + Math.max(0.015, b.h * 0.35)).toFixed(3) } : null;
}

/** Pure black around a point: nothing was recorded there, so light has nothing to show. */
export function isBlack(g: Grid, u: number, v: number): boolean {
  const ci = Math.floor(u * g.cols), cj = Math.floor(v * g.rows);
  let s = 0, n = 0;
  for (let j = Math.max(0, cj - 1); j <= Math.min(g.rows - 1, cj + 1); j++)
    for (let i = Math.max(0, ci - 1); i <= Math.min(g.cols - 1, ci + 1); i++, n++) s += g.data[(j * g.cols + i) * 4];
  return s / Math.max(1, n) < 0.002;
}
export function blackShare(g: Grid): number {
  let n = 0;
  for (let i = 0; i < g.data.length; i += 4) if (g.data[i] < 0.002) n++;
  return (n * 4) / g.data.length;
}

/**
 * Depth maps are relative. Knowing roughly how big the subject is and how much of the frame it fills gives its
 * real distance, which fixes the scale of everything else.
 */
export function calibrate(c: Candidate, nearness: number, focal: number, aspect: number): { near: number; far: number } {
  const K = 36 / focal;
  const span = c.along === 'w' ? c.box.w * K : c.box.h * aspect * K;
  const z = Math.max(0.4, Math.min(150, c.size / Math.max(span, 0.01)));
  const a = 0.06; // farthest point in inverse-depth units; nearest is 1 + a
  const s = z * (a + Math.max(0, nearness));
  return { near: +(s / (1 + a)).toFixed(3), far: +(s / a).toFixed(2) };
}
