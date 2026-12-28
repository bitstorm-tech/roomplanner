import { defineModel } from '../render/defineModel.ts';

// Beispiel für den Aufbau eines Modells. Maße, Aufteilung und Materialien durch die des echten Möbels ersetzen.
const T = 0.019, GAP = 0.003, BASE = 0.08, HANDLE = 0.03; // Plattenstärke, Fuge, Sockelhöhe, Griff vor der Front

export default defineModel({
  name: 'Kleiderschrank Eiche',
  description: 'Drehtürenschrank auf Sockel, Korpus weiß, Türen Eiche furniert, senkrechte Stangengriffe aus Edelstahl.',
  source: 'Beispiel, kein echtes Möbel',
  params: {
    width: { label: 'Breite', default: 1, min: 0.5, max: 3, unit: 'm' },
    depth: { label: 'Tiefe', default: 0.6, min: 0.35, max: 0.8, unit: 'm' },
    height: { label: 'Höhe', default: 2, min: 1.2, max: 2.6, unit: 'm' },
    doors: { label: 'Türen', default: 2, min: 1, max: 6, step: 1 },
    front: { label: 'Front', default: 'oak', options: { oak: 'Eiche', walnut: 'Nussbaum', white: 'Weiß' } },
    body: { label: 'Korpus', default: '#f1efea', color: true },
  },
  size: (p) => [p.width, p.depth, p.height],
  build({ box, cylinder, wood, paint, metal }, p) {
    const x = p.width / 2, h = p.height, face = p.depth - HANDLE, inner = face - T - 0.002;
    const body = paint(p.body), front = p.front === 'white' ? paint('#f4f3ef', 0.3) : wood(p.front), steel = metal('steel');
    box(body, [-x, 0, 0], [-x + T, h, inner]);
    box(body, [x - T, 0, 0], [x, h, inner]);
    box(body, [-x + T, h - T, 0], [x - T, h, inner]);
    box(body, [-x + T, BASE, 0], [x - T, BASE + T, inner]);
    box(body, [-x + T, BASE, 0], [x - T, h - T, 0.008], { bevel: 0 });
    box(body, [-x + T, 0, inner - 0.03 - T], [x - T, BASE, inner - 0.03]);
    const w = p.width / p.doors;
    for (let i = 0; i < p.doors; i++) {
      const a = -x + i * w + GAP / 2, b = a + w - GAP;
      // Senkrechte Maserung, auch wenn die Tür breiter als hoch wäre.
      box(front, [a, BASE + GAP, face - T], [b, h - GAP / 2, face], { grain: 'y' });
      const gx = i % 2 ? a + 0.045 : b - 0.045, z = p.depth - 0.006;
      cylinder(steel, [gx, 0.95, z], [gx, 1.15, z], 0.006);
      for (const y of [0.98, 1.12]) cylinder(steel, [gx, y, face], [gx, y, z], 0.004);
    }
  },
});
