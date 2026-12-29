import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Photo, Room } from '../../shared/model.ts';
import { Section } from './fields.tsx';

const src = (p: Photo, size: number) => `/api/photos/${p.file}?size=${size}`;

/** Fotos des echten Raums, die eine Fläche zeigen: "floor", "ceiling", eine Wand oder eine Öffnung. */
export function Photos({ room, surface, title }: { room: Room; surface: string; title: string }) {
  const [open, setOpen] = useState<number | null>(null);
  // Zuerst eigens aufgenommene, dann die mit wenig anderem im Bild.
  const photos = (room.photos ?? []).filter((p) => p.surfaces.includes(surface)).sort((a, b) => Number(!!a.camera) - Number(!!b.camera) || a.surfaces.length - b.surfaces.length);
  if (!photos.length) return null;
  return (
    <>
      <div className="photos" role="group" aria-label={`Fotos: ${title}`}>
        {photos.map((p, i) => <button key={p.file} aria-label={`Foto ${i + 1} von ${photos.length} öffnen: ${title}`} onClick={() => setOpen(i)}><img src={src(p, 240)} alt="" loading="lazy" /></button>)}
      </div>
      {open !== null && <PhotoDialog photos={photos} start={open} title={title} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Eigener Abschnitt, der ohne Fotos ganz entfällt. */
export function PhotoSection(p: { room: Room; surface: string; title: string }) {
  return p.room.photos?.some((x) => x.surfaces.includes(p.surface)) ? <Section title="Fotos"><Photos {...p} /></Section> : null;
}

function PhotoDialog({ photos, start, title, onClose }: { photos: Photo[]; start: number; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), [at, setAt] = useState(start), n = photos.length, i = Math.min(at, n - 1);
  useEffect(() => ref.current?.showModal(), []);
  const go = (d: number) => setAt((i + d + n) % n);
  const keys = (e: KeyboardEvent) => {
    // Tasten gelten nur dem Dialog, nicht der Auswahl im Raum.
    e.stopPropagation();
    if (e.key === 'ArrowRight') go(1);
    if (e.key === 'ArrowLeft') go(-1);
  };
  return (
    <dialog ref={ref} className="photo-dialog" aria-label={`Foto: ${title}`} onClose={onClose} onKeyDown={keys} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <img src={src(photos[i], 1600)} alt={`${title}, Foto ${i + 1} von ${n}`} />
      <div className="row">
        <span>{title}<i>{i + 1} von {n}</i></span>
        {n > 1 && <><button onClick={() => go(-1)}>Zurück</button><button onClick={() => go(1)}>Weiter</button></>}
        <button className="primary" onClick={() => ref.current?.close()}>Schließen</button>
      </div>
    </dialog>
  );
}
