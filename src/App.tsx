import { useEffect } from 'react';
import { store, useStore } from './state/store';
import { Viewport } from './ui/Viewport';
import { Toolbar } from './ui/Toolbar';
import { LightsPanel, deleteLight, duplicateLight } from './ui/LightsPanel';
import { CameraPanel, ScenePanel } from './ui/CameraPanel';
import { openImageFile } from './engine';

export function App() {
  const { ui } = useStore();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text';
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        store.redo();
      } else if (typing) {
        return;
      } else if (mod && e.key.toLowerCase() === 'd' && store.ui.selectedId) {
        e.preventDefault();
        duplicateLight(store.ui.selectedId);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && store.ui.selectedId && t.tagName !== 'INPUT') {
        deleteLight(store.ui.selectedId);
      } else if (e.key.toLowerCase() === 'b' && !mod && store.ui.image) {
        store.setUI({ showOriginal: !store.ui.showOriginal });
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith('image/'));
      if (f) void openImageFile(f, 'pasted.png');
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  useEffect(() => {
    if (!ui.toast) return;
    const t = setTimeout(() => store.setUI({ toast: null }), 4500);
    return () => clearTimeout(t);
  }, [ui.toast]);

  const d = ui.depth;
  return (
    <div className="app">
      <Toolbar />
      <div className="main">
        <div className="stage">
          <Viewport />
          {ui.image && (
            <div className="statusbar">
              <span className="warn" title="Monocular photos cannot be split into reflectance and shading reliably.">
                ⚠ No intrinsic decomposition: the photo is used as albedo, so shadows and highlights baked into it stay visible.
              </span>
              <span className={'depth ' + d.state}>
                {d.state === 'loading-model' && d.progress !== undefined
                  ? `${d.message} ${Math.round(d.progress * 100)}%`
                  : d.message}
              </span>
              <span className="dim">
                {ui.image.name} · {ui.image.width}×{ui.image.height}
              </span>
            </div>
          )}
          {ui.toast && <div className="toast">{ui.toast}</div>}
        </div>
        <aside className="sidebar">
          <LightsPanel />
          <CameraPanel />
          <ScenePanel />
          <p className="hint footer">
            Click photo: focus · Double-click: add light · Drag light: move · Alt/Shift-drag or wheel: height · B: before/after ·
            Ctrl+Z / Ctrl+Shift+Z: undo/redo · Ctrl+D: duplicate · Del: delete light
          </p>
        </aside>
      </div>
    </div>
  );
}
