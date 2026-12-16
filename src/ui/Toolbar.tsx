import { store, useStore } from '../state/store';
import { exportPNG, loadProjectFile, openImageFile, saveProject } from '../engine';

function FileButton(p: { label: string; accept: string; onFile: (f: File) => void; title?: string }) {
  return (
    <label className="button" title={p.title}>
      {p.label}
      <input type="file" accept={p.accept} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) p.onFile(f); }} />
    </label>
  );
}

export function Toolbar() {
  const { ui, canUndo, canRedo } = useStore();
  const has = !!ui.image;
  return (
    <div className="toolbar">
      <div className="brand">Relight</div>
      <FileButton label="Open photo" accept="image/*" onFile={(f) => openImageFile(f)} />
      <span className="sep" />
      <button disabled={!canUndo} onClick={() => store.undo()} title="Undo (Ctrl+Z)">Undo</button>
      <button disabled={!canRedo} onClick={() => store.redo()} title="Redo (Ctrl+Shift+Z)">Redo</button>
      <button className={ui.showOriginal ? 'on' : ''} disabled={!has} onClick={() => store.setUI({ showOriginal: !ui.showOriginal })} title="Compare with the original (B)">
        {ui.showOriginal ? 'Showing original' : 'Before / after'}
      </button>
      <span className="grow" />
      <button disabled={!has} onClick={saveProject} title="Save your lights and camera settings">Save setup</button>
      <FileButton label="Load setup" accept=".json,application/json" onFile={loadProjectFile} />
      <button disabled={!has || !!ui.busy} onClick={exportPNG} className="primary" title="Save the result as a full-resolution PNG">Export image</button>
    </div>
  );
}
