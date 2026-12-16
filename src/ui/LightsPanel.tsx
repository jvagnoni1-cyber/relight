import { useRef } from 'react';
import { makeLight, store, useStore } from '../state/store';
import { MAX_LIGHTS, type Light, type LightRole } from '../state/types';
import { kelvinSwatch } from '../util/color';
import { logScale, Section, Slider, Toggle } from './controls';

const intensityScale = logScale(0.1, 20);
const MAX_D = 4; // metres shown on the diagram
const SIZE = 280;
const CX = SIZE / 2;
const CY = 118;
const PX_PER_M = 26;

/** Illumination a light delivers at the subject (inverse-square law), ignoring which way the surface faces. */
export const atSubject = (l: Light) => l.intensity / (l.distance * l.distance);

export function addLight(role: LightRole) {
  if (store.doc.lights.length >= MAX_LIGHTS) {
    store.setUI({ toast: `Up to ${MAX_LIGHTS} lights.` });
    return;
  }
  const l = makeLight(role);
  const same = store.doc.lights.filter((x) => x.role === role).length;
  if (same) l.name += ` ${same + 1}`;
  store.update((d) => ({ ...d, lights: [...d.lights, l] }));
  store.setUI({ selectedId: l.id });
}

export function threePoint() {
  const lights = (['key', 'fill', 'back'] as LightRole[]).map(makeLight);
  store.update((d) => ({ ...d, lights, scene: { ...d.scene, ambient: 0.35 } }));
  store.setUI({ selectedId: lights[0].id, toast: 'Three-point lighting: key, fill and back. Existing light lowered to 35%.' });
}

export function deleteLight(id: string) {
  store.update((d) => ({ ...d, lights: d.lights.filter((l) => l.id !== id) }));
  if (store.ui.selectedId === id) store.setUI({ selectedId: store.doc.lights[0]?.id ?? null });
}

export function duplicateLight(id: string) {
  const src = store.doc.lights.find((l) => l.id === id);
  if (!src || store.doc.lights.length >= MAX_LIGHTS) return;
  const copy = { ...src, id: makeLight('extra').id, name: src.name + ' copy', angle: src.angle + 20 };
  store.update((d) => ({ ...d, lights: [...d.lights, copy] }));
  store.setUI({ selectedId: copy.id });
}

function planPos(l: Light) {
  const a = (l.angle * Math.PI) / 180;
  const r = Math.min(l.distance, MAX_D) * PX_PER_M;
  return { x: CX + Math.sin(a) * r, y: CY + Math.cos(a) * r };
}

/** Top-down lighting diagram: subject in the middle, camera at the bottom. Drag lights to place them. */
function Diagram({ lights, selectedId }: { lights: Light[]; selectedId: string | null }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<string | null>(null);
  const move = (e: React.PointerEvent) => {
    const id = drag.current;
    if (!id || !svg.current) return;
    const b = svg.current.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width) * SIZE - CX;
    const y = ((e.clientY - b.top) / b.height) * SIZE - CY;
    const angle = Math.round((Math.atan2(x, y) * 180) / Math.PI);
    const distance = Math.max(0.3, Math.min(MAX_D, Math.hypot(x, y) / PX_PER_M));
    store.updateLight(id, { angle, distance: +distance.toFixed(2) }, `plan:${id}`);
  };
  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    store.commit();
    store.setUI({ interacting: false });
  };
  return (
    <svg ref={svg} className="diagram" viewBox={`0 0 ${SIZE} ${SIZE}`} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      {[1, 2, 3, 4].map((m) => (
        <g key={m}>
          <circle cx={CX} cy={CY} r={m * PX_PER_M} className="ring" />
          <text x={CX + m * PX_PER_M * 0.707 + 2} y={CY - m * PX_PER_M * 0.707 - 2} className="ring-label">{m} m</text>
        </g>
      ))}
      <text x={CX} y={14} className="dlabel">behind subject</text>
      <text x={8} y={CY + 4} className="dlabel" style={{ textAnchor: 'start' }}>left</text>
      <text x={SIZE - 8} y={CY + 4} className="dlabel" style={{ textAnchor: 'end' }}>right</text>
      {/* camera */}
      <g transform={`translate(${CX},${SIZE - 34})`} className="camera-icon">
        <rect x={-14} y={-8} width={28} height={17} rx={3} />
        <rect x={-6} y={-14} width={12} height={7} rx={1.5} />
        <text y={22} className="dlabel">camera</text>
      </g>
      <line x1={CX} y1={CY} x2={CX} y2={SIZE - 50} className="axis" />
      {lights.map((l) => {
        const p = planPos(l);
        return <line key={'b' + l.id} x1={p.x} y1={p.y} x2={CX} y2={CY} className={'beam' + (l.enabled ? '' : ' off')} style={{ stroke: kelvinSwatch(l.kelvin) }} />;
      })}
      {/* subject */}
      <circle cx={CX} cy={CY} r={9} className="subject" />
      <path d={`M${CX - 4} ${CY + 7} L${CX} ${CY + 13} L${CX + 4} ${CY + 7}`} className="subject" />
      {lights.map((l) => {
        const p = planPos(l);
        const sel = l.id === selectedId;
        return (
          <g
            key={l.id}
            className={'plan-light' + (sel ? ' sel' : '') + (l.enabled ? '' : ' off')}
            transform={`translate(${p.x},${p.y}) rotate(${-l.angle})`}
            onPointerDown={(e) => {
              e.preventDefault();
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
              drag.current = l.id;
              store.setUI({ selectedId: l.id, interacting: true });
            }}
          >
            <circle r={18} className="hit" />
            <rect x={-11 - l.softness * 8} y={-7} width={22 + l.softness * 16} height={10} rx={2} style={{ fill: kelvinSwatch(l.kelvin) }} />
            <text y={18} transform={`rotate(${l.angle})`} className="plan-name">{l.name}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function LightsPanel() {
  const { doc, ui } = useStore();
  const sel = doc.lights.find((l) => l.id === ui.selectedId) ?? null;
  const upd = (patch: Partial<Light>, key: string) => sel && store.updateLight(sel.id, patch, `${sel.id}:${key}`);
  const key = doc.lights.find((l) => l.enabled && l.role === 'key');
  const fill = doc.lights.find((l) => l.enabled && l.role === 'fill');
  const ratio = key && fill ? (atSubject(key) + atSubject(fill)) / atSubject(fill) : null;

  return (
    <Section title="Lights">
      <div className="btn-row">
        <button onClick={() => addLight('key')}>+ Key</button>
        <button onClick={() => addLight('fill')}>+ Fill</button>
        <button onClick={() => addLight('back')}>+ Back</button>
        <button onClick={threePoint} title="Replace all lights with a classic key, fill and back setup">Three-point</button>
      </div>
      <Diagram lights={doc.lights} selectedId={ui.selectedId} />
      {doc.lights.length === 0 && (
        <p className="hint">Add a key light, or start with a three-point setup. Click the photo to choose the subject the lights aim at.</p>
      )}
      <ul className="light-list">
        {doc.lights.map((l) => (
          <li key={l.id} className={(l.id === ui.selectedId ? 'sel ' : '') + (l.enabled ? '' : 'off')} onClick={() => store.setUI({ selectedId: l.id })}>
            <input
              type="checkbox"
              checked={l.enabled}
              title="Light on/off"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => store.updateLight(l.id, { enabled: e.target.checked })}
            />
            <span className="swatch" style={{ background: kelvinSwatch(l.kelvin) }} />
            <span className="name">{l.name}</span>
            <span className="type">{fmtStops(atSubject(l))}</span>
            <button className="x" title="Delete light" onClick={(e) => { e.stopPropagation(); deleteLight(l.id); }}>×</button>
          </li>
        ))}
      </ul>
      {ratio && (
        <p className="ratio" title="(key + fill) ÷ fill, measured at the subject">
          Lighting ratio <b>{ratio.toFixed(1)}:1</b> · key is {Math.log2(atSubject(key!) / atSubject(fill!)).toFixed(1)} stops brighter than fill
        </p>
      )}

      {sel && (
        <div className="light-editor">
          <div className="editor-title">
            <input value={sel.name} onChange={(e) => upd({ name: e.target.value }, 'name')} onBlur={() => store.commit()} />
            <span className="dim">{describeAngle(sel.angle)}</span>
          </div>
          <Slider
            label="Distance"
            value={sel.distance}
            min={0.3}
            max={4}
            step={0.05}
            def={1.5}
            format={(v) => `${v.toFixed(2)} m`}
            title="Half the distance = 4× the light (inverse-square law). Closer also makes the light fall off faster across the scene."
            onChange={(v) => upd({ distance: v }, 'dist')}
          />
          <Slider
            label="Intensity"
            value={intensityScale.to(Math.max(sel.intensity, 0.1))}
            min={0}
            max={1}
            step={0.001}
            def={intensityScale.to(1.5)}
            format={() => sel.intensity.toFixed(2)}
            title="Light power. Each doubling is one stop brighter."
            onChange={(t) => upd({ intensity: +intensityScale.from(t).toFixed(3) }, 'int')}
          />
          <Slider
            label="Softness"
            value={sel.softness}
            min={0}
            max={1}
            step={0.01}
            def={0.5}
            format={(v) => (v < 0.2 ? 'hard' : v < 0.6 ? 'medium' : 'soft') + ` (${Math.round(v * 100)})`}
            title="Size of the light source: small = hard shadows and crisp edges, large = soft, wrapping light"
            onChange={(v) => upd({ softness: v }, 'soft')}
          />
          <Slider
            label="Temperature"
            value={sel.kelvin}
            min={2000}
            max={10000}
            step={50}
            def={5600}
            format={(v) => `${Math.round(v)} K`}
            title="Colour of the light. 3200 K tungsten (warm), 5600 K daylight, 7500 K shade (cool)"
            ticks={[
              { value: 3200, label: 'tungsten' },
              { value: 5600, label: 'daylight' },
              { value: 7500, label: 'shade' },
            ]}
            onChange={(v) => upd({ kelvin: v }, 'k')}
          />
          <Slider
            label="Height"
            value={sel.height}
            min={-30}
            max={80}
            step={1}
            def={30}
            format={(v) => `${Math.round(v)}° ${v > 5 ? 'above' : v < -5 ? 'below' : 'level'}`}
            title="Angle above (or below) the subject"
            onChange={(v) => upd({ height: v }, 'h')}
          />
        </div>
      )}
    </Section>
  );
}

function describeAngle(a: number) {
  const s = a < 0 ? 'left' : 'right';
  const x = Math.abs(a);
  if (x < 15) return 'beside the camera';
  if (x < 70) return `${x}° to the ${s}, front`;
  if (x <= 110) return `side light from the ${s}`;
  if (x < 165) return `behind, from the ${s}`;
  return 'directly behind';
}

function fmtStops(e: number) {
  return `${e.toFixed(2)} at subject`;
}

export function SceneControls() {
  const { doc } = useStore();
  return (
    <>
      <Slider
        label="Existing light"
        value={doc.scene.ambient}
        min={0}
        max={1.5}
        step={0.01}
        def={1}
        format={(v) => `${Math.round(v * 100)}%`}
        title="How much of the light already in the photo is kept. Lower it to see your lights on their own."
        onChange={(v) => store.updateScene({ ambient: v }, 'scene:ambient')}
      />
      <Toggle label="Shadows" checked={doc.scene.shadows} onChange={(v) => store.updateScene({ shadows: v })} />
    </>
  );
}
