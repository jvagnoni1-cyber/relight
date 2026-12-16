import { store, useStore } from '../state/store';
import { exportPNG, loadDepthMapFile, loadProjectFile, modelId, openImageFile, runDepth, saveProject, setModel } from '../engine';
import { MODELS } from '../depth/depthModel';

function FileButton(p: { label: string; accept: string; onFile: (f: File) => void; title?: string; disabled?: boolean }) {
  return (
    <label className={'button' + (p.disabled ? ' disabled' : '')} title={p.title}>
      {p.label}
      <input
        type="file"
        accept={p.accept}
        hidden
        disabled={p.disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) p.onFile(f);
        }}
      />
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
      <span className="sep" />
      <button
        className={ui.showOriginal ? 'on' : ''}
        disabled={!has}
        onClick={() => store.setUI({ showOriginal: !ui.showOriginal })}
        title="Before/after (B)"
      >
        {ui.showOriginal ? 'Showing before' : 'Before / after'}
      </button>
      <span className="sep" />
      <button disabled={!has} onClick={saveProject} title="Save lights and camera settings as JSON">Save project</button>
      <FileButton label="Load project" accept=".json,application/json" onFile={loadProjectFile} />
      <button disabled={!has || !!ui.busy} onClick={exportPNG} className="primary" title="Render at full resolution and save a PNG">
        Export PNG
      </button>
      <span className="grow" />
      <select value={modelId} onChange={(e) => setModel(e.target.value)} title="Depth model" disabled={!has}>
        {MODELS.map((m) => (
          <option key={m.id} value={m.id}>{m.label}</option>
        ))}
      </select>
      <button disabled={!has} onClick={() => runDepth(true)} title="Run the depth model again (ignores the cache)">Re-run depth</button>
      <FileButton
        label="Load depth map"
        accept="image/*"
        disabled={!has}
        title="Use your own greyscale depth map (white = near)"
        onFile={(f) => loadDepthMapFile(f, false)}
      />
    </div>
  );
}
