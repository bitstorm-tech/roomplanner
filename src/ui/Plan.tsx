import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Vec2 } from '../../shared/model.ts';
import { arcPath, flip, formatM, path, planGeometry } from '../../shared/floorplan.ts';
import { bounds, dot, sub, wallFrame, wallIndex } from '../../shared/geometry.ts';
import { execute, getOpening, getWall, type CommandCall } from '../../shared/commands.ts';

export interface Selection { room?: string; wall?: string; opening?: string }
interface View { x: number; y: number; w: number; h: number }
type Drag = { kind: 'pan'; start: Vec2; view: View } | { kind: 'wall' | 'opening'; id: string; start: Vec2; call: CommandCall | null };

const snap = (v: number, s: number) => Math.round(v / s) * s;

/** Bearbeitbarer Grundriss: Wände und Öffnungen lassen sich ziehen. */
export function Plan({ project, selection, onSelect, onCommand }: { project: Project; selection: Selection; onSelect: (s: Selection) => void; onCommand: (c: CommandCall) => Promise<unknown> }) {
  const svg = useRef<SVGSVGElement>(null), [size, setSize] = useState({ w: 800, h: 600 }), [view, setView] = useState<View | null>(null), drag = useRef<Drag | null>(null), [preview, setPreview] = useState<Project | null>(null);
  const shown = preview ?? project, g = useMemo(() => planGeometry(shown), [shown]);

  useEffect(() => { setPreview(null); }, [project]);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    o.observe(svg.current!);
    return () => o.disconnect();
  }, []);
  const count = project.rooms.length;
  const fit = useMemo<View>(() => {
    const pts = project.rooms.flatMap((r) => r.points), b = pts.length ? bounds(pts) : { minX: 0, minY: 0, maxX: 6, maxY: 4 }, m = 1.1, ratio = size.w / Math.max(1, size.h);
    let w = b.maxX - b.minX + 2 * m, h = b.maxY - b.minY + 2 * m;
    if (w / h < ratio) w = h * ratio; else h = w / ratio;
    return { x: (b.minX + b.maxX) / 2 - w / 2, y: -(b.minY + b.maxY) / 2 - h / 2, w, h };
  }, [count, project.id, size]);
  useEffect(() => setView(null), [fit]);
  const v = view ?? fit, px = v.w / size.w;
  const at = (e: { clientX: number; clientY: number }): Vec2 => { const b = svg.current!.getBoundingClientRect(); return [v.x + ((e.clientX - b.left) / b.width) * v.w, -(v.y + ((e.clientY - b.top) / b.height) * v.h)]; };

  useEffect(() => {
    const el = svg.current!, wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect(), k = Math.exp(e.deltaY * 0.0015), u = (e.clientX - b.left) / b.width, t = (e.clientY - b.top) / b.height;
      const w = Math.min(200, Math.max(0.8, v.w * k)), h = (w * v.h) / v.w;
      setView({ x: v.x + (v.w - w) * u, y: v.y + (v.h - h) * t, w, h });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [v]);

  const begin = (e: React.PointerEvent, d: Drag, s: Selection) => { e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); drag.current = d; onSelect(s); };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') { setView({ ...d.view, x: d.view.x - (e.clientX - d.start[0]) * px, y: d.view.y - (e.clientY - d.start[1]) * px }); return; }
    const delta = sub(at(e), d.start), grid = e.shiftKey ? 0.01 : 0.05;
    if (d.kind === 'wall') {
      const { room, index } = getWall(project, d.id), m = snap(-dot(delta, wallFrame(room, index).inward), grid);
      d.call = Math.abs(m) > 1e-6 ? { command: 'update_wall', args: { wall: d.id, move: m } } : null;
    } else {
      const { room, opening: o } = getOpening(project, d.id), f = wallFrame(room, wallIndex(room, o.wall)), max = f.length - o.width;
      const offset = Math.round(Math.min(max, Math.max(0, snap(o.offset + dot(delta, f.dir), grid))) * 1e4) / 1e4;
      d.call = Math.abs(offset - o.offset) > 1e-6 ? { command: 'update_opening', args: { opening: d.id, offset } } : null;
    }
    // Vorschau mit derselben Logik wie auf dem Server; Ungültiges bleibt beim letzten gültigen Stand.
    try { setPreview(d.call ? execute(project, [d.call]).project : null); } catch { /* ungültige Lage */ }
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.kind !== 'pan' && d.call) void onCommand(d.call).catch(() => setPreview(null));
  };

  const grid = v.w < 14 ? 0.5 : v.w < 40 ? 1 : 5, fs = 12 * px;
  return (
    <svg ref={svg} className="plan" viewBox={`${v.x} ${v.y} ${v.w} ${v.h}`} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
      onPointerDown={(e) => { svg.current!.setPointerCapture(e.pointerId); drag.current = { kind: 'pan', start: [e.clientX, e.clientY], view: v }; onSelect({}); }}>
      <defs><pattern id="grid" width={grid} height={grid} patternUnits="userSpaceOnUse"><path d={`M${grid} 0H0V${grid}`} fill="none" stroke="var(--grid)" strokeWidth={px} /></pattern></defs>
      <rect x={v.x} y={v.y} width={v.w} height={v.h} fill="url(#grid)" />
      {g.rooms.map((r) => <path key={r.id} d={path(r.polygon)} className={`p-room${selection.room === r.id && !selection.wall && !selection.opening ? ' on' : ''}`} onPointerDown={(e) => { e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); drag.current = { kind: 'pan', start: [e.clientX, e.clientY], view: v }; onSelect({ room: r.id }); }} />)}
      {g.walls.map((w) => (
        <g key={w.id} className={`p-wall${selection.wall === w.id && !selection.opening ? ' on' : ''}`} onPointerDown={(e) => begin(e, { kind: 'wall', id: w.id, start: at(e), call: null }, { room: w.room, wall: w.id })}>
          {w.pieces.map((q, i) => <path key={i} d={path(q)} strokeWidth={px * 0.6} />)}
          {w.pieces.map((q, i) => <path key={`h${i}`} d={path(q)} className="hit" strokeWidth={px * 8} />)}
        </g>
      ))}
      {g.openings.map((o) => (
        <g key={o.id} className={`p-open${selection.opening === o.id ? ' on' : ''}`} onPointerDown={(e) => begin(e, { kind: 'opening', id: o.id, start: at(e), call: null }, { room: o.room, opening: o.id })}>
          <path d={path(o.outline)} className="body" />
          {o.lines.map((l, i) => <path key={i} d={path(l, false)} strokeWidth={px * 1.4} />)}
          {o.arcs.map((a, i) => <path key={i} d={arcPath(a)} strokeWidth={px * 0.8} />)}
          <path d={path(o.outline)} className="hit" strokeWidth={px * 8} />
        </g>
      ))}
      {g.walls.filter((w) => w.label.length / px > 46).map((w) => { const [x, y] = flip(w.label.at); return <text key={w.id} x={x} y={y} fontSize={fs * 0.92} className="p-dim" transform={`rotate(${w.label.angle} ${x} ${y})`}>{formatM(w.label.length)}</text>; })}
      {g.rooms.map((r) => { const [x, y] = flip(r.label); return <g key={r.id} className="p-label"><text x={x} y={y - fs * 0.5} fontSize={fs * 1.2} className="name">{r.name}</text><text x={x} y={y + fs} fontSize={fs}>{formatM(r.area)} m²</text></g>; })}
    </svg>
  );
}
