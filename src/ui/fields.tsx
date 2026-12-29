import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

const show = (v: number, digits: number) => v.toFixed(digits).replace('.', ',');

/** Eingabe einer Zahl mit Komma. commit liefert false, wenn der Wert ungültig ist oder abgelehnt wurde. */
export function useNumber({ value, format, step = 0.01, min, max, onCommit }: { value: number; format: (v: number) => string; step?: number; min?: number; max?: number; onCommit: (v: number) => unknown }) {
  const [text, setText] = useState(format(value)), raw = useRef(text), sent = useRef<string | null>(null);
  const set = (t: string) => { raw.current = t; setText(t); };
  useEffect(() => { sent.current = null; set(format(value)); }, [value]);
  const commit = async (): Promise<boolean> => {
    const v = Number(raw.current.replace(',', '.').trim());
    if (!Number.isFinite(v) || raw.current.trim() === '') { set(format(value)); return false; }
    const c = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)), shown = format(c);
    set(shown);
    // Eingabetaste und anschließendes Verlassen sollen nicht zweimal speichern.
    if (Math.abs(c - value) <= 1e-6 || shown === format(value) || shown === sent.current) return true;
    sent.current = shown;
    // null heißt abgelehnt: wieder den gültigen Wert zeigen.
    if ((await onCommit(c)) !== null) return true;
    sent.current = null;
    set(format(value));
    return false;
  };
  const reset = () => set(format(value)), nudge = (e: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    set(format((Number(raw.current.replace(',', '.')) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)));
  };
  return { text, set, commit, reset, nudge };
}

/** Zahlenfeld mit Komma. Übernimmt bei Eingabetaste oder Verlassen. */
export function Num({ label, value, unit = 'm', digits = 2, step = 0.01, min, max, onCommit }: { label: string; value: number; unit?: string; digits?: number; step?: number; min?: number; max?: number; onCommit: (v: number) => unknown }) {
  const id = useId(), n = useNumber({ value, format: (v) => show(v, digits), step, min, max, onCommit });
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <span className="num">
        <input id={id} inputMode="decimal" value={n.text} onChange={(e) => n.set(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => void n.commit()}
          onKeyDown={(e) => { if (e.key === 'Enter') void n.commit(); if (e.key === 'Escape') n.reset(); n.nudge(e); }} />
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
