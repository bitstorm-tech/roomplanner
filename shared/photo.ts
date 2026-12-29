import type { CameraPose } from './camera.ts';
import { CommandError } from './commands.ts';
import { bounds, ceilingHeightAt, wallFrame, wallTop } from './geometry.ts';
import { validCamera } from './scan.ts';
import type { PhotoCamera, Project, Room, Vec2, Vec3 } from './model.ts';

const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Blick genau wie auf dem Foto. */
export function photoPose(c: PhotoCamera): CameraPose {
  const f = cross3(c.right, c.down);
  return {
    position: c.position,
    target: c.position.map((v, i) => v + f[i]) as Vec3,
    up: c.down.map((v) => -v) as Vec3,
    fov: (2 * Math.atan(c.size[1] / 2 / c.focal[1]) * 180) / Math.PI,
    inside: true,
  };
}

/** Bildpunkt einer Stelle im Raum, null hinter der Kamera. */
export function toPhoto(c: PhotoCamera, p: Vec3): Vec2 | null {
  const d: Vec3 = [p[0] - c.position[0], p[1] - c.position[1], p[2] - c.position[2]], z = dot3(cross3(c.right, c.down), d);
  return z < 0.05 ? null : [(dot3(c.right, d) / z) * c.focal[0] + c.center[0], (dot3(c.down, d) / z) * c.focal[1] + c.center[1]];
}

/** Ebene Fläche eines Raums mit eigenem Koordinatensystem in Metern: a nach rechts, b nach oben. */
export interface Flat {
  a: [number, number];
  b: [number, number];
  at: (a: number, b: number) => Vec3;
  /** Gehört die Stelle zur Fläche? */
  on: (a: number, b: number) => boolean;
  axes: string;
}

/** Fläche zu "floor", "ceiling", einer Wand-ID oder der ID einer Öffnung. */
export function flatSurface(room: Room, surface: string): Flat {
  if (surface === 'floor' || surface === 'ceiling') {
    const b = bounds(room.points), z = surface === 'floor' ? 0 : room.height;
    return { a: [b.minX, b.maxX], b: [b.minY, b.maxY], at: (x, y) => [x, y, z], on: (x, y) => surface === 'floor' || ceilingHeightAt(room, [x, y]) > z - 1e-6, axes: 'x nach rechts und y nach oben, wie im Grundriss' };
  }
  const o = room.openings.find((x) => x.id === surface), i = room.walls.findIndex((w) => w.id === (o?.wall ?? surface));
  if (i < 0) throw new CommandError('surface_not_found', `Die Fläche "${surface}" gibt es in "${room.id}" nicht.`, `Möglich sind: floor, ceiling, ${[...room.walls, ...room.openings].map((x) => x.id).join(', ')}`);
  const f = wallFrame(room, i), top = Math.max(...wallTop(room, i).map((t) => t[1])), edge = 0.25;
  return {
    a: o ? [Math.max(0, o.offset - edge), Math.min(f.length, o.offset + o.width + edge)] : [0, f.length],
    b: o ? [Math.max(0, o.sill - edge), Math.min(top, o.sill + o.height + edge)] : [0, top],
    at: (s, h) => [f.start[0] + f.dir[0] * s, f.start[1] + f.dir[1] * s, h],
    on: (s, h) => h <= ceilingHeightAt(room, [f.start[0] + f.dir[0] * s, f.start[1] + f.dir[1] * s]) + 1e-6,
    axes: 'Abstand vom linken Wandende (offset) nach rechts, Höhe über dem Boden nach oben',
  };
}

/** Teil der Fläche, den das Foto zeigt. null, wenn sie nicht darauf ist. */
export function visiblePart(c: PhotoCamera, f: Flat): { a: [number, number]; b: [number, number] } | null {
  const n = 60, out = { a: [Infinity, -Infinity] as [number, number], b: [Infinity, -Infinity] as [number, number] };
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++) {
      const a = f.a[0] + ((f.a[1] - f.a[0]) * i) / n, b = f.b[0] + ((f.b[1] - f.b[0]) * j) / n, q = f.on(a, b) ? toPhoto(c, f.at(a, b)) : null;
      if (!q || q[0] < 0 || q[1] < 0 || q[0] > c.size[0] || q[1] > c.size[1]) continue;
      out.a = [Math.min(out.a[0], a), Math.max(out.a[1], a)];
      out.b = [Math.min(out.b[0], b), Math.max(out.b[1], b)];
    }
  return out.a[1] - out.a[0] > 0.02 && out.b[1] - out.b[0] > 0.02 ? out : null;
}

/** Foto und Raum dazu. Dasselbe Foto kann nach wiederholtem Import zu mehreren Räumen gehören. */
export function findPhoto(p: Project, file: string, room?: string) {
  const all = p.rooms.flatMap((r) => (r.photos ?? []).filter((x) => x.file === file).map((photo) => ({ room: r, photo }))), hit = all.find((x) => !room || x.room.id === room);
  if (!hit) throw new CommandError('photo_not_found', `Das Foto "${file}" gehört zu keinem Raum${room ? ` "${room}"` : ' dieses Projekts'}.`, 'Dateinamen stehen in get_scene unter photos.');
  return hit;
}

export function cameraOf(hit: ReturnType<typeof findPhoto>): PhotoCamera {
  if (!hit.photo.camera) throw new CommandError('photo_without_camera', `Zum Foto "${hit.photo.file}" ist keine Kameraposition bekannt.`, 'Es wurde nicht während des Scans aufgenommen. get_photo ohne surface zeigt es trotzdem. Für diesen Schritt ein Foto wählen, bei dem get_scene camera: true nennt.');
  // Auch ein gespeichertes Projekt kann falsche Werte enthalten.
  if (!validCamera(hit.photo.camera)) throw new CommandError('photo_camera_invalid', `Die Kameradaten zum Foto "${hit.photo.file}" sind unbrauchbar.`, 'Den Scan neu importieren oder ein anderes Foto wählen.');
  return hit.photo.camera;
}
