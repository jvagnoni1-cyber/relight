import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { store } from '../state/store';
import { Icon, type IconName } from './icons';

const beginInteract = () => {
  if (!store.ui.interacting) store.setUI({ interacting: true });
};
const endInteract = () => {
  store.commit();
  if (store.ui.interacting) store.setUI({ interacting: false });
};

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Default value. When the value differs, a reset button appears. */
  def?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  /** One line shown under the slider. */
  note?: string;
  title?: string;
  /** CSS background for the track, when the track itself means something (e.g. warm to cool). */
  track?: string;
  ends?: [string, string];
  /** Lets the value be typed: click the number. `value` is what the person sees, which may differ from the slider's own scale. */
  exact?: { value: number; unit: string; set: (v: number) => void };
}

function Value({ id, text, label, exact }: { id: string; text: string; label: string; exact?: SliderProps['exact'] }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!exact) return <output htmlFor={id}>{text}</output>;
  if (draft === null)
    return (
      <button className="value" title="Click to type a value" aria-label={`${label}: ${text}. Type a value`} onClick={() => setDraft(String(+exact.value.toFixed(2)))}>
        {text}
      </button>
    );
  const done = (keep: boolean) => {
    const v = parseFloat(draft.replace(',', '.').replace('−', '-'));
    if (keep && Number.isFinite(v)) {
      exact.set(v);
      store.commit();
    }
    setDraft(null);
  };
  return (
    <span className="typing">
      <input
        autoFocus inputMode="text" value={draft} aria-label={`${label} in ${exact.unit}`}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => done(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') done(true);
          if (e.key === 'Escape') done(false);
        }}
      />
      {exact.unit}
    </span>
  );
}

export function Slider(p: SliderProps) {
  const id = useId();
  const step = p.step ?? (p.max - p.min) / 200;
  const text = p.format ? p.format(p.value) : p.value.toFixed(2);
  const changed = p.def !== undefined && Math.abs(p.value - p.def) > step * 0.51;
  const fill = ((p.value - p.min) / (p.max - p.min)) * 100;
  return (
    <div className="ctl slider" title={p.title}>
      <div className="ctl-row">
        <label htmlFor={id}>{p.label}</label>
        {changed && (
          <button className="reset" aria-label={`Reset ${p.label}`} title="Reset" onClick={() => { p.onChange(p.def!); store.commit(); }}>
            <Icon name="reset" />
          </button>
        )}
        <Value id={id} text={text} label={p.label} exact={p.exact} />
      </div>
      <input
        id={id}
        type="range"
        min={p.min}
        max={p.max}
        step={step}
        value={p.value}
        aria-valuetext={text}
        className={p.track ? 'painted' : ''}
        style={{ '--fill': `${Math.max(0, Math.min(100, fill))}%`, ...(p.track ? { '--track': p.track } : {}) } as React.CSSProperties}
        onPointerDown={beginInteract}
        onPointerUp={endInteract}
        onPointerCancel={endInteract}
        onKeyUp={() => store.commit()}
        onBlur={endInteract}
        onChange={(e) => p.onChange(parseFloat(e.target.value))}
      />
      {p.ends && <div className="ends"><span>{p.ends[0]}</span><span>{p.ends[1]}</span></div>}
      {p.note && <p className="note">{p.note}</p>}
    </div>
  );
}

export function Switch(p: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string; hideLabel?: boolean }) {
  return (
    <label className="switch" title={p.title}>
      {!p.hideLabel && <span>{p.label}</span>}
      <input type="checkbox" role="switch" aria-label={p.label} checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

export function Select<T extends string | number>(p: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="ctl select">
      <label htmlFor={id}>{p.label}</label>
      <select
        id={id}
        value={String(p.value)}
        onChange={(e) => {
          const opt = p.options.find((o) => String(o.value) === e.target.value);
          if (opt) p.onChange(opt.value);
        }}
      >
        {p.options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

export function FileButton(p: { label: string; accept: string; onFile: (f: File) => void; icon?: IconName; className?: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className={p.className} disabled={p.disabled} onClick={() => ref.current?.click()} aria-label={p.label}>
        {p.icon && <Icon name={p.icon} />}
        <span>{p.label}</span>
      </button>
      <input ref={ref} type="file" accept={p.accept} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) p.onFile(f); }} />
    </>
  );
}

/** Small popover menu. Closes on outside click, Escape, or choosing an item. */
export function Menu(p: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className="btn" aria-label={p.label} title={p.label}><Icon name="more" /></summary>
      <div className="menu-items" onClick={() => setTimeout(() => { if (ref.current) ref.current.open = false; })}>{p.children}</div>
    </details>
  );
}

/** Log-scale slider helper: maps a linear 0..1 slider to [min, max] exponentially. */
export const logScale = (min: number, max: number) => ({
  to: (v: number) => Math.log(v / min) / Math.log(max / min),
  from: (t: number) => min * Math.pow(max / min, t),
});
