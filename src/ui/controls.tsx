import { useId, type ReactNode } from 'react';
import { store } from '../state/store';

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
  /** Default value; double-click the slider to reset. */
  def?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  title?: string;
  disabled?: boolean;
  /** Optional tick labels under the track. */
  ticks?: { value: number; label: string }[];
}

export function Slider(p: SliderProps) {
  const id = useId();
  return (
    <div className={'ctl slider' + (p.disabled ? ' disabled' : '')} title={p.title}>
      <div className="ctl-row">
        <label htmlFor={id}>{p.label}</label>
        <span className="val">{p.format ? p.format(p.value) : p.value.toFixed(2)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={p.min}
        max={p.max}
        step={p.step ?? (p.max - p.min) / 200}
        value={p.value}
        disabled={p.disabled}
        onPointerDown={beginInteract}
        onPointerUp={endInteract}
        onPointerCancel={endInteract}
        onKeyUp={() => store.commit()}
        onBlur={endInteract}
        onDoubleClick={() => p.def !== undefined && p.onChange(p.def)}
        onChange={(e) => p.onChange(parseFloat(e.target.value))}
      />
      {p.ticks && (
        <div className="ticks">
          {p.ticks.map((t) => (
            <span key={t.value} style={{ left: `${((t.value - p.min) / (p.max - p.min)) * 100}%` }}>
              {t.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function Toggle(p: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="ctl toggle" title={p.title}>
      <input type="checkbox" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      <span>{p.label}</span>
    </label>
  );
}

export function Select<T extends string | number>(p: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  title?: string;
}) {
  const id = useId();
  return (
    <div className="ctl select" title={p.title}>
      <label htmlFor={id}>{p.label}</label>
      <select
        id={id}
        value={String(p.value)}
        onChange={(e) => {
          const raw = e.target.value;
          const opt = p.options.find((o) => String(o.value) === raw);
          if (opt) p.onChange(opt.value);
        }}
      >
        {p.options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Section(p: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="panel">
      <header>
        <h2>{p.title}</h2>
        {p.right}
      </header>
      <div className="panel-body">{p.children}</div>
    </section>
  );
}

/** Log-scale slider helper: maps a linear 0..1 slider to [min, max] exponentially. */
export const logScale = (min: number, max: number) => ({
  to: (v: number) => Math.log(v / min) / Math.log(max / min),
  from: (t: number) => min * Math.pow(max / min, t),
});
