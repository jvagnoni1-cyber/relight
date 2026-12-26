import { useRef } from 'react';
import { PRESETS, store, useStore } from '../state/store';
import { MAX_LIGHTS, type Light } from '../state/types';
import { kelvinSwatch } from '../util/color';
import { Slider, Switch } from './controls';
import { emitterRadius } from '../gl/renderer';
import { Icon } from './icons';
import { addLight, applySetup, atSubject, clearLights, deleteLight, ROLES, SETUPS, wrap } from './setups';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const MAX_D = 4; // set-metres shown on the diagram
const W = 288;
const H = 176;
const CX = W / 2;
const CY = 78;
const R = 66; // px at MAX_D
/** Distance to radius: a square root, so close-in positions (where falloff is strongest) get more room. */
const rOf = (d: number) => R * Math.sqrt(Math.min(d, MAX_D) / MAX_D);
const dOf = (r: number) => MAX_D * (r / R) ** 2;
export const metres = (d: number) => (d < 10 ? d.toFixed(1) : d.toFixed(0)) + ' m';

/** The beam as seen from above, reaching a little past the subject. */
function cone(x: number, y: number, spread: number) {
  const dir = Math.atan2(CY - y, CX - x), half = (spread * Math.PI) / 360, r = Math.hypot(CX - x, CY - y) + 26;
  const at = (a: number) => `${(x + Math.cos(a) * r).toFixed(1)} ${(y + Math.sin(a) * r).toFixed(1)}`;
  return `M${x} ${y} L${at(dir - half)} A${r} ${r} 0 0 1 ${at(dir + half)} Z`;
}

/** Lighting diagram from above: subject in the middle, camera at the bottom. Drag lights to place them. */
function Diagram({ lights, selectedId, scale }: { lights: Light[]; selectedId: string | null; scale: number }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<string | null>(null);
  const move = (e: React.PointerEvent) => {
    const id = drag.current;
    if (!id || !svg.current) return;
    const b = svg.current.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width) * W - CX;
    const y = ((e.clientY - b.top) / b.height) * H - CY;
    const angle = Math.round((Math.atan2(x, y) * 180) / Math.PI);
    const distance = Math.max(0.3, Math.min(MAX_D, dOf(Math.hypot(x, y))));
    store.updateLight(id, { angle, distance: +distance.toFixed(2) }, `plan:${id}`);
  };
  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    store.commit();
    store.setUI({ interacting: false });
  };
  return (
    <svg ref={svg} className="diagram" viewBox={`0 0 ${W} ${H}`} onPointerMove={move} onPointerUp={end} onPointerCancel={end} role="group" aria-label="Lighting diagram seen from above. Arrow keys move a focused light.">
      <path className="view" d={`M${CX} ${H - 14} L${CX - 74} ${CY - 60} H${CX + 74} Z`} />
      {[1, 2, 4].map((m) => (
        <g key={m}>
          <circle cx={CX} cy={CY} r={rOf(m)} className="ring" />
          {m !== 2 && <text x={CX - rOf(m) - 4} y={m === 1 ? CY + 3 : CY - 14} className="ring-label" style={{ textAnchor: 'end' }}>{+(m * scale).toFixed(1)} m</text>}
        </g>
      ))}
      <g transform={`translate(${CX},${H - 14})`} className="cam">
        <rect x={-11} y={-6} width={22} height={13} rx={2.5} />
        <rect x={-5} y={-10} width={10} height={5} rx={1} />
        <text x={17} y={5} className="ring-label">Camera</text>
      </g>
      <circle cx={CX} cy={CY} r={7} className="subject" />
      {lights.map((l) => {
        const a = (l.angle * Math.PI) / 180;
        const r = rOf(l.distance);
        const x = CX + Math.sin(a) * r, y = CY + Math.cos(a) * r;
        const right = x >= CX;
        return (
          <g key={l.id} className={'plan-light' + (l.id === selectedId ? ' sel' : '') + (l.enabled ? '' : ' off')}>
            {l.id === selectedId && l.spread < 150 && <path className="cone" d={cone(x, y, l.spread)} />}
            <line x1={x} y1={y} x2={CX} y2={CY} style={{ stroke: kelvinSwatch(l.kelvin) }} />
            <g
              transform={`translate(${x},${y})`}
              tabIndex={0}
              role="button"
              aria-label={`${l.name}: ${describeAngle(l.angle)}, ${metres(l.distance * scale)}`}
              onFocus={() => store.ui.selectedId !== l.id && store.setUI({ selectedId: l.id })}
              onKeyDown={(e) => {
                const s = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key];
                if (!s) return;
                e.preventDefault();
                store.updateLight(l.id, { angle: wrap(l.angle + s[0]), distance: +Math.max(0.3, Math.min(MAX_D, l.distance + s[1])).toFixed(2) }, `plan:${l.id}`);
              }}
              onPointerDown={(e) => {
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
                drag.current = l.id;
                store.setUI({ selectedId: l.id, interacting: true });
              }}
            >
              <circle r={20} className="hit" />
              <rect transform={`rotate(${-l.angle})`} x={-8 - l.softness * 7} y={-4} width={16 + l.softness * 14} height={8} rx={2} style={{ fill: kelvinSwatch(l.kelvin) }} />
              <text x={right ? 15 : -15} y={y < CY ? -5 : 13} style={{ textAnchor: right ? 'start' : 'end' }}>{l.name}</text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

const ROLE_HINT: Partial<Record<Light['role'], string>> = { key: 'main light', fill: 'softens shadows', back: 'lights the edges' };

const stops = (v: number) => (Math.abs(v) < 0.05 ? 'the same' : `${Math.abs(v).toFixed(1)} stops`);

export function LightsPanel() {
  const { doc, ui } = useStore();
  const scale = doc.scene.lightScale;
  const sel = doc.lights.find((l) => l.id === ui.selectedId) ?? doc.lights[0] ?? null;
  const extras = doc.lights.filter((l) => l.role === 'extra');
  const upd = (patch: Partial<Light>, key: string) => sel && store.updateLight(sel.id, patch, `${sel.id}:${key}`);
  const def = sel && PRESETS[sel.role];
  const power = sel && def ? Math.log2(Math.max(sel.intensity, 0.01) / def.intensity) : 0;
  const size = (soft: number) => { const cm = emitterRadius(soft) * 200 * scale; return cm < 100 ? `${Math.round(cm)} cm` : `${(cm / 100).toFixed(1)} m`; };
  const key = doc.lights.find((l) => l.enabled && l.role === 'key');
  const fill = doc.lights.find((l) => l.enabled && l.role === 'fill');
  const ratio = key && fill ? (atSubject(key) + atSubject(fill)) / atSubject(fill) : null;
  const role = sel && ROLES.find((r) => r.role === sel.role);

  const tab = (l: Light | undefined, name: string, add: () => void) => (
    <button
      key={l?.id ?? name}
      role="tab"
      aria-selected={!!l && l === sel}
      className={l?.enabled ? 'lit' : ''}
      onClick={() => (l ? store.setUI({ selectedId: l.id }) : add())}
      title={l ? undefined : `Add a ${name.toLowerCase()} light`}
    >
      {l ? <i style={{ background: l.enabled ? kelvinSwatch(l.kelvin) : undefined }} /> : <Icon name="plus" />}
      {name}
    </button>
  );

  return (
    <section className="lights" aria-label="Lights">
      <div className="setups" role="group" aria-label="Lighting setups">
        {SETUPS.map((s) => (
          <button key={s.id} title={s.hint} onClick={() => { applySetup(s); store.setUI({ toast: `${s.name}. ${s.hint}` }); }}>{s.name}</button>
        ))}
        {doc.lights.length > 0 && <button className="quiet" onClick={clearLights} title="Remove all lights and restore the photo's own light">Clear</button>}
      </div>

      <Diagram lights={doc.lights} selectedId={sel?.id ?? null} scale={scale} />

      <div className="tabs" role="tablist" aria-label="Choose a light">
        {ROLES.map((r) => tab(doc.lights.find((l) => l.role === r.role), r.name, () => addLight(r.role)))}
        {extras.map((l, i) => tab(l, String(i + 4), () => undefined))}
        {doc.lights.length < MAX_LIGHTS && (
          <button className="add" onClick={() => addLight('extra')} aria-label="Add another light" title="Add another light"><Icon name="plus" /></button>
        )}
      </div>

      {sel && def ? (
        <div className="editor" role="tabpanel" aria-label={sel.name}>
          <div className="editor-head">
            <p><b>{sel.name}</b> {role ? ROLE_HINT[sel.role] : ''}</p>
            {sel.role === 'extra' && <button className="iconly quiet" aria-label={`Delete ${sel.name}`} title="Delete" onClick={() => deleteLight(sel.id)}><Icon name="trash" /></button>}
            <Switch hideLabel label={`${sel.name} light on`} checked={sel.enabled} onChange={(v) => store.updateLight(sel.id, { enabled: v })} />
          </div>
          <Slider
            label="Direction" value={sel.angle} min={-180} max={180} step={1} def={def.angle}
            format={(v) => (Math.abs(v) < 0.5 ? '0° front' : `${Math.abs(Math.round(v))}° ${Math.abs(v) > 179 ? 'behind' : v < 0 ? 'left' : 'right'}`)}
            exact={{ value: sel.angle, unit: '°', set: (v) => upd({ angle: Math.round(wrap(v)) }, 'a') }}
            title="Around the subject: 0° is next to the camera, 90° is from the side, 180° is behind. Minus is left."
            onChange={(v) => upd({ angle: v }, 'a')}
          />
          <Slider
            label="Height" value={sel.height} min={-30} max={80} step={1} def={def.height}
            format={(v) => (Math.abs(v) < 0.5 ? 'Eye level' : `${Math.abs(Math.round(v))}° ${v > 0 ? 'above' : 'below'}`)}
            exact={{ value: sel.height, unit: '°', set: (v) => upd({ height: clamp(v, -30, 80) }, 'h') }}
            onChange={(v) => upd({ height: v }, 'h')}
          />
          <Slider
            label="Distance" value={sel.distance} min={0.3} max={MAX_D} step={0.05} def={def.distance}
            format={(v) => metres(v * scale)}
            exact={{ value: sel.distance * scale, unit: 'm', set: (v) => upd({ distance: clamp(v / scale, 0.3, MAX_D) }, 'dist') }}
            title="Twice as far = a quarter of the light. Close lights also fade faster across the scene."
            onChange={(v) => upd({ distance: v }, 'dist')}
          />
          <Slider
            label="Intensity" value={power} min={-4} max={3} step={0.1} def={0}
            format={(v) => (Math.abs(v) < 0.05 ? 'Standard' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} stops`)}
            exact={{ value: power, unit: 'stops', set: (v) => upd({ intensity: def.intensity * 2 ** clamp(v, -4, 3) }, 'int') }}
            title="Power of the light. One stop up is twice as bright."
            onChange={(v) => upd({ intensity: def.intensity * 2 ** v }, 'int')}
          />
          <Slider
            label="Softness" value={sel.softness} min={0} max={1} step={0.01} def={def.softness}
            format={(v) => `${size(v)} ${v < 0.15 ? 'bare bulb' : v < 0.4 ? 'hard' : v < 0.7 ? 'medium' : 'soft'}`}
            exact={{ value: emitterRadius(sel.softness) * 200 * scale, unit: 'cm wide', set: (v) => upd({ softness: Math.sqrt(clamp((v / 200 / scale - 0.02) / 0.6, 0, 1)) }, 'soft') }}
            title="Width of the light. Small lights cast hard-edged shadows, big ones wrap around the subject."
            onChange={(v) => upd({ softness: v }, 'soft')}
          />
          <Slider
            label="Beam" value={sel.spread} min={10} max={180} step={1} def={def.spread}
            format={(v) => `${Math.round(v)}° ${v < 45 ? 'spot' : v < 110 ? 'narrow' : 'wide'}`}
            exact={{ value: sel.spread, unit: '°', set: (v) => upd({ spread: clamp(v, 10, 180) }, 'beam') }}
            title="How wide the light spreads. Narrow it, like a snoot or grid, to light only the subject and keep the rest dark."
            onChange={(v) => upd({ spread: v }, 'beam')}
          />
          <Slider
            label="Temperature" value={sel.kelvin} min={2000} max={10000} step={50} def={def.kelvin}
            format={(v) => `${Math.round(v)} K ${v < 4500 ? 'warm' : v < 6500 ? 'daylight' : 'cool'}`}
            exact={{ value: sel.kelvin, unit: 'K', set: (v) => upd({ kelvin: clamp(v, 2000, 10000) }, 'k') }}
            track="linear-gradient(90deg, #ff8a12, #ffc58f 25%, #ffeede 45%, #f3f2ff 58%, #cfdaff 100%)"
            onChange={(v) => upd({ kelvin: v }, 'k')}
          />
        </div>
      ) : (
        <p className="empty-note">Pick a setup above, or add a key light to begin.</p>
      )}

      {ratio && (
        <p className="ratio">
          Lighting ratio <b>{ratio.toFixed(ratio < 10 ? 1 : 0)}:1</b>
          <span>{Math.log2(atSubject(key!) / atSubject(fill!)) >= 0 ? `Fill is ${stops(Math.log2(atSubject(key!) / atSubject(fill!)))} below the key` : 'Fill is stronger than the key'}</span>
        </p>
      )}
      {!ratio && role && doc.lights.length > 0 && <p className="note">{role.what}</p>}

      <div className="existing">
        <Slider
          label="Light already in the photo" value={doc.scene.ambient} min={0} max={1.5} step={0.01} def={1}
          format={(v) => (v < 0.005 ? 'Off' : `${Math.round(v * 100)}%`)}
          exact={{ value: doc.scene.ambient * 100, unit: '%', set: (v) => store.updateScene({ ambient: clamp(v / 100, 0, 1.5) }, 'scene:ambient') }}
          title="Turn this down so your own lights do the work"
          onChange={(v) => store.updateScene({ ambient: v }, 'scene:ambient')}
        />
      </div>
    </section>
  );
}

export function describeAngle(a: number) {
  const s = a < 0 ? 'left' : 'right';
  const x = Math.abs(Math.round(a));
  if (x < 10) return 'next to the camera';
  if (x < 75) return `${x}° to the ${s} of the camera`;
  if (x <= 105) return `from the ${s} side`;
  if (x < 170) return `behind, on the ${s}`;
  return 'directly behind';
}
