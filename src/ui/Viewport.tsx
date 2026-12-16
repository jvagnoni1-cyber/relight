import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { store, useStore } from '../state/store';
import type { Light } from '../state/types';
import { lightSwatch } from '../util/color';
import { attachCanvas, focusAt, openImageFile } from '../engine';
import { addLight } from './LightsPanel';

interface Rect {
  left: number;
  top: number;
  w: number;
  h: number;
}

const STEM0 = 22; // px between a light and its height handle at height 0
const STEM_PER_UNIT = 70; // px of stem per image-width of height

type Drag =
  | { kind: 'move'; id: string; dx: number; dy: number; alt: boolean; startY: number; startH: number }
  | { kind: 'height'; id: string; baseY: number }
  | { kind: 'target'; id: string }
  | { kind: 'focus'; x: number; y: number; moved: boolean };

export function Viewport() {
  const { doc, ui } = useStore();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [error, setError] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    try {
      attachCanvas(canvasRef.current!);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const img = ui.image;
  const margin = 28;
  let rect: Rect = { left: 0, top: 0, w: 0, h: 0 };
  if (img) {
    const a = img.height / img.width;
    const w = Math.max(50, Math.min(size.w - 2 * margin, (size.h - 2 * margin) / a));
    const h = w * a;
    rect = { left: (size.w - w) / 2, top: (size.h - h) / 2, w, h };
  }

  const toImage = (clientX: number, clientY: number) => {
    const b = wrapRef.current!.getBoundingClientRect();
    return { u: (clientX - b.left - rect.left) / rect.w, v: (clientY - b.top - rect.top) / rect.h, py: clientY - b.top };
  };

  const begin = (e: React.PointerEvent, d: Drag) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = d;
    if (d.kind !== 'focus') store.setUI({ interacting: true });
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toImage(e.clientX, e.clientY);
    if (d.kind === 'move') {
      if (e.altKey || e.shiftKey) {
        const h = Math.max(0, Math.min(2, d.startH + (d.startY - p.py) / STEM_PER_UNIT));
        store.updateLight(d.id, { height: +h.toFixed(4) }, `drag:${d.id}`);
      } else {
        const l = store.doc.lights.find((x) => x.id === d.id);
        if (!l) return;
        const x = clamp(p.u - d.dx, -0.5, 1.5);
        const y = clamp(p.v - d.dy, -0.5, 1.5);
        const patch: Partial<Light> = { x: +x.toFixed(4), y: +y.toFixed(4) };
        if (l.type === 'spot') {
          // move the aim point with the light so the spot keeps its direction
          patch.targetX = +(l.targetX + (x - l.x)).toFixed(4);
          patch.targetY = +(l.targetY + (y - l.y)).toFixed(4);
        }
        store.updateLight(d.id, patch, `drag:${d.id}`);
      }
    } else if (d.kind === 'height') {
      const h = Math.max(0, Math.min(2, (d.baseY - p.py - STEM0) / STEM_PER_UNIT));
      store.updateLight(d.id, { height: +h.toFixed(4) }, `drag:${d.id}`);
    } else if (d.kind === 'target') {
      store.updateLight(d.id, { targetX: +clamp(p.u, -0.5, 1.5).toFixed(4), targetY: +clamp(p.v, -0.5, 1.5).toFixed(4) }, `drag:${d.id}:t`);
    } else if (d.kind === 'focus') {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
    }
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'focus') {
      if (!d.moved) {
        const p = toImage(e.clientX, e.clientY);
        if (p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1) focusAt(p.u, p.v);
        else store.setUI({ selectedId: null }); // clicking outside the photo deselects
      }
      return;
    }
    store.commit();
    store.setUI({ interacting: false });
  };

  const px = (u: number) => rect.left + u * rect.w;
  const py = (v: number) => rect.top + v * rect.h;

  return (
    <div
      ref={wrapRef}
      className={'viewport' + (dragOver ? ' dragover' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files[0];
        if (f && f.type.startsWith('image/')) void openImageFile(f);
      }}
    >
      <canvas
        ref={canvasRef}
        className="photo"
        style={{ left: rect.left, top: rect.top, width: rect.w, height: rect.h, visibility: img ? 'visible' : 'hidden' }}
      />
      {error && <div className="empty error">{error}</div>}
      {!img && !error && (
        <div className="empty">
          <h1>Relight</h1>
          <p>Open or drop a photo to start.</p>
          <label className="button primary">
            Open photo…
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openImageFile(e.target.files[0])} />
          </label>
        </div>
      )}
      {img && (
        <svg
          className="overlay"
          width={size.w}
          height={size.h}
          onPointerDown={(e) => begin(e, { kind: 'focus', x: e.clientX, y: e.clientY, moved: false })}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={(e) => {
            const p = toImage(e.clientX, e.clientY);
            if (p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1) addLight('point', { x: p.u, y: p.v });
          }}
        >
          <rect x={rect.left} y={rect.top} width={rect.w} height={rect.h} fill="none" stroke="rgba(255,255,255,0.08)" />
          {ui.showOriginal && (
            <text x={rect.left + 10} y={rect.top + 22} className="badge">
              ORIGINAL
            </text>
          )}
          {!ui.showOriginal &&
            doc.lights.map((l) => {
              const x = px(l.x);
              const y = py(l.y);
              const sel = l.id === ui.selectedId;
              const hy = y - STEM0 - l.height * STEM_PER_UNIT;
              const col = lightSwatch(l.colorMode, l.kelvin, l.rgb);
              return (
                <g key={l.id} className={'gizmo' + (sel ? ' sel' : '') + (l.enabled ? '' : ' off')}>
                  {l.type === 'directional' && (
                    <Arrow x1={x} y1={y} x2={px(0.5)} y2={py(0.5)} />
                  )}
                  {l.type === 'spot' && (
                    <>
                      <line x1={x} y1={y} x2={px(l.targetX)} y2={py(l.targetY)} className="aim" />
                      <circle
                        cx={px(l.targetX)}
                        cy={py(l.targetY)}
                        r={Math.max(6, spotFootprint(l) * rect.w)}
                        className="cone"
                      />
                      <g
                        className="target"
                        transform={`translate(${px(l.targetX)},${py(l.targetY)})`}
                        onPointerDown={(e) => {
                          store.setUI({ selectedId: l.id });
                          begin(e, { kind: 'target', id: l.id });
                        }}
                      >
                        <circle r={9} className="hit" />
                        <path d="M-7 0H7M0 -7V7" />
                      </g>
                    </>
                  )}
                  {/* height stem + handle */}
                  <line x1={x} y1={y - 12} x2={x} y2={hy} className="stem" />
                  <rect
                    x={x - 6}
                    y={hy - 6}
                    width={12}
                    height={12}
                    rx={2}
                    className="hhandle"
                    onPointerDown={(e) => {
                      store.setUI({ selectedId: l.id });
                      begin(e, { kind: 'height', id: l.id, baseY: y });
                    }}
                  >
                    <title>Drag up/down to change height ({l.height.toFixed(2)})</title>
                  </rect>
                  <circle
                    cx={x}
                    cy={y}
                    r={12}
                    className="handle"
                    style={{ fill: col }}
                    onPointerDown={(e) => {
                      store.setUI({ selectedId: l.id });
                      const p = toImage(e.clientX, e.clientY);
                      begin(e, { kind: 'move', id: l.id, dx: p.u - l.x, dy: p.v - l.y, alt: e.altKey, startY: p.py, startH: l.height });
                    }}
                    onWheel={(e) => {
                      const h = clamp(l.height - Math.sign(e.deltaY) * 0.02, 0, 2);
                      store.updateLight(l.id, { height: +h.toFixed(3) }, `wheel:${l.id}`);
                    }}
                  >
                    <title>{`${l.name}: drag to move, Alt/Shift-drag or wheel for height`}</title>
                  </circle>
                  <TypeGlyph type={l.type} x={x} y={y} />
                  <text x={x + 17} y={y + 4} className="label">
                    {l.name} · h {l.height.toFixed(2)}
                  </text>
                </g>
              );
            })}
        </svg>
      )}
      {ui.busy && <div className="busy">{ui.busy}</div>}
    </div>
  );
}

function spotFootprint(l: Light) {
  const d = Math.hypot(l.targetX - l.x, l.targetY - l.y, l.height);
  return d * Math.tan((l.coneAngle * Math.PI) / 180);
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function Arrow(p: { x1: number; y1: number; x2: number; y2: number }) {
  const ang = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
  const len = Math.min(90, Math.hypot(p.x2 - p.x1, p.y2 - p.y1));
  const ex = p.x1 + Math.cos(ang) * len;
  const ey = p.y1 + Math.sin(ang) * len;
  const a1 = ang + Math.PI * 0.85;
  const a2 = ang - Math.PI * 0.85;
  return (
    <g className="arrow">
      <line x1={p.x1} y1={p.y1} x2={ex} y2={ey} />
      <path d={`M${ex} ${ey}L${ex + Math.cos(a1) * 9} ${ey + Math.sin(a1) * 9}M${ex} ${ey}L${ex + Math.cos(a2) * 9} ${ey + Math.sin(a2) * 9}`} />
    </g>
  );
}

function TypeGlyph({ type, x, y }: { type: Light['type']; x: number; y: number }) {
  if (type === 'point') return <circle cx={x} cy={y} r={3} className="glyph" />;
  if (type === 'spot') return <path d={`M${x - 4} ${y + 3}L${x} ${y - 4}L${x + 4} ${y + 3}Z`} className="glyph" />;
  return <path d={`M${x - 5} ${y}H${x + 5}M${x} ${y - 5}V${y + 5}`} className="glyph stroke" />;
}
