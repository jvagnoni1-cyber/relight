import { useEffect } from 'react';
import { openImageFile } from '../engine';
import { store, useStore } from '../state/store';

const files = import.meta.glob<string>('../assets/samples/*.jpg', { eager: true, query: '?url', import: 'default' });
const url = (n: string) => files[`../assets/samples/${n}.jpg`];
const SAMPLES = [
  { id: 'sunset', name: 'Boat at sunset' },
  { id: 'david', name: 'David' },
  { id: 'fiat', name: 'Fiat 500' },
  { id: 'boats', name: 'Boats' },
  { id: 'basilica', name: 'Basilica' },
  { id: 'stairs', name: 'Staircase' },
];

async function openSample(id: string) {
  store.setUI({ samples: false, busy: 'Loading photo…' });
  try {
    const r = await fetch(url(id));
    if (!r.ok) throw new Error(String(r.status));
    await openImageFile(await r.blob(), `${id}.jpg`);
  } catch {
    store.setUI({ busy: null, toast: 'Could not load that photo. Check the connection and try again.' });
  }
}

export function SampleGrid() {
  const { ui } = useStore();
  return (
    <div className="samples" role="group" aria-label="Sample photos">
      {SAMPLES.map((s) => (
        <button key={s.id} disabled={!!ui.busy} onClick={() => void openSample(s.id)}>
          <img src={url(`${s.id}.thumb`)} alt="" width={320} height={240} />
          <span>{s.name}</span>
        </button>
      ))}
    </div>
  );
}

/** The same picker over an open photo, to switch samples. */
export function SampleDialog() {
  const close = () => store.setUI({ samples: false });
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="sheet" role="dialog" aria-label="Sample photos">
      <h2>Sample photos</h2>
      <SampleGrid />
      <button autoFocus onClick={close}>Cancel</button>
    </div>
  );
}
