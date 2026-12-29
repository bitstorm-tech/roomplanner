import type { ReactNode } from 'react';
import { PHOTO_STAGES, type PhotoQuality, type RenderStatus } from '../render/engine.ts';

const QUALITIES: [PhotoQuality, string][] = [['fast', 'Schnell'], ['good', 'Gut'], ['fine', 'Fein']];
const STAGES = ['erster Eindruck', 'weniger Rauschen', 'volle Auflösung', 'Feinschliff'];

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const about = (s: number) => (s <= 55 ? `${Math.max(1, Math.ceil(s / 5)) * 5} s` : `${Math.ceil(s / 60)} min`);
const rest = (s: number) => (s < 5 ? 'gleich fertig' : `noch etwa ${about(s)}`);

/** Foto der aktuellen Ansicht anfordern und den Fortschritt verfolgen. */
export function PhotoPanel({ s, inside, locked, measuring, eyeHeight, estimate, onStart, onCancel }: { s: RenderStatus; inside: boolean; locked: boolean; measuring: boolean; eyeHeight: ReactNode; estimate: (q: PhotoQuality) => number; onStart: (q: PhotoQuality) => void; onCancel: () => void }) {
  if (s.phase === 'job') return <div className="status"><span>Bild wird gerendert</span><progress aria-label="Fortschritt" max={s.target} value={s.samples} /></div>;
  if (s.phase === 'loading' || s.phase === 'compiling' || s.phase === 'rendering') {
    const running = s.phase === 'rendering' && s.stage;
    return (
      <div className="status">
        <div className="line"><b>{running ? 'Foto wird berechnet' : 'Foto wird vorbereitet'}</b>{running && <span className="percent">{Math.floor((s.samples / s.target) * 100)} %</span>}</div>
        <progress aria-label="Fortschritt" {...(running ? { max: s.target, value: s.samples } : {})} />
        <div className="line"><span>{running ? `Stufe ${s.stage} von ${s.stages}: ${STAGES[s.stage! - 1]}` : 'Szene wird an die Grafikkarte übergeben'}</span><i>{clock(s.elapsed ?? 0)} vergangen{running && ` · ${s.remaining === undefined ? 'Restzeit wird ermittelt' : rest(s.remaining)}`}</i></div>
        <div className="line"><i>Die Ansicht steht so lange still.</i><button onClick={onCancel}>Abbrechen</button></div>
      </div>
    );
  }
  const reached = s.phase === 'done' ? (s.stage ?? 0) : 0;
  const help = !inside ? 'Ziehen: drehen · Mausrad: Abstand' : locked ? `Klick: ${measuring ? 'Maße ändern' : 'auswählen'} · Esc: Maus freigeben` : matchMedia('(pointer: fine)').matches ? 'Klick: frei umsehen · W A S D: gehen' : 'Ziehen: umsehen';
  return (
    <div className="status">
      <div className="line"><b>{reached ? `Foto fertig (Stufe ${reached} von ${STAGES.length})` : 'Echtzeitbild'}</b><i>{help}</i></div>
      {inside && eyeHeight}
      <span>{reached === STAGES.length ? 'Beste Qualität erreicht.' : reached ? 'Diese Ansicht weiter verbessern:' : 'Foto dieser Ansicht berechnen:'}</span>
      <div className="shots" role="group" aria-label="Foto berechnen">{QUALITIES.map(([q, name]) => <button key={q} disabled={PHOTO_STAGES[q] <= reached} onClick={() => onStart(q)}><b>{name}</b><i>{PHOTO_STAGES[q] <= reached ? 'erreicht' : `ca. ${about(estimate(q))}`}</i></button>)}</div>
    </div>
  );
}
