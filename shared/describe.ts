import type { Project } from './model.ts';
import { describeFurniture, wallBehind } from './furniture.ts';
import { describeMarker, summarizeMarker } from './markers.ts';
import { bounds, ceilingPieces, freeSegments, neighborsOf, round, signedArea, sunPosition, wallFacing, wallFrame, wallHoles, wallTop } from './geometry.ts';

const wallLabel = (facing: string) => `${facing}wand`;

/** Vollständige, für Agenten aufbereitete Beschreibung mit allen abgeleiteten Maßen. */
export function describeProject(p: Project) {
  const sun = sunPosition(p.site.latitude, p.daylight.month, p.daylight.day, p.daylight.hour);
  return {
    project: { id: p.id, name: p.name, revision: p.revision },
    units: 'Meter und Grad. x = Osten, y = Norden, z = oben. Positionen an Wänden von innen gesehen von links nach rechts.',
    daylight: { ...p.daylight, ...p.site, sunAzimuth: round(sun.azimuth, 1), sunElevation: round(sun.elevation, 1) },
    exposure: p.exposure,
    rooms: p.rooms.map((room) => {
      const area = Math.abs(signedArea(room.points)), b = bounds(room.points);
      return {
        id: room.id,
        name: room.name,
        area: round(area, 2),
        perimeter: round(room.points.reduce((s, _, i) => s + wallFrame(room, i).length, 0), 2),
        height: room.height,
        bounds: { min: [round(b.minX), round(b.minY)], max: [round(b.maxX), round(b.maxY)] },
        corners: room.points,
        slopes: room.slopes,
        flatCeilingArea: round(ceilingPieces(room).filter((c) => !c.slope).reduce((s, c) => s + Math.abs(signedArea(c.polygon)), 0), 2),
        floor: room.floor,
        wallFinish: room.wallFinish,
        ceiling: room.ceiling,
        skirting: room.skirting,
        lamp: room.lamp,
        walls: room.walls.map((w, i) => {
          const f = wallFrame(room, i), top = wallTop(room, i), holes = wallHoles(p, room, i);
          return {
            id: w.id,
            label: wallLabel(wallFacing(room, i, p.site.north)),
            length: round(f.length),
            thickness: w.thickness,
            from: f.start,
            to: f.end,
            ...(top.every((t) => Math.abs(t[1] - top[0][1]) < 1e-6) ? { height: round(top[0][1]) } : { topProfile: top.map((t) => [round(t[0]), round(t[1])]) }),
            ...(w.finish ? { finish: w.finish } : {}),
            sharedWith: neighborsOf(p, room, i).map((n) => ({ wall: n.wall.id, gap: round(n.gap), from: round(n.from), to: round(n.to) })),
            openings: holes.map((h) => ({ id: h.opening.id, type: h.opening.type, from: round(h.from), to: round(h.to), bottom: h.bottom, top: round(h.top) })),
            freeSegments: freeSegments(f.length, holes),
          };
        }),
        openings: room.openings,
        furniture: room.furniture.map((f) => describeFurniture(room, f)),
        markers: room.markers.map((m) => describeMarker(room, m)),
        ...(room.photos?.length ? { photos: room.photos.map(({ file, surfaces, camera }) => ({ file, surfaces, camera: !!camera })) } : {}),
      };
    }),
  };
}

/** Kurzfassung für Befehlsantworten. */
export function summarize(p: Project) {
  return p.rooms.map((r) => ({
    id: r.id,
    name: r.name,
    area: round(Math.abs(signedArea(r.points)), 2),
    height: r.height,
    walls: r.walls.map((w, i) => `${w.id} ${wallLabel(wallFacing(r, i, p.site.north))} ${round(wallFrame(r, i).length)} m`),
    openings: r.openings.map((o) => `${o.id} in ${o.wall}: offset ${round(o.offset)}, ${o.width} × ${o.height}, Unterkante ${o.sill}`),
    furniture: r.furniture.map((f) => {
      const b = wallBehind(r, f), place = b ? `an ${r.walls[b.index].id}, offset ${round(b.offset)}` : `Mitte [${f.position.map((v) => round(v)).join(', ')}], Drehung ${f.rotation}°`;
      return `${f.id} (${f.name}, ${f.size.map((v) => round(v)).join(' × ')} m): ${place}${f.elevation ? `, Unterkante ${f.elevation}` : ''}`;
    }),
    markers: r.markers.map((m) => summarizeMarker(r, m)),
  }));
}
