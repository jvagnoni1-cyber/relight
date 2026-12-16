import { store, useStore } from '../state/store';
import type { Camera, SceneSettings, ToneCurve, ViewMode } from '../state/types';
import { exposure, FSTOPS, fstopLabel, FULL_STOP_INDICES, ISO_VALUES } from '../util/camera';
import { maxCocPx, PREVIEW_WIDTH } from '../gl/renderer';
import { logScale, Section, Select, Slider, Toggle } from './controls';

const focusScale = logScale(0.3, 200);
const signed = (v: number, d = 2) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);

export function CameraPanel() {
  const { doc } = useStore();
  const c = doc.camera;
  const upd = (patch: Partial<Camera>, key: string) => store.updateCamera(patch, 'cam:' + key);
  const e = exposure(c);
  const blur = maxCocPx(doc, PREVIEW_WIDTH);
  const meter = Math.max(-1, Math.min(1, e.totalStops / 6));

  return (
    <Section title="Camera">
      <div className="readout">
        <div className="big">
          {signed(e.totalStops)} EV <span className="dim">×{e.multiplier.toFixed(e.multiplier < 10 ? 2 : 1)} linear</span>
        </div>
        <div className="meter">
          <div className="zero" />
          <div
            className="needle"
            style={{ left: `${50 + meter * 50}%`, background: Math.abs(e.totalStops) > 3 ? '#f87' : '#8cf' }}
          />
        </div>
        <div className="parts">
          <span>EV {signed(e.evStops, 1)}</span>
          <span>
            {fstopLabel(c.fstopIndex)} {c.aperturePriority ? '(A-priority)' : signed(e.apertureStops)}
          </span>
          <span>ISO {c.iso} {signed(e.isoStops, 1)}</span>
        </div>
        <div className="parts dim">
          <span>{c.focalLength} mm</span>
          <span>focus {c.focusDistance < 10 ? c.focusDistance.toFixed(2) : c.focusDistance.toFixed(0)} m</span>
          <span>max blur {c.dof ? blur.toFixed(1) : '0'} px</span>
        </div>
      </div>

      <Slider
        label="Exposure (EV)"
        value={c.ev}
        min={-5}
        max={5}
        step={0.05}
        def={0}
        format={(v) => signed(v) + ' EV'}
        title="Multiplies scene-linear radiance by 2^EV. Double-click to reset."
        onChange={(v) => upd({ ev: Math.round(v * 100) / 100 }, 'ev')}
        ticks={[-5, -3, -1, 0, 1, 3, 5].map((v) => ({ value: v, label: (v > 0 ? '+' : '') + v }))}
      />
      <div className="btn-row small">
        {[-1, -1 / 3, 1 / 3, 1].map((d) => (
          <button key={d} onClick={() => upd({ ev: Math.max(-5, Math.min(5, Math.round((c.ev + d) * 100) / 100)) }, 'evbtn' + d)}>
            {d > 0 ? '+' : '−'}
            {Math.abs(d) === 1 ? '1' : '⅓'}
          </button>
        ))}
      </div>

      <Slider
        label="Aperture"
        value={c.fstopIndex}
        min={0}
        max={FSTOPS.length - 1}
        step={1}
        def={c.baseFstopIndex}
        format={(v) => fstopLabel(v)}
        title="Wider (lower f-number) is brighter by (N0/N)² and gives shallower depth of field."
        onChange={(v) => upd({ fstopIndex: v }, 'fstop')}
        ticks={FULL_STOP_INDICES.map((i) => ({ value: i, label: FSTOPS[i].label }))}
      />
      <Slider
        label="Focal length"
        value={c.focalLength}
        min={14}
        max={200}
        step={1}
        def={50}
        format={(v) => `${v} mm`}
        title="Full-frame equivalent. Affects depth of field only; perspective is fixed by the photo."
        onChange={(v) => upd({ focalLength: v }, 'focal')}
      />
      <Slider
        label="Focus distance"
        value={focusScale.to(c.focusDistance)}
        min={0}
        max={1}
        step={0.001}
        format={() => `${c.focusDistance < 10 ? c.focusDistance.toFixed(2) : c.focusDistance.toFixed(0)} m`}
        title="Click the photo to focus on that point."
        onChange={(t) => upd({ focusDistance: +focusScale.from(t).toFixed(3) }, 'focus')}
      />
      <p className="hint">Click the photo to focus there.</p>
      <Select
        label="ISO"
        value={c.iso}
        options={ISO_VALUES.map((v) => ({ value: v, label: String(v) }))}
        onChange={(v) => upd({ iso: v }, 'iso')}
        title="Gain relative to ISO 100, plus signal-dependent grain"
      />
      <div className="row2">
        <Toggle label="Grain" checked={c.grain} onChange={(v) => upd({ grain: v }, 'grain')} />
        <Toggle label="Depth of field" checked={c.dof} onChange={(v) => upd({ dof: v }, 'dof')} />
      </div>
      {c.grain && (
        <Slider
          label="Grain amount"
          value={c.grainAmount}
          min={0}
          max={4}
          step={0.05}
          def={1}
          onChange={(v) => upd({ grainAmount: v }, 'grainamt')}
        />
      )}

      <details>
        <summary>Lens &amp; depth calibration</summary>
        <Select
          label="Photo shot at"
          value={c.baseFstopIndex}
          options={FSTOPS.map((f, i) => ({ value: i, label: 'f/' + f.label }))}
          onChange={(v) => upd({ baseFstopIndex: v }, 'base')}
          title="Reference aperture: at this f-stop brightness and blur match the photo as shot."
        />
        <Toggle
          label="Photo is all in focus"
          checked={c.sourceAllInFocus}
          onChange={(v) => upd({ sourceAllInFocus: v }, 'allfocus')}
          title="On: blur is not relative to the reference aperture (good for phone photos). Off: only blur beyond the photo's own is added."
        />
        <Toggle
          label="Aperture priority (lock brightness)"
          checked={c.aperturePriority}
          onChange={(v) => upd({ aperturePriority: v }, 'apri')}
          title="Camera compensates exposure when the aperture changes, so only depth of field changes."
        />
        <Slider
          label="Nearest point"
          value={c.nearDistance}
          min={0.2}
          max={20}
          step={0.05}
          def={1}
          format={(v) => `${v.toFixed(2)} m`}
          title="Depth is relative; set the distance of the nearest thing in the photo."
          onChange={(v) => upd({ nearDistance: Math.min(v, c.farDistance - 0.1) }, 'near')}
        />
        <Slider
          label="Farthest point"
          value={c.farDistance}
          min={1}
          max={1000}
          step={1}
          def={30}
          format={(v) => `${v.toFixed(0)} m`}
          onChange={(v) => upd({ farDistance: Math.max(v, c.nearDistance + 0.1) }, 'far')}
        />
        <Slider
          label="Blur scale"
          value={c.blurScale}
          min={0}
          max={3}
          step={0.05}
          def={1}
          title="Artistic multiplier on the circle of confusion"
          onChange={(v) => upd({ blurScale: v }, 'blurscale')}
        />
      </details>
    </Section>
  );
}

export function ScenePanel() {
  const { doc, ui } = useStore();
  const s = doc.scene;
  const upd = (patch: Partial<SceneSettings>, key: string) => store.updateScene(patch, 'scene:' + key);
  return (
    <Section title="Relight">
      <Slider
        label="Strength"
        value={s.strength}
        min={0}
        max={1}
        step={0.01}
        def={1}
        format={(v) => `${Math.round(v * 100)}%`}
        title="Blend between the original photo and the result"
        onChange={(v) => upd({ strength: v }, 'strength')}
      />
      <Slider
        label="Original light"
        value={s.ambient}
        min={0}
        max={1.5}
        step={0.01}
        def={1}
        title="How much of the photo's own lighting is kept. Lower it to light the scene mostly with your lights."
        onChange={(v) => upd({ ambient: v }, 'ambient')}
      />
      <Slider
        label="Shading removal"
        value={s.shadingRemoval}
        min={0}
        max={1}
        step={0.01}
        def={0}
        title="Crude albedo estimate: divides out low-frequency luminance so baked shading influences new light less."
        onChange={(v) => upd({ shadingRemoval: v }, 'flat')}
      />
      <Slider
        label="Relief"
        value={s.relief}
        min={0}
        max={1}
        step={0.005}
        def={0.25}
        title="Depth-to-height scale: how strongly the depth map bends normals and casts shadows"
        onChange={(v) => upd({ relief: v }, 'relief')}
      />
      <Slider
        label="Normal smoothing"
        value={s.normalSmoothing}
        min={0}
        max={5}
        step={0.05}
        def={1.5}
        onChange={(v) => upd({ normalSmoothing: v }, 'nsmooth')}
      />
      <div className="row2">
        <Toggle label="Specular" checked={s.specular} onChange={(v) => upd({ specular: v }, 'spec')} />
        <Toggle label="Shadows" checked={s.shadows} onChange={(v) => upd({ shadows: v }, 'shadows')} />
      </div>
      {s.specular && (
        <Slider
          label="Roughness"
          value={s.roughness}
          min={0.03}
          max={1}
          step={0.01}
          def={0.45}
          onChange={(v) => upd({ roughness: v }, 'rough')}
        />
      )}
      {s.shadows && (
        <Slider
          label="Shadow softness"
          value={s.shadowSoftness}
          min={0}
          max={4}
          step={0.05}
          def={1}
          onChange={(v) => upd({ shadowSoftness: v }, 'shsoft')}
        />
      )}
      {s.shadows && (
        <Slider
          label="Occluder thickness"
          value={s.shadowThickness}
          min={0.02}
          max={1}
          step={0.01}
          def={0.3}
          title="How deep objects are assumed to be. The photo only shows their front; 1 = solid all the way back."
          onChange={(v) => upd({ shadowThickness: v }, 'shthick')}
        />
      )}
      <Select<ToneCurve>
        label="Tone curve"
        value={s.toneCurve}
        options={[
          { value: 'filmic', label: 'Filmic (ACES fit)' },
          { value: 'reinhard', label: 'Reinhard' },
          { value: 'linear', label: 'Linear (clip)' },
        ]}
        title="Camera response: inverted on input, re-applied on output. Identity when nothing changes."
        onChange={(v) => upd({ toneCurve: v }, 'tone')}
      />
      <Select<ViewMode>
        label="View"
        value={ui.view}
        options={[
          { value: 'final', label: 'Final' },
          { value: 'depth', label: 'Depth' },
          { value: 'normals', label: 'Normals' },
          { value: 'albedo', label: 'Albedo proxy' },
          { value: 'shading', label: 'Added light only' },
          { value: 'focus', label: 'Focus map (CoC)' },
        ]}
        onChange={(v) => store.setUI({ view: v })}
      />
    </Section>
  );
}
