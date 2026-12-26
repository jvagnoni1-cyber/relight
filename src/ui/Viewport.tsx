import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { store, useStore } from '../state/store';
import type { Light } from '../state/types';
import { kelvinSwatch } from '../util/color';
import { attachCanvas, chooseSubject, focusAt, openImageFile } from '../engine';
import { FileButton } from './controls';
import { SampleDialog, SampleGrid } from './Samples';

const DEG = Math.PI / 180;

/** Where a light's handle sits around the subject: the direction its light comes from, as the camera sees it. */
const handlePos = (l: Light) => ({ x: Math.sin(l.angle * DEG) * Math.cos(l.height * DEG), y: -Math.sin(l.height * DEG) });

/** Inverse of handlePos. In front or behind is kept, since a flat photo cannot show which one was meant. */
function fromHandle(l: Light, x: number, y: number): Partial<Light> {
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  const height = Math.max(-30, Math.min(80, Math.asin(-y) / DEG));
  const s = Math.max(-1, Math.min(1, x / Math.max(Math.cos(height * DEG), 0.05)));
  const front = Math.asin(s) / DEG;
  const angle = Math.abs(l.angle) > 90 ? (front >= 0 ? 180 - front : -180 - front) : front;
  return { angle: Math.round(angle), height: Math.round(height) };
}

export function Viewport() {
  const { doc, ui } = useStore();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const down = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<string | null>(null);

  useEffect(() => {
    try {
      attachCanvas(canvasRef.current!);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const img = ui.image;
  const margin = size.w < 600 ? 0 : 20;
  let rect = { left: 0, top: 0, w: 0, h: 0 };
  if (img) {
    const a = img.height / img.width;
    const w = Math.max(50, Math.min(size.w - 2 * margin, (size.h - 2 * margin) / a));
    rect = { left: (size.w - w) / 2, top: (size.h - w * a) / 2, w, h: w * a };
  }
  const sx = rect.left + doc.scene.subject.u * rect.w;
  const sy = rect.top + doc.scene.subject.v * rect.h;
  const reach = Math.max(64, Math.min(rect.w, rect.h) * 0.26);
  const reading = ui.depth.state === 'running' || ui.depth.state === 'loading-model';
  const guides = ui.guides && !ui.showOriginal && !reading && ui.view === 'final';
  // While a slider moves, only the light itself should be on show.
  const quiet = ui.interacting && !drag.current;

  const local = (e: React.PointerEvent) => {
    const b = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    store.commit();
    store.setUI({ interacting: false });
  };

  return (
    <div
      ref={wrapRef}
      className={'viewport' + (dragOver ? ' dragover' : '')}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files[0];
        if (f && f.type.startsWith('image/')) void openImageFile(f);
      }}
    >
      <canvas ref={canvasRef} className="photo" style={{ left: rect.left, top: rect.top, width: rect.w, height: rect.h, visibility: img ? 'visible' : 'hidden' }} />
      {img && ui.samples && <SampleDialog />}
      {error && <div className="empty"><p>This browser can't run the lighting engine.</p><p className="dim">{error}</p></div>}
      {!img && !error && (
        <div className="empty">
          <h1>Relight a photo</h1>
          <p>Add key, fill and back lights, then expose it like a camera. Pick a photo to start.</p>
          <SampleGrid />
          <FileButton className="big" label="Use your own photo" icon="open" accept="image/*" onFile={(f) => openImageFile(f)} />
          <p className="dim">Your own photos stay on your device.</p>
        </div>
      )}
      {img && (
        <svg
          className="overlay"
          width={size.w}
          height={size.h}
          onPointerDown={(e) => (down.current = local(e))}
          onPointerMove={(e) => {
            const l = store.doc.lights.find((x) => x.id === drag.current);
            if (!l) return;
            const p = local(e);
            store.updateLight(l.id, fromHandle(l, (p.x - sx) / reach, (p.y - sy) / reach), `photo:${l.id}`);
          }}
          onPointerCancel={endDrag}
          onPointerUp={(e) => {
            if (drag.current) return endDrag();
            const d = down.current;
            down.current = null;
            const p = local(e);
            if (!d || Math.hypot(p.x - d.x, p.y - d.y) > 6 || reading) return;
            const u = (p.x - rect.left) / rect.w, v = (p.y - rect.top) / rect.h;
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) focusAt(u, v);
          }}
        >
          {guides && (
            <g className={'guides' + (quiet ? ' quiet' : '')}>
              {ui.candidates.map((c, i) => {
                const x = rect.left + c.u * rect.w, y = rect.top + c.v * rect.h;
                if (Math.hypot(x - sx, y - sy) < 24) return null;
                return (
                  <g key={i} className="candidate" transform={`translate(${x},${y})`} role="button" aria-label={`Light this instead: ${c.label}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => { e.stopPropagation(); if (!drag.current) chooseSubject(c); else endDrag(); }}>
                    <title>{`Light this instead: ${c.label}`}</title>
                    <circle r={16} className="hit" />
                    <circle r={5} />
                  </g>
                );
              })}
              <g className="subject-mark" transform={`translate(${sx},${sy})`}>
                <path d="M-12 -6V-12H-6M6 -12H12V-6M12 6V12H6M-6 12H-12V6" />
              </g>
              {doc.lights.map((l) => {
                const p = handlePos(l);
                const x = sx + p.x * reach, y = sy + p.y * reach;
                const behind = Math.abs(l.angle) > 90;
                const len = Math.hypot(x - sx, y - sy);
                const k = Math.min(1, 18 / Math.max(len, 1));
                return (
                  <g key={l.id} className={'marker' + (l.id === ui.selectedId ? ' sel' : '') + (l.enabled ? '' : ' off')}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
                      drag.current = l.id;
                      store.setUI({ selectedId: l.id, interacting: true });
                    }}>
                    {len > 30 && <line x1={x} y1={y} x2={sx + (x - sx) * k} y2={sy + (y - sy) * k} className={behind ? 'behind' : ''} />}
                    <circle cx={x} cy={y} r={20} className="hit" />
                    <circle cx={x} cy={y} r={8} style={{ fill: behind ? '#141414' : kelvinSwatch(l.kelvin), stroke: behind ? kelvinSwatch(l.kelvin) : undefined }} />
                    <text x={x} y={y - 14}>{l.name}</text>
                  </g>
                );
              })}
            </g>
          )}
        </svg>
      )}
      {ui.showOriginal && img && <div className="badge" style={{ left: rect.left + 12, top: rect.top + 12 }}>Original</div>}
      {img && !ui.showOriginal && ui.view !== 'final' && (
        <button className="badge" style={{ left: rect.left + 12, top: rect.top + 12 }} onClick={() => store.setUI({ view: 'final' })}>Back to the photo</button>
      )}
      {(ui.busy || (img && reading)) && (
        <div className="progress" role="status">
          <span>{ui.busy ?? ui.depth.message}</span>
          <div className={'bar' + (!ui.busy && ui.depth.progress !== undefined ? '' : ' indeterminate')}><i style={{ width: !ui.busy && ui.depth.progress !== undefined ? `${Math.round(ui.depth.progress * 100)}%` : undefined }} /></div>
          {!ui.busy && ui.depth.progress !== undefined && <small>A one-time download of about 100 MB. Next time it starts right away.</small>}
        </div>
      )}
      {img && ui.depth.state === 'fallback' && (
        <div className="progress warn" role="alert">
          <span>Couldn't load the depth model, so shapes are only a rough guess.</span>
          <small>Check the connection, then choose Read depth again under Fine-tuning.</small>
        </div>
      )}
    </div>
  );
}
