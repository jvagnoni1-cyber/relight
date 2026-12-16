import { makeLight, store, useStore } from '../state/store';
import { MAX_LIGHTS, type Light, type LightType } from '../state/types';
import { lightSwatch } from '../util/color';
import { logScale, Section, Select, Slider, Toggle } from './controls';

const intensityScale = logScale(0.02, 20);

export function addLight(type: LightType, at?: { x: number; y: number }) {
  const lights = store.doc.lights;
  if (lights.length >= MAX_LIGHTS) {
    store.setUI({ toast: `Up to ${MAX_LIGHTS} lights are supported.` });
    return;
  }
  const l = makeLight(type, lights.length, at);
  store.update((d) => ({ ...d, lights: [...d.lights, l] }));
  store.setUI({ selectedId: l.id });
}

export function duplicateLight(id: string) {
  const src = store.doc.lights.find((l) => l.id === id);
  if (!src) return;
  if (store.doc.lights.length >= MAX_LIGHTS) {
    store.setUI({ toast: `Up to ${MAX_LIGHTS} lights are supported.` });
    return;
  }
  const copy: Light = {
    ...makeLight(src.type, store.doc.lights.length),
    ...src,
    id: makeLight(src.type, 0).id,
    name: src.name + ' copy',
    x: src.x + 0.05,
    y: src.y + 0.05,
    targetX: src.targetX + 0.05,
    targetY: src.targetY + 0.05,
  };
  store.update((d) => ({ ...d, lights: [...d.lights, copy] }));
  store.setUI({ selectedId: copy.id });
}

export function deleteLight(id: string) {
  const idx = store.doc.lights.findIndex((l) => l.id === id);
  if (idx < 0) return;
  store.update((d) => ({ ...d, lights: d.lights.filter((l) => l.id !== id) }));
  const rest = store.doc.lights;
  store.setUI({ selectedId: rest.length ? rest[Math.min(idx, rest.length - 1)].id : null });
}

export function LightsPanel() {
  const { doc, ui } = useStore();
  const sel = doc.lights.find((l) => l.id === ui.selectedId) ?? null;
  const upd = (patch: Partial<Light>, key: string) => sel && store.updateLight(sel.id, patch, `${sel.id}:${key}`);
  const allOff = doc.lights.every((l) => !l.enabled);

  return (
    <Section
      title="Lights"
      right={
        <div className="btn-row small">
          <button onClick={() => addLight('point')} title="Add point light">+ Point</button>
          <button onClick={() => addLight('spot')} title="Add spot light">+ Spot</button>
          <button onClick={() => addLight('directional')} title="Add directional light">+ Dir</button>
        </div>
      }
    >
      {doc.lights.length === 0 && <p className="hint">No lights yet. Add one, then drag it over the photo.</p>}
      <ul className="light-list">
        {doc.lights.map((l) => (
          <li
            key={l.id}
            className={(l.id === ui.selectedId ? 'sel ' : '') + (l.enabled ? '' : 'off')}
            onClick={() => store.setUI({ selectedId: l.id })}
          >
            <input
              type="checkbox"
              checked={l.enabled}
              title="Toggle light"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => store.updateLight(l.id, { enabled: e.target.checked })}
            />
            <span className="swatch" style={{ background: lightSwatch(l.colorMode, l.kelvin, l.rgb) }} />
            <span className="name">{l.name}</span>
            <span className="type">{l.type}</span>
          </li>
        ))}
      </ul>
      {doc.lights.length > 0 && (
        <div className="btn-row small">
          <button disabled={!sel} onClick={() => sel && duplicateLight(sel.id)}>Duplicate</button>
          <button disabled={!sel} onClick={() => sel && deleteLight(sel.id)}>Delete</button>
          <button
            onClick={() =>
              store.update((d) => ({ ...d, lights: d.lights.map((l) => ({ ...l, enabled: allOff })) }))
            }
          >
            {allOff ? 'All on' : 'All off'}
          </button>
        </div>
      )}

      {sel && (
        <div className="light-editor">
          <div className="ctl text">
            <label>Name</label>
            <input value={sel.name} onChange={(e) => upd({ name: e.target.value }, 'name')} onBlur={() => store.commit()} />
          </div>
          <Select
            label="Type"
            value={sel.type}
            options={[
              { value: 'point', label: 'Point' },
              { value: 'spot', label: 'Spot' },
              { value: 'directional', label: 'Directional' },
            ]}
            onChange={(v) => upd({ type: v }, 'type')}
          />
          <div className="ctl color-row">
            <label>Colour</label>
            <div className="seg">
              <button className={sel.colorMode === 'kelvin' ? 'on' : ''} onClick={() => upd({ colorMode: 'kelvin' }, 'cm')}>
                Kelvin
              </button>
              <button className={sel.colorMode === 'rgb' ? 'on' : ''} onClick={() => upd({ colorMode: 'rgb' }, 'cm')}>
                RGB
              </button>
            </div>
            {sel.colorMode === 'rgb' && (
              <input type="color" value={sel.rgb} onChange={(e) => upd({ rgb: e.target.value }, 'rgb')} />
            )}
          </div>
          {sel.colorMode === 'kelvin' && (
            <Slider
              label="Temperature"
              value={sel.kelvin}
              min={1500}
              max={12000}
              step={50}
              def={5000}
              format={(v) => `${Math.round(v)} K`}
              onChange={(v) => upd({ kelvin: v }, 'kelvin')}
            />
          )}
          <Slider
            label="Intensity"
            value={intensityScale.to(Math.max(sel.intensity, 0.02))}
            min={0}
            max={1}
            step={0.001}
            def={intensityScale.to(1)}
            format={() => sel.intensity.toFixed(2)}
            onChange={(t) => upd({ intensity: +intensityScale.from(t).toFixed(3) }, 'intensity')}
          />
          <Slider
            label="Height"
            value={sel.height}
            min={0}
            max={2}
            step={0.005}
            def={0.35}
            format={(v) => `${v.toFixed(2)} w`}
            title="Height above the background plane, in image widths. Alt-drag the light or drag its height handle."
            onChange={(v) => upd({ height: v }, 'height')}
          />
          {sel.type !== 'directional' && (
            <Slider
              label="Falloff"
              value={sel.falloff}
              min={0}
              max={1}
              step={0.01}
              def={0.5}
              title="0 = constant, 1 = strong inverse-square falloff"
              onChange={(v) => upd({ falloff: v }, 'falloff')}
            />
          )}
          <Slider
            label="Size (softness)"
            value={sel.size}
            min={0}
            max={1}
            step={0.01}
            def={0.2}
            title="Emitter size: softens the terminator, shadows and specular highlight"
            onChange={(v) => upd({ size: v }, 'size')}
          />
          <Slider
            label="Specular"
            value={sel.specular}
            min={0}
            max={3}
            step={0.01}
            def={1}
            onChange={(v) => upd({ specular: v }, 'spec')}
          />
          <Toggle label="Casts shadows" checked={sel.castShadows} onChange={(v) => upd({ castShadows: v }, 'shadow')} />
          {sel.type === 'spot' && (
            <>
              <Slider
                label="Cone angle"
                value={sel.coneAngle}
                min={3}
                max={85}
                step={0.5}
                def={30}
                format={(v) => `${v.toFixed(1)}°`}
                onChange={(v) => upd({ coneAngle: v }, 'cone')}
              />
              <Slider
                label="Cone softness"
                value={sel.coneSoftness}
                min={0}
                max={1}
                step={0.01}
                def={0.4}
                onChange={(v) => upd({ coneSoftness: v }, 'conesoft')}
              />
              <p className="hint">Drag the crosshair to aim the spot.</p>
            </>
          )}
          <div className="coords">
            x {sel.x.toFixed(3)} · y {sel.y.toFixed(3)} · h {sel.height.toFixed(3)}
          </div>
        </div>
      )}
    </Section>
  );
}
