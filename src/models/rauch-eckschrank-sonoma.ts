import { defineModel } from '../render/defineModel.ts';
import type { Vec2 } from '../../shared/model.ts';

// Stellmaße und kurze Seiten laut Maßskizze, Frontdetails nach Produktfoto.
const W = 0.914, D = 0.912, H = 2.12, SIDE = 0.522;
const T = 0.016, BASE = 0.065, GAP = 0.003;
const outline: Vec2[] = [[-W / 2, 0], [W / 2, 0], [W / 2, D], [W / 2 - SIDE, D], [-W / 2, SIDE]];

export default defineModel({
  name: 'Rauch Eckschrank Sonoma Eiche',
  description: 'Fünfeckiger Eckkleiderschrank in Sonoma-Eiche-Nachbildung mit einer diagonalen Spiegeltür und Holzgriff. Ecke hinten rechts.',
  source: 'ROLLER 0194061800, Produktfoto und Maßzeichnung. https://www.roller.de/eckkleiderschraenke/eckschrank-sonoma-eiche-mit-spiegeltuer/0194061800/',
  params: {
    hinge: { label: 'Türanschlag', default: 'left', options: { left: 'links', right: 'rechts' } },
  },
  size: () => [W, D, H],
  footprint: () => ({ points: outline, frontEdge: 3 }),
  build({ wood, material, box, group, extrude }, { hinge }) {
    const oak = wood('#c5ab8a', 0.53);
    const mirror = material({ color: '#f3f5f4', metalness: 1, roughness: 0.025 });
    const x = W / 2, dx = W - SIDE, dz = D - SIDE;
    const diagonal = Math.hypot(dx, dz);

    // Die beiden Rückwände treffen sich bei (x, 0) im Grundriss.
    box(oak, [-x + T, 0, 0], [x, H - T, 0.006]);
    box(oak, [x - 0.006, 0, 0.006], [x, H - T, D - T]);
    group({ at: [0, H, 0], turn: [90, 0, 0] }, () => {
      // Abgewinkelte Pfosten schließen die Laibung neben der schrägen Tür.
      // Lokales z läuft vom Deckel zum Boden.
      const side: [number, number][] = [
        [0, 0], [T, 0], [T, SIDE - 0.035], [0.05, SIDE - 0.035],
        [0.05, SIDE - 0.018], [T, SIDE + T], [0, SIDE],
      ];
      extrude(oak, side.map(([a, b]) => [a - x, b]), T, H, { grain: 'z' });
      extrude(oak, side.map(([a, b]) => [x - b, D - a]), T, H, { grain: 'z' });
      extrude(oak, outline, 0, T);
    });

    // Lokaler Ursprung in der Mitte der schrägen Vorderkante.
    const angle = -Math.atan2(dz, dx) * 180 / Math.PI;
    group({ at: [-x + dx / 2, 0, SIDE + dz / 2], turn: [0, angle, 0] }, () => {
      const half = diagonal / 2 - T * Math.SQRT2 - GAP;
      const top = H - T - GAP;
      box(oak, [-half - GAP, 0, -0.041], [half + GAP, BASE + T, -0.025]);
      box(oak, [-half, BASE + GAP, -T], [half, top, 0], { grain: 'y' });
      box(mirror, [-0.167, BASE + 0.078, 0], [0.167, top - 0.075, 0.004], { bevel: 0.001 });

      const grip = (hinge === 'left' ? 1 : -1) * (half - 0.036);
      for (const y of [0.995, 1.135]) box(oak, [grip - 0.008, y - 0.012, 0], [grip + 0.008, y + 0.012, 0.025]);
      box(oak, [grip - 0.011, 0.975, 0.025], [grip + 0.011, 1.155, 0.038], { bevel: 0.002 });
    });
  },
});
