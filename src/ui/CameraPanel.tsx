import { store, useStore } from '../state/store';
import type { Camera, SceneSettings, ViewMode } from '../state/types';
import { exposure, FSTOPS, fstopLabel, FULL_STOP_INDICES, ISO_VALUES, SHUTTERS, shutterLabel } from '../util/camera';
import { loadDepthMapFile, modelId, runDepth, setModel } from '../engine';
import { MODELS } from '../depth/depthModel';
import { Section, Select, Slider, Toggle } from './controls';

const signed = (v: number, d = 1) => (Math.abs(v) < 0.005 ? '±0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(d));

export function CameraPanel() {
  const { doc } = useStore();
  const c = doc.camera;
  const upd = (patch: Partial<Camera>, key: string) => store.updateCamera(patch, 'cam:' + key);
  const e = exposure(c);
  const shutterIdx = c.shotShutterIndex + c.shutterStops;
  const isoIdx = ISO_VALUES.indexOf(c.iso);
  const meter = Math.max(-1, Math.min(1, e.totalStops / 3));
  const verdict = Math.abs(e.totalStops) < 0.34 ? 'as shot' : e.totalStops > 0 ? 'brighter' : 'darker';

  return (
    <Section title="Camera">
      <div className="readout">
        <div className="big">
          {signed(e.totalStops)} stops <span className="dim">{verdict}</span>
        </div>
        <div className="meter">
          {[-3, -2, -1, 0, 1, 2, 3].map((t) => (
            <span key={t} className="tick" style={{ left: `${50 + (t / 3) * 50}%` }}>{t > 0 ? '+' + t : t}</span>
          ))}
          <div className="needle" style={{ left: `${50 + meter * 50}%`, background: Math.abs(e.totalStops) > 2 ? '#f87' : '#8cf' }} />
        </div>
        <div className="parts">
          <span>{shutterLabel(shutterIdx)} <b>{signed(e.shutterStops)}</b></span>
          <span>{fstopLabel(c.fstopIndex)} <b>{signed(e.apertureStops)}</b></span>
          <span>ISO {c.iso} <b>{signed(e.isoStops)}</b></span>
        </div>
      </div>

      <Slider
        label="Shutter speed"
        value={shutterIdx}
        min={0}
        max={SHUTTERS.length - 1}
        step={1}
        def={c.shotShutterIndex}
        format={(v) => shutterLabel(v)}
        title="Longer shutter = more light. Each step is one stop (double or half)."
        ticks={SHUTTERS.map((s, i) => ({ value: i, label: i % 2 === 0 ? s : '' })).filter((t) => t.label)}
        onChange={(v) => upd({ shutterStops: v - c.shotShutterIndex }, 'shutter')}
      />
      <Slider
        label="Aperture"
        value={c.fstopIndex}
        min={0}
        max={FSTOPS.length - 1}
        step={1}
        def={c.baseFstopIndex}
        format={(v) => fstopLabel(v)}
        title="Smaller f-number = wider opening: more light and a blurrier background. Each full stop halves the light."
        ticks={FULL_STOP_INDICES.map((i) => ({ value: i, label: FSTOPS[i].label }))}
        onChange={(v) => upd({ fstopIndex: v }, 'fstop')}
      />
      <Slider
        label="ISO"
        value={Math.max(0, isoIdx)}
        min={0}
        max={ISO_VALUES.length - 1}
        step={1}
        def={ISO_VALUES.indexOf(c.shotIso)}
        format={(v) => String(ISO_VALUES[v])}
        title="Sensor gain: each doubling is one stop brighter, and adds noise"
        ticks={ISO_VALUES.map((v, i) => ({ value: i, label: i % 2 === 1 ? String(v) : '' })).filter((t) => t.label)}
        onChange={(v) => upd({ iso: ISO_VALUES[v] }, 'iso')}
      />
      <div className="row2">
        <Toggle label="Depth of field" checked={c.dof} onChange={(v) => upd({ dof: v }, 'dof')} />
        <Toggle label="Noise" checked={c.grain} onChange={(v) => upd({ grain: v }, 'grain')} />
      </div>
      <p className="hint">Click the photo to set the subject: the camera focuses there and the lights aim at it.</p>
    </Section>
  );
}

export function AdvancedPanel() {
  const { doc, ui } = useStore();
  const c = doc.camera;
  const s = doc.scene;
  const cam = (patch: Partial<Camera>, key: string) => store.updateCamera(patch, 'cam:' + key);
  const sc = (patch: Partial<SceneSettings>, key: string) => store.updateScene(patch, 'scene:' + key);
  return (
    <Section title="Advanced">
      <details>
        <summary>Photo &amp; lens</summary>
        <p className="hint">What the photo was shot at. These settings reproduce it exactly.</p>
        <Select label="Shutter" value={c.shotShutterIndex} options={SHUTTERS.map((v, i) => ({ value: i, label: v }))} onChange={(v) => cam({ shotShutterIndex: v }, 'shots')} />
        <Select label="Aperture" value={c.baseFstopIndex} options={FSTOPS.map((f, i) => ({ value: i, label: 'f/' + f.label }))} onChange={(v) => cam({ baseFstopIndex: v }, 'shotf')} />
        <Select label="ISO" value={c.shotIso} options={ISO_VALUES.map((v) => ({ value: v, label: String(v) }))} onChange={(v) => cam({ shotIso: v, iso: v }, 'shotiso')} />
        <Slider label="Focal length" value={c.focalLength} min={14} max={200} step={1} def={50} format={(v) => `${v} mm`} onChange={(v) => cam({ focalLength: v }, 'focal')} />
        <Toggle
          label="Photo is all in focus (phone)"
          checked={c.sourceAllInFocus}
          onChange={(v) => cam({ sourceAllInFocus: v }, 'allfocus')}
          title="On: any aperture can add blur. Off: only apertures wider than the one shot at add blur."
        />
      </details>
      <details>
        <summary>Scene depth</summary>
        <p className="hint">The depth map is relative. Set real distances so light falloff and blur are believable.</p>
        <Slider label="Nearest thing" value={c.nearDistance} min={0.2} max={20} step={0.05} def={1} format={(v) => `${v.toFixed(2)} m`} onChange={(v) => cam({ nearDistance: Math.min(v, c.farDistance - 0.1) }, 'near')} />
        <Slider label="Farthest thing" value={c.farDistance} min={1} max={500} step={0.5} def={15} format={(v) => `${v.toFixed(0)} m`} onChange={(v) => cam({ farDistance: Math.max(v, c.nearDistance + 0.1) }, 'far')} />
        <Slider label="Shape strength" value={s.relief} min={0} max={1} step={0.01} def={0.25} title="How strongly the depth map shapes the light" onChange={(v) => sc({ relief: v }, 'relief')} />
        <Slider label="Shape smoothing" value={s.normalSmoothing} min={0} max={4} step={0.05} def={1.5} onChange={(v) => sc({ normalSmoothing: v }, 'nsmooth')} />
        <Slider label="Surface detail" value={s.detail} min={0} max={2} step={0.01} def={0.5} title="Fine texture from the photo catches the light" onChange={(v) => sc({ detail: v }, 'detail')} />
        <Slider label="Object thickness" value={s.shadowThickness} min={0.02} max={1} step={0.01} def={0.25} title="How deep objects are assumed to be for shadows (fraction of subject distance)" onChange={(v) => sc({ shadowThickness: v }, 'thick')} />
      </details>
      <details>
        <summary>Depth map &amp; view</summary>
        <Select<ViewMode>
          label="Show"
          value={ui.view}
          options={[
            { value: 'final', label: 'Photo' },
            { value: 'shading', label: 'Added light only' },
            { value: 'depth', label: 'Depth map' },
            { value: 'normals', label: 'Surface directions' },
            { value: 'focus', label: 'Focus map' },
          ]}
          onChange={(v) => store.setUI({ view: v })}
        />
        <Select label="Model" value={modelId} options={MODELS.map((m) => ({ value: m.id, label: m.label }))} onChange={setModel} />
        <div className="btn-row small">
          <button onClick={() => runDepth(true)} disabled={!ui.image}>Re-run depth</button>
          <label className={'button' + (ui.image ? '' : ' disabled')} title="Your own greyscale depth map, white = near">
            Load depth map
            <input type="file" accept="image/*" hidden disabled={!ui.image} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadDepthMapFile(f, false); }} />
          </label>
        </div>
      </details>
    </Section>
  );
}
