import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

const show = (v: number, digits: number) => v.toFixed(digits).replace('.', ',');

/** Zahlenfeld mit Komma. Übernimmt bei Eingabetaste oder Verlassen. */
export function Num({ label, value, unit = 'm', digits = 2, step = 0.01, min, max, onCommit }: { label: string; value: number; unit?: string; digits?: number; step?: number; min?: number; max?: number; onCommit: (v: number) => unknown }) {
  const id = useId(), [text, setText] = useState(show(value, digits));
  useEffect(() => setText(show(value, digits)), [value, digits]);
  const commit = (raw = text) => {
    const v = Number(raw.replace(',', '.').trim());
    if (!Number.isFinite(v) || raw.trim() === '') return setText(show(value, digits));
    const c = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
    setText(show(c, digits));
    if (Math.abs(c - value) > 1e-6 && show(c, digits) !== show(value, digits)) {
      // null heißt abgelehnt: wieder den gültigen Wert zeigen.
      void Promise.resolve(onCommit(c)).then((r) => { if (r === null) setText(show(value, digits)); });
    }
  };
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <span className="num">
        <input id={id} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setText(show(value, digits));
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const k = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1); setText(show((Number(text.replace(',', '.')) || 0) + k, digits)); }
          }} />
        <i>{unit}</i>
      </span>
    </label>
  );
}

export function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </label>
  );
}

export function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return <label className="field" htmlFor={id}><span>{label}</span><input id={id} type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /></label>;
}

export function Text({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const id = useId(), [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  const commit = () => { if (t.trim() && t !== value) onCommit(t.trim()); else setT(value); };
  return <label className="field" htmlFor={id}><span>{label}</span><input id={id} value={t} onChange={(e) => setT(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>;
}

/** Mehrzeilige Notiz. Übernimmt bei Eingabetaste, Verlassen und wenn das Feld verschwindet. */
export function Note({ label, value, placeholder, autoFocus, onCommit }: { label: string; value: string; placeholder?: string; autoFocus?: boolean; onCommit: (v: string) => void }) {
  const [t, setT] = useState(value), open = useRef({ value, t, onCommit });
  open.current = { ...open.current, t, onCommit };
  useEffect(() => { open.current.value = value; setT(value); }, [value]);
  const commit = () => {
    const o = open.current, next = o.t.trim();
    if (next === o.value) return;
    // Sofort merken, damit Verlassen und Verschwinden nicht doppelt speichern.
    o.value = next;
    o.onCommit(next);
  };
  useEffect(() => commit, []);
  return <textarea aria-label={label} rows={3} maxLength={500} value={t} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => setT(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); } }} />;
}

export function Color({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const id = useId(), [c, setC] = useState(value);
  useEffect(() => setC(value), [value]);
  useEffect(() => {
    if (c === value) return;
    const t = setTimeout(() => onCommit(c), 350);
    return () => clearTimeout(t);
  }, [c]);
  return <label className="field" htmlFor={id}><span>{label}</span><span className="color"><input id={id} type="color" value={c} onChange={(e) => setC(e.target.value)} /><code>{c}</code></span></label>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}
