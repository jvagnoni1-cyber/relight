// Minimal WebGL2 helpers: float render targets, programs with cached uniforms, fullscreen triangle.

export type Fmt = 'rgba16f' | 'rg16f' | 'r16f' | 'r32f' | 'rg32f' | 'rgba32f' | 'rgba8';

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
  fmt: Fmt;
  levels: number;
}

export interface Caps {
  floatLinear: boolean; // OES_texture_float_linear: R32F is filterable (and so mipmappable)
  maxTexture: number;
  maxRenderbuffer: number;
  maxViewport: number;
}

function fmtInfo(gl: WebGL2RenderingContext, f: Fmt) {
  switch (f) {
    case 'rgba16f': return { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    case 'rg16f': return { internal: gl.RG16F, format: gl.RG, type: gl.HALF_FLOAT };
    case 'r16f': return { internal: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT };
    case 'r32f': return { internal: gl.R32F, format: gl.RED, type: gl.FLOAT };
    case 'rg32f': return { internal: gl.RG32F, format: gl.RG, type: gl.FLOAT };
    case 'rgba32f': return { internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT };
    case 'rgba8': return { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
  }
}

export function initGL(canvas: HTMLCanvasElement): { gl: WebGL2RenderingContext; caps: Caps } {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is not available in this browser.');
  if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new Error('This GPU/browser cannot render to float textures (EXT_color_buffer_float missing).');
  }
  const floatLinear = !!gl.getExtension('OES_texture_float_linear');
  const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
  return {
    gl,
    caps: {
      floatLinear,
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbuffer: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxViewport: Math.min(vp[0], vp[1]),
    },
  };
}

export function createTarget(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  fmt: Fmt,
  opts: { mips?: boolean; filter?: 'linear' | 'nearest' } = {},
): Target {
  const { internal } = fmtInfo(gl, fmt);
  const levels = opts.mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
  const lin = (opts.filter ?? 'linear') === 'linear';
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.mips ? gl.LINEAR_MIPMAP_LINEAR : lin ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, lin ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    throw new Error(`Framebuffer incomplete (${fmt} ${w}x${h}): 0x${status.toString(16)}`);
  }
  return { tex, fbo, w, h, fmt, levels };
}

export function deleteTarget(gl: WebGL2RenderingContext, t: Target | null | undefined) {
  if (!t) return;
  gl.deleteFramebuffer(t.fbo);
  gl.deleteTexture(t.tex);
}

/** Upload a float array as a single-channel float texture (no render target). */
export function createFloatTexture(gl: WebGL2RenderingContext, data: Float32Array, w: number, h: number): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, data);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/** Upload an image as an sRGB texture: sampling returns linear light, and mip filtering happens in linear. */
export function createImageTexture(
  gl: WebGL2RenderingContext,
  img: TexImageSource & { width: number; height: number },
  srgb: boolean,
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
  const levels = Math.floor(Math.log2(Math.max(img.width, img.height))) + 1;
  gl.texStorage2D(gl.TEXTURE_2D, levels, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, img.width, img.height);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

type UniformValue = number | boolean | number[] | Float32Array | Int32Array;

export class Program {
  readonly prog: WebGLProgram;
  private locs = new Map<string, WebGLUniformLocation | null>();
  private samplers = new Map<string, number>();
  constructor(private gl: WebGL2RenderingContext, vs: string, fs: string, readonly name: string) {
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        const numbered = src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n');
        throw new Error(`Shader "${name}" failed to compile:\n${log}\n${numbered}`);
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program "${name}" failed to link: ${gl.getProgramInfoLog(p)}`);
    this.prog = p;
    // Assign texture units to samplers in declaration order.
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    gl.useProgram(p);
    let unit = 0;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!;
      if (info.type === gl.SAMPLER_2D) {
        this.samplers.set(info.name, unit);
        gl.uniform1i(gl.getUniformLocation(p, info.name), unit);
        unit++;
      }
    }
  }
  private loc(name: string) {
    if (!this.locs.has(name)) this.locs.set(name, this.gl.getUniformLocation(this.prog, name));
    return this.locs.get(name)!;
  }
  use() {
    this.gl.useProgram(this.prog);
    return this;
  }
  tex(name: string, tex: WebGLTexture) {
    const unit = this.samplers.get(name);
    if (unit === undefined) return this; // optimised out
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    return this;
  }
  /** Float uniforms: number → float, arrays by length → vecN (or vec4 arrays when length > 4). */
  f(name: string, v: UniformValue) {
    const gl = this.gl;
    const l = this.loc(name);
    if (l === null) return this;
    if (typeof v === 'number' || typeof v === 'boolean') gl.uniform1f(l, +v);
    else if (v.length === 2) gl.uniform2fv(l, v as Float32Array);
    else if (v.length === 3) gl.uniform3fv(l, v as Float32Array);
    else gl.uniform4fv(l, v as Float32Array);
    return this;
  }
  i(name: string, v: number | boolean | number[]) {
    const gl = this.gl;
    const l = this.loc(name);
    if (l === null) return this;
    if (Array.isArray(v)) {
      if (v.length === 2) gl.uniform2iv(l, v);
      else gl.uniform3iv(l, v);
    } else gl.uniform1i(l, +v);
    return this;
  }
}

/** Draw a fullscreen triangle into `target` (or the canvas when null). */
export function drawTo(gl: WebGL2RenderingContext, target: Target | null, w?: number, h?: number) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
  gl.viewport(0, 0, target ? target.w : w!, target ? target.h : h!);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
