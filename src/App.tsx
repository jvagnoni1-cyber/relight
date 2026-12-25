import { useEffect } from 'react';
import { store, useStore } from './state/store';
import { Viewport } from './ui/Viewport';
import { Toolbar } from './ui/Toolbar';
import { LightsPanel } from './ui/LightsPanel';
import { deleteLight, duplicateLight } from './ui/setups';
import { AdvancedPanel, CameraBar } from './ui/CameraPanel';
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
      } else if (e.key.toLowerCase() === 'g' && !mod && store.ui.image) {
        store.setUI({ guides: !store.ui.guides });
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

  return (
    <div className={'app' + (ui.image ? '' : ' no-photo')} data-panel={ui.panel}>
      <Toolbar />
      <main>
        <div className="stage">
          <Viewport />
          {ui.toast && <div className="toast" role="status">{ui.toast}</div>}
        </div>
        {ui.image && (
          <>
            <nav className="panel-tabs" role="tablist" aria-label="Panel">
              <button role="tab" aria-selected={ui.panel === 'light'} onClick={() => store.setUI({ panel: 'light' })}>Lights</button>
              <button role="tab" aria-selected={ui.panel === 'camera'} onClick={() => store.setUI({ panel: 'camera' })}>Camera</button>
            </nav>
            <CameraBar />
            <aside className="sidebar">
              <LightsPanel />
              <AdvancedPanel />
            </aside>
          </>
        )}
      </main>
    </div>
  );
}
