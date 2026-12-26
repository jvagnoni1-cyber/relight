import { store, useStore } from '../state/store';
import { exportPNG, loadProjectFile, openImageFile, saveProject } from '../engine';
import { FileButton, Menu } from './controls';
import { Icon } from './icons';

export function Toolbar() {
  const { ui, canUndo, canRedo } = useStore();
  const has = !!ui.image;
  return (
    <header className="toolbar">
      <strong className="brand">Relight</strong>
      <FileButton label="Open photo" icon="open" accept="image/*" onFile={(f) => openImageFile(f)} />
      {has && (
        <>
          <span className="sep" />
          <button className="iconly" disabled={!canUndo} onClick={() => store.undo()} aria-label="Undo" title="Undo (Ctrl+Z)"><Icon name="undo" /></button>
          <button className="iconly" disabled={!canRedo} onClick={() => store.redo()} aria-label="Redo" title="Redo (Ctrl+Shift+Z)"><Icon name="redo" /></button>
          <button aria-pressed={ui.showOriginal} aria-label="Compare with original" onClick={() => store.setUI({ showOriginal: !ui.showOriginal })} title="Compare with the original (B)">
            <Icon name="compare" /><span>{ui.showOriginal ? 'Original' : 'Compare'}</span>
          </button>
          <button aria-pressed={ui.guides} aria-label="Guides" onClick={() => store.setUI({ guides: !ui.guides })} title="Show the light and subject markers on the photo (G)">
            <Icon name="guides" /><span>Guides</span>
          </button>
          <span className="grow" />
          <Menu label="Sample photos and lighting setups">
            <button onClick={() => store.setUI({ samples: true })}>Sample photos</button>
            <button onClick={saveProject}>Save setup</button>
            <FileButton label="Load setup" accept=".json,application/json" onFile={loadProjectFile} />
          </Menu>
          <button disabled={!!ui.busy} onClick={exportPNG} className="primary" aria-label="Export" title="Save the result as a full-resolution PNG"><Icon name="export" /><span>Export</span></button>
        </>
      )}
    </header>
  );
}
