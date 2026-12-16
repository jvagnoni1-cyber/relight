# Relight

Relight a real photograph with up to 8 virtual lights, and change exposure, aperture and ISO as on a real camera. Everything updates in real time. All per-pixel work runs in WebGL2 fragment shaders. Depth comes from Depth Anything V2 Small, running in the browser through ONNX Runtime Web.

![Relight screenshot](docs/screenshot.png)

See [PLAN.md](PLAN.md) for the file structure, the shader pipeline, the departures from the brief and the single-photo limitations.

## Run

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173 and drop in a photo. `npm run build` produces a static site in `dist/`. Serve it with the `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` headers if you want multi-threaded WASM inference (`vite preview` already sends them).

### Depth model

On first use the app downloads `onnx-community/depth-anything-v2-small` from Hugging Face (`model.onnx`, 99 MB; an int8 variant is in the toolbar). It keeps the bytes in Cache Storage, and keeps each depth result in IndexedDB keyed by the image's SHA-256, so re-opening a photo is instant. It uses WebGPU when available, otherwise WASM; add `?ep=wasm` to force WASM.

- `?model=<url>` loads any Depth Anything ONNX export instead, e.g. a self-hosted copy. Inputs and outputs are detected from the session, and fixed-size exports such as 518×518 are supported.
- If the model can't be fetched, the app keeps working with a rough top-to-bottom depth guess and says so in the status bar. **Load depth map** accepts your own greyscale map (white = near).

## Using it

| Action | How |
|---|---|
| Add a light | **+ Point / + Spot / + Dir**, or double-click the photo |
| Move a light | Drag its round handle (lights can sit outside the frame) |
| Change height | Drag the square handle above it, Alt/Shift-drag the light, or scroll over it |
| Aim a spot | Drag its crosshair |
| Focus | Click the photo; focus distance is read from the depth under the cursor |
| Before/after | **B** or the toolbar button. **Strength** blends result and original |
| Undo/redo | Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y). A whole drag or slider gesture is one step |
| Duplicate / delete | Ctrl+D / Del |
| Save / load | **Save project** writes JSON (image hash, lights, camera, scene). Loading it onto a different photo waits until the matching photo is opened |
| Export | **Export PNG** renders at the photo's full resolution with higher shadow and bokeh sample counts |

While you drag a light or a slider the preview renders at half resolution (about 750 px), then refines at about 1500 px on release.

**Camera panel:**
- EV ±5 in 0.05 steps, plus ±⅓ and ±1 buttons.
- Third-stop f-numbers from f/1.4 to f/22, and focal length.
- Focus distance (log scale) and ISO 50–12800, with grain.
- An exposure readout breaking total stops into EV, aperture and ISO.
- Under *Lens & depth calibration*:
  - **Photo shot at**: the reference aperture, f/2.8 by default.
  - **Photo is all in focus**: for phone photos.
  - **Aperture priority**: locks brightness so only depth of field changes.
  - The near/far distances that map relative depth to metres.

**View** shows the depth, normals, albedo proxy, added light only, or the focus map (green = in focus, orange = in front, blue = behind).

## How the camera model behaves

- **Exposure:** `scene × 2^EV × (N₀/N)² × ISO/100`, applied to scene-linear radiance after lighting, so lights brighten and dim with the camera.
- **Tone curve:** the photo is treated as `display = T(scene)`. The app inverts T, relights, exposes, then re-applies T (filmic, Reinhard or linear). With nothing changed this is an exact identity.
- **Depth of field:**
  - A thin-lens circle of confusion per pixel: `c = (f/N)·f·|S−z| / (z·(S−f))` on a 36 mm sensor.
  - It is applied with a variable-radius scatter-as-gather bokeh. The gather uses golden-angle disk sampling, tile-max dilation, foreground/background-aware weights and mip-prefiltered samples.
  - Blur is relative to the reference aperture, `c_added = √(c(N)² − c(N₀)²)`. The photo at f/2.8 is reproduced exactly, and opening up adds blur. Stopping down can't remove blur that's already in the photo, unless you mark the photo as all in focus.

## Acceptance checks

`tests/acceptance.cjs` drives the app in headless Chromium and measures each check numerically. Results from the last run, using SwiftShader WebGL and WASM inference, on two public sample photos:

| Check | Result |
|---|---|
| Lights off, EV 0, f/2.8 ≈ input | Full-res export vs. decoded JPEG: mean \|Δ\| 0.015/255, max 2 levels, 0 % of pixels off by more than 2 levels (filmic, Reinhard and linear curves) |
| Moving a light shades the correct side | Light on left: left-facing surfaces +0.195, right-facing +0.0001. Light on right: reversed (+0.174 vs +0.0000) |
| EV +1 doubles linear brightness | Lit scene with shadows and specular: median ratio 2.001 (linear curve), 1.999 (filmic, scene-linear) |
| f-stop brightness | vs f/2.8: f/1.4 ×4.00, f/2 ×2.00, f/8 ×0.125, f/22 ×0.0156 (ideal ×4, ×2, ×0.125, ×0.0156) |
| f-stop depth of field | Focused on a car at 2.15 m, background sharpness: f/1.4 2.0 vs f/2.8 8.5 (= no DoF), focus plane unchanged (5.31 vs 5.34). All-in-focus source: f/1.4 2.1 < f/2.8 2.2 < f/8 2.8 < f/22 4.0 |
| No console errors | 0 errors, 0 warnings |

To run the checks:

```bash
npm i -D playwright && npx playwright install chromium
```

```bash
ASSETS=/path/to/photos MODEL_URL=/models/your-model.onnx node tests/acceptance.cjs
```

`ASSETS` must contain `demo01.jpg` (a mostly sharp street scene) and `demo07.jpg` (a scene with a round object). These are the Depth Anything V2 repository's example images. Start the dev server first.

## Known limitations

These are explained in PLAN.md. In short: baked-in shadows and highlights stay because the photo is the albedo; normals are smooth, with rims at silhouettes; screen-space shadows can't see behind or off-screen objects; depth edges cause halos in shadows and bokeh; clipped highlights can't be recovered; and materials are guessed.
