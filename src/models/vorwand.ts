import { defineModel } from '../render/defineModel.ts';

export default defineModel({
  name: 'Vorwand',
  description: 'Halbhoher gemauerter oder verkleideter Vorsprung vor einer Wand, z. B. für den Spülkasten eines WCs. Breite, Tiefe, Höhe und Oberfläche einstellbar. Mit cover "wall" trägt sie rundum denselben Belag wie die Wand dahinter, z. B. deren Fliesen.',
  source: 'Aufmaß des jeweiligen Raums, meist aus der iPhone-App Raumscan',
  params: {
    width: { label: 'Breite', default: 0.8, min: 0.1, max: 10, step: 0.01, unit: 'm' },
    depth: { label: 'Tiefe', default: 0.2, min: 0.03, max: 1, step: 0.01, unit: 'm' },
    height: { label: 'Höhe', default: 1.2, min: 0.1, max: 5, step: 0.01, unit: 'm' },
    cover: { label: 'Oberfläche', default: 'color', options: { color: 'eigene Farbe', wall: 'wie die Wand' } },
    color: { label: 'Farbe', default: '#f1efea', color: true },
  },
  size: (p) => [p.width, p.depth, p.height],
  build({ paint, box }, p) {
    // Für "wie die Wand" legt src/render/build.ts deren Material auf.
    box(paint(p.color, 0.9), [-p.width / 2, 0, 0], [p.width / 2, p.height, p.depth], { bevel: 0.002 });
  },
});
