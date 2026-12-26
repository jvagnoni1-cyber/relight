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
    scene/
      exif.ts                 camera settings stored in the file
      detect.ts               object detector (MediaPipe, bundled EfficientDet-Lite0)
      read.ts                 ranks possible subjects, sets the scene's real-world scale
    assets/                   detector weights
    depth/
      depthModel.ts           ONNX Runtime Web: model fetch + Cache Storage, inference
      depthCache.ts           IndexedDB cache of depth per (image SHA-256, model)
    util/
      color.ts                Kelvin to linear RGB, sRGB helpers
      hash.ts                 SHA-256 of image bytes
      camera.ts               f-stop table, exposure math, CoC helpers shared with the UI
    ui/
      Viewport.tsx            photo, draggable light markers, subject choice, progress
      LightsPanel.tsx         setups, diagram, key/fill/back tabs, light controls, ratio
      setups.ts               lighting setups and add/remove actions
      CameraPanel.tsx         exposure strip (steppers + meter), Fine-tuning
      Toolbar.tsx, controls.tsx, icons.tsx
```

## Shader pipeline (all per-pixel work on the GPU, linear float throughout)

| # | Pass | In | Out | Re-runs when |
|---|------|----|-----|--------------|
| 0 | model-input | sRGB photo | RGBA32F target packing the flat CHW tensor 4 floats/texel; one readPixels, no CPU pixel loop | new image |
| 1 | linearize | sRGB8 photo (hardware sRGB decode, mipmapped) | `photo` RGBA16F, display-linear, mipmapped | image / resolution |
| 2 | depth-minmax | raw model depth | 1×1 min/max (reduction chain) | new depth |
| 3 | depth-refine | raw depth + photo | `depth` (nearness 0..1), joint-bilateral upsample | depth / resolution |
| 4a | normals | depth in metres | `normal`: surface direction + distance, one-sided differences, edge-aware smoothing | depth / calibration / shape |
| 4b | existing light | photo, depth | small log-brightness map of how the scene is already lit | depth / calibration |
| 4c | light | normals, photo detail, lights[8] | `light` RGBA16F: light with shadows (RGB), without (A) | lights / subject / shape |
| 4d | compose | photo, 4a to 4c | `lit` RGBA16F scene-linear, mipmapped. Filters shadow noise, evens out existing light | 4a to 4c / existing-light amount |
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
- **Automatic subject.** Detected objects are ranked by kind, size, position and sharpness (statistics on a coarse grid computed on the GPU). With nothing detected, the sharpest solid area is used.
- **Aimed lights.** Each light points at the subject and emits nothing backwards, so a back light close to a wall doesn't burn it out.

## What I'm doing differently from the brief, and why

1. **The tone map is inverted on input, not just applied on output.** A JPEG is already tone-mapped. Putting Reinhard or filmic on top would darken it and fail the "lights off = input" check. Instead the photo is treated as `T(scene)`. I estimate `scene = T⁻¹(photo)`, relight and expose in scene-linear, then apply `T` again. With no changes this is an exact identity for every curve. One more stop is exactly 2× scene radiance, and pushed highlights roll off the way a camera's would. A "Linear (clip)" curve is also available, where output linear values double directly.
2. **Relighting:** `scene = photo·ambient + surface·Σ lights`. The surface colour is the photo with part of its estimated lighting divided out (*Shadow recovery*, 35 % by default). Removing all of it would turn dark clothes grey.
3. **Depth is relative, so DoF is calibrated.** Depth Anything outputs relative inverse depth. The near and far distances are set from the detected subject's likely size and the focal length (and can be changed), and inverse depth is mapped between them. That gives the CoC formula `c = (f/N)·f·|S−z| / (z·(S−f))` metric-ish inputs.
4. **DoF adds blur but cannot remove it.** The photo's own blur is the floor. f/22 means "add almost no blur", not "sharpen".
5. **Normals come from metric positions**, not from the raw depth gradient, which flattened everything but the outlines.
6. **The bokeh gather samples a mip-prefiltered buffer.** It uses a golden-angle disk with radius from a tile-max CoC, and each sample's LOD comes from its own CoC. This gives variable-radius blur with no gaps at large radii and no sharp-into-blur bleeding. Highlights stay HDR, so bright points bloom into discs.
7. **Camera changes never re-run lighting.** Exposure lives in the final pass and DoF in its own passes.

## What a single photo can't do well (and how it shows)

- **Surface colour vs. shading.** A dark jacket and a jacket in the dark look the same in one photo. Hard shadows partly remain, and pure black areas only get a faint neutral surface.
- **Normals from monocular depth** are smooth and low-detail. Fine creases, fabric and pores don't respond to light. Depth discontinuities (silhouettes) produce false grazing normals, which show as bright or dark rims along object edges.
- **Screen-space shadows** only know the visible surface. Objects get one assumed thickness, so some shadows are too deep or too shallow. Nothing off-screen or behind an object casts a shadow.
- **Depth edges** (hair, foliage, glass) are soft and slightly misaligned. They show as halos in DoF (a sharp fringe around blurred hair) and as shadow leaks.
- **Occlusion in DoF.** Nothing exists behind a foreground object. Blurring a foreground edge smears its own colour outward and cannot reveal the background behind it.
- **Clipped highlights** are unrecoverable. Less exposure turns blown sky into flat grey, and more exposure on an 8-bit JPEG lifts shadow noise and banding.
- **Materials are unknown.** Gloss is guessed from the kind of subject and from small highlights already in the photo. Glass, metal and mirrors get highlights but don't show true reflections of the scene.
- **ISO** is a simulation (gain plus signal-dependent grain), not a sensor model.
