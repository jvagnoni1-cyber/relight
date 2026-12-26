# Relight

A lighting and exposure trainer for photography students. Open a photo, light it with key, fill and back lights, then expose it like a camera with shutter speed, aperture and ISO. Everything updates in real time.

Open it in a browser: **https://jvagnoni1-cyber.github.io/relight/**

All per-pixel work runs in WebGL2 shaders. Everything that reads the photo also runs in the browser, so photos never leave the device.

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

### Models

- **Depth:** `onnx-community/depth-anything-v2-small`, downloaded from Hugging Face on first use (`model.onnx`, 99 MB; an int8 variant is under *Fine-tuning*). The bytes are kept in Cache Storage, and each depth result in IndexedDB keyed by the image's SHA-256, so re-opening a photo is instant. It uses WebGPU when available, otherwise WASM; add `?ep=wasm` to force WASM.
- **Subject:** EfficientDet-Lite0 (Apache-2.0, 7 MB, bundled in `src/assets`) through MediaPipe Tasks Vision (Apache-2.0). MediaPipe is pinned to 0.10.21 because a later version (1.5.0) contains a usage-logging address; the pinned one has none.
- `?model=<url>` loads any Depth Anything ONNX export instead, e.g. a self-hosted copy. Fixed-size exports such as 518×518 are supported.
- If the depth model can't be fetched, the app keeps working with a rough guess and says so. **Load depth map** accepts your own greyscale map (white = near).

## How it reads a photo

1. **Camera data** in the file (shutter, aperture, ISO, focal length) sets the dials to what the photo was really shot at.
2. **Depth** is turned into real surface directions, so light wraps around a face or a car instead of only catching its outline.
3. **Subject:** people, vehicles, boats, animals and so on are detected, then ranked by size, position and sharpness. If nothing is clear at first sight, the app looks again at close-ups, so small subjects such as a distant boat are found too. The best one is lit and focused. The others appear as small dots you can tap.
4. **Scale:** the subject's likely real size sets the distances, so lights sit 1.5 m from a person but about 10 m from a boat.
5. **Existing light** is estimated and partly evened out, so your lights can reach areas that were in shadow. Windows, lamps and sky are left alone. Water under a boat reflects like water instead of glowing (for other photos, switch it on under *Fine-tuning*).
6. **Pure black** areas hold no detail to light, so the app tells you when a photo or the spot you pick is one.

## Using it

1. **Pick a sample photo**, or open your own. Other samples are in the **⋯** menu. To light something else, tap a dot or click anywhere on the photo.
2. **Pick a setup** (Three-point, Rembrandt, Butterfly, Split, Rim) or add **Key**, **Fill** and **Back** one at a time. Drag the lights on the photo or in the diagram.
   - **Direction** and **Height** around the subject.
   - **Distance:** twice as far gives a quarter of the light.
   - **Intensity**, in stops from the light's standard power.
   - **Softness:** the size of the light. Small ones cast hard shadow edges, big ones soft.
   - **Beam:** how wide the light spreads. Narrow it to light only the subject, like a snoot or grid.
   - **Temperature** in kelvin.

   Click any number to type an exact value.

   With a key and a fill on, the panel shows the **lighting ratio**.
3. **Light already in the photo:** turn it down so your own lights do the work.
4. **Expose** with the strip under the photo. Shutter, aperture and ISO move in third stops, and the meter compares the result with the photo as shot. Wider apertures blur what is out of focus, and higher ISO adds noise.

On a phone the photo stays on top, with Lights and Camera as tabs below it.

| Action | How |
|---|---|
| Before/after | **B** or **Compare** |
| Show or hide the markers | **G** or **Guides** |
| Undo/redo | Ctrl+Z / Ctrl+Shift+Z. A whole drag is one step |
| Delete / duplicate the selected light | Del / Ctrl+D |
| Save / load a setup | The **⋯** menu. A setup is tied to its photo |
| Export | Full-resolution PNG |

**Fine-tuning** holds shine (reflections on paint, metal and glass), shadow recovery, how the photo was shot, shape and depth settings, and views of what the app sees (shape, depth, focus, your lights only).

## Acceptance checks

`tests/ui.cjs` checks the interface: dragging lights, undo, the exposure steppers, save and load, and the phone layout. `tests/acceptance.cjs` drives the app in headless Chromium and measures each check numerically. Results from the last run, using SwiftShader WebGL and WASM inference, on two public sample photos:

| Check | Result |
|---|---|
| Lights off, exposure as shot, f/2.8 ≈ input | Full-res export vs. decoded JPEG: mean \|Δ\| 0.016/255, max 2 levels, 0 % of pixels off by more than 2 levels (filmic, Reinhard and linear curves) |
| Moving a light shades the correct side | Light 90° left: left-facing surfaces +0.0057, right-facing +0.0001. Light 90° right: reversed (+0.0094 vs +0.0002) |
| One stop more exposure doubles linear brightness | Three-point-style lit scene with shadows: median ratio 2.001 (linear curve), 1.999 (filmic, scene-linear) |
| f-stop brightness | vs f/2.8: f/1.4 ×4.00, f/2 ×2.00, f/8 ×0.125, f/22 ×0.0156 (ideal ×4, ×2, ×0.125, ×0.0156) |
| f-stop depth of field | Focused on a car at 2.15 m, background sharpness: f/1.4 2.1 vs f/2.8 8.5 (= no DoF), focus plane unchanged (5.33 vs 5.34). All-in-focus source: f/1.4 2.2 < f/2.8 2.3 < f/8 2.9 < f/22 4.1 |
| No console errors | 0 errors |

To run the checks:

```bash
npm i -D playwright && npx playwright install chromium
```

```bash
ASSETS=/path/to/photos MODEL_URL=/models/your-model.onnx node tests/acceptance.cjs
```

```bash
ASSETS=/path/to/photos MODEL_URL=/models/your-model.onnx node tests/ui.cjs
```

`ASSETS` must contain `demo01.jpg` (a mostly sharp street scene) and `demo07.jpg` (a scene with a round object). These are the Depth Anything V2 repository's example images. Start the dev server first.

## Known limitations

PLAN.md explains these. In short: one photo can't fully separate a dark object from a dark area, so hard shadows already in the picture partly remain; pure black and blown-out areas hold nothing to recover; depth from one photo is approximate, so fine forms are smoother than in reality and very fine edges such as hair can be slightly off; shadows come only from what the camera sees; and materials are guessed, so glass and metal get highlights but no true mirror images.
