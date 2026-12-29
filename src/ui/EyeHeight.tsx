import { useEffect, useState } from 'react';
import { formatM } from '../../shared/floorplan.ts';
import type { Engine } from '../render/engine.ts';

/** Höhe des Sichtpunkts in der Raumansicht. Hält den Wert selbst, damit beim Gehen nicht die ganze Oberfläche neu zeichnet. */
export function EyeHeight({ engine }: { engine: Engine }) {
  const [height, setHeight] = useState(() => formatM(engine.eyeHeight));
  useEffect(() => {
    engine.onEyeHeight = (h) => setHeight(formatM(h));
    setHeight(formatM(engine.eyeHeight));
    return () => { engine.onEyeHeight = () => {}; };
  }, [engine]);
  // Vor dem ersten Blick liegt die Kamera noch im Ursprung.
  if (height === formatM(0)) return null;
  return <div className="line"><span>Sichtpunkt {height} m über dem Boden</span>{matchMedia('(pointer: fine)').matches && <i>E: höher · Q: tiefer</i>}</div>;
}
