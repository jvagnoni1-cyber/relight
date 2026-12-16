# Relight: plan

## File structure

```
relight/
  index.html
  vite.config.ts              COOP/COEP headers (lets ONNX use WASM threads)
  src/
    main.tsx, App.tsx, styles.css
    state/
      types.ts                Light, Camera, Settings, Project types + defaults
      store.ts                store with undo/redo (coalesces slider drags)
    gl/
      gl.ts                   WebGL2 helpers: programs, float render targets, fullscreen triangle
      shaders.ts              all GLSL
      renderer.ts             pass graph, dirty flags, draft/preview/full render sets, export
    depth/
      depthModel.ts           ONNX Runtime Web: model fetch + Cache Storage, inference
      depthCache.ts           IndexedDB cache of depth per (image SHA-256, model)
    util/
      color.ts                Kelvin to linear RGB, sRGB helpers
      hash.ts                 SHA-256 of image bytes
      camera.ts               f-stop table, exposure math, CoC helpers shared with the UI
    ui/
      Viewport.tsx            canvas + subject crosshair + light direction markers; click sets the subject
      LightsPanel.tsx         top-down lighting diagram, key/fill/back, distance/intensity/softness/temperature
      CameraPanel.tsx         shutter, aperture, ISO, meter; Advanced: photo/lens, depth calibration, views
      Toolbar.tsx             open, undo/redo, before/after, save/load setup, export
      controls.tsx            slider/select primitives
```

## Shader pipeline (all per-pixel work on the GPU, linear float throughout)

| # | Pass | In | Out | Re-runs when |
|---|------|----|-----|--------------|
| 0 | model-input | sRGB photo | RGBA32F target packing the flat CHW tensor 4 floats/texel; one readPixels, no CPU pixel loop | new image |
| 1 | linearize | sRGB8 photo (hardware sRGB decode, mipmapped) | `photo` RGBA16F, display-linear, mipmapped | image / resolution |
| 2 | depth-minmax | raw model depth | 1×1 min/max (reduction chain) | new depth |
| 3 | depth-refine | raw depth + photo | `depth` (nearness 0..1), joint-bilateral upsample | depth / resolution |
| 4 | light | photo, depth (unprojected to metres; normals by finite differences, computed inline), lights[8] as offsets from the subject | `lit` RGBA16F scene-linear radiance, mipmapped | lights / subject / depth settings |
| 5 | coc | depth | signed circle of confusion in px | focus / f-stop / focal length / depth calibration |
| 6 | tile-max + dilate | coc | 1/16-res max CoC | as 5 |
| 7 | bokeh gather | lit (mips), coc, tile max | `dof` RGBA16F | as 4 or 5 |
| 8 | final | dof, photo | canvas: ×2^shutter×(N₀/N)²×ISO/ISO₀, grain, tone map, strength blend, before/after, sRGB encode | anything |

Interaction: while dragging, a half-resolution render set is used. It is refined at about 1500 px on release. Export renders a full-resolution set, encodes the PNG, then frees it.

## Student version (simplified)

The app is aimed at photography students:
- **One light type.** Each light is placed by angle around the subject, height and distance, and has intensity, softness (source size) and colour temperature. Key, fill and back are presets of the same light.
- **The exposure triangle.** Shutter, aperture and ISO, each relative to what the photo was shot at.

The rendering was reworked to stop the "milky" look:
- **Metric space.** Lights and pixels sit in metres, so inverse-square falloff and the lighting ratio behave as on a set.
- **Hue-preserving tone curve.** The curve works on the max channel, so brightened colours keep their saturation.
- **Partial shadows from thin occluders.** Hair or a net no longer averages into a solid sheet that blocks the light.
- **Automatic subject.** After depth estimation, the subject is set to the nearest solid region near the centre.

## What I'm doing differently from the brief, and why

1. **The tone map is inverted on input, not just applied on output.** A JPEG is already tone-mapped. Putting Reinhard or filmic on top would darken it and fail the "lights off = input" check. Instead the photo is treated as `T(scene)`. I estimate `scene = T⁻¹(photo)`, relight and expose in scene-linear, then apply `T` again. With no changes this is an exact identity for every curve. One more stop is exactly 2× scene radiance, and pushed highlights roll off the way a camera's would. A "Linear (clip)" curve is also available, where output linear values double directly.
2. **Additive relighting:** `scene = photo·ambient + albedo·Σ lights`. We have no trustworthy shading estimate to remove, so we keep the original light and add to it. The "Original light" slider dims the original lighting. The "Shading removal" slider does crude low-frequency luminance flattening to fake an albedo.
3. **Depth is relative, so DoF is calibrated.** Depth Anything outputs relative inverse depth. The user sets near and far distances (defaulting to 1 m and 30 m), and inverse depth is mapped between them. That gives the CoC formula `c = (f/N)·f·|S−z| / (z·(S−f))` metric-ish inputs.
4. **DoF adds blur but cannot remove it.** The photo's own blur is the floor. f/22 means "add almost no blur", not "sharpen".
5. **Normals are computed inline** in the lighting shader from depth mips (a smoothing control picks the mip level). This avoids a normal texture, which saves memory at full-resolution export.
6. **The bokeh gather samples a mip-prefiltered buffer.** It uses a golden-angle disk with radius from a tile-max CoC, and each sample's LOD comes from its own CoC. This gives variable-radius blur with no gaps at large radii and no sharp-into-blur bleeding. Highlights stay HDR, so bright points bloom into discs.
7. **Camera changes never re-run lighting.** Exposure lives in the final pass and DoF in its own passes.

## What a single photo can't do well (and how it shows)

- **Albedo vs. shading.** The photo is used as albedo (with a warning), so original shadows stay. Lighting a shadowed side brightens it multiplicatively: dark stays proportionally dark and never fills cleanly, and shadowed areas look muddy rather than lit. Existing specular highlights get relit as if they were paint, which reads as a plastic or blown look.
- **Normals from monocular depth** are smooth and low-detail. Fine creases, fabric and pores don't respond to light. Depth discontinuities (silhouettes) produce false grazing normals, which show as bright or dark rims along object edges.
- **Screen-space shadows** only know the visible surface. Objects are treated as infinitely thick extrusions toward the background, so shadows of thin objects are too long and solid. Nothing off-screen or behind an object casts a shadow.
- **Depth edges** (hair, foliage, glass) are soft and slightly misaligned. They show as halos in DoF (a sharp fringe around blurred hair) and as shadow leaks.
- **Occlusion in DoF.** Nothing exists behind a foreground object. Blurring a foreground edge smears its own colour outward and cannot reveal the background behind it.
- **Clipped highlights** are unrecoverable. Less exposure turns blown sky into flat grey, and more exposure on an 8-bit JPEG lifts shadow noise and banding.
- **Materials are unknown.** Specular uses one roughness everywhere. There is no subsurface for skin, and glass and mirrors are wrong.
- **ISO** is a simulation (gain plus signal-dependent grain), not a sensor model.
