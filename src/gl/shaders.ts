// All per-pixel work lives here. Texture convention for intermediate targets: uv.y = 0 is the TOP of the photo.
// World space for lighting: X = u (image widths), Y = v * aspect (aspect = H/W), Z = height = nearness * relief.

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
vec3 toneFwd(vec3 x, int c) { return vec3(toneFwd1(x.r, c), toneFwd1(x.g, c), toneFwd1(x.b, c)); }
vec3 toneInv(vec3 y, int c) { return vec3(toneInv1(y.r, c), toneInv1(y.g, c), toneInv1(y.b, c)); }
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

/**
 * Relighting. scene = T^-1(photo) * ambient + albedo * sum(diffuse_i) + sum(specular_i), all scene-linear.
 * Normals come from finite differences of the (mip-smoothed) depth map; shadows march the depth height field.
 */
export const LIGHT_FS = HEADER + COMMON + /* glsl */ `
#define MAX_LIGHTS ${MAX_LIGHTS_GLSL}
uniform sampler2D uPhoto;
uniform sampler2D uDepth;
uniform vec2 uRes;
uniform float uAspect;
uniform float uRelief;
uniform float uNormalLod;
uniform float uAmbient;
uniform float uShadingRemoval;
uniform float uFlatLod;
uniform float uMaxLod;
uniform float uRoughness;
uniform float uSpecAmt;
uniform float uShadowSoft;
uniform float uThickness;
uniform int uCurve;
uniform int uNumLights;
uniform int uShadowSteps;
uniform int uShadows;
uniform int uView;       // 0 final, 2 normals, 3 albedo, 4 shading
uniform vec4 uLPos[MAX_LIGHTS];  // xyz world position, w type (0 point, 1 spot, 2 directional)
uniform vec4 uLCol[MAX_LIGHTS];  // rgb linear colour * intensity, w falloff coefficient
uniform vec4 uLDir[MAX_LIGHTS];  // spot: xyz axis, w cos(outer); directional: xyz direction to light
uniform vec4 uLPar[MAX_LIGHTS];  // x radius (world units, or radians for directional), y cos(inner), z specular, w shadows

float heightAt(vec2 uv, float lod) { return textureLod(uDepth, uv, lod).r * uRelief; }

vec3 normalAt(vec2 uv) {
  float lod = uNormalLod;
  float px = exp2(floor(lod)) * (1.0 + fract(lod));
  vec2 e = px / uRes;
  float hl = heightAt(uv - vec2(e.x, 0.0), lod);
  float hr = heightAt(uv + vec2(e.x, 0.0), lod);
  float hu = heightAt(uv - vec2(0.0, e.y), lod);
  float hd = heightAt(uv + vec2(0.0, e.y), lod);
  vec2 g = vec2((hr - hl) / (2.0 * e.x), (hd - hu) / (2.0 * e.y * uAspect));
  float gl = length(g);
  if (gl > 8.0) g *= 8.0 / gl;   // depth discontinuities: limit to ~83 degrees
  return normalize(vec3(-g, 1.0));
}

// Screen-space shadow: march from P toward the light over the height field. Soft via angular clearance
// against the light's angular radius (penumbra estimate in the style of SDF soft shadows).
// Occluders have finite thickness (uThickness, in relief units): a ray passing further below a surface than
// that is behind the object, not blocked by it. Each step samples the depth mip matching its step length,
// so thin structures (hair, nets, branches) average into partial shadow instead of aliasing into noise.
float shadowRay(vec3 P, vec3 L, float maxT, float angRadius, float jitter) {
  float tEnd = maxT;
  if (L.z > 1e-4) tEnd = min(tEnd, (uRelief * 1.001 - P.z) / L.z);
  // stop where the ray leaves the photo: nothing is known beyond it
  if (L.x > 1e-6) tEnd = min(tEnd, (1.0 - P.x) / L.x);
  else if (L.x < -1e-6) tEnd = min(tEnd, -P.x / L.x);
  if (L.y > 1e-6) tEnd = min(tEnd, (uAspect - P.y) / L.y);
  else if (L.y < -1e-6) tEnd = min(tEnd, -P.y / L.y);
  float horiz = max(length(L.xy), 1e-3);
  float t0 = 2.5 / (uRes.x * horiz);           // skip ~2.5 pixels to avoid self-shadowing
  if (tEnd <= t0) return 1.0;
  float bias = uRelief * 0.003;
  float thick = max(uThickness * uRelief, 1e-4);
  float beta = max(angRadius, 0.004);
  float vis = 1.0;
  float n = float(uShadowSteps);
  for (int i = 0; i < 160; i++) {
    if (i >= uShadowSteps) break;
    // quadratic spacing: dense near the receiver where contact shadows matter
    float s = (float(i) + jitter) / n;
    float t = t0 + (tEnd - t0) * s * s;
    float stepPx = (tEnd - t0) * (2.0 * s + 1.0 / n) / n * horiz * uRes.x;
    vec3 Q = P + L * t;
    float h = heightAt(vec2(Q.x, Q.y / uAspect), clamp(log2(max(stepPx, 1.0)), 0.5, 6.0));
    float below = h + bias - Q.z;                 // > 0: ray is under the occluder's front surface
    if (below > thick) continue;                  // behind the object: light passes
    float a = -below * horiz / t;                 // angular clearance seen from P
    vis = min(vis, smoothstep(-beta, beta, a));
    if (vis < 0.002) break;
  }
  return vis;
}

void main() {
  vec2 uv = vUv;
  vec3 photo = textureLod(uPhoto, uv, 0.0).rgb;
  vec3 scene = toneInv(photo, uCurve);

  // Albedo proxy: the photo itself, optionally flattened by dividing out low-frequency luminance.
  vec3 albedo = photo;
  if (uShadingRemoval > 0.0) {
    float low = luma(textureLod(uPhoto, uv, uFlatLod).rgb);
    float mean = luma(textureLod(uPhoto, vec2(0.5), uMaxLod).rgb);
    albedo *= mix(1.0, clamp(mean / max(low, 1e-3), 0.25, 4.0), uShadingRemoval);
    albedo = min(albedo, vec3(1.0));
  }

  vec3 N = normalAt(uv);
  if (uView == 2) { outColor = vec4(srgbDecode(N * 0.5 + 0.5), 1.0); return; }
  if (uView == 3) { outColor = vec4(albedo, 1.0); return; }

  vec3 P = vec3(uv.x, uv.y * uAspect, heightAt(uv, 0.0));
  vec3 V = vec3(0.0, 0.0, 1.0);   // orthographic viewer looking down -Z
  float nv = max(N.z, 1e-3);
  float jitter = ign(gl_FragCoord.xy);
  vec3 diffuse = vec3(0.0);
  vec3 spec = vec3(0.0);
  float rough = clamp(uRoughness, 0.03, 1.0);

  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uNumLights) break;
    int type = int(uLPos[i].w + 0.5);
    vec3 L;
    float D;
    float atten = 1.0;
    float ang;   // angular radius of the emitter seen from P
    if (type == 2) {
      L = uLDir[i].xyz;
      D = 1e4;
      ang = uLPar[i].x;
    } else {
      vec3 d = uLPos[i].xyz - P;
      D = max(length(d), 1e-4);
      L = d / D;
      float k = uLCol[i].w;
      atten = 1.0 / (1.0 + k * k * D * D);
      ang = atan(uLPar[i].x, D);
      if (type == 1) atten *= smoothstep(uLDir[i].w, uLPar[i].y, dot(-L, uLDir[i].xyz));
    }
    if (atten <= 1e-5) continue;
    // Wrapped Lambert approximates a spherical emitter: the terminator softens as the light grows.
    float w = clamp(ang, 0.0, 0.8);
    float nl = clamp((dot(N, L) + w) / (1.0 + w), 0.0, 1.0);
    if (nl <= 0.0) continue;
    float vis = 1.0;
    if (uShadows == 1 && uLPar[i].w > 0.5) vis = shadowRay(P, L, D, ang * uShadowSoft, jitter);
    vec3 E = uLCol[i].rgb * atten * vis;
    diffuse += E * nl;
    if (uSpecAmt > 0.0 && uLPar[i].z > 0.0) {
      // GGX with Karis' sphere-light roughness widening. Scaled by PI to match the unnormalised Lambert above.
      vec3 Hh = normalize(L + V);
      float nh = max(dot(N, Hh), 0.0);
      float a = clamp(rough * rough + ang * 0.5, 0.002, 1.0);
      float a2 = a * a;
      float den = nh * nh * (a2 - 1.0) + 1.0;
      float Dg = a2 / (PI * den * den);
      float kk = (rough + 1.0) * (rough + 1.0) / 8.0;
      float nlr = max(dot(N, L), 1e-3);
      float G = (nlr / (nlr * (1.0 - kk) + kk)) * (nv / (nv * (1.0 - kk) + kk));
      float F = 0.04 + 0.96 * pow(1.0 - max(dot(Hh, V), 0.0), 5.0);
      spec += E * (PI * Dg * G * F / (4.0 * nv)) * uLPar[i].z;
    }
  }

  if (uView == 4) { outColor = vec4(diffuse * 0.5, 1.0); return; }
  vec3 radiance = scene * uAmbient + albedo * diffuse + spec * uSpecAmt;
  outColor = vec4(max(radiance, 0.0), 1.0);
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
