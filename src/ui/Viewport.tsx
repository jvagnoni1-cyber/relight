import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { store, useStore } from '../state/store';
import { kelvinSwatch } from '../util/color';
import { attachCanvas, focusAt, openImageFile } from '../engine';

/** The photo, plus a subject marker and arrows showing where each light comes from. Click to set the subject. */
export function Viewport() {
  const { doc, ui } = useStore();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const down = useRef<{ x: number; y: number } | null>(null);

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
  const margin = 24;
  let rect = { left: 0, top: 0, w: 0, h: 0 };
  if (img) {
    const a = img.height / img.width;
    const w = Math.max(50, Math.min(size.w - 2 * margin, (size.h - 2 * margin) / a));
    rect = { left: (size.w - w) / 2, top: (size.h - w * a) / 2, w, h: w * a };
  }
  const sx = rect.left + doc.scene.subject.u * rect.w;
  const sy = rect.top + doc.scene.subject.v * rect.h;
  const reach = Math.min(rect.w, rect.h) * 0.22;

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
      <canvas
        ref={canvasRef}
        className="photo"
        style={{ left: rect.left, top: rect.top, width: rect.w, height: rect.h, visibility: img ? 'visible' : 'hidden' }}
      />
      {error && <div className="empty error">{error}</div>}
      {!img && !error && (
        <div className="empty">
          <h1>Relight</h1>
          <p>Light a photo with key, fill and back lights, then expose it like a camera.</p>
          <label className="button primary">
            Open a photo…
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && openImageFile(e.target.files[0])} />
          </label>
          <p className="dim">or drag one here</p>
        </div>
      )}
      {img && (
        <svg
          className="overlay"
          width={size.w}
          height={size.h}
          onPointerDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
          onPointerUp={(e) => {
            const d = down.current;
            down.current = null;
            if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
            const b = wrapRef.current!.getBoundingClientRect();
            const u = (e.clientX - b.left - rect.left) / rect.w;
            const v = (e.clientY - b.top - rect.top) / rect.h;
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) focusAt(u, v);
          }}
        >
          {ui.showOriginal ? (
            <text x={rect.left + 10} y={rect.top + 22} className="badge">ORIGINAL</text>
          ) : (
            <>
              {doc.lights.map((l) => {
                // direction the light comes from, as seen by the camera
                const a = (l.angle * Math.PI) / 180;
                const el = (l.height * Math.PI) / 180;
                const dx = Math.sin(a) * Math.cos(el);
                const dy = -Math.sin(el);
                const behind = Math.abs(l.angle) > 90;
                const len = Math.hypot(dx, dy);
                const k = len < 0.15 ? 0.15 / Math.max(len, 1e-3) : 1;
                const x = sx + dx * k * reach;
                const y = sy + dy * k * reach;
                const sel = l.id === ui.selectedId;
                return (
                  <g
                    key={l.id}
                    className={'marker' + (sel ? ' sel' : '') + (l.enabled ? '' : ' off')}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => store.setUI({ selectedId: l.id })}
                  >
                    <line x1={x} y1={y} x2={sx} y2={sy} className={behind ? 'behind' : ''} />
                    <circle cx={x} cy={y} r={sel ? 10 : 8} style={{ fill: kelvinSwatch(l.kelvin) }} />
                    <text x={x} y={y - 14}>{l.name}{behind ? ' (behind)' : ''}</text>
                  </g>
                );
              })}
              <g className="subject-mark" transform={`translate(${sx},${sy})`}>
                <circle r={12} />
                <path d="M-18 0H-7M7 0H18M0 -18V-7M0 7V18" />
              </g>
            </>
          )}
        </svg>
      )}
      {ui.busy && <div className="busy">{ui.busy}</div>}
    </div>
  );
}
