import { useLayoutEffect, useRef } from 'react';
import type { Project } from '../../shared/model.ts';
import { markerNumber } from '../../shared/markers.ts';
import type { Engine } from '../render/engine.ts';
import type { Selection } from './Plan.tsx';

/** Markierungen über der 3D-Ansicht. Sie gehören nicht zur Szene und erscheinen deshalb auf keinem Foto. */
export function Markers({ engine, project, selection, onSelect }: { engine: Engine; project: Project; selection: Selection; onSelect: (s: Selection) => void }) {
  const items = useRef(new Map<string, HTMLButtonElement>());
  useLayoutEffect(() => {
    // Folgt der Kamera ohne Umweg über React.
    const place = () => {
      for (const room of project.rooms)
        for (const m of room.markers) {
          const el = items.current.get(m.id), at = engine.locate(room, m);
          if (!el) continue;
          el.style.visibility = at ? 'visible' : 'hidden';
          if (at) el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
        }
    };
    engine.onView = place;
    place();
    return () => { engine.onView = () => {}; };
  }, [engine, project]);
  return (
    <div className="markers">
      {project.rooms.flatMap((room) => room.markers.map((m) => (
        <button key={m.id} ref={(el) => { if (el) items.current.set(m.id, el); else items.current.delete(m.id); }} className={selection.marker === m.id ? 'on' : ''} title={m.note || undefined} aria-label={`Markierung ${markerNumber(m.id)}${m.note ? `: ${m.note}` : ''}`} onClick={() => onSelect({ room: room.id, marker: m.id })}>
          <b>{markerNumber(m.id)}</b>{m.note && <span>{m.note}</span>}
        </button>
      )))}
    </div>
  );
}
