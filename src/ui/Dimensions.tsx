import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { Project } from '../../shared/model.ts';
import type { CommandCall } from '../../shared/commands.ts';
import { dimensionsOf, type Dimension } from '../../shared/dimensions.ts';
import type { Engine } from '../render/engine.ts';
import { useNumber } from './fields.tsx';
import type { Selection } from './Plan.tsx';

type Line = [number, number, number, number];
interface Box { x: number; y: number; w: number; h: number }
/** Platzbedarf eines Schilds im Bild. */
const H = 30, widthOf = (d: Dimension) => 88 + d.label.length * 6.6;
/** Stellen entlang der sichtbaren Maßlinie, an denen ein Schild sitzen darf. */
const SPOTS = [0.5, 0.25, 0.75, 0.12, 0.88];

/** Zentimeter genügen meist; Millimeter erscheinen nur, wo es welche gibt. */
const format = (v: number) => v.toFixed(3).replace(/0$/, '').replace('.', ',');

/** Teil der Linie innerhalb des Rechtecks. */
function clip([x0, y0, x1, y1]: Line, b: Box): Line | null {
  const dx = x1 - x0, dy = y1 - y0;
  let from = 0, to = 1;
  for (const [p, q] of [[-dx, x0 - b.x], [dx, b.x + b.w - x0], [-dy, y0 - b.y], [dy, b.y + b.h - y0]]) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return null; continue; }
    if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
  }
  return from > to ? null : [x0 + dx * from, y0 + dy * from, x0 + dx * to, y0 + dy * to];
}

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Ausweichplätze neben der Linie, die nächsten zuerst: [Schildbreiten, Schildhöhen]. */
const ASIDE = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2].flatMap((x) => [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((y) => [x, y])).sort((a, b) => Math.hypot(a[0] * 4, a[1]) - Math.hypot(b[0] * 4, b[1]));

/** Verteilt die Schilder so auf ihre Linien, dass sie sich und die Bedienelemente nicht verdecken. */
function arrange(lines: (Line | null)[], widths: number[], size: { w: number; h: number; top: number }, blocked: Box[], last: Map<number, number>) {
  const taken = [...blocked];
  return lines.map((line, i) => {
    const w = widths[i], area = { x: w / 2 + 6, y: size.top + H / 2, w: size.w - w - 12, h: size.h - size.top - 12 - H }, seen = line && clip(line, area);
    if (!seen) return null;
    const at = (t: number): Box => ({ x: seen[0] + (seen[2] - seen[0]) * t - w / 2, y: seen[1] + (seen[3] - seen[1]) * t - H / 2, w, h: H }), free = (b: Box) => !taken.some((o) => overlap(b, o));
    // Solange der bisherige Platz frei ist, bleibt das Schild dort und springt beim Umsehen nicht.
    const before = last.get(i), t = [...(before === undefined ? [] : [before]), ...SPOTS].find((s) => free(at(s)));
    let box = at(t ?? 0.5);
    if (t !== undefined) last.set(i, t);
    else {
      last.delete(i);
      const within = (b: Box) => b.x >= 6 && b.x + w <= size.w - 6 && b.y >= size.top && b.y + H <= size.h - 12;
      box = ASIDE.map(([x, y]) => ({ ...box, x: box.x + x * w, y: box.y + y * H })).find((b) => within(b) && free(b)) ?? box;
    }
    taken.push(box);
    return box;
  });
}

/**
 * Maße der angeschauten Fläche über der 3D-Ansicht. Bei eingefangener Maus folgen sie dem Fadenkreuz,
 * sonst gehören sie zur Auswahl und lassen sich eintippen. Sie sind nicht Teil der Szene und erscheinen auf keinem Foto.
 */
export function Dimensions({ engine, project, selection, locked, onCommand }: { engine: Engine; project: Project; selection: Selection; locked: boolean; onCommand: (c: CommandCall) => Promise<unknown> }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0), [active, setActive] = useState(''), box = useRef<HTMLDivElement>(null), spots = useRef({ key: '', last: new Map<number, number>() });
  useLayoutEffect(() => { redraw(); return engine.watch(redraw); }, [engine]);
  // Nach dem Klick mit dem Fadenkreuz gleich das erste Maß eintippen können.
  useEffect(() => { if (selection.edit && !locked) box.current?.querySelector('input')?.focus(); }, [selection, locked]);

  const surface = locked ? engine.aim() : selection, el = box.current;
  // Eine in der Liste gewählte Öffnung kann in einem anderen Raum liegen, als die Kamera steht.
  const hidden = !surface || (!surface.at && engine.inside && engine.here !== surface.room), all = hidden ? [] : dimensionsOf(project, surface);
  const lines = all.map((d) => engine.segment(d.from, d.to)), size = { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0, top: (el?.parentElement?.querySelector<HTMLElement>('.top')?.offsetHeight ?? 34) + 20 };
  const key = `${surface?.opening ?? surface?.wall ?? `${surface?.room}/${surface?.part}`}`;
  if (spots.current.key !== key) spots.current = { key, last: new Map() };
  const blocked: Box[] = [{ x: 0, y: size.h - 165, w: 418, h: 165 }, ...(locked ? [{ x: size.w / 2 - 14, y: size.h / 2 - 14, w: 28, h: 28 }] : [])];
  const boxes = size.w ? arrange(lines, all.map(widthOf), size, blocked, spots.current.last) : [];

  return (
    <div ref={box} className={locked ? 'dims' : 'dims edit'}>
      <svg aria-hidden="true">
        <defs>
          <marker id="dim-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0.5L10 5L0 9.5z" /></marker>
          <marker id="dim-end" viewBox="0 0 2 12" refX="1" refY="6" markerWidth="2" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0h2v12h-2z" /></marker>
        </defs>
        {lines.map((l, i) => l && <g key={all[i].key} className={!locked && active === all[i].key ? 'on' : ''}><line className="under" x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} /><line x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} markerStart="url(#dim-end)" markerEnd="url(#dim-arrow)" /></g>)}
      </svg>
      {all.map((d, i) => {
        const b = boxes[i];
        if (!b) return null;
        const style = { transform: `translate(${(b.x + b.w / 2).toFixed(1)}px, ${(b.y + H / 2).toFixed(1)}px) translate(-50%, -50%)` };
        return locked
          ? <span key={d.key} className="dim" style={style}><span>{d.label}</span><b>{format(d.value)}</b><i>m</i></span>
          : <Field key={`${key}/${d.key}`} d={d} style={style} onCommit={(v) => onCommand(d.call(v))} onDone={() => (selection.edit ? engine.capture() : undefined)} onCancel={() => engine.focus()} onActive={(on) => setActive((k) => (on ? d.key : k === d.key ? '' : k))} />;
      })}
    </div>
  );
}

function Field({ d, style, onCommit, onDone, onCancel, onActive }: { d: Dimension; style: React.CSSProperties; onCommit: (v: number) => Promise<unknown>; onDone: () => void; onCancel: () => void; onActive: (on: boolean) => void }) {
  const n = useNumber({ value: d.value, format, min: d.min, onCommit });
  return (
    <label className="dim" style={style} title={d.hint} onPointerEnter={() => onActive(true)} onPointerLeave={(e) => onActive(e.currentTarget.contains(document.activeElement))}>
      <span>{d.label}</span>
      <input inputMode="decimal" aria-label={`${d.label} in Metern. ${d.hint}.`} value={n.text} onChange={(e) => n.set(e.target.value)} onFocus={(e) => { e.target.select(); onActive(true); }} onBlur={() => { onActive(false); void n.commit(); }}
        onKeyDown={(e) => {
          n.nudge(e);
          if (e.key === 'Enter') {
            const input = e.currentTarget;
            // Abgelehnt: den alten Wert markieren, damit die nächste Eingabe ihn ersetzt.
            void n.commit().then((ok) => (ok ? onDone() : requestAnimationFrame(() => input.select())));
          }
          if (e.key === 'Escape') { n.reset(); onCancel(); }
        }} />
      <i>m</i>
    </label>
  );
}
