// Acceptance checks for Relight. Start the dev server (npm run dev), then:
//   ASSETS=<dir with demo01.jpg, demo07.jpg> [MODEL_URL=<onnx url>] [BASE=http://localhost:5173/] node tests/acceptance.cjs
// PART=1 (relighting, exposure) or PART=2 (aperture) runs half, so the two can run side by side.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const A = (process.env.ASSETS || path.join(__dirname, 'assets')) + '/';
const BASE = process.env.BASE || 'http://localhost:5173/';
const QUERY = '?ep=wasm' + (process.env.MODEL_URL ? '&model=' + encodeURIComponent(process.env.MODEL_URL) : '');

const HELPERS = () => {
  const R = window.relight;
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  window.T = {
    lin,
    reset(extra = {}) {
      const d = R.store.doc;
      R.store.replaceDoc({ lights: [], camera: { ...d.camera, shutterStops: 0, fstopIndex: 6, baseFstopIndex: 6, iso: 100, shotIso: 100, dof: true, sourceAllInFocus: false, ...(extra.camera || {}) }, scene: { ...d.scene, ...(extra.scene || {}) } }, true);
      R.store.setUI({ view: 'final', showOriginal: false, interacting: false });
    },
    cam(p) { R.store.updateCamera(p); R.store.commit(); },
    scene(p) { R.store.updateScene(p); R.store.commit(); },
    grab() { return R.renderer.readCanvasPixels(); },
    lum(d, i) { return 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]); },
    // canvas readPixels rows are bottom-up; convert image (u,v) to buffer index
    idx(g, x, y) { return ((g.h - 1 - y) * g.w + x) * 4; },
    sharpness(g, x0, y0, x1, y1) {
      // mean |Laplacian| of luminance in sRGB units
      let s = 0, n = 0;
      const L = (x, y) => { const i = T.idx(g, x, y); return 0.2126 * g.data[i] + 0.7152 * g.data[i + 1] + 0.0722 * g.data[i + 2]; };
      for (let y = Math.max(1, Math.floor(y0 * g.h)); y < Math.min(g.h - 1, Math.floor(y1 * g.h)); y += 1)
        for (let x = Math.max(1, Math.floor(x0 * g.w)); x < Math.min(g.w - 1, Math.floor(x1 * g.w)); x += 1) {
          s += Math.abs(4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1)); n++;
        }
      return s / n;
    },
    meanLum(g, filter) {
      let s = 0, n = 0;
      for (let i = 0; i < g.data.length; i += 4) { const l = T.lum(g.data, i); if (!filter || filter(i)) { s += l; n++; } }
      return s / n;
    },
  };
};

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [], warnings = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); if (m.type() === 'warning' && !/GPU stall/.test(m.text())) warnings.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(BASE + QUERY);
  const results = [];
  const report = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`${process.uptime().toFixed(0)}s ${pass ? 'PASS' : 'FAIL'}  ${name}\n      ${detail}`); };

  async function load(file) {
    await page.locator('input[type=file]').first().setInputFiles(A + file);
    await page.waitForFunction((f) => window.relight?.store.ui.image?.name === f && !window.relight.store.ui.busy && ['ready', 'fallback'].includes(window.relight.store.ui.depth.state), file, { timeout: 300000 });
    await page.waitForFunction(() => window.relight.store.ui.candidates.length > 0, null, { timeout: 60000 }); // subject picked
    await page.evaluate(HELPERS);
    console.log(`  [${file}] depth: ${await page.evaluate(() => window.relight.store.ui.depth.message)}`);
  }

  let c1, c2, c3, c4;
  if (process.env.PART !== '2') {
  // ---------------- Check 1: lights off, exposure as shot, f/2.8 ≈ input (full-res export vs decoded JPEG)
  await load('demo07.jpg');
  const b64 = fs.readFileSync(A + 'demo07.jpg').toString('base64');
  c1 = await page.evaluate(async (b64) => {
    T.reset();
    const R = window.relight;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ref = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const out = {};
    const bm = (x) => x.width;
    for (const curve of ['filmic', 'reinhard', 'linear']) {
      T.scene({ toneCurve: curve });
      const blob = await R.renderer.exportPNG(R.store.doc);
      const got = await createImageBitmap(blob);
      const cv = (bm) => { const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d'); x.drawImage(bm, 0, 0); return x.getImageData(0, 0, bm.width, bm.height).data; };
      const a = cv(ref), b = cv(got);
      let sum = 0, max = 0, over2 = 0, at = null;
      for (let i = 0; i < a.length; i += 4) for (let k = 0; k < 3; k++) { const d = Math.abs(a[i + k] - b[i + k]); sum += d; if (d > max) { max = d; at = { px: (i / 4) % bm(got), py: Math.floor(i / 4 / bm(got)), ref: [a[i], a[i + 1], a[i + 2]], out: [b[i], b[i + 1], b[i + 2]] }; } if (d > 2) over2++; }
      out[curve] = { w: got.width, h: got.height, mean: sum / (a.length * 0.75), max, pctOver2: (100 * over2) / (a.length * 0.75), at };
    }
    T.scene({ toneCurve: 'filmic' });
    return out;
  }, b64);
  const ok1 = Object.values(c1).every((r) => r.mean < 0.8 && r.pctOver2 < 0.5);
  report('All lights off, exposure as shot, f/2.8 reproduces the input (full-res export vs decoded JPEG)', ok1,
    Object.entries(c1).map(([k, r]) => `${k}: ${r.w}x${r.h} mean|Δ|=${r.mean.toFixed(3)}/255 max=${r.max} >2 levels: ${r.pctOver2.toFixed(3)}% worst@${JSON.stringify(r.at)}`).join(' | '));

  // ---------------- Check 2: moving a light changes shading on the correct side of forms
  c2 = await page.evaluate(() => {
    T.reset({ camera: { grain: false, dof: false }, scene: { shadows: false, toneCurve: 'linear', ambient: 1 } });
    const R = window.relight;
    R.store.setUI({ view: 'normals' });
    const nrm = T.grab();
    R.store.setUI({ view: 'final' });
    const base = T.grab();
    const runSide = (angle) => {
      R.store.replaceDoc({ ...R.store.doc, lights: [{ id: 'a', name: 'a', role: 'key', enabled: true, angle, height: 0, distance: 1.5, intensity: 1, softness: 0, kelvin: 6500, spread: 180 }] }, true);
      const g = T.grab();
      let lf = 0, ln = 0, rf = 0, rn = 0;
      for (let i = 0; i < g.data.length; i += 4) {
        const nx = nrm.data[i] / 255 * 2 - 1;
        const d = T.lum(g.data, i) - T.lum(base.data, i);
        if (T.lum(base.data, i) > 0.9) continue;
        if (nx < -0.3) { lf += d; ln++; } else if (nx > 0.3) { rf += d; rn++; }
      }
      return { leftFacing: lf / ln, rightFacing: rf / rn, nL: ln, nR: rn };
    };
    return { lightLeft: runSide(-90), lightRight: runSide(90) };
  });
  const ok2 = c2.lightLeft.leftFacing > 1.5 * c2.lightLeft.rightFacing && c2.lightRight.rightFacing > 1.5 * c2.lightRight.leftFacing;
  report('Moving a light brightens the surfaces facing it (normals from depth)', ok2,
    `light on left: Δ on left-facing ${c2.lightLeft.leftFacing.toFixed(4)} vs right-facing ${c2.lightLeft.rightFacing.toFixed(4)} | light on right: left-facing ${c2.lightRight.leftFacing.toFixed(4)} vs right-facing ${c2.lightRight.rightFacing.toFixed(4)} (pixels ${c2.lightLeft.nL}/${c2.lightLeft.nR})`);

  // ---------------- Check 3: one stop more exposure (shutter) doubles linear brightness of the lit scene
  c3 = await page.evaluate(() => {
    const R = window.relight;
    const res = {};
    for (const curve of ['linear', 'filmic']) {
      T.reset({ camera: { grain: false, dof: false }, scene: { toneCurve: curve, shadows: true } });
      R.store.replaceDoc({ ...R.store.doc, lights: [{ id: 'a', name: 'a', role: 'key', enabled: true, angle: -45, height: 35, distance: 1.5, intensity: 1.5, softness: 0.4, kelvin: 4000, spread: 180 }] }, true);
      const g0 = T.grab();
      T.cam({ shutterStops: 1 });
      const g1 = T.grab();
      // invert the display curve in the test to get back scene-linear values (the curve acts on the max channel)
      const inv = (y) => {
        if (curve === 'linear') return y;
        const aces = (x) => (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
        const yf = y * aces(8), A = 2.43 * yf - 2.51, B = 0.59 * yf - 0.03, C = 0.14 * yf;
        return (-B - Math.sqrt(Math.max(B * B - 4 * A * C, 0))) / (2 * A);
      };
      const ratios = [];
      for (let i = 0; i < g0.data.length; i += 4 * 7) {
        const m0 = Math.max(g0.data[i], g0.data[i + 1], g0.data[i + 2]), m1 = Math.max(g1.data[i], g1.data[i + 1], g1.data[i + 2]);
        if (m1 < 245 && m0 > 40) ratios.push(inv(T.lin(m1)) / inv(T.lin(m0)));
      }
      ratios.sort((x, y) => x - y);
      res[curve] = { median: ratios[ratios.length >> 1], p10: ratios[Math.floor(ratios.length * 0.1)], p90: ratios[Math.floor(ratios.length * 0.9)], n: ratios.length };
    }
    return res;
  });
  const ok3 = Object.values(c3).every((r) => Math.abs(r.median - 2) < 0.05 && r.p10 > 1.85 && r.p90 < 2.15);
  report('One stop more exposure (shutter) doubles linear brightness of the lit scene', ok3,
    Object.entries(c3).map(([k, r]) => `${k}: ratio median ${r.median.toFixed(3)} (p10 ${r.p10.toFixed(3)}, p90 ${r.p90.toFixed(3)}, n=${r.n})`).join(' | '));

  }
  if (process.env.PART !== '1') {
  // ---------------- Check 4: aperture brightness + depth of field (street scene, mostly sharp)
  await load('demo01.jpg');
  c4 = await page.evaluate(() => {
    const R = window.relight;
    const out = { bright: {}, sharp: {} };
    // (a) brightness: unclipped pixels, ratio of linear values vs f/2.8, DoF off so only exposure differs
    T.reset({ camera: { grain: false, dof: false }, scene: { toneCurve: 'linear' } });
    T.cam({ shutterStops: -2 });
    const ref = T.grab();
    // shutter is shifted per f-stop so pixels stay in range; expected ratio = 2^(stops-(-2)) * (N0/N)^2, reported normalised
    const evFor = { 'f1.4': -2, 'f2': -2, 'f8': 0, 'f22': 3 };
    for (const [i, l] of [[0, 'f1.4'], [3, 'f2'], [15, 'f8'], [24, 'f22']]) {
      T.cam({ fstopIndex: i, shutterStops: evFor[l] });
      const g = T.grab();
      const r = [];
      for (let p = 0; p < g.data.length; p += 4 * 11) if (g.data[p + 1] < 245 && ref.data[p + 1] < 245 && g.data[p + 1] > 25 && ref.data[p + 1] > 25) r.push(T.lin(g.data[p + 1]) / T.lin(ref.data[p + 1]));
      r.sort((a, b) => a - b);
      out.bright[l] = { median: r[r.length >> 1] / Math.pow(2, evFor[l] + 2), n: r.length };
    }
    // (b) depth of field: the shutter compensates each aperture (as a photographer would) so brightness is
    // constant and sharpness is comparable
    T.reset({ camera: { grain: false, dof: true, nearDistance: 2, farDistance: 200 }, scene: { toneCurve: 'filmic' } });
    const at = (i) => ({ fstopIndex: i, shutterStops: (i - 6) / 3 });
    window.relight.focusAt(0.86, 0.90); // near white car, bottom right
    out.focus = R.store.doc.camera.focusDistance;
    const measure = (label) => {
      const g = T.grab();
      out.sharp[label] = { focus: T.sharpness(g, 0.80, 0.82, 0.97, 0.97), far: T.sharpness(g, 0.42, 0.33, 0.58, 0.55), mid: T.sharpness(g, 0.12, 0.70, 0.35, 0.85) };
    };
    T.cam({ dof: false }); measure('no DoF');
    T.cam({ dof: true });
    for (const [i, l] of [[0, 'f1.4'], [6, 'f2.8'], [15, 'f8']]) { T.cam(at(i)); measure(l); }
    T.cam({ sourceAllInFocus: true });
    for (const [i, l] of [[0, 'AF f1.4'], [6, 'AF f2.8'], [15, 'AF f8'], [24, 'AF f22']]) { T.cam(at(i)); measure(l); }
    return out;
  });
  console.log('      focus distance set by click on the near car:', c4.focus, 'm');
  for (const [k, v] of Object.entries(c4.sharp)) console.log(`      ${k.padEnd(8)} sharpness: focus-plane ${v.focus.toFixed(2)}  far ${v.far.toFixed(2)}  mid ${v.mid.toFixed(2)}`);
  const br = c4.bright;
  report('Higher f-stop darkens, lower f-stop brightens ((N0/N)² on unclipped linear pixels)',
    Math.abs(br['f1.4'].median - 4) < 0.15 && Math.abs(br['f2'].median - 2) < 0.08 && Math.abs(br['f8'].median - 0.125) < 0.01 && Math.abs(br['f22'].median / 0.015625 - 1) < 0.1,
    Object.entries(br).map(([k, v]) => `${k}: ×${v.median.toFixed(4)}`).join(', ') + ' (ideal ×4, ×2, ×0.125, ×0.0156)');
  const sh = c4.sharp;
  const okDof = sh['f1.4'].far < 0.7 * sh['f2.8'].far && sh['f1.4'].focus > 0.85 * sh['f2.8'].focus &&
    Math.abs(sh['f2.8'].far - sh['no DoF'].far) < 0.02 * sh['no DoF'].far &&
    sh['AF f1.4'].far < sh['AF f2.8'].far && sh['AF f2.8'].far < sh['AF f8'].far && sh['AF f8'].far < sh['AF f22'].far &&
    sh['AF f22'].focus > 0.9 * sh['no DoF'].focus;
  report('Lower f-stop blurs away from focus; higher f-stop keeps more in focus; focus plane stays sharp', okDof,
    `relative to the photo (shot at f/2.8): far f/1.4 ${sh['f1.4'].far.toFixed(2)} < f/2.8 ${sh['f2.8'].far.toFixed(2)} (= no DoF ${sh['no DoF'].far.toFixed(2)}), focus plane f/1.4 ${sh['f1.4'].focus.toFixed(2)} vs ${sh['f2.8'].focus.toFixed(2)}. ` +
    `All-in-focus source, far: f/1.4 ${sh['AF f1.4'].far.toFixed(2)} < f/2.8 ${sh['AF f2.8'].far.toFixed(2)} < f/8 ${sh['AF f8'].far.toFixed(2)} < f/22 ${sh['AF f22'].far.toFixed(2)}`);

  }
  report('No console errors', errors.length === 0, errors.length ? errors.slice(0, 5).join(' || ') : `0 errors, ${warnings.length} warnings${warnings.length ? ': ' + warnings.slice(0, 3).join(' || ') : ''}`);
  fs.writeFileSync(path.join(__dirname, `acceptance-results${process.env.PART || ''}.json`), JSON.stringify({ results, c1, c2, c3, c4 }, null, 2));
  await browser.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})();
