// All per-pixel work lives here. Texture convention for intermediate targets: uv.y = 0 is the TOP of the photo.

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 outColor;
`;

const COMMON = /* glsl */ `
const float PI = 3.14159265;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 srgbEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 srgbDecode(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
// Interleaved gradient noise (Jimenez 2014): cheap per-pixel jitter.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// ---- Camera response curves --------------------------------------------------------------
// The photo is modelled as display = T(scene). We invert T on input and re-apply it on output,
// so "no change" is an exact identity for every curve, and exposure acts on scene-linear radiance.
// 0 = linear (clip), 1 = Reinhard (extended, white point RW), 2 = filmic (ACES fit, normalised at FW).
const float RW = 4.0;
const float FW = 8.0;
float acesFit(float x) { return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14); }
float toneFwd1(float x, int c) {
  x = max(x, 0.0);
  if (c == 1) return min(x * (1.0 + x / (RW * RW)) / (1.0 + x), 1.0);
  if (c == 2) return min(acesFit(x) / acesFit(FW), 1.0);
  return min(x, 1.0);
}
float toneInv1(float y, int c) {
  y = clamp(y, 0.0, 1.0);
  if (c == 1) {
    float a = 1.0 / (RW * RW);
    float b = 1.0 - y;
    return (-b + sqrt(b * b + 4.0 * a * y)) / (2.0 * a);
  }
  if (c == 2) {
    float yf = y * acesFit(FW);
    float A = 2.43 * yf - 2.51;
    float B = 0.59 * yf - 0.03;
    float C = 0.14 * yf;
    return (-B - sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * A);
  }
  return y;
}
// Hue-preserving: the curve acts on the brightest channel and RGB is scaled with it, so brightening keeps
// colour saturation instead of drifting every channel toward white (which reads as a milky haze).
// Only light pushed well past the photo's own white point (more than the photo could ever contain) is
// rolled off toward white, so the round trip T(T^-1(photo)) remains an exact identity.
float whitePoint(int c) { return c == 1 ? RW : (c == 2 ? FW : 1.0); }
vec3 toneInv(vec3 y, int c) {
  y = clamp(y, 0.0, 1.0);
  float m = max(max(y.r, y.g), y.b);
  if (m < 1e-6) return vec3(0.0);
  return y * (toneInv1(m, c) / m);
}
vec3 toneFwd(vec3 x, int c) {
  x = max(x, 0.0);
  float m = max(max(x.r, x.g), x.b);
  if (m < 1e-6) return vec3(0.0);
  float t = toneFwd1(m, c);
  vec3 o = x * (t / m);
  float W = whitePoint(c);
  return mix(o, vec3(t), smoothstep(W, 4.0 * W, m));
}
`;

/** sRGB8 source (hardware-decoded to linear) → display-linear float photo at the set's resolution. */
export const LINEARIZE_FS = HEADER + /* glsl */ `
uniform sampler2D uSrc;
uniform float uLod;
void main() {
  outColor = vec4(textureLod(uSrc, vUv, uLod).rgb, 1.0);
}`;

/**
 * Model input: ImageNet-normalised sRGB in planar CHW order. Texel t of the (TW x TH) target packs tensor
 * elements 4t..4t+3, so a single readPixels returns the flat tensor with no CPU-side rearranging.
 */
export const MODEL_INPUT_FS = HEADER + COMMON + /* glsl */ `
uniform sampler2D uSrc;
uniform ivec2 uSize;   // model input W, H
uniform int uTW;       // packing target width in texels
uniform float uLod;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int plane = uSize.x * uSize.y;
  vec3 mean = vec3(0.485, 0.456, 0.406);
  vec3 stdv = vec3(0.229, 0.224, 0.225);
  vec4 r = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    int idx = (p.y * uTW + p.x) * 4 + k;
    int c = idx / plane;
    if (c > 2) break;
    int rem = idx - c * plane;
    int y = rem / uSize.x;
    int x = rem - y * uSize.x;
    vec2 uv = (vec2(x, y) + 0.5) / vec2(uSize);
    vec3 n = (srgbEncode(textureLod(uSrc, uv, uLod).rgb) - mean) / stdv;
    r[k] = c == 0 ? n.r : (c == 1 ? n.g : n.b);
  }
  outColor = r;
}`;

/** Depth from a user-supplied greyscale image (white = near). */
export const DEPTH_FROM_IMAGE_FS = HEADER + /* glsl */ `
uniform sampler2D uSrc;
void main() { outColor = vec4(textureLod(uSrc, vUv, 0.0).r, 0.0, 0.0, 1.0); }`;

/** Fallback depth guess when no model is available: lower in frame = nearer, softly modulated by luminance. */
export const DEPTH_FALLBACK_FS = HEADER + COMMON + /* glsl */ `
uniform sampler2D uSrc;
void main() {
  float l = luma(textureLod(uSrc, vUv, 5.0).rgb);
  float g = smoothstep(0.25, 1.0, vUv.y);
  outColor = vec4(0.15 + 0.7 * g + 0.15 * l, 0.0, 0.0, 1.0);
}`;

/** Min/max reduction, 8x8 texels per output texel. Output RG = (min, max). */
export const REDUCE_FS = HEADER + /* glsl */ `
uniform sampler2D uSrc;
uniform ivec2 uSrcSize;
uniform int uFirst;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy) * 8;
  float mn = 1e30, mx = -1e30;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
    ivec2 q = base + ivec2(x, y);
    if (q.x < uSrcSize.x && q.y < uSrcSize.y) {
      vec2 v = texelFetch(uSrc, q, 0).rg;
      if (uFirst == 1) v = vec2(v.r);
      mn = min(mn, v.x);
      mx = max(mx, v.y);
    }
  }
  outColor = vec4(mn, mx, 0.0, 1.0);
}`;

/**
 * Joint bilateral upsampling of the low-res model depth to the working resolution, guided by the photo so
 * depth edges snap to colour edges. Output: nearness in 0..1 (1 = nearest).
 */
export const DEPTH_REFINE_FS = HEADER + /* glsl */ `
uniform sampler2D uRaw;
uniform sampler2D uMinMax;
uniform sampler2D uGuide;
uniform ivec2 uRawSize;
uniform float uGuideLod;
uniform float uInvert;   // 1 if raw values are distances (bigger = farther)
void main() {
  vec2 mm = texelFetch(uMinMax, ivec2(0), 0).rg;
  vec3 g0 = sqrt(max(textureLod(uGuide, vUv, 0.0).rgb, 0.0));
  vec2 rp = vUv * vec2(uRawSize) - 0.5;
  ivec2 b = ivec2(floor(rp));
  vec2 f = rp - vec2(b);
  float acc = 0.0, wsum = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
    ivec2 q = clamp(b + ivec2(i, j), ivec2(0), uRawSize - 1);
    vec2 d = vec2(i, j) - f;
    float ws = exp(-dot(d, d) / (2.0 * 0.9 * 0.9));
    vec3 gq = sqrt(max(textureLod(uGuide, (vec2(q) + 0.5) / vec2(uRawSize), uGuideLod).rgb, 0.0));
    vec3 dc = g0 - gq;
    float wr = exp(-dot(dc, dc) / (2.0 * 0.08 * 0.08));
    float w = ws * wr + 1e-6 * ws;
    acc += texelFetch(uRaw, q, 0).r * w;
    wsum += w;
  }
  float d = acc / wsum;
  float n = (d - mm.x) / max(mm.y - mm.x, 1e-6);
  n = mix(n, 1.0 - n, uInvert);
  outColor = vec4(clamp(n, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

export const MAX_LIGHTS_GLSL = 8;

/** Shared camera-space geometry: x right, y down, z away from the camera, in metres. */
const GEOMETRY = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uRes;
uniform float uAspect;     // H / W
uniform float uNear, uFar; // metres
uniform float uK;          // sensor width / focal length: lateral metres per metre of depth across the frame
float nearness(vec2 uv, float lod) { return textureLod(uDepth, uv, lod).r; }
float zOf(float n) { return 1.0 / mix(1.0 / uFar, 1.0 / uNear, n); }
vec3 unproject(vec2 uv, float z) { return vec3((uv.x - 0.5) * uK * z, (uv.y - 0.5) * uAspect * uK * z, z); }
vec2 project(vec3 q) { return vec2(q.x / (uK * q.z) + 0.5, q.y / (uAspect * uK * q.z) + 0.5); }

// Every light points at the subject: full strength in the inner half of its beam, fading to nothing at the edge.
// l: direction to the light, rel: the light's place relative to the subject, c: cosine of the beam's half angle.
float beam(vec3 l, vec3 rel, float c) { return smoothstep(c, sqrt(0.5 + 0.5 * c), dot(l, normalize(rel))); }
`;

/**
 * Surface directions from true 3D geometry: neighbours are unprojected to metres and crossed, so a wall seen
 * at an angle, a floor and a cheek all face the right way. Per axis the side with the smaller depth step is
 * used, so a surface never borrows the slope of whatever is behind its outline.
 * Depth models draw people and objects as near-flat cut-outs with sharp outlines. Real ones curve away from
 * the camera at the outline, which is what catches a back light, so normals just inside an outline are bent
 * outward. Output: xyz normal (x right, y down, z toward the camera), w = distance (m).
 */
export const NORMAL_FS = HEADER + GEOMETRY + /* glsl */ `
uniform float uRelief;
uniform float uStep;       // finite-difference step, px
uniform float uRound;      // outline rounding strength
void main() {
  vec2 uv = vUv, e = uStep / uRes;
  float lod = max(log2(uStep) - 1.0, 0.0);
  vec3 P = unproject(uv, zOf(nearness(uv, lod)));
  vec3 r = unproject(uv + vec2(e.x, 0.0), zOf(nearness(uv + vec2(e.x, 0.0), lod))) - P;
  vec3 l = P - unproject(uv - vec2(e.x, 0.0), zOf(nearness(uv - vec2(e.x, 0.0), lod)));
  vec3 d = unproject(uv + vec2(0.0, e.y), zOf(nearness(uv + vec2(0.0, e.y), lod))) - P;
  vec3 u = P - unproject(uv - vec2(0.0, e.y), zOf(nearness(uv - vec2(0.0, e.y), lod)));
  // the two sides agree on a smooth surface: average them; at an outline keep only the flatter one
  float wx = abs(r.z) / (abs(r.z) + abs(l.z) + 1e-7), wy = abs(d.z) / (abs(d.z) + abs(u.z) + 1e-7);
  vec3 tx = mix(r, l, smoothstep(0.25, 0.75, wx)), ty = mix(d, u, smoothstep(0.25, 0.75, wy));
  vec3 Nc = normalize(cross(ty, tx));                    // camera frame, facing the viewer
  vec3 V = -normalize(P);
  float facing = dot(Nc, V);
  if (facing < 0.08) Nc = normalize(Nc + V * (0.08 - facing)); // seen edge-on: noise may tip it past, never flip it
  vec3 N = normalize(vec3(Nc.xy * uRelief, max(-Nc.z, 0.0) + (1.0 - uRelief) * 0.15));
  vec2 rim = vec2(0.0);
  for (int k = 1; k <= 4; k++) {
    float rad = uRes.x * 0.005 * float(k);
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.5235988 + float(k) * 0.26;
      vec2 dir = vec2(cos(a), sin(a));
      vec2 q = uv + dir * rad / uRes;
      if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) continue;
      vec3 Q = unproject(q, zOf(nearness(q, 1.0)));
      float back = -dot(Q - P, Nc);                        // how far the neighbour lies behind our tangent plane
      rim += dir * smoothstep(0.05, 0.14, back / P.z);
    }
  }
  N = normalize(N + vec3(rim / 48.0 * 3.2 * uRound, 0.0));
  outColor = vec4(N, P.z);
}`;

/** One edge-aware (a-trous) smoothing step for normals: averages along a surface, never across an outline. */
export const NORMAL_SMOOTH_FS = HEADER + /* glsl */ `
uniform sampler2D uSrc;
uniform float uStep;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), mx = textureSize(uSrc, 0) - 1;
  vec4 c = texelFetch(uSrc, p, 0);
  vec3 acc = c.xyz; float w = 1.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (x == 0 && y == 0) continue;
    vec4 q = texelFetch(uSrc, clamp(p + ivec2(vec2(x, y) * uStep), ivec2(0), mx), 0);
    float k = exp(-float(x * x + y * y) / 4.0) * exp(-abs(q.w - c.w) / (c.w * 0.03)) * pow(max(dot(q.xyz, c.xyz), 0.0), 6.0);
    acc += q.xyz * k; w += k;
  }
  outColor = vec4(normalize(acc / w), c.w);
}`;

/** Log brightness of the photo at low resolution. R = smoothed estimate, G = this texel's own value, B = distance. */
export const ILLUM_INIT_FS = HEADER + COMMON + GEOMETRY + /* glsl */ `
uniform sampler2D uPhoto;
uniform float uLod;
void main() {
  vec3 c = textureLod(uPhoto, vUv, uLod).rgb;
  float l = log(max(luma(c), 0.0008));
  outColor = vec4(l, l, zOf(nearness(vUv, uLod)), 1.0);
}`;

/**
 * How the scene is already lit. Brightness is spread along surfaces with a growing footprint, stopping at depth
 * edges and at strong brightness edges (cast shadows, a lit window against a dark room). What survives is the
 * slowly varying part, i.e. mostly light rather than paint.
 */
export const ILLUM_SMOOTH_FS = HEADER + /* glsl */ `
uniform sampler2D uSrc;
uniform float uStep;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), mx = textureSize(uSrc, 0) - 1;
  vec4 c = texelFetch(uSrc, p, 0);
  float acc = c.r, w = 1.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (x == 0 && y == 0) continue;
    vec4 q = texelFetch(uSrc, clamp(p + ivec2(vec2(x, y) * uStep), ivec2(0), mx), 0);
    float dl = (q.r - c.r) / 1.1, dz = log(q.b / c.b) / 0.25;
    float k = exp(-float(x * x + y * y) / 5.0 - dl * dl - dz * dz);
    acc += q.r * k; w += k;
  }
  outColor = vec4(acc / w, c.gb, 1.0);
}`;

/**
 * Coarse statistics used to choose the subject: each output texel summarises one cell of the photo.
 * R = mean brightness, G = fine contrast (is it in focus?), B = nearness, A = share of blown-out pixels.
 */
export const ANALYSE_FS = HEADER + COMMON + /* glsl */ `
uniform sampler2D uPhoto;
uniform sampler2D uDepth;
uniform vec2 uGrid;
uniform vec2 uRes;
void main() {
  vec2 o = floor(gl_FragCoord.xy) / uGrid, px = 1.0 / uRes;
  float L = 0.0, S = 0.0, Z = 0.0, C = 0.0;
  for (int j = 0; j < 14; j++) for (int i = 0; i < 14; i++) {
    vec2 uv = o + (vec2(i, j) + 0.5) / 14.0 / uGrid;
    vec3 c = textureLod(uPhoto, uv, 0.0).rgb;
    float l = sqrt(luma(c));
    float n = sqrt(luma(textureLod(uPhoto, uv + vec2(px.x, 0.0), 0.0).rgb)) + sqrt(luma(textureLod(uPhoto, uv - vec2(px.x, 0.0), 0.0).rgb))
            + sqrt(luma(textureLod(uPhoto, uv + vec2(0.0, px.y), 0.0).rgb)) + sqrt(luma(textureLod(uPhoto, uv - vec2(0.0, px.y), 0.0).rgb));
    L += luma(c);
    S += abs(4.0 * l - n);
    Z += textureLod(uDepth, uv, 0.0).r;
    C += step(0.96, max(max(c.r, c.g), c.b));
  }
  outColor = vec4(L, S, Z, C) / 196.0;
}`;

/**
 * Relighting in a metric camera space, so lights obey the inverse-square law against real distances.
 *   scene = T^-1(photo) * ambient + base * sum(E_i * wrappedLambert_i * shadow_i)
 * base is an estimate of the surface itself: the photo with part of its existing light divided out, so an
 * area that was in shadow can take new light. Things that emit light (windows, sky, lamps) take none.
 */
/**
 * Light arriving at each pixel. RGB = with shadows, A = brightness without them, so the next pass can filter the
 * shadow noise and leave surface detail untouched. Kept apart from the photo: only moves when a light or the shape does.
 */
export const LIGHT_FS = HEADER + COMMON + GEOMETRY + /* glsl */ `
#define MAX_LIGHTS ${MAX_LIGHTS_GLSL}
uniform sampler2D uPhoto;
uniform sampler2D uNormal;
uniform float uDetail;
uniform vec2 uSubject;     // subject point (uv)
uniform float uScale;      // size of the lighting set: 1 = person-sized
uniform float uThick;      // occluder thickness as a fraction of subject distance
uniform int uNumLights;
uniform int uShadowSteps;
uniform int uShadows;
uniform vec4 uLRel[MAX_LIGHTS];  // xyz light position relative to the subject (m, camera space), w emitter radius (m)
uniform vec4 uLCol[MAX_LIGHTS];  // rgb linear colour * power (illumination at 1 m), w cosine of the beam's half angle

float lumLog(vec2 uv) { return log(luma(textureLod(uPhoto, uv, 0.0).rgb) + 0.02); }

// Shadow ray marched in metric space; occluders are the depth map's visible surfaces with finite thickness.
float shadowRay(vec3 P, vec3 L, float D, float beta, float jitter) {
  float pxm = uK * P.z / uRes.x;                       // metres per pixel at P
  float horiz = max(length(L.xy), 0.15);
  float t0 = 3.0 * pxm / horiz;
  float tEnd = D * 0.98;
  if (tEnd <= t0) return 1.0;
  float vis = 1.0;
  float n = float(uShadowSteps);
  float thick = uThick * P.z;
  for (int i = 0; i < 160; i++) {
    if (i >= uShadowSteps) break;
    float s = (float(i) + jitter) / n;
    float t = t0 + (tEnd - t0) * s * s;
    vec3 Q = P + L * t;
    if (Q.z < 0.05) break;
    vec2 uv = project(Q);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
    float stepPx = (tEnd - t0) * (2.0 * s + 1.0 / n) / n * horiz / (uK * Q.z / uRes.x);
    // Coarse mips would average thin things (hair, wires, nets) with what is behind them into a fake solid
    // sheet, so the prefilter is capped at 4 px and each hit only removes part of the light: a lone thin
    // occluder gives a partial shadow, a solid object (many consecutive hits) a full one.
    float zs = zOf(nearness(uv, clamp(log2(max(stepPx, 1.0)), 0.0, 2.0)));
    float behind = Q.z - zs * 1.006;                    // > 0: the ray is behind the visible surface
    if (behind > thick) continue;                       // further back than the object is deep: light passes
    float clear = smoothstep(-beta, beta, -behind * horiz / t);   // angular clearance vs emitter size
    vis *= 1.0 - 0.7 * (1.0 - clear);
    if (vis < 0.01) break;
  }
  return vis;
}

void main() {
  vec2 uv = vUv;
  float jitter = ign(gl_FragCoord.xy);
  vec3 N = normalize(texture(uNormal, uv).xyz);
  // Fine texture: the photo's own detail as a tiny bump map (brighter = slightly raised).
  vec2 px = 1.0 / uRes;
  vec2 gd = vec2(lumLog(uv + vec2(px.x, 0.0)) - lumLog(uv - vec2(px.x, 0.0)),
                 lumLog(uv + vec2(0.0, px.y)) - lumLog(uv - vec2(0.0, px.y))) * 0.5;
  N = normalize(N - vec3(clamp(gd * uDetail, -0.45, 0.45), 0.0));

  vec3 P = unproject(uv, zOf(nearness(uv, 0.0)));
  P += vec3(N.xy, -N.z) * P.z * 0.004;                 // lift off the surface to avoid self-shadowing
  vec3 S = unproject(uSubject, zOf(nearness(uSubject, 2.0)));
  vec3 E = vec3(0.0);
  float open = 0.0;
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uNumLights) break;
    vec3 d = S + uLRel[i].xyz - P;
    float D = max(length(d), 0.05);
    vec3 L = d / D;
    vec3 Ln = vec3(L.x, L.y, -L.z);                    // into the normal's frame (z toward camera)
    float ang = atan(uLRel[i].w, D);                    // angular radius of the emitter
    float w = clamp(ang, 0.0, 0.6);
    float nl = clamp((dot(N, Ln) + w) / (1.0 + w), 0.0, 1.0);
    nl *= beam(L, uLRel[i].xyz, uLCol[i].w);
    if (nl <= 0.0) continue;
    float ds = max(D / uScale, 0.25);
    vec3 e = uLCol[i].rgb / (ds * ds) * nl;            // inverse-square law
    open += luma(e);
    E += e * (uShadows == 1 ? shadowRay(P, L, D, max(ang, 0.01), jitter) : 1.0);
  }
  outColor = vec4(E, open);
}`;

/** The relit photo: the photo's own light, dimmed, plus the new light falling on the surfaces' own colours. */
export const COMPOSE_FS = HEADER + COMMON + GEOMETRY + /* glsl */ `
uniform sampler2D uPhoto;
uniform sampler2D uNormal;
uniform sampler2D uIllum;
uniform sampler2D uLight;
uniform float uAmbient;
#define MAX_LIGHTS ${MAX_LIGHTS_GLSL}
uniform float uShine;
uniform float uDetail;
uniform vec2 uSubject;
uniform float uScale;
uniform int uNumLights;
uniform vec4 uLRel[MAX_LIGHTS];
uniform vec4 uLCol[MAX_LIGHTS];
uniform vec2 uWater;       // a point on open water, or negative
uniform float uRecover;    // 0 = photo as is, 1 = fully even out the existing light
uniform float uDeband;
uniform int uCurve;
uniform int uView;         // 0 final, 2 normals, 4 light only, 6 surface

// Edge-aware read of the low-res light estimate: follow the texels whose brightness matches this pixel.
float illumAt(vec2 uv, float ownLog) {
  ivec2 sz = textureSize(uIllum, 0);
  vec2 q = uv * vec2(sz) - 0.5;
  ivec2 b = ivec2(floor(q));
  vec2 f = q - vec2(b);
  float acc = 0.0, w = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
    vec4 t = texelFetch(uIllum, clamp(b + ivec2(i, j), ivec2(0), sz - 1), 0);
    vec2 d = vec2(i, j) - f;
    float dl = (t.g - ownLog) / 0.7;
    float k = exp(-dot(d, d) / 1.6 - dl * dl) + 1e-5;
    acc += t.r * k; w += k;
  }
  return acc / w;
}

// The surface's own colour. Only part of the estimated light is removed, because one photo cannot tell a dark
// jacket from a jacket in the dark.
vec3 surface(vec2 uv, vec3 photo) {
  vec3 soft = textureLod(uPhoto, uv, 2.0).rgb;
  // Near black, JPEG leaves blotches that would show up once lit: average over a wider area there.
  vec3 wide = textureLod(uPhoto, uv, 3.0).rgb;
  soft = mix(wide, soft, smoothstep(0.0008, 0.004, max(luma(wide), luma(soft))));
  float ls = luma(soft);
  vec3 c = mix(soft, photo, smoothstep(0.0005, 0.008, ls));      // deep shadows are mostly noise: smooth them
  float I = illumAt(uv, log(max(ls, 0.0008)));
  float d = log(0.20) - I;
  float gain = exp(clamp(d * (d > 0.0 ? uRecover : uRecover * 0.55), -1.2, 2.4));
  vec3 a = c * gain;
  float m = max(max(a.r, a.g), a.b);
  a *= (m > 0.75) ? (0.75 + 0.25 * (1.0 - exp(-(m - 0.75) / 0.25))) / m : 1.0;
  // Pure black holds no information: give it a faint neutral surface so its shape can still catch light.
  return a + vec3(0.011, 0.0105, 0.010) * uRecover * (1.0 - smoothstep(0.0, 0.012, ls));
}

// 8-bit skies show contour lines once dimmed. Average nearby pixels that differ by about one level or less.
vec3 deband(vec2 uv, vec3 c, float jitter) {
  vec3 e = sqrt(c), acc = e; float w = 1.0;
  for (int i = 0; i < 16; i++) {
    float a = 6.2831853 * (float(i) / 16.0 + jitter), r = 4.0 + 56.0 * fract(jitter * 7.0 + float(i) * 0.618);
    vec3 q = sqrt(textureLod(uPhoto, uv + vec2(cos(a), sin(a)) * r / uRes, 1.0).rgb);
    vec3 d = abs(q - e);
    float k = 1.0 - smoothstep(0.006, 0.012, max(max(d.r, d.g), d.b));
    acc += q * k; w += k;
  }
  acc /= w;
  // Wide, even gradients: ever larger averages are more precise than 8 bits, as long as they agree with the pixel.
  for (int l = 4; l <= 7; l++) {
    vec2 o = exp2(float(l)) * 0.5 / uRes;
    vec3 q = sqrt(0.25 * (textureLod(uPhoto, uv + o, float(l)).rgb + textureLod(uPhoto, uv - o, float(l)).rgb
                        + textureLod(uPhoto, uv + vec2(o.x, -o.y), float(l)).rgb + textureLod(uPhoto, uv + vec2(-o.x, o.y), float(l)).rgb));
    vec3 d = abs(q - acc);
    acc = mix(acc, q, 1.0 - smoothstep(0.005, 0.011, max(max(d.r, d.g), d.b)));
  }
  return acc * acc;
}

// Average the shadow noise over neighbours on the same surface, relative to the unshadowed light there.
// Along outlines the depth map is a pixel or two off, so there the photo's own colours decide which side a pixel is on.
vec3 lightAt(vec2 uv) {
  ivec2 p = ivec2(gl_FragCoord.xy), hi = ivec2(uRes) - 1;
  vec4 own = texelFetch(uLight, p, 0);
  vec4 g = texelFetch(uNormal, p, 0);
  vec3 acc = vec3(0.0), near = vec3(0.0);
  float open = 0.0, same = 0.0, close = 0.0;
  vec3 c0 = sqrt(texelFetch(uPhoto, p, 0).rgb), side = vec3(0.0);
  float sw = 0.0, jump = 0.0;
  for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++) {
    ivec2 q = clamp(p + ivec2(i, j), ivec2(0), hi);
    vec4 h = texelFetch(uNormal, q, 0);
    float kd = exp(-float(i * i + j * j) / 9.0 - abs(h.w - g.w) / (g.w * 0.015));
    float k = kd * pow(max(dot(h.xyz, g.xyz), 0.0), 8.0);
    vec4 t = texelFetch(uLight, q, 0);
    acc += t.rgb * k;
    open += t.a * k;
    near += t.rgb * kd;
    same += k; close += kd;
    vec3 dc = sqrt(texelFetch(uPhoto, q, 0).rgb) - c0;
    float kc = exp(-float(i * i + j * j) / 9.0 - dot(dc, dc) / 0.008);
    side += t.rgb * kc; sw += kc;
    if (abs(i) < 3 && abs(j) < 3) jump = max(jump, abs(h.w - g.w) / min(h.w, g.w));
  }
  vec3 e = open > 1e-6 ? acc / open * own.a : own.rgb;
  // A pixel that agrees with almost none of its neighbours is a misread outline, not a surface: use theirs.
  e = mix(near / close, e, smoothstep(0.15, 0.45, same / close));
  return mix(e, side / sw, smoothstep(0.03, 0.10, jump));
}

// How much this pixel belongs to the water: same tilt as the water point, and level with it.
float waterAt(vec2 uv, vec3 N) {
  if (uWater.x < 0.0) return 0.0;
  vec3 W = vec3(0.0);
  for (int i = 0; i < 9; i++) W += texture(uNormal, uWater + vec2(float(i % 3 - 1) * 0.02, float(i / 3) * 0.006)).xyz;
  W = normalize(W);
  vec3 P = unproject(uv, zOf(nearness(uv, 0.0))), Q = unproject(uWater, zOf(nearness(uWater, 2.0)));
  float off = abs(dot(P - Q, vec3(W.xy, -W.z))) / max(P.z, Q.z);
  return smoothstep(0.80, 0.93, dot(N, W)) * (1.0 - smoothstep(0.12, 0.25, off));
}

float lum1(vec2 uv, float lod) { return luma(textureLod(uPhoto, uv, lod).rgb); }

// Mirror-like part of the light. Materials are not known, so gloss is judged from the photo: glossy things already
// carry small highlights much brighter than their surroundings. Water glitters off its waves.
vec3 reflections(vec2 uv, vec3 N, float water, vec3 E) {
  if (uNumLights == 0 || (uShine <= 0.0 && water <= 0.0)) return vec3(0.0);
  vec2 px = 1.0 / uRes;
  float r = uRes.x * 0.006;
  float mean = lum1(uv, 6.0), top = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = 0.785398 * float(i);
    top = max(top, lum1(uv + vec2(cos(a), sin(a)) * r * px, 2.0));
  }
  float gloss = uShine * (0.2 + 0.8 * smoothstep(1.6, 4.0, (top + 0.01) / (mean + 0.03)));
  vec2 g = vec2(log(lum1(uv + vec2(px.x, 0.0), 0.5) + 0.02) - log(lum1(uv - vec2(px.x, 0.0), 0.5) + 0.02),
                log(lum1(uv + vec2(0.0, px.y), 0.5) + 0.02) - log(lum1(uv - vec2(0.0, px.y), 0.5) + 0.02)) * 0.5;
  N = normalize(N - vec3(clamp(g * mix(uDetail * 0.5, 1.6, water), -0.5, 0.5), 0.0));
  float power = mix(mix(18.0, 90.0, gloss), 45.0, water);
  vec3 P = unproject(uv, zOf(nearness(uv, 0.0))), S = unproject(uSubject, zOf(nearness(uSubject, 2.0)));
  vec3 V = normalize(vec3(-P.xy, P.z));                // toward the camera, in the normal's frame
  float own = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0).a;
  float vis = own > 1e-4 ? clamp(luma(E) / own, 0.0, 1.0) : 0.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uNumLights) break;
    vec3 d = S + uLRel[i].xyz - P;
    float D = max(length(d), 0.05);
    vec3 L = d / D, Ln = vec3(L.x, L.y, -L.z);
    float nl = dot(N, Ln);
    if (nl <= 0.0) continue;
    vec3 H = normalize(Ln + V);
    float f = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    float ds = max(D / uScale, 0.25);
    // Bigger lights give bigger, dimmer reflections.
    float p = power / (1.0 + power * 0.5 * pow(uLRel[i].w / D, 2.0));
    acc += uLCol[i].rgb / (ds * ds) * nl * beam(L, uLRel[i].xyz, uLCol[i].w) * f * (p + 8.0) / 8.0 * pow(max(dot(N, H), 0.0), p);
  }
  return acc * vis * mix(gloss, 1.0, water);
}

void main() {
  vec2 uv = vUv;
  vec3 photo = textureLod(uPhoto, uv, 0.0).rgb;
  vec3 N = normalize(texture(uNormal, uv).xyz);
  if (uView == 2) { outColor = vec4(srgbDecode(N * vec3(0.5, -0.5, 0.5) + 0.5), 1.0); return; }
  vec3 base = surface(uv, photo);
  if (uView == 6) { outColor = vec4(base, 1.0); return; }
  vec3 E = lightAt(uv);
  float water = waterAt(uv, N);
  vec3 R = reflections(uv, N, water, E);
  E *= 1.0 - 0.92 * water;
  if (uView == 4) { outColor = vec4((E + R) * 0.35, 1.0); return; }
  vec3 scene = toneInv(uDeband > 0.5 ? deband(uv, photo, ign(gl_FragCoord.xy)) : photo, uCurve);
  // Windows, lamps and open sky send out light of their own; a studio light does not brighten them.
  vec3 pb = textureLod(uPhoto, uv, 3.0).rgb;
  float emit = smoothstep(0.80, 0.97, max(max(pb.r, pb.g), pb.b)) * smoothstep(0.55, 0.8, max(max(photo.r, photo.g), photo.b));
  emit = max(emit, (1.0 - smoothstep(0.004, 0.02, nearness(uv, 0.0))) * smoothstep(0.12, 0.35, luma(pb)));
  outColor = vec4(max(scene * uAmbient + (base * E + R) * (1.0 - emit), 0.0), 1.0);
}`;

/**
 * Circle of confusion per pixel. Thin-lens: c = A f |S - z| / (z (S - f)), A = f / N, on a 36 mm sensor.
 * Unless the photo is marked all-in-focus, blur is relative to the base aperture the photo was shot at:
 * c_added = sqrt(max(c(N)^2 - c(N0)^2, 0)), so the base aperture reproduces the photo exactly.
 * Output RG: signed CoC in pixels (negative = in front of focus), nearness.
 */
export const COC_FS = HEADER + /* glsl */ `
uniform sampler2D uDepth;
uniform float uNear, uFar, uFocus, uFocal, uN, uN0, uPxPerMM, uMaxCoc, uAllFocus, uBlurScale;
float cocMM(float zmm, float N) {
  float S = uFocus * 1000.0;
  float A = uFocal / N;
  return A * uFocal * abs(S - zmm) / (zmm * max(S - uFocal, 1e-3));
}
void main() {
  float n = textureLod(uDepth, vUv, 0.0).r;
  float z = 1.0 / mix(1.0 / uFar, 1.0 / uNear, n) * 1000.0;
  float c = cocMM(z, uN);
  if (uAllFocus < 0.5) {
    float c0 = cocMM(z, uN0);
    c = sqrt(max(c * c - c0 * c0, 0.0));
  }
  float px = min(c * uPxPerMM * uBlurScale, uMaxCoc);
  float s = z < uFocus * 1000.0 ? -1.0 : 1.0;
  outColor = vec4(s * px, n, 0.0, 1.0);
}`;

/** Max |CoC| per TILE x TILE block. */
export const TILE_MAX_FS = HEADER + /* glsl */ `
uniform sampler2D uCoc;
uniform ivec2 uSrcSize;
uniform int uTile;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy) * uTile;
  float m = 0.0;
  for (int y = 0; y < 64; y++) {
    if (y >= uTile) break;
    for (int x = 0; x < 64; x++) {
      if (x >= uTile) break;
      ivec2 q = min(base + ivec2(x, y), uSrcSize - 1);
      m = max(m, abs(texelFetch(uCoc, q, 0).r));
    }
  }
  outColor = vec4(m, 0.0, 0.0, 1.0);
}`;

/** Dilate the tile max so every pixel knows the largest blur that could reach it. */
export const TILE_DILATE_FS = HEADER + /* glsl */ `
uniform sampler2D uTile;
uniform ivec2 uSize;
uniform int uRadius;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float m = 0.0;
  for (int y = -16; y <= 16; y++) {
    if (abs(y) > uRadius) continue;
    for (int x = -16; x <= 16; x++) {
      if (abs(x) > uRadius) continue;
      ivec2 q = clamp(p + ivec2(x, y), ivec2(0), uSize - 1);
      m = max(m, texelFetch(uTile, q, 0).r);
    }
  }
  outColor = vec4(m, 0.0, 0.0, 1.0);
}`;

/**
 * Variable-radius bokeh gather ("scatter-as-gather"). A golden-angle disk of radius R (dilated tile max) is
 * sampled; each sample contributes if its own CoC reaches this pixel. Samples behind the centre have their
 * CoC clamped so sharp foreground does not get background bleeding. Each sample is fetched from the mip
 * level that matches the sample spacing (capped by its own CoC), so large disks have no gaps.
 */
export const DOF_FS = HEADER + COMMON + /* glsl */ `
uniform sampler2D uLit;
uniform sampler2D uCoc;
uniform sampler2D uTile;
uniform vec2 uRes;
uniform int uMaxSamples;
uniform float uMaxLod;
void main() {
  vec2 uv = vUv;
  float R = texture(uTile, uv).r;
  vec3 c0 = textureLod(uLit, uv, 0.0).rgb;
  if (R < 0.5) { outColor = vec4(c0, 1.0); return; }
  vec2 cc = textureLod(uCoc, uv, 0.0).rg;
  float cSize = abs(cc.r);
  int N = clamp(int(R * R * 0.2) + 12, 12, uMaxSamples);
  float spacing = R * sqrt(PI / float(N));
  float soft = max(0.75, spacing * 0.5);
  vec3 acc = c0;
  float wsum = 1.0;
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < 400; i++) {
    if (i >= N) break;
    float r = R * sqrt((float(i) + 0.5) / float(N));
    float a = float(i) * 2.39996323 + rot;
    vec2 suv = uv + vec2(cos(a), sin(a)) * r / uRes;
    vec2 sc = textureLod(uCoc, suv, 0.0).rg;
    float sSize = abs(sc.r);
    if (sc.g < cc.g) sSize = min(sSize, cSize * 2.0);   // farther sample: may not spread over a nearer centre
    float m = smoothstep(r - soft, r + soft, sSize) * smoothstep(0.25, 0.75, sSize);
    if (m <= 0.0) continue;
    float lod = clamp(log2(max(min(spacing, sSize) * 0.5, 1.0)), 0.0, uMaxLod);
    acc += textureLod(uLit, suv, lod).rgb * m;
    wsum += m;
  }
  outColor = vec4(acc / wsum, 1.0);
}`;

/**
 * Camera stage + output. Exposure (2^EV * (N0/N)^2 * ISO/100), grain, tone curve, strength blend with the
 * original photo, before/after, debug views, sRGB encode with 1-LSB dither.
 */
export const FINAL_FS = HEADER + COMMON + /* glsl */ `
uniform sampler2D uImg;
uniform sampler2D uPhoto;
uniform sampler2D uDepth;
uniform sampler2D uCoc;
uniform float uExposure;
uniform float uStrength;
uniform float uGrain;
uniform float uIsoGain;
uniform float uMaxCoc;
uniform float uFlipY;
uniform float uDither;
uniform int uCurve;
uniform int uView;        // 0 final, 1 depth, 2 normals, 3 albedo, 4 shading, 5 focus
uniform int uShowOriginal;
void main() {
  vec2 uv = vec2(vUv.x, mix(vUv.y, 1.0 - vUv.y, uFlipY));
  vec3 photo = texture(uPhoto, uv).rgb;
  vec3 col;
  if (uShowOriginal == 1) {
    col = photo;
  } else if (uView == 0) {
    vec3 scene = texture(uImg, uv).rgb * uExposure;
    if (uGrain > 0.0 && uIsoGain > 1.0) {
      // Signal-dependent sensor noise, sigma^2 ~ gain * signal. The photo already carries its own base-ISO
      // noise, so only the extra variance above ISO 100 is added: sigma_add^2 ~ (gain - 1) * signal.
      vec2 q = gl_FragCoord.xy;
      float u1 = max(hash12(q + 17.0), 1e-6), u2 = hash12(q + 91.0);
      float u3 = max(hash12(q + 5.3), 1e-6), u4 = hash12(q + 43.7);
      float g1 = sqrt(-2.0 * log(u1)) * cos(6.2831853 * u2);
      float g2 = sqrt(-2.0 * log(u3)) * cos(6.2831853 * u4);
      float extra = max(uIsoGain - 1.0, 0.0);
      float sig = 0.0045 * uGrain * sqrt(extra * (max(luma(scene), 0.0) + 0.002));
      scene = max(scene + sig * (vec3(g1) + 0.35 * vec3(g2, -0.6 * g2, g2)), 0.0);
    }
    col = mix(photo, toneFwd(scene, uCurve), uStrength);
  } else if (uView == 1) {
    col = srgbDecode(vec3(textureLod(uDepth, uv, 0.0).r));
  } else if (uView == 5) {
    float c = texture(uCoc, uv).r;
    float a = clamp(abs(c) / max(uMaxCoc * 0.5, 1.0), 0.0, 1.0);
    vec3 tint = c < 0.0 ? vec3(1.0, 0.35, 0.05) : vec3(0.1, 0.35, 1.0);
    vec3 base = vec3(luma(photo)) * 0.6;
    col = abs(c) < 1.0 ? mix(base, vec3(0.1, 1.0, 0.2), 0.45) : mix(base, tint, a * 0.85);
  } else {
    col = texture(uImg, uv).rgb;
  }
  vec3 s = srgbEncode(col);
  s += (ign(gl_FragCoord.xy + 0.5) - 0.5) / 255.0 * uDither;
  outColor = vec4(s, 1.0);
}`;
