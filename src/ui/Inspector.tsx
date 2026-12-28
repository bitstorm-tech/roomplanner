import { useState } from 'react';
import type { Finish, Opening, Project, Room } from '../../shared/model.ts';
import { MATERIAL_BY_ID, MATERIALS, type SurfaceKind } from '../../shared/materials.ts';
import { getOpening, getWall } from '../../shared/commands.ts';
import { formatM } from '../../shared/floorplan.ts';
import { round, signedArea, wallFacing, wallFrame } from '../../shared/geometry.ts';
import { Color, Num, Section, Select, Text } from './fields.tsx';
import type { Selection } from './Plan.tsx';

type Run = (tool: string, args: object) => Promise<any>;

function FinishFields({ kind, value, onChange }: { kind: SurfaceKind; value: Finish; onChange: (f: Finish) => void }) {
  const def = MATERIAL_BY_ID.get(value.material);
  return (
    <>
      <Select label="Material" value={value.material} options={MATERIALS.filter((m) => m.kinds.includes(kind)).map((m) => [m.id, m.name])} onChange={(material) => onChange({ material })} />
      {def?.tintable !== false && <Color label="Farbe" value={value.color ?? def?.color ?? '#ffffff'} onCommit={(color) => onChange({ ...value, color })} />}
      {kind === 'floor' && <Num label="Verlegerichtung" value={value.rotation ?? 0} unit="°" digits={0} step={15} min={-360} max={360} onCommit={(rotation) => onChange({ ...value, rotation })} />}
    </>
  );
}

function AddOpening({ wall, run, onSelect }: { wall: string; run: Run; onSelect: (s: Selection) => void }) {
  const add = async (type: Opening['type']) => {
    const r = await run('add_opening', { type, wall });
    const id = r?.changed?.find((c: string) => c.startsWith(`${wall.split('.')[0]}.`));
    if (id) onSelect({ room: wall.split('.')[0], opening: id });
  };
  return <div className="row"><button onClick={() => add('door')}>Tür</button><button onClick={() => add('window')}>Fenster</button><button onClick={() => add('passage')}>Durchgang</button></div>;
}

export function Inspector({ project, selection, run, onSelect }: { project: Project; selection: Selection; run: Run; onSelect: (s: Selection) => void }) {
  if (selection.opening) {
    let found: ReturnType<typeof getOpening> | null = null;
    try { found = getOpening(project, selection.opening); } catch { /* inzwischen gelöscht */ }
    if (found) return <OpeningPanel key={found.opening.id} room={found.room} o={found.opening} run={run} onSelect={onSelect} />;
  }
  if (selection.wall) {
    let found: ReturnType<typeof getWall> | null = null;
    try { found = getWall(project, selection.wall); } catch { /* inzwischen gelöscht */ }
    if (found) return <WallPanel key={found.wall.id} project={project} {...found} run={run} onSelect={onSelect} />;
  }
  const room = project.rooms.find((r) => r.id === selection.room);
  if (room) return <RoomPanel key={room.id} room={room} run={run} onSelect={onSelect} />;
  return <NewRoom project={project} run={run} onSelect={onSelect} />;
}

function NewRoom({ project, run, onSelect, wall }: { project: Project; run: Run; onSelect: (s: Selection) => void; wall?: string }) {
  const [name, setName] = useState(''), [w, setW] = useState(4), [d, setD] = useState(3.5), [h, setH] = useState(2.5);
  const create = async () => {
    const r = await run('create_room', { name: name.trim() || `Raum ${project.rooms.length + 1}`, size: { width: w, depth: d }, height: h, ...(wall ? { attachTo: { wall } } : {}) });
    if (r) { setName(''); onSelect({ room: r.changed[0] }); }
  };
  return (
    <Section title={wall ? 'Raum anbauen' : 'Neuer Raum'}>
      <label className="field"><span>Name</span><input value={name} placeholder={`Raum ${project.rooms.length + 1}`} onChange={(e) => setName(e.target.value)} /></label>
      <Num label={wall ? 'Entlang der Wand' : 'Breite'} value={w} min={0.3} max={100} onCommit={setW} />
      <Num label="Tiefe" value={d} min={0.3} max={100} onCommit={setD} />
      <Num label="Raumhöhe" value={h} min={1} max={20} onCommit={setH} />
      <button className="primary" onClick={create}>{wall ? 'Raum anbauen' : 'Raum anlegen'}</button>
    </Section>
  );
}

function RoomPanel({ room, run, onSelect }: { room: Room; run: Run; onSelect: (s: Selection) => void }) {
  const set = (args: object) => run('update_room', { room: room.id, ...args });
  return (
    <>
      <header><h2>{room.name}</h2><p>{formatM(Math.abs(signedArea(room.points)))} m² · {room.walls.length} Wände</p></header>
      <Section title="Raum">
        <Text label="Name" value={room.name} onCommit={(name) => set({ name })} />
        <Num label="Raumhöhe" value={room.height} min={1} max={20} onCommit={(height) => set({ height })} />
        <Select label="Sockelleiste" value={room.skirting ? 'on' : 'off'} options={[['on', 'mit'], ['off', 'ohne']]} onChange={(v) => set({ skirting: v === 'on' ? { height: 0.06, color: '#f3f2ee' } : null })} />
      </Section>
      <Section title="Boden"><FinishFields kind="floor" value={room.floor} onChange={(floor) => set({ floor })} /></Section>
      <Section title="Wände"><FinishFields kind="wall" value={room.wallFinish} onChange={(wallFinish) => set({ wallFinish })} /></Section>
      <Section title="Decke"><FinishFields kind="ceiling" value={room.ceiling} onChange={(ceiling) => set({ ceiling })} /></Section>
      <Section title="Deckenlicht">
        <Select label="Zustand" value={room.lamp.on ? 'on' : 'off'} options={[['off', 'aus'], ['on', 'an']]} onChange={(v) => run('set_lamp', { room: room.id, on: v === 'on' })} />
        {room.lamp.on && <><Num label="Helligkeit" value={room.lamp.lumens} unit="lm" digits={0} step={100} min={50} max={20000} onCommit={(lumens) => run('set_lamp', { room: room.id, lumens })} /><Num label="Lichtfarbe" value={room.lamp.kelvin} unit="K" digits={0} step={100} min={1800} max={8000} onCommit={(kelvin) => run('set_lamp', { room: room.id, kelvin })} /></>}
      </Section>
      <button className="danger" onClick={() => run('delete_room', { room: room.id }).then(() => onSelect({}))}>Raum löschen</button>
    </>
  );
}

function WallPanel({ project, room, wall, index, run, onSelect }: { project: Project; run: Run; onSelect: (s: Selection) => void } & ReturnType<typeof getWall>) {
  const f = wallFrame(room, index), set = (args: object) => run('update_wall', { wall: wall.id, ...args }), slope = room.slopes.find((s) => s.wall === wall.id), others = room.slopes.filter((s) => s.wall !== wall.id);
  const setSlope = (s: { kneeHeight: number; angle: number } | null) => run('update_room', { room: room.id, slopes: s ? [...others, { wall: wall.id, ...s }] : others });
  return (
    <>
      <header><h2>{wallFacing(room, index, project.site.north)}wand</h2><p>{room.name} · <code>{wall.id}</code></p></header>
      <Section title="Maße">
        <Num label="Innenlänge" value={round(f.length)} min={0.05} max={100} onCommit={(length) => set({ length })} />
        <Num label="Wanddicke" value={wall.thickness} digits={3} step={0.005} min={0.03} max={1} onCommit={(thickness) => set({ thickness })} />
      </Section>
      <Section title="Einbauen"><AddOpening wall={wall.id} run={run} onSelect={onSelect} /></Section>
      <Section title="Oberfläche">
        <Select label="Diese Wand" value={wall.finish ? 'own' : 'room'} options={[['room', 'wie der Raum'], ['own', 'eigene']]} onChange={(v) => set({ finish: v === 'own' ? room.wallFinish : null })} />
        {wall.finish && <FinishFields kind="wall" value={wall.finish} onChange={(finish) => set({ finish })} />}
      </Section>
      <Section title="Dachschräge">
        <Select label="Ab dieser Wand" value={slope ? 'on' : 'off'} options={[['off', 'keine'], ['on', 'Schräge']]} onChange={(v) => setSlope(v === 'on' ? { kneeHeight: 1, angle: 45 } : null)} />
        {slope && <><Num label="Kniestock" value={slope.kneeHeight} min={0} max={6} onCommit={(kneeHeight) => setSlope({ kneeHeight, angle: slope.angle })} /><Num label="Neigung" value={slope.angle} unit="°" digits={0} step={1} min={5} max={85} onCommit={(angle) => setSlope({ kneeHeight: slope.kneeHeight, angle })} /></>}
      </Section>
      <NewRoom project={project} run={run} onSelect={onSelect} wall={wall.id} />
    </>
  );
}

const TITLE = { door: 'Tür', window: 'Fenster', passage: 'Durchgang' };

function OpeningPanel({ room, o, run, onSelect }: { room: Room; o: Opening; run: Run; onSelect: (s: Selection) => void }) {
  const set = (args: object) => run('update_opening', { opening: o.id, ...args }), L = wallFrame(room, room.walls.findIndex((w) => w.id === o.wall)).length;
  return (
    <>
      <header><h2>{TITLE[o.type]}</h2><p>{room.name} · <code>{o.id}</code></p></header>
      <Section title="Lage in der Wand">
        <Num label="Von links" value={o.offset} min={0} max={100} onCommit={(offset) => set({ offset })} />
        <Num label="Von rechts" value={round(L - o.offset - o.width)} min={0} max={100} onCommit={(offsetRight) => set({ offsetRight })} />
        {o.type !== 'door' && <Num label={o.type === 'window' ? 'Brüstung' : 'Unterkante'} value={o.sill} min={0} max={8} onCommit={(sill) => set({ sill })} />}
      </Section>
      <Section title="Maueröffnung">
        <Num label="Breite" value={o.width} digits={3} min={0.2} max={20} onCommit={(width) => set({ width })} />
        <Num label="Höhe" value={o.height} digits={3} min={0.2} max={10} onCommit={(height) => set({ height })} />
      </Section>
      {o.type !== 'passage' && (
        <Section title="Ausführung">
          {o.type === 'door' && <Select label="Türblatt" value={o.style} options={[['flush', 'glatt'], ['panel', 'Kassette'], ['glass', 'mit Glas']]} onChange={(style) => set({ style })} />}
          <Select label="Flügel" value={String(o.leaves)} options={(o.type === 'door' ? [1, 2] : [1, 2, 3, 4, 5, 6]).map((n) => [String(n), String(n)])} onChange={(n) => set({ leaves: Number(n) })} />
          <Select label="Bänder" value={o.hinge} options={[['left', 'links'], ['right', 'rechts']]} onChange={(hinge) => set({ hinge })} />
          {o.type === 'door' && <><Select label="Öffnet" value={o.swing} options={[['in', 'in den Raum'], ['out', 'nach außen']]} onChange={(swing) => set({ swing })} /><Num label="Geöffnet" value={o.open} unit="°" digits={0} step={5} min={0} max={120} onCommit={(open) => set({ open })} /><Color label="Türfarbe" value={o.color} onCommit={(color) => set({ color })} /></>}
          <Color label={o.type === 'door' ? 'Zarge' : 'Rahmen'} value={o.frameColor} onCommit={(frameColor) => set({ frameColor })} />
        </Section>
      )}
      <button className="danger" onClick={() => run('delete_opening', { opening: o.id }).then(() => onSelect({ room: room.id, wall: o.wall }))}>{TITLE[o.type]} entfernen</button>
    </>
  );
}
