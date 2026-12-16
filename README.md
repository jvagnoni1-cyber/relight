# Relight

A lighting and exposure trainer for photography students. Open a photo, light it with key, fill and back lights, then expose it like a camera with shutter speed, aperture and ISO. Everything updates in real time.

Open it in a browser: **https://jvagnoni1-cyber.github.io/relight/**

All per-pixel work runs in WebGL2 shaders. Depth comes from Depth Anything V2 Small, which runs in the browser through ONNX Runtime Web.

![Relight screenshot](docs/screenshot.jpg)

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

1. **Open photo.** Once depth is ready, the app picks a subject: the nearest solid thing near the centre. Click anywhere on the photo to choose a different one. The camera focuses there, and the lights are placed around it.
2. **Lights.** There is one kind of light. Use **Three-point** for a classic key + fill + back setup, or add lights one at a time with **+ Key**, **+ Fill** and **+ Back**. Each light has:
   - **Distance** from the subject. Light falls off with the inverse-square law, so moving a light twice as far gives it a quarter of the light.
   - **Intensity**.
   - **Softness**: the size of the light source. Small lights cast hard shadow edges, big ones soft edges.
   - **Temperature** in kelvin: tungsten about 3200 K, daylight about 5600 K, shade about 7500 K.
   - **Height** above or below the subject.

   The top-down **lighting diagram** shows the camera at the bottom and the subject in the middle. Drag a light to move it around the subject. The panel shows the **lighting ratio** (key + fill : fill) and how many stops brighter the key is than the fill.
3. **Existing light.** This sets how much of the photo's original light to keep. Turn it down to light the subject mostly with your own lights.
4. **Camera.**
   - **Shutter speed**, **Aperture** and **ISO** work as on a real camera, starting from the photo's own exposure (by default 1/125, f/2.8, ISO 100; change this under *Advanced*).
   - The meter shows the total in stops. Wider apertures also blur what's away from the focus point, and higher ISO adds noise.

| Action | How |
|---|---|
| Before/after | **B** or the toolbar button |
| Undo/redo | Ctrl+Z / Ctrl+Shift+Z. A whole drag is one step |
| Delete / duplicate the selected light | Del / Ctrl+D |
| Save / load | **Save setup** writes your lights and camera settings as JSON. Loading it onto a different photo waits until you open the matching photo |
| Export | **Export image** renders a full-resolution PNG |

**Advanced** has more settings:
- What the photo was shot at, focal length, and whether the photo is all in focus.
- Scene-depth calibration.
- Debug views: depth, normals, added light only, and a focus map.
- The depth model, with options to re-run it or load your own depth map.

## Acceptance checks

`tests/acceptance.cjs` drives the app in headless Chromium and measures each check numerically. Results from the last run, using SwiftShader WebGL and WASM inference, on two public sample photos:

| Check | Result |
|---|---|
| Lights off, exposure as shot, f/2.8 ≈ input | Full-res export vs. decoded JPEG: mean \|Δ\| 0.016/255, max 2 levels, 0 % of pixels off by more than 2 levels (filmic, Reinhard and linear curves) |
| Moving a light shades the correct side | Light 90° left: left-facing surfaces +0.045, right-facing +0.0004. Light 90° right: reversed (+0.041 vs +0.001) |
| One stop more exposure doubles linear brightness | Three-point-style lit scene with shadows: median ratio 2.001 (linear curve), 1.999 (filmic, scene-linear) |
| f-stop brightness | vs f/2.8: f/1.4 ×4.00, f/2 ×2.00, f/8 ×0.125, f/22 ×0.0156 (ideal ×4, ×2, ×0.125, ×0.0156) |
| f-stop depth of field | Focused on a car at 2.15 m, background sharpness: f/1.4 2.1 vs f/2.8 8.5 (= no DoF), focus plane unchanged (5.33 vs 5.34). All-in-focus source: f/1.4 2.2 < f/2.8 2.3 < f/8 2.9 < f/22 4.1 |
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

These are explained in PLAN.md. In short: shadows already in the photo stay because the photo is used as the surface colour (turn *Existing light* down to hide them); depth from one photo is approximate, so forms are smoother than in reality; shadows are traced only through what the camera sees, so they miss things behind or outside the frame; depth edges cause halos in shadows and bokeh; clipped highlights can't be recovered; and materials are guessed.
