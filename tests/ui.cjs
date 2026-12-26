// Interface checks: what a student does with a mouse or a finger. Same setup as acceptance.cjs.
//   ASSETS=<dir with demo07.jpg> [MODEL_URL=<onnx url>] [BASE=http://localhost:5173/] node tests/ui.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = (process.env.ASSETS || path.join(__dirname, 'assets')) + '/';
const BASE = process.env.BASE || 'http://localhost:5173/';
const QUERY = '?ep=wasm&px=300000' + (process.env.MODEL_URL ? '&model=' + encodeURIComponent(process.env.MODEL_URL) : '');

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [], outside = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { const u = r.url(); if (/^https?:/.test(u) && !u.startsWith(new URL(BASE).origin)) outside.push(u); });
  let failed = 0;
  const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
  const doc = () => page.evaluate(() => window.relight.store.doc);
  const key = async () => (await doc()).lights.find((l) => l.role === 'key');
  const drag = async (loc, dx, dy) => {
    const b = await loc.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(x + (dx * i) / 5, y + (dy * i) / 5);
    await page.mouse.up();
  };

  await page.goto(BASE + QUERY);
  const ready = (f) => page.waitForFunction((f) => window.relight.store.ui.image?.name === f && window.relight.store.ui.candidates.length > 0, f, { timeout: 90000 });
  await page.getByRole('button', { name: 'Boat at sunset' }).click();
  await ready('sunset.jpg');
  check('A sample photo opens in one click, boat found', await page.evaluate(() => window.relight.store.ui.candidates[0].label === 'Boat'));
  await page.locator('.menu summary').click();
  await page.getByRole('button', { name: 'Sample photos' }).click();
  await page.getByRole('button', { name: 'Basilica' }).click();
  await ready('basilica.jpg');
  const cam = (await doc()).camera;
  check('Another sample opens from the menu, with its camera settings', cam.iso === 400 && cam.focalLength === 24);
  await page.locator('input[type=file]').first().setInputFiles(A + 'demo07.jpg');
  await ready('demo07.jpg');

  await page.getByRole('button', { name: 'Three-point' }).click();
  check('Three-point adds key, fill and back', (await doc()).lights.map((l) => l.role).join() === 'key,fill,back');

  const k0 = await key();
  await drag(page.locator('.marker .hit').first(), -40, -30);
  const k1 = await key();
  check('Dragging a light on the photo moves it', k1.angle !== k0.angle && k1.height > k0.height, `${k0.angle}°/${k0.height}° -> ${k1.angle}°/${k1.height}°`);
  await page.keyboard.press('Control+z');
  check('One undo reverts the whole drag', JSON.stringify(await key()) === JSON.stringify(k0));

  await drag(page.locator('.plan-light rect').first(), -25, 10);
  const k2 = await key();
  check('Dragging in the diagram moves it', k2.distance > k0.distance, `${k0.distance} -> ${k2.distance}`);
  await page.keyboard.press('Control+z');

  await page.getByLabel('Intensity', { exact: true }).focus();
  await page.keyboard.press('End');
  check('Sliders work from the keyboard', (await key()).intensity > 19);
  await page.getByRole('button', { name: 'Reset Intensity' }).click();
  check('Reset returns a slider to its default', Math.abs((await key()).intensity - k0.intensity) < 0.01);

  const type = async (label, v) => {
    await page.getByRole('button', { name: new RegExp(`^${label}: `) }).click();
    await page.keyboard.type(v);
    await page.keyboard.press('Enter');
  };
  await type('Direction', '-62'); await type('Distance', '2,1'); await type('Intensity', '1.5'); await type('Temperature', '3200'); await type('Beam', '30'); await type('Softness', '60');
  const t = await key(), scale = (await doc()).scene.lightScale;
  check('Exact values can be typed', t.angle === -62 && Math.abs(t.distance * scale - 2.1) < 0.02 && Math.abs(Math.log2(t.intensity / k0.intensity) - 1.5) < 0.01 && t.kelvin === 3200 && t.spread === 30, JSON.stringify(t));
  check('Typed softness is the real width', /^60 cm/.test(await page.getByRole('button', { name: /^Softness: / }).innerText()));
  await type('Temperature', 'abc');
  check('Nonsense is ignored', (await key()).kelvin === 3200);
  await type('Height', '500');
  check('Out-of-range values stop at the limit', (await key()).height === 80);
  const lit = () => page.evaluate(() => {
    const R = window.relight; R.store.setUI({ view: 'shading' }); R.renderer.renderNow();
    const g = R.renderer.readCanvasPixels(); let n = 0;
    for (let i = 0; i < g.data.length; i += 4) if (g.data[i + 1] > 20) n++;
    R.store.setUI({ view: 'final' });
    return (4 * n) / g.data.length;
  });
  await page.evaluate(() => { const s = window.relight.store; s.replaceDoc({ ...s.doc, lights: s.doc.lights.map((l) => ({ ...l, enabled: l.role === 'key', angle: -30, height: 20, spread: 180 })) }); });
  const wide = await lit();
  await type('Beam', '20');
  const tight = await lit();
  check('A narrow beam lights a smaller area', tight < wide * 0.7 && tight > 0, `${(wide * 100).toFixed(0)}% -> ${(tight * 100).toFixed(0)}%`);
  await page.getByRole('button', { name: 'Three-point' }).click();

  await page.getByRole('switch', { name: 'Key light on' }).evaluate((e) => e.click());
  check('A light can be switched off', (await key()).enabled === false);
  await page.keyboard.press('Control+z');

  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: /Slower shutter/ }).click();
  check('Three clicks on the shutter = one stop', Math.abs((await doc()).camera.shutterStops - 1) < 1e-6 && (await page.locator('.meter p').innerText()).startsWith('+1 stop'), await page.locator('.meter p').innerText());
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: /Narrower aperture/ }).click();
  check('Closing the aperture a stop cancels it', /Same brightness/.test(await page.locator('.meter p').innerText()));
  await page.locator('.meter').getByRole('button', { name: 'Reset' }).click();
  check('Exposure reset', (await doc()).camera.shutterStops === 0 && (await doc()).camera.fstopIndex === 6);

  const s0 = (await doc()).scene.subject;
  const c = await page.locator('canvas.photo').boundingBox();
  await page.mouse.click(c.x + c.width * 0.9, c.y + c.height * 0.85);
  const s1 = (await doc()).scene.subject;
  check('Clicking the photo moves the subject', Math.abs(s1.u - 0.9) < 0.02 && s0.u !== s1.u, JSON.stringify(s1));

  // Save, clear, load; then the same setup in the previous file version, whose shutter counted whole stops.
  const saved = await doc();
  await page.locator('.menu summary').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save setup' }).click()]);
  const file = path.join(os.tmpdir(), `relight-ui-${process.pid}.json`);
  await dl.saveAs(file);
  await page.getByRole('button', { name: 'Clear' }).click();
  check('Clear removes the lights', (await doc()).lights.length === 0 && (await doc()).scene.ambient === 1);
  const load = async (f) => { await page.locator('.menu input[type=file]').setInputFiles(f); await page.waitForFunction(() => window.relight.store.doc.lights.length === 3); };
  await load(file);
  const back = await doc();
  check('Save and load round trip', JSON.stringify([back.lights, back.camera, back.scene]) === JSON.stringify([saved.lights, saved.camera, saved.scene]));
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  old.version = 2; old.camera.shotShutterIndex = 6; delete old.scene.lightScale; delete old.scene.recover; old.lights.forEach((l) => delete l.spread);
  fs.writeFileSync(file, JSON.stringify(old));
  await page.getByRole('button', { name: 'Clear' }).click();
  await load(file);
  const v2 = await doc();
  check('Setups from the previous version still load', v2.camera.shotShutterIndex === 18 && v2.scene.lightScale > 0 && v2.scene.recover >= 0 && v2.lights.every((l) => l.spread === 180));
  fs.unlinkSync(file);

  // Small laptop: every main control on screen without scrolling
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Three-point' }).click();
  const foot = await page.locator('.existing').boundingBox();
  check('Laptop: main light controls fit without scrolling', foot.y + foot.height <= 720, `${Math.round(foot.y + foot.height)} of 720 px`);
  await page.locator('.advanced summary').click();
  await page.getByRole('switch', { name: 'Water mirrors light away' }).evaluate((e) => e.click());
  check('Water can be marked by hand', !!(await doc()).scene.water);
  await page.keyboard.press('Control+z');
  await page.locator('.advanced summary').click();

  // Phone
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const clipped = await page.evaluate(() => [...document.querySelectorAll('.toolbar button, .panel-tabs button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 0.5 || r.left < 0); }).map((e) => e.getAttribute('aria-label')));
  check('Phone: nothing in the toolbar is cut off', clipped.length === 0, clipped.join());
  await page.getByRole('tab', { name: 'Camera' }).click();
  check('Phone: the camera tab swaps the panel', (await page.locator('.camera').isVisible()) && !(await page.locator('.sidebar').isVisible()));

  await page.waitForTimeout(300);
  check('Nothing is requested from other servers', process.env.MODEL_URL ? outside.length === 0 : true, outside.slice(0, 3).join());
  check('No console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ', e.message); process.exit(1); });
