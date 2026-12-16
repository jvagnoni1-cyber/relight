import {
  createFloatTexture,
  createImageTexture,
  createTarget,
  deleteTarget,
  drawTo,
  FULLSCREEN_VS,
  initGL,
  Program,
  type Caps,
  type Target,
} from './gl';
import * as S from './shaders';
import type { Doc, Light, UIState, ViewMode } from '../state/types';
import { exposure, fstop } from '../util/camera';
import { lightLinearColor } from '../util/color';

export const PREVIEW_WIDTH = 1500;
type Quality = 'draft' | 'preview' | 'export';

const QUALITY = {
  draft: { shadowSteps: 14, dofSamples: 48 },
  preview: { shadowSteps: 40, dofSamples: 160 },
  export: { shadowSteps: 96, dofSamples: 320 },
} as const;

interface RenderSet {
  w: number;
  h: number;
  quality: Quality;
  photo: Target; // display-linear photo, mipmapped
  depth: Target; // nearness 0..1, mipmapped
  lit: Target; // scene-linear radiance, mipmapped
  coc: Target; // RG: signed CoC px, nearness
  tile: Target | null;
  tileD: Target | null;
  tileSize: number;
  dof: Target;
  keys: { photo?: string; depth?: string; light?: string; coc?: string; dof?: string };
}

const VIEW_CODES: Record<ViewMode, number> = { final: 0, depth: 1, normals: 2, albedo: 3, shading: 4, focus: 5 };
const CURVE_CODES = { linear: 0, reinhard: 1, filmic: 2 } as const;

/** Largest blur radius (px at the given width) the camera settings can produce; used to size the gather. */
export function maxCocPx(doc: Doc, width: number): number {
  const c = doc.camera;
  const f = c.focalLength;
  const S = c.focusDistance * 1000;
  if (S <= f) return 0;
  const g = (zm: number) => {
    const z = zm * 1000;
    return Math.abs(S - z) / (z * (S - f));
  };
  const geo = Math.max(g(c.nearDistance), g(c.farDistance)) * f * f;
  const n = fstop(c.fstopIndex);
  const n0 = fstop(c.baseFstopIndex);
  const k = c.sourceAllInFocus ? 1 / n : Math.sqrt(Math.max(1 / (n * n) - 1 / (n0 * n0), 0));
  return Math.min(geo * k * (width / 36) * c.blurScale, cocCap(width));
}
const cocCap = (width: number) => width * 0.04;

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly caps: Caps;
  private p: Record<string, Program> = {};
  private vao: WebGLVertexArrayObject;
  private src: WebGLTexture | null = null;
  srcW = 0;
  srcH = 0;
  private imageVersion = 0;
  private raw: { tex: WebGLTexture; w: number; h: number; minmax: Target; invert: boolean } | null = null;
  private depthVersion = 0;
  private sets: { draft?: RenderSet; preview?: RenderSet } = {};
  private doc: Doc | null = null;
  private ui: UIState | null = null;
  private frame = 0;
  private lost = false;
  onFrame?: (info: { quality: Quality; ms: number }) => void;

  constructor(private canvas: HTMLCanvasElement) {
    const { gl, caps } = initGL(canvas);
    this.gl = gl;
    this.caps = caps;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const mk = (name: string, fs: string) => (this.p[name] = new Program(gl, FULLSCREEN_VS, fs, name));
    mk('linearize', S.LINEARIZE_FS);
    mk('modelInput', S.MODEL_INPUT_FS);
    mk('depthFromImage', S.DEPTH_FROM_IMAGE_FS);
    mk('depthFallback', S.DEPTH_FALLBACK_FS);
    mk('reduce', S.REDUCE_FS);
    mk('depthRefine', S.DEPTH_REFINE_FS);
    mk('light', S.LIGHT_FS);
    mk('coc', S.COC_FS);
    mk('tileMax', S.TILE_MAX_FS);
    mk('tileDilate', S.TILE_DILATE_FS);
    mk('dof', S.DOF_FS);
    mk('final', S.FINAL_FS);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
  }

  get hasImage() {
    return !!this.src;
  }

  // ---------------------------------------------------------------- inputs

  setImage(img: ImageBitmap | HTMLImageElement) {
    const gl = this.gl;
    if (this.src) gl.deleteTexture(this.src);
    let w = img.width;
    let h = img.height;
    const limit = this.caps.maxTexture;
    if (w > limit || h > limit) throw new Error(`Image is larger than this GPU's texture limit (${limit}px).`);
    this.src = createImageTexture(gl, img, true);
    this.srcW = w;
    this.srcH = h;
    this.imageVersion++;
    this.freeSets();
    this.useFallbackDepth();
  }

  /** Model output: relative inverse depth (bigger = nearer), w x h row-major, top row first. */
  setDepthData(data: Float32Array, w: number, h: number, invert = false) {
    const tex = createFloatTexture(this.gl, data, w, h);
    this.setRaw(tex, w, h, invert);
  }

  /** User-supplied depth image, white = near (or far, with invert). */
  setDepthImage(img: ImageBitmap, invert = false) {
    const gl = this.gl;
    const w = Math.min(img.width, 2048);
    const h = Math.round((img.height * w) / img.width);
    const t = createImageTexture(gl, img, false);
    const out = createTarget(gl, w, h, 'r32f', { filter: 'nearest' });
    this.p.depthFromImage.use().tex('uSrc', t);
    drawTo(gl, out);
    gl.deleteTexture(t);
    gl.deleteFramebuffer(out.fbo);
    this.setRaw(out.tex, w, h, invert);
  }

  useFallbackDepth() {
    if (!this.src) return;
    const gl = this.gl;
    const w = 192;
    const h = Math.max(1, Math.round((this.srcH * w) / this.srcW));
    const out = createTarget(gl, w, h, 'r32f', { filter: 'nearest' });
    this.p.depthFallback.use().tex('uSrc', this.src);
    drawTo(gl, out);
    gl.deleteFramebuffer(out.fbo);
    this.setRaw(out.tex, w, h, false);
  }

  private setRaw(tex: WebGLTexture, w: number, h: number, invert: boolean) {
    const gl = this.gl;
    if (this.raw) {
      gl.deleteTexture(this.raw.tex);
      deleteTarget(gl, this.raw.minmax);
    }
    // min/max reduction chain on the GPU, ending in a 1x1 RG32F texture
    let srcTex = tex;
    let sw = w;
    let sh = h;
    let first = 1;
    const temps: Target[] = [];
    for (;;) {
      const ow = Math.ceil(sw / 8);
      const oh = Math.ceil(sh / 8);
      const t = createTarget(gl, ow, oh, 'rg32f', { filter: 'nearest' });
      this.p.reduce.use().tex('uSrc', srcTex).i('uSrcSize', [sw, sh]).i('uFirst', first);
      drawTo(gl, t);
      temps.push(t);
      srcTex = t.tex;
      sw = ow;
      sh = oh;
      first = 0;
      if (ow === 1 && oh === 1) break;
    }
    const minmax = temps.pop()!;
    temps.forEach((t) => deleteTarget(gl, t));
    this.raw = { tex, w, h, minmax, invert };
    this.depthVersion++;
    this.request();
  }

  /** GPU-side preprocessing for the depth model. Returns a CHW Float32Array, ImageNet-normalised. */
  modelInput(mw: number, mh: number): Float32Array {
    if (!this.src) throw new Error('No image');
    const gl = this.gl;
    const total = mw * mh * 3;
    const tw = 1024;
    const th = Math.ceil(total / 4 / tw);
    const t = createTarget(gl, tw, th, 'rgba32f', { filter: 'nearest' });
    const lod = Math.max(0, Math.log2(Math.max(this.srcW / mw, this.srcH / mh)));
    this.p.modelInput.use().tex('uSrc', this.src).i('uSize', [mw, mh]).i('uTW', tw).f('uLod', lod);
    drawTo(gl, t);
    const out = new Float32Array(tw * th * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, tw, th, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    deleteTarget(gl, t);
    return out.subarray(0, total);
  }

  /** Nearness (0 far .. 1 near) at image coords u,v (0..1), median of a 5x5 neighbourhood. */
  depthAt(u: number, v: number): number | null {
    const set = this.sets.preview ?? this.sets.draft;
    if (!set || set.keys.depth === undefined) return null;
    const gl = this.gl;
    const x = Math.max(0, Math.min(set.w - 5, Math.round(u * set.w) - 2));
    const y = Math.max(0, Math.min(set.h - 5, Math.round(v * set.h) - 2));
    const buf = new Float32Array(25 * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, set.depth.fbo);
    gl.readPixels(x, y, 5, 5, gl.RGBA, gl.FLOAT, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const vals = Array.from({ length: 25 }, (_, i) => buf[i * 4]).sort((a, b) => a - b);
    return vals[12];
  }

  // ---------------------------------------------------------------- state + scheduling

  setState(doc: Doc, ui: UIState) {
    this.doc = doc;
    this.ui = ui;
    this.request();
  }

  request() {
    if (this.frame || this.lost) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderNow();
    });
  }

  previewSize() {
    const w = Math.min(this.srcW, PREVIEW_WIDTH, this.caps.maxViewport);
    return { w, h: Math.max(1, Math.round((this.srcH * w) / this.srcW)) };
  }

  private renderNow() {
    if (!this.src || !this.doc || !this.ui || this.lost) return;
    const t0 = performance.now();
    const quality: Quality = this.ui.interacting ? 'draft' : 'preview';
    const { w: pw, h: ph } = this.previewSize();
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    let set = this.sets[quality];
    if (!set) {
      const s = quality === 'draft' ? 0.5 : 1;
      set = this.sets[quality] = this.createSet(Math.max(1, Math.round(pw * s)), Math.max(1, Math.round(ph * s)), quality);
    }
    this.runPipeline(set, this.doc, this.ui);
    this.runFinal(set, this.doc, this.ui, null, pw, ph);
    this.onFrame?.({ quality, ms: performance.now() - t0 });
  }

  // ---------------------------------------------------------------- pipeline

  private createSet(w: number, h: number, quality: Quality): RenderSet {
    const gl = this.gl;
    const depthFmt = this.caps.floatLinear ? 'r32f' : 'r16f';
    return {
      w,
      h,
      quality,
      photo: createTarget(gl, w, h, 'rgba16f', { mips: true }),
      depth: createTarget(gl, w, h, depthFmt, { mips: true }),
      lit: createTarget(gl, w, h, 'rgba16f', { mips: true }),
      coc: createTarget(gl, w, h, 'rg16f', { filter: 'nearest' }),
      dof: createTarget(gl, w, h, 'rgba16f'),
      tile: null,
      tileD: null,
      tileSize: 0,
      keys: {},
    };
  }

  private deleteSet(s: RenderSet | undefined) {
    if (!s) return;
    const gl = this.gl;
    [s.photo, s.depth, s.lit, s.coc, s.dof, s.tile, s.tileD].forEach((t) => deleteTarget(gl, t));
  }

  private freeSets() {
    this.deleteSet(this.sets.draft);
    this.deleteSet(this.sets.preview);
    this.sets = {};
  }

  private runPipeline(set: RenderSet, doc: Doc, ui: UIState) {
    const gl = this.gl;
    const q = QUALITY[set.quality];
    const view = ui.view;

    // 1. photo
    const kPhoto = `${this.imageVersion}`;
    if (set.keys.photo !== kPhoto) {
      const lod = Math.max(0, Math.log2(this.srcW / set.w));
      this.p.linearize.use().tex('uSrc', this.src!).f('uLod', lod);
      drawTo(gl, set.photo);
      gl.bindTexture(gl.TEXTURE_2D, set.photo.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      set.keys.photo = kPhoto;
    }

    // 2. depth (joint bilateral upsample of raw model depth)
    const kDepth = `${kPhoto}|${this.depthVersion}`;
    if (set.keys.depth !== kDepth && this.raw) {
      this.p.depthRefine
        .use()
        .tex('uRaw', this.raw.tex)
        .tex('uMinMax', this.raw.minmax.tex)
        .tex('uGuide', set.photo.tex)
        .i('uRawSize', [this.raw.w, this.raw.h])
        .f('uGuideLod', Math.max(0, Math.log2(set.w / this.raw.w)))
        .f('uInvert', this.raw.invert ? 1 : 0);
      drawTo(gl, set.depth);
      gl.bindTexture(gl.TEXTURE_2D, set.depth.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      set.keys.depth = kDepth;
    }

    // 3. lighting
    const aspect = set.h / set.w;
    const lights = packLights(doc.lights, aspect);
    const sc = doc.scene;
    const lightView = view === 'normals' || view === 'albedo' || view === 'shading' ? view : 'final';
    const kLight = `${kDepth}|${JSON.stringify([lights.key, sc.ambient, sc.shadingRemoval, sc.relief, sc.normalSmoothing, sc.roughness, sc.specular, sc.shadows, sc.shadowSoftness, sc.shadowThickness, sc.toneCurve, lightView])}`;
    if (set.keys.light !== kLight) {
      const maxLod = set.lit.levels - 1;
      this.p.light
        .use()
        .tex('uPhoto', set.photo.tex)
        .tex('uDepth', set.depth.tex)
        .f('uRes', [set.w, set.h])
        .f('uAspect', aspect)
        .f('uRelief', sc.relief)
        // smoothing is specified at preview resolution; keep it the same physical size at other resolutions
        .f('uNormalLod', Math.max(0, sc.normalSmoothing + Math.log2(set.w / PREVIEW_WIDTH)))
        .f('uAmbient', sc.ambient)
        .f('uShadingRemoval', sc.shadingRemoval)
        .f('uFlatLod', Math.max(0, maxLod - 4))
        .f('uMaxLod', maxLod)
        .f('uRoughness', sc.roughness)
        .f('uSpecAmt', sc.specular ? 1 : 0)
        .f('uShadowSoft', sc.shadowSoftness)
        .f('uThickness', sc.shadowThickness)
        .i('uCurve', CURVE_CODES[sc.toneCurve])
        .i('uNumLights', lights.count)
        .i('uShadowSteps', q.shadowSteps)
        .i('uShadows', sc.shadows ? 1 : 0)
        .i('uView', VIEW_CODES[lightView])
        .f('uLPos', lights.pos)
        .f('uLCol', lights.col)
        .f('uLDir', lights.dir)
        .f('uLPar', lights.par);
      drawTo(gl, set.lit);
      gl.bindTexture(gl.TEXTURE_2D, set.lit.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      set.keys.light = kLight;
    }

    // 4. circle of confusion + tile max
    const cam = doc.camera;
    const maxCoc = maxCocPx(doc, set.w);
    const needCoc = (cam.dof && maxCoc >= 0.5) || view === 'focus';
    const kCoc = `${kDepth}|${JSON.stringify([cam.focalLength, cam.focusDistance, cam.fstopIndex, cam.baseFstopIndex, cam.sourceAllInFocus, cam.nearDistance, cam.farDistance, cam.blurScale])}`;
    if (needCoc && set.keys.coc !== kCoc) {
      this.p.coc
        .use()
        .tex('uDepth', set.depth.tex)
        .f('uNear', cam.nearDistance)
        .f('uFar', cam.farDistance)
        .f('uFocus', cam.focusDistance)
        .f('uFocal', cam.focalLength)
        .f('uN', fstop(cam.fstopIndex))
        .f('uN0', fstop(cam.baseFstopIndex))
        .f('uPxPerMM', set.w / 36)
        .f('uMaxCoc', cocCap(set.w))
        .f('uAllFocus', cam.sourceAllInFocus ? 1 : 0)
        .f('uBlurScale', cam.blurScale);
      drawTo(gl, set.coc);
      // tiles: sized so the dilation radius stays small
      const tileSize = Math.min(64, Math.max(16, Math.ceil(cocCap(set.w) / 12)));
      if (set.tileSize !== tileSize) {
        deleteTarget(gl, set.tile);
        deleteTarget(gl, set.tileD);
        const tw = Math.ceil(set.w / tileSize);
        const th = Math.ceil(set.h / tileSize);
        set.tile = createTarget(gl, tw, th, 'r16f', { filter: 'nearest' });
        set.tileD = createTarget(gl, tw, th, 'r16f', { filter: 'nearest' });
        set.tileSize = tileSize;
      }
      this.p.tileMax.use().tex('uCoc', set.coc.tex).i('uSrcSize', [set.w, set.h]).i('uTile', tileSize);
      drawTo(gl, set.tile!);
      const radius = Math.min(16, Math.ceil(maxCoc / tileSize));
      this.p.tileDilate.use().tex('uTile', set.tile!.tex).i('uSize', [set.tile!.w, set.tile!.h]).i('uRadius', radius);
      drawTo(gl, set.tileD!);
      set.keys.coc = kCoc;
    }

    // 5. bokeh gather
    if (cam.dof && maxCoc >= 0.5 && view === 'final') {
      const kDof = `${kLight}|${kCoc}`;
      if (set.keys.dof !== kDof) {
        this.p.dof
          .use()
          .tex('uLit', set.lit.tex)
          .tex('uCoc', set.coc.tex)
          .tex('uTile', set.tileD!.tex)
          .f('uRes', [set.w, set.h])
          .i('uMaxSamples', q.dofSamples)
          .f('uMaxLod', 6);
        drawTo(gl, set.dof);
        set.keys.dof = kDof;
      }
    }
  }

  private runFinal(set: RenderSet, doc: Doc, ui: UIState, target: Target | null, w: number, h: number) {
    const cam = doc.camera;
    const useDof = cam.dof && maxCocPx(doc, set.w) >= 0.5 && ui.view === 'final';
    const exp = exposure(cam);
    this.p.final
      .use()
      .tex('uImg', useDof ? set.dof.tex : set.lit.tex)
      .tex('uPhoto', set.photo.tex)
      .tex('uDepth', set.depth.tex)
      .tex('uCoc', set.coc.tex)
      .f('uExposure', exp.multiplier)
      .f('uStrength', doc.scene.strength)
      .f('uGrain', cam.grain ? cam.grainAmount : 0)
      .f('uIsoGain', cam.iso / 100)
      .f('uMaxCoc', cocCap(set.w))
      .f('uFlipY', target ? 0 : 1)
      .f('uDither', 1)
      .i('uCurve', CURVE_CODES[doc.scene.toneCurve])
      .i('uView', VIEW_CODES[ui.view])
      .i('uShowOriginal', ui.showOriginal ? 1 : 0);
    drawTo(this.gl, target, w, h);
  }

  // ---------------------------------------------------------------- export

  exportSize() {
    const lim = Math.min(this.caps.maxTexture, this.caps.maxViewport, this.caps.maxRenderbuffer);
    const s = Math.min(1, lim / Math.max(this.srcW, this.srcH));
    return { w: Math.floor(this.srcW * s), h: Math.floor(this.srcH * s), limited: s < 1 };
  }

  /** Render at full resolution with export quality and encode a PNG. Frees preview buffers meanwhile. */
  async exportPNG(doc: Doc): Promise<Blob> {
    if (!this.src) throw new Error('No image loaded');
    const gl = this.gl;
    const { w, h } = this.exportSize();
    this.freeSets();
    const ui: UIState = { ...(this.ui as UIState), view: 'final', showOriginal: false, interacting: false };
    let set: RenderSet | undefined;
    try {
      set = this.createSet(w, h, 'export');
      this.runPipeline(set, doc, ui);
      this.canvas.width = w;
      this.canvas.height = h;
      this.runFinal(set, doc, ui, null, w, h);
      const err = gl.getError();
      if (err === gl.OUT_OF_MEMORY) throw new Error('The GPU ran out of memory at full resolution.');
      // toBlob snapshots the drawing buffer synchronously, before it is presented/cleared.
      const blob = await new Promise<Blob | null>((res) => this.canvas.toBlob(res, 'image/png'));
      if (!blob) throw new Error('PNG encoding failed');
      return blob;
    } finally {
      this.deleteSet(set);
      const { w: pw, h: ph } = this.previewSize();
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.request();
    }
  }

  /** Read back the current canvas-resolution final image as RGBA8 (used by tests/diagnostics). */
  readCanvasPixels(): { w: number; h: number; data: Uint8Array } {
    // Render synchronously so the drawing buffer is valid, then read it.
    this.renderNow();
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return { w, h, data };
  }

  dispose() {
    this.freeSets();
    const gl = this.gl;
    if (this.src) gl.deleteTexture(this.src);
    if (this.raw) {
      gl.deleteTexture(this.raw.tex);
      deleteTarget(gl, this.raw.minmax);
    }
  }
}

// ------------------------------------------------------------------ light packing

export function lightWorld(l: Light, aspect: number): [number, number, number] {
  return [l.x, l.y * aspect, l.height];
}

function norm(v: number[]): [number, number, number] {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

export function packLights(all: Light[], aspect: number) {
  const on = all.filter((l) => l.enabled && l.intensity > 0).slice(0, S.MAX_LIGHTS_GLSL);
  const n = S.MAX_LIGHTS_GLSL;
  const pos = new Float32Array(n * 4);
  const col = new Float32Array(n * 4);
  const dir = new Float32Array(n * 4);
  const par = new Float32Array(n * 4);
  on.forEach((l, i) => {
    const P = lightWorld(l, aspect);
    const type = l.type === 'point' ? 0 : l.type === 'spot' ? 1 : 2;
    pos.set([P[0], P[1], P[2], type], i * 4);
    const c = lightLinearColor(l.colorMode, l.kelvin, l.rgb);
    col.set([c[0] * l.intensity, c[1] * l.intensity, c[2] * l.intensity, type === 2 ? 0 : l.falloff * 4], i * 4);
    let cosInner = 1;
    if (type === 2) {
      const d = norm([P[0] - 0.5, P[1] - 0.5 * aspect, P[2]]);
      dir.set([d[0], d[1], d[2], 0], i * 4);
    } else if (type === 1) {
      const d = norm([l.targetX - P[0], l.targetY * aspect - P[1], 0 - P[2]]);
      const outer = (l.coneAngle * Math.PI) / 180;
      const inner = outer * (1 - 0.95 * l.coneSoftness);
      cosInner = Math.cos(inner);
      dir.set([d[0], d[1], d[2], Math.cos(outer)], i * 4);
    }
    const radius = type === 2 ? l.size * 0.25 : l.size * 0.15;
    par.set([radius, cosInner, l.specular, l.castShadows ? 1 : 0], i * 4);
  });
  const key = JSON.stringify([on.length, Array.from(pos), Array.from(col), Array.from(dir), Array.from(par)]);
  return { count: on.length, pos, col, dir, par, key };
}
