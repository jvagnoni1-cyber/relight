// Monocular depth in the browser with ONNX Runtime Web (WebGPU when available, else WASM).
// Preprocessing happens on the GPU (Renderer.modelInput) and the output goes straight back into a texture,
// so there is no per-pixel JavaScript on either side of inference.
import type * as Ort from 'onnxruntime-web';
// The WebGPU build of ORT runs both the WebGPU and the plain WASM backends from this WASM binary. The
// Emscripten glue is passed as a standalone file (not the bundled copy) so that WASM worker threads load
// only the glue and not the app chunk the bundle shares code with.
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';

export interface ModelOption {
  id: string;
  label: string;
  url: string;
}

const HF = 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/';
export const MODELS: ModelOption[] = [
  { id: 'da2s-fp32', label: 'Depth Anything V2 Small · fp32 (99 MB)', url: HF + 'model.onnx' },
  { id: 'da2s-int8', label: 'Depth Anything V2 Small · int8 (27 MB, faster, rougher)', url: HF + 'model_quantized.onnx' },
];

/** `?model=<url>` overrides the model (e.g. a self-hosted copy). */
export function resolveModel(id: string): ModelOption {
  const override = new URLSearchParams(location.search).get('model');
  if (override) return { id: 'custom:' + override, label: 'Custom model', url: override };
  return MODELS.find((m) => m.id === id) ?? MODELS[0];
}

type OrtModule = typeof Ort;
let ortPromise: Promise<{ ort: OrtModule; ep: 'webgpu' | 'wasm' }> | null = null;

async function loadOrt() {
  if (!ortPromise) {
    ortPromise = (async () => {
      const ort = (await import('onnxruntime-web/webgpu')) as unknown as OrtModule;
      ort.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortMjsUrl };
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      ort.env.logLevel = 'error';
      let ep: 'webgpu' | 'wasm' = 'wasm';
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
      if (gpu && new URLSearchParams(location.search).get('ep') !== 'wasm') {
        try {
          if (await gpu.requestAdapter()) ep = 'webgpu';
        } catch {
          /* no adapter */
        }
      }
      return { ort, ep };
    })();
  }
  return ortPromise;
}

const MODEL_CACHE = 'relight-models-v1';

async function fetchModel(url: string, onProgress: (p: number) => void): Promise<Uint8Array> {
  const cache = 'caches' in self ? await caches.open(MODEL_CACHE).catch(() => null) : null;
  const hit = cache ? await cache.match(url) : undefined;
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (total) onProgress(loaded / total);
  }
  const blob = new Blob(chunks as BlobPart[]);
  if (cache) await cache.put(url, new Response(blob)).catch(() => undefined);
  return new Uint8Array(await blob.arrayBuffer());
}

let session: { url: string; s: Ort.InferenceSession; ep: string } | null = null;

export interface DepthResult {
  data: Float32Array;
  w: number;
  h: number;
  ep: string;
  ms: number;
}

export interface DepthRunOptions {
  model: ModelOption;
  imageW: number;
  imageH: number;
  /** GPU preprocessing: returns the CHW float tensor for the given size. */
  makeInput: (w: number, h: number) => Float32Array;
  onStatus: (msg: string, progress?: number) => void;
}

const round = (v: number, m: number) => Math.max(m, Math.round(v / m) * m);

export async function estimateDepth(o: DepthRunOptions): Promise<DepthResult> {
  o.onStatus('Loading ONNX Runtime…');
  const { ort, ep } = await loadOrt();
  if (!session || session.url !== o.model.url) {
    o.onStatus('Downloading depth model…', 0);
    const bytes = await fetchModel(o.model.url, (p) => o.onStatus('Downloading depth model…', p));
    o.onStatus(`Initialising model (${ep})…`);
    let s: Ort.InferenceSession;
    let usedEp: string = ep;
    try {
      s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
    } catch (e) {
      if (ep !== 'webgpu') throw e;
      console.warn('WebGPU session failed, falling back to WASM', e);
      s = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      usedEp = 'wasm';
    }
    session = { url: o.model.url, s, ep: usedEp };
  }
  const s = session.s;

  // Depth Anything: shorter side 518, both sides multiples of 14 (fixed-size exports are squashed to fit).
  let mw: number, mh: number;
  const fixed = fixedInputSize(s);
  if (fixed) {
    [mw, mh] = fixed;
  } else {
    const scale = 518 / Math.min(o.imageW, o.imageH);
    mw = round(o.imageW * scale, 14);
    mh = round(o.imageH * scale, 14);
  }
  const input = o.makeInput(mw, mh);
  o.onStatus(`Estimating depth (${mw}×${mh}, ${session.ep})…`);
  const t0 = performance.now();
  const feeds = { [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, mh, mw]) };
  const out = await s.run(feeds);
  const t = out[s.outputNames[0]];
  const dims = t.dims;
  const oh = dims[dims.length - 2];
  const ow = dims[dims.length - 1];
  const data = await t.getData();
  if (!(data instanceof Float32Array)) throw new Error(`Unsupported depth output type ${t.type}`);
  return { data, w: ow, h: oh, ep: session.ep, ms: performance.now() - t0 };
}

function fixedInputSize(s: Ort.InferenceSession): [number, number] | null {
  try {
    const meta = (s as unknown as { inputMetadata?: { shape?: (number | string)[] }[] }).inputMetadata;
    const shape = meta?.[0]?.shape;
    if (shape && typeof shape[2] === 'number' && typeof shape[3] === 'number' && shape[2] > 0 && shape[3] > 0) {
      return [shape[3] as number, shape[2] as number];
    }
  } catch {
    /* older runtimes */
  }
  return null;
}
