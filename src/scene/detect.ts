// Object detection (EfficientDet-Lite0, 7 MB, served with the app). Runs entirely in the browser.
// The version of @mediapipe/tasks-vision is pinned on purpose: newer ones include usage logging.
import type { ObjectDetector } from '@mediapipe/tasks-vision';
import loaderUrl from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmUrl from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import modelUrl from '../assets/efficientdet_lite0.tflite?url';

export interface Detection {
  name: string;
  score: number;
  x: number;
  y: number;
  w: number;
  h: number; // 0..1
  size?: number; // real width in metres, when something in the picture gives it away
}

let detector: Promise<ObjectDetector> | null = null;

async function load() {
  // The TFLite runtime prints its start-up notes with console.error; keep real errors, drop the notes.
  const err = console.error;
  console.error = (...a: unknown[]) => {
    if (typeof a[0] === 'string' && a[0].startsWith('INFO:')) return;
    err(...a);
  };
  const { ObjectDetector } = await import('@mediapipe/tasks-vision');
  return ObjectDetector.createFromOptions(
    { wasmLoaderPath: loaderUrl, wasmBinaryPath: wasmUrl },
    { baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' }, scoreThreshold: 0.15, maxResults: 24, runningMode: 'IMAGE' },
  );
}

function run(d: ObjectDetector, img: ImageBitmap): Detection[] {
  return d.detect(img).detections.flatMap((r) => {
    const b = r.boundingBox;
    const c = r.categories[0];
    if (!b || !c) return [];
    const x = Math.max(0, b.originX / img.width), y = Math.max(0, b.originY / img.height);
    return [{ name: c.categoryName, score: c.score, x, y, w: Math.min(1 - x, b.width / img.width), h: Math.min(1 - y, b.height / img.height) }];
  });
}

const MIN = 0.25;
const overlap = (a: Detection, b: Detection) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * The detector shrinks its input to 320 px, so small subjects vanish. Look again at overlapping close-ups, a third of
 * the photo each. What several close-ups agree on counts for more.
 */
async function closeUps(d: ObjectDetector, img: ImageBitmap): Promise<Detection[]> {
  const W = img.width, H = img.height, side = Math.round(Math.max(W, H) * 0.34);
  const count = (len: number) => Math.max(1, Math.ceil((len / side - 1) / 0.6) + 1);
  const nx = count(W), ny = count(H);
  const raw: Detection[] = [];
  const look = async (x: number, y: number, w: number, h: number) => {
    const tile = await createImageBitmap(img, x, y, w, h);
    for (const r of run(d, tile)) {
      const cut = (r.x < 0.02 && x > 0) || (r.y < 0.02 && y > 0) || (r.x + r.w > 0.98 && x + w < W) || (r.y + r.h > 0.98 && y + h < H);
      // Skip things cut off by the close-up, things that fill it (seen better in the whole photo) and specks.
      if (cut || r.w * r.h > 0.4 || (r.h * h) / H < 0.024) continue;
      raw.push({ name: r.name === 'surfboard' ? 'boat' : r.name, score: r.score, x: (x + r.x * w) / W, y: (y + r.y * h) / H, w: (r.w * w) / W, h: (r.h * h) / H });
    }
    tile.close();
    await new Promise((r) => setTimeout(r)); // keep the page responsive
  };
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const w = Math.min(side, W), h = Math.min(side, H);
      await look(nx > 1 ? Math.round(((W - w) * i) / (nx - 1)) : 0, ny > 1 ? Math.round(((H - h) * j) / (ny - 1)) : 0, w, h);
    }
  // Then centre on the small things found, so nothing around them is cut off.
  for (const o of merge([...raw]).filter((o) => o.name === 'person' || o.name === 'boat').slice(0, 3))
    for (const k of [7, 11]) {
      const s = Math.round(Math.min(side, Math.max(160, Math.max(o.w * W, o.h * H) * k)));
      const at = (c: number, len: number) => Math.round(Math.max(0, Math.min(len - s, c * len - s / 2)));
      if (s <= Math.min(W, H)) await look(at(o.x + o.w / 2, W), at(o.y + o.h / 2, H), s, s);
    }
  return raw;
}

/** One entry per object: the best box, raised a little for every other view that agrees. */
function merge(raw: Detection[]): Detection[] {
  const out: (Detection & { votes: number })[] = [];
  for (const r of raw.sort((a, b) => b.score - a.score)) {
    const same = out.find((o) => o.name === r.name && overlap(o, r) > 0.4 * Math.min(o.w * o.h, r.w * r.h));
    if (same) same.votes++;
    else out.push({ ...r, votes: 1 });
  }
  const list: Detection[] = out.map(({ votes, ...o }) => ({ ...o, score: Math.min(0.95, o.score + 0.05 * Math.min(4, votes - 1)) })).filter((o) => o.score >= (o.name === 'boat' ? 0.15 : MIN));
  // People aboard confirm a boat and show how big it is; together they are one subject.
  for (const b of list.filter((o) => o.name === 'boat')) {
    const crew = list.filter((o) => o.name === 'person' && o.h < b.h * 1.3 && o.w < b.w * 0.6 && overlap(o, b) > 0.35 * o.w * o.h);
    if (!crew.length) continue;
    b.score = Math.max(b.score, ...crew.map((c) => c.score));
    b.size = Math.max(...crew.map((c) => c.h)); // height for now, turned into metres by the caller
    const top = Math.min(b.y, ...crew.map((c) => c.y));
    b.h += b.y - top;
    b.y = top;
    crew.forEach((c) => list.splice(list.indexOf(c), 1));
  }
  return list.filter((o) => o.score >= MIN);
}

export async function detect(img: ImageBitmap): Promise<Detection[]> {
  detector ??= load();
  try {
    const d = await detector;
    const whole = run(d, img);
    // A confident person, vehicle or boat settles it. Anything else gets the closer look.
    const clear = whole.some((o) => o.score >= 0.5 && ['person', 'boat', 'car', 'bus', 'truck', 'motorcycle', 'bicycle', 'airplane', 'train'].includes(o.name));
    const list = merge(clear ? whole.filter((o) => o.score >= MIN) : [...whole, ...(await closeUps(d, img))].filter((o) => o.score >= MIN || o.name === 'boat'));
    // A seated person is about 1.2 m tall in the frame.
    return list.map((o) => (o.size ? { ...o, size: Math.max(2.5, Math.min(12, (1.2 * o.w * img.width) / (o.size * img.height))) } : o));
  } catch (e) {
    detector = null;
    console.warn('Object detection unavailable:', e);
    return [];
  }
}
