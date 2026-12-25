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
    { baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' }, scoreThreshold: 0.25, maxResults: 16, runningMode: 'IMAGE' },
  );
}

export async function detect(img: ImageBitmap): Promise<Detection[]> {
  detector ??= load();
  try {
    const d = await detector;
    return d.detect(img).detections.flatMap((r) => {
      const b = r.boundingBox;
      const c = r.categories[0];
      if (!b || !c) return [];
      const x = Math.max(0, b.originX / img.width), y = Math.max(0, b.originY / img.height);
      return [{ name: c.categoryName, score: c.score, x, y, w: Math.min(1 - x, b.width / img.width), h: Math.min(1 - y, b.height / img.height) }];
    });
  } catch (e) {
    detector = null;
    console.warn('Object detection unavailable:', e);
    return [];
  }
}
