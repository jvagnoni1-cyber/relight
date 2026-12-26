import { store, useStore } from '../state/store';
import type { Camera, SceneSettings, ViewMode } from '../state/types';
import { exposure, FSTOPS, fstopLabel, ISO_VALUES, isoIndex, SHUTTERS, shutterIndex, shutterLabel } from '../util/camera';
import { loadDepthMapFile, modelId, runDepth, setModel } from '../engine';
import { MODELS } from '../depth/depthModel';
import { FileButton, Select, Slider, Switch } from './controls';
import { Icon } from './icons';

/** Stops as photographers say them: thirds, not decimals. */
export function thirds(v: number) {
  const t = Math.round(v * 3);
  if (t === 0) return '0';
  const n = Math.floor(Math.abs(t) / 3);
  const f = ['', '⅓', '⅔'][Math.abs(t) % 3];
  return (t > 0 ? '+' : '−') + (n || !f ? n : '') + f;
}

function Dial(p: { name: string; value: string; stops: number; index: number; max: number; less: string; more: string; note: string; onIndex: (i: number) => void }) {
  const set = (i: number) => p.onIndex(Math.max(0, Math.min(p.max, i)));
  return (
    <div className="dial" title={p.note}>
      <div className="dial-head">
        <span>{p.name}</span>
        <span className="delta" aria-label="Change in stops">{Math.abs(p.stops) > 0.1 ? thirds(p.stops) : ''}</span>
      </div>
      <div className="dial-row">
        <button className="iconly" aria-label={p.less} title={p.less} disabled={p.index <= 0} onClick={() => { set(p.index - 1); }}><Icon name="minus" /></button>
        <output>{p.value}</output>
        <button className="iconly" aria-label={p.more} title={p.more} disabled={p.index >= p.max} onClick={() => { set(p.index + 1); }}><Icon name="plus" /></button>
      </div>
      <input
        type="range" min={0} max={p.max} step={1} value={p.index} aria-label={p.name} aria-valuetext={p.value}
        style={{ '--fill': `${(p.index / p.max) * 100}%` } as React.CSSProperties}
        onPointerDown={() => store.setUI({ interacting: true })}
        onPointerUp={() => { store.commit(); store.setUI({ interacting: false }); }}
        onPointerCancel={() => store.setUI({ interacting: false })}
        onKeyUp={() => store.commit()}
        onChange={(e) => set(+e.target.value)}
      />
    </div>
  );
}

/** The camera, laid out like the information strip on a real one: three dials and a light meter. */
export function CameraBar() {
  const { doc, ui } = useStore();
  const c = doc.camera;
  const e = exposure(c);
  const upd = (patch: Partial<Camera>, key: string) => store.updateCamera(patch, 'cam:' + key);
  const si = shutterIndex(c);
  const off = Math.abs(e.totalStops) > 3.05;
  const needle = 50 + (Math.max(-3, Math.min(3, e.totalStops)) / 3) * 50;
  const changed = c.shutterStops !== 0 || c.fstopIndex !== c.baseFstopIndex || c.iso !== c.shotIso;
  const s = ui.shot;
  const known = s && (s.shutter || s.fnumber || s.iso);
  return (
    <section className="camera" aria-label="Camera exposure">
      <Dial name="Shutter" value={shutterLabel(si)} stops={e.shutterStops} index={si} max={SHUTTERS.length - 1} less="Faster shutter, darker" more="Slower shutter, brighter"
        note="How long light is collected. Movement blur is not simulated." onIndex={(i) => upd({ shutterStops: (i - c.shotShutterIndex) / 3 }, 'shutter')} />
      <Dial name="Aperture" value={fstopLabel(c.fstopIndex)} stops={e.apertureStops} index={c.fstopIndex} max={FSTOPS.length - 1} less="Wider aperture, brighter, blurrier background" more="Narrower aperture, darker"
        note="A lower number lets in more light and blurs what is out of focus." onIndex={(i) => upd({ fstopIndex: i }, 'fstop')} />
      <Dial name="ISO" value={String(c.iso)} stops={e.isoStops} index={isoIndex(c.iso)} max={ISO_VALUES.length - 1} less="Lower ISO, darker, cleaner" more="Higher ISO, brighter, noisier"
        note="Amplifies the signal: brighter, but noisier." onIndex={(i) => upd({ iso: ISO_VALUES[i] }, 'iso')} />
      <div className="meter">
        <div className="dial-head">
          <span>Exposure</span>
          {changed && <button className="link" onClick={() => { store.updateCamera({ shutterStops: 0, fstopIndex: c.baseFstopIndex, iso: c.shotIso }); }}>Reset</button>}
        </div>
        <div className="scale" role="meter" aria-label="Exposure compared with the photo as shot" aria-valuemin={-3} aria-valuemax={3} aria-valuenow={+Math.max(-3, Math.min(3, e.totalStops)).toFixed(1)} aria-valuetext={`${e.totalStops.toFixed(1)} stops`}>
          {Array.from({ length: 19 }, (_, i) => <i key={i} className={i % 3 === 0 ? 'full' : ''} style={{ left: `${(i / 18) * 100}%` }} />)}
          <b className={off ? 'off' : ''} style={{ left: `${needle}%` }} />
        </div>
        <div className="scale-nums" aria-hidden="true"><span>−3</span><span>−2</span><span>−1</span><span>0</span><span>+1</span><span>+2</span><span>+3</span></div>
        <p>{Math.abs(e.totalStops) < 0.1 ? 'Same brightness as shot' : `${thirds(e.totalStops)} ${Math.abs(e.totalStops) < 1.2 ? 'stop' : 'stops'} ${e.totalStops > 0 ? 'brighter' : 'darker'}`}</p>
      </div>
      <p className="shot">
        {known
          ? `From the file: ${[s.camera, s.focal && `${Math.round(s.focal)} mm`, shutterLabel(c.shotShutterIndex), fstopLabel(c.baseFstopIndex), `ISO ${c.shotIso}`].filter(Boolean).join(' · ')}`
          : `This file has no camera data, so it starts from ${shutterLabel(c.shotShutterIndex)}, ${fstopLabel(c.baseFstopIndex)}, ISO ${c.shotIso}. You can change that under Fine-tuning.`}
      </p>
    </section>
  );
}

export function AdvancedPanel() {
  const { doc, ui } = useStore();
  const c = doc.camera;
  const s = doc.scene;
  const cam = (patch: Partial<Camera>, key: string) => store.updateCamera(patch, 'cam:' + key);
  const sc = (patch: Partial<SceneSettings>, key: string) => store.updateScene(patch, 'scene:' + key);
  return (
    <details className="advanced">
      <summary>Fine-tuning</summary>

      <h3>Effects</h3>
      <Switch label="Lights cast shadows" checked={s.shadows} onChange={(v) => sc({ shadows: v }, 'shadows')} />
      <Switch label="Aperture blurs the background" checked={c.dof} onChange={(v) => cam({ dof: v }, 'dof')} />
      <Switch label="High ISO adds noise" checked={c.grain} onChange={(v) => cam({ grain: v }, 'grain')} />
      <Switch label="Water mirrors light away" title="For a photo with a sea or lake. The surface just below the subject is taken as water." checked={!!s.water}
        onChange={(v) => sc({ water: v ? { u: s.subject.u, v: Math.min(0.98, s.subject.v + 0.05) } : null }, 'water')} />
      <Slider label="Shine" value={s.shine} min={0} max={1} step={0.01} def={0.15} format={(v) => `${Math.round(v * 100)}%`}
        note="Reflections on glossy things such as paint, metal and glass." onChange={(v) => sc({ shine: v }, 'shine')} />
      <Slider label="Shadow recovery" value={s.recover} min={0} max={1} step={0.01} def={0.35} format={(v) => `${Math.round(v * 100)}%`}
        note="How much your lights can bring out of areas that were dark." onChange={(v) => sc({ recover: v }, 'recover')} />

      <h3>How it was shot</h3>
      <Select label="Shutter" value={c.shotShutterIndex} options={SHUTTERS.map((v, i) => ({ value: i, label: v }))} onChange={(v) => cam({ shotShutterIndex: v }, 'shots')} />
      <Select label="Aperture" value={c.baseFstopIndex} options={FSTOPS.map((f, i) => ({ value: i, label: 'f/' + f.label }))} onChange={(v) => cam({ baseFstopIndex: v, fstopIndex: c.fstopIndex === c.baseFstopIndex ? v : c.fstopIndex }, 'shotf')} />
      <Select label="ISO" value={c.shotIso} options={ISO_VALUES.map((v) => ({ value: v, label: String(v) }))} onChange={(v) => cam({ shotIso: v, iso: c.iso === c.shotIso ? v : c.iso }, 'shotiso')} />
      <Slider label="Focal length" value={c.focalLength} min={14} max={200} step={1} def={ui.shot?.focal ? Math.round(ui.shot.focal) : 50} format={(v) => `${v} mm`} onChange={(v) => cam({ focalLength: v }, 'focal')} />
      <Switch label="Everything in the photo is sharp" title="For phone photos: lets any aperture add blur" checked={c.sourceAllInFocus} onChange={(v) => cam({ sourceAllInFocus: v }, 'allfocus')} />

      <h3>Shape and depth</h3>
      <Slider label="Shape strength" value={s.relief} min={0} max={1.5} step={0.01} def={0.65} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => sc({ relief: v }, 'relief')} />
      <Slider label="Surface texture" value={s.detail} min={0} max={2} step={0.01} def={0.5} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => sc({ detail: v }, 'detail')} />
      <Slider label="Nearest point" value={c.nearDistance} min={0.2} max={50} step={0.05} format={(v) => `${v.toFixed(1)} m`} onChange={(v) => cam({ nearDistance: Math.min(v, c.farDistance - 0.1) }, 'near')} />
      <Slider label="Farthest point" value={c.farDistance} min={1} max={1000} step={0.5} format={(v) => `${v.toFixed(0)} m`} onChange={(v) => cam({ farDistance: Math.max(v, c.nearDistance + 0.1) }, 'far')} />

      <h3>What the app sees</h3>
      <Select<ViewMode>
        label="Show" value={ui.view}
        options={[
          { value: 'final', label: 'Finished photo' },
          { value: 'shading', label: 'Your lights only' },
          { value: 'surface', label: 'Surfaces, evenly lit' },
          { value: 'normals', label: 'Shape' },
          { value: 'depth', label: 'Depth' },
          { value: 'focus', label: 'Focus' },
        ]}
        onChange={(v) => store.setUI({ view: v })}
      />
      <Select label="Depth model" value={modelId} options={MODELS.map((m) => ({ value: m.id, label: m.label }))} onChange={setModel} />
      <div className="btn-row">
        <button onClick={() => runDepth(true)} disabled={!ui.image}>Read depth again</button>
        <FileButton label="Load depth map" accept="image/*" disabled={!ui.image} onFile={(f) => void loadDepthMapFile(f, false)} />
      </div>
    </details>
  );
}
