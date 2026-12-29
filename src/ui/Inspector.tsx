import { useState } from 'react';
import type { Finish, Furniture, Marker, Opening, Project, Room, Tiles, WallFinish } from '../../shared/model.ts';
import { MATERIAL_BY_ID, MATERIALS, type SurfaceKind } from '../../shared/materials.ts';
import { tilesOf } from '../../shared/tiles.ts';
import { getFurniture, getMarker, getOpening, getWall } from '../../shared/commands.ts';
import { formatM } from '../../shared/floorplan.ts';
import { wallBehind } from '../../shared/furniture.ts';
import { markerNumber, markerPlace } from '../../shared/markers.ts';
import { glassBlockGrid, interiorPoint, round, signedArea, wallFacing, wallFrame } from '../../shared/geometry.ts';
import type { ParamSpec, ParamValue } from '../../shared/models.ts';
import type { CatalogItem } from '../api.ts';
import { Check, Color, Note, Num, Section, Select, Text } from './fields.tsx';
import { Photos, PhotoSection } from './Photos.tsx';
import type { Selection } from './Plan.tsx';

type Run = (tool: string, args: object) => Promise<any>;

function FinishFields({ kind, value, onChange }: { kind: SurfaceKind; value: Finish; onChange: (f: Finish) => void }) {
  const def = MATERIAL_BY_ID.get(value.material), t = tilesOf(value), set = (tiles: Partial<Tiles>) => onChange({ ...value, tiles: { ...value.tiles, ...tiles } });
  return (
    <>
      <Select label="Material" value={value.material} options={MATERIALS.filter((m) => m.kinds.includes(kind)).map((m) => [m.id, m.name])} onChange={(material) => onChange({ material })} />
      {def?.tintable !== false && <Color label="Farbe" value={value.color ?? def?.color ?? '#ffffff'} onCommit={(color) => onChange({ ...value, color })} />}
      {t && (
        <>
          <Num label="Fliesenbreite" value={round(t.width * 100, 2)} unit="cm" digits={1} step={0.5} min={1} max={300} onCommit={(v) => set({ width: round(v / 100, 5) })} />
          <Num label={kind === 'floor' ? 'Fliesenlänge' : 'Fliesenhöhe'} value={round(t.height * 100, 2)} unit="cm" digits={1} step={0.5} min={1} max={300} onCommit={(v) => set({ height: round(v / 100, 5) })} />
          {def?.look !== 'broken' && <Select label="Verband" value={t.bond} options={[['grid', 'Kreuzfuge'], ['half', 'Halbverband'], ['third', 'Drittelverband']]} onChange={(bond) => set({ bond })} />}
          <Num label="Fugenbreite" value={round(t.joint * 1000, 2)} unit="mm" digits={1} step={0.5} min={0} max={30} onCommit={(v) => set({ joint: round(v / 1000, 5) })} />
          <Color label="Fugenfarbe" value={t.jointColor} onCommit={(jointColor) => set({ jointColor })} />
          <Select label="Glanz" value={t.gloss} options={[['matt', 'matt'], ['satin', 'seidenmatt'], ['gloss', 'glänzend']]} onChange={(gloss) => set({ gloss })} />
        </>
      )}
      {(kind === 'floor' || t || def?.texture?.startsWith('boards')) && <Num label="Verlegerichtung" value={value.rotation ?? 0} unit="°" digits={0} step={15} min={-360} max={360} onCommit={(rotation) => onChange({ ...value, rotation })} />}
    </>
  );
}

/** Oberfläche einer Wand, auf Wunsch unten eine andere als oben. */
function WallFinishFields({ value, onChange }: { value: WallFinish; onChange: (f: WallFinish) => void }) {
  const { lower, ...upper } = value;
  return (
    <>
      <Select label="Aufteilung" value={lower ? 'split' : 'whole'} options={[['whole', 'ungeteilt'], ['split', 'unten anders']]} onChange={(v) => onChange(v === 'split' ? { ...upper, lower: { height: 1.2, material: 'tile-plain' } } : upper)} />
      {lower && <h4>Oben</h4>}
      <FinishFields kind="wall" value={upper} onChange={(f) => onChange(lower ? { ...f, lower } : f)} />
      {lower && (
        <>
          <h4>Unten</h4>
          <Num label="Bis Höhe" value={lower.height} min={0.05} max={20} onCommit={(height) => onChange({ ...upper, lower: { ...lower, height } })} />
          <FinishFields kind="wall" value={lower} onChange={(f) => onChange({ ...upper, lower: { ...f, height: lower.height, ...(lower.trim ? { trim: lower.trim } : {}) } })} />
          <Select label="Abschlussleiste" value={lower.trim ? 'on' : 'off'} options={[['off', 'ohne'], ['on', 'mit']]} onChange={(v) => { const { trim: _, ...rest } = lower; onChange({ ...upper, lower: v === 'on' ? { ...rest, trim: { height: 0.025, color: '#f1ead9' } } : rest }); }} />
          {lower.trim && <Num label="Leistenhöhe" value={round(lower.trim.height * 100, 2)} unit="cm" digits={1} step={0.5} min={0.5} max={20} onCommit={(v) => onChange({ ...upper, lower: { ...lower, trim: { ...lower.trim!, height: round(v / 100, 5) } } })} />}
          {lower.trim && <Color label="Leistenfarbe" value={lower.trim.color} onCommit={(c) => onChange({ ...upper, lower: { ...lower, trim: { ...lower.trim!, color: c } } })} />}
        </>
      )}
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

/** Katalogmöbel an einer Markierung, an einer Wand oder mitten im Raum aufstellen. */
function AddFurniture({ room, wall, marker, catalog, run, onSelect }: { room: Room; wall?: string; marker?: string; catalog: CatalogItem[]; run: Run; onSelect: (s: Selection) => void }) {
  const [asset, setAsset] = useState(''), chosen = catalog.find((m) => m.id === asset) ?? catalog[0];
  if (!chosen) return <Section title="Möbel"><p>Der Katalog ist noch leer. Ein verbundener Agent kann deine Möbel nach Maßen und Fotos modellieren; danach stehen sie hier zur Auswahl.</p></Section>;
  const add = async () => {
    const r = await run('place_asset', { asset: chosen.id, ...(marker ? { marker } : wall ? { wall } : { room: room.id, at: interiorPoint(room.points).map((v) => round(v, 2)) }) });
    if (r) onSelect({ room: room.id, furniture: r.changed[1] });
  };
  return (
    <Section title="Möbel">
      <Select label="Modell" value={chosen.id} options={catalog.map((m) => [m.id, m.name])} onChange={setAsset} />
      <p>{formatM(chosen.size.width)} × {formatM(chosen.size.depth)} × {formatM(chosen.size.height)} m</p>
      <button onClick={add}>{marker ? 'Hier aufstellen' : wall ? 'An diese Wand stellen' : 'In den Raum stellen'}</button>
    </Section>
  );
}

export function Inspector({ project, catalog, selection, run, onSelect, onScan }: { project: Project; catalog: CatalogItem[]; selection: Selection; run: Run; onSelect: (s: Selection) => void; onScan: (room: string) => void }) {
  if (selection.marker) {
    let found: ReturnType<typeof getMarker> | null = null;
    try { found = getMarker(project, selection.marker); } catch { /* inzwischen erledigt */ }
    if (found) return <MarkerPanel key={found.marker.id} project={project} catalog={catalog} room={found.room} m={found.marker} run={run} onSelect={onSelect} />;
  }
  if (selection.furniture) {
    let found: ReturnType<typeof getFurniture> | null = null;
    try { found = getFurniture(project, selection.furniture); } catch { /* inzwischen entfernt */ }
    if (found) return <FurniturePanel key={found.furniture.id} room={found.room} f={found.furniture} item={catalog.find((m) => m.id === found.furniture.asset)} run={run} onSelect={onSelect} />;
  }
  if (selection.opening) {
    let found: ReturnType<typeof getOpening> | null = null;
    try { found = getOpening(project, selection.opening); } catch { /* inzwischen gelöscht */ }
    if (found) return <OpeningPanel key={found.opening.id} room={found.room} o={found.opening} run={run} onSelect={onSelect} />;
  }
  if (selection.wall) {
    let found: ReturnType<typeof getWall> | null = null;
    try { found = getWall(project, selection.wall); } catch { /* inzwischen gelöscht */ }
    if (found) return <WallPanel key={found.wall.id} project={project} catalog={catalog} {...found} run={run} onSelect={onSelect} />;
  }
  const room = project.rooms.find((r) => r.id === selection.room);
  if (room) return <RoomPanel key={room.id} room={room} catalog={catalog} run={run} onSelect={onSelect} onScan={onScan} />;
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

function RoomPanel({ room, catalog, run, onSelect, onScan }: { room: Room; catalog: CatalogItem[]; run: Run; onSelect: (s: Selection) => void; onScan: (room: string) => void }) {
  const set = (args: object) => run('update_room', { room: room.id, ...args });
  return (
    <>
      <header><h2>{room.name}</h2><p>{formatM(Math.abs(signedArea(room.points)))} m² · {room.walls.length} Wände</p></header>
      <Section title="Raum">
        <Text label="Name" value={room.name} onCommit={(name) => set({ name })} />
        <Num label="Raumhöhe" value={room.height} min={1} max={20} onCommit={(height) => set({ height })} />
        <Select label="Sockelleiste" value={room.skirting ? 'on' : 'off'} options={[['on', 'mit'], ['off', 'ohne']]} onChange={(v) => set({ skirting: v === 'on' ? { height: 0.06, color: '#f3f2ee' } : null })} />
        <button title="Übernimmt Form und Maße aus einer Datei der iPhone-App Raumscan" onClick={() => onScan(room.id)}>Durch Scan ersetzen</button>
      </Section>
      <AddFurniture room={room} catalog={catalog} run={run} onSelect={onSelect} />
      <Section title="Boden"><Photos room={room} surface="floor" title="Boden" /><FinishFields kind="floor" value={room.floor} onChange={(floor) => set({ floor })} /></Section>
      <Section title="Wände"><WallFinishFields value={room.wallFinish} onChange={(wallFinish) => set({ wallFinish })} /></Section>
      <Section title="Decke"><Photos room={room} surface="ceiling" title="Decke" /><FinishFields kind="ceiling" value={room.ceiling} onChange={(ceiling) => set({ ceiling })} /></Section>
      <Section title="Deckenlicht">
        <Select label="Zustand" value={room.lamp.on ? 'on' : 'off'} options={[['off', 'aus'], ['on', 'an']]} onChange={(v) => run('set_lamp', { room: room.id, on: v === 'on' })} />
        {room.lamp.on && <><Num label="Helligkeit" value={room.lamp.lumens} unit="lm" digits={0} step={100} min={50} max={20000} onCommit={(lumens) => run('set_lamp', { room: room.id, lumens })} /><Num label="Lichtfarbe" value={room.lamp.kelvin} unit="K" digits={0} step={100} min={1800} max={8000} onCommit={(kelvin) => run('set_lamp', { room: room.id, kelvin })} /></>}
      </Section>
      <button className="danger" onClick={() => run('delete_room', { room: room.id }).then(() => onSelect({}))}>Raum löschen</button>
    </>
  );
}

function WallPanel({ project, catalog, room, wall, index, run, onSelect }: { project: Project; catalog: CatalogItem[]; run: Run; onSelect: (s: Selection) => void } & ReturnType<typeof getWall>) {
  const f = wallFrame(room, index), set = (args: object) => run('update_wall', { wall: wall.id, ...args }), slope = room.slopes.find((s) => s.wall === wall.id), others = room.slopes.filter((s) => s.wall !== wall.id);
  const setSlope = (s: { kneeHeight: number; angle: number } | null) => run('update_room', { room: room.id, slopes: s ? [...others, { wall: wall.id, ...s }] : others });
  return (
    <>
      <header><h2>{wallFacing(room, index, project.site.north)}wand</h2><p>{room.name} · <code>{wall.id}</code></p></header>
      <Section title="Maße">
        <Num label="Innenlänge" value={round(f.length)} min={0.05} max={100} onCommit={(length) => set({ length })} />
        <Num label="Wanddicke" value={wall.thickness} digits={3} step={0.005} min={0.03} max={1} onCommit={(thickness) => set({ thickness })} />
      </Section>
      <PhotoSection room={room} surface={wall.id} title={`${wallFacing(room, index, project.site.north)}wand`} />
      <Section title="Einbauen"><AddOpening wall={wall.id} run={run} onSelect={onSelect} /></Section>
      <AddFurniture room={room} wall={wall.id} catalog={catalog} run={run} onSelect={onSelect} />
      <Section title="Oberfläche">
        <Select label="Diese Wand" value={wall.finish ? 'own' : 'room'} options={[['room', 'wie der Raum'], ['own', 'eigene']]} onChange={(v) => set({ finish: v === 'own' ? room.wallFinish : null })} />
        {wall.finish && <WallFinishFields value={wall.finish} onChange={(finish) => set({ finish })} />}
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
  const blocks = o.style === 'glass-block' ? glassBlockGrid(o) : null;
  const set = (args: object) => run('update_opening', { opening: o.id, ...args }), L = wallFrame(room, room.walls.findIndex((w) => w.id === o.wall)).length;
  return (
    <>
      <header><h2>{TITLE[o.type]}</h2><p>{room.name} · <code>{o.id}</code></p></header>
      <PhotoSection room={room} surface={o.id} title={TITLE[o.type]} />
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
          {o.type === 'window' && <Select label="Bauart" value={blocks ? 'glass-block' : 'flush'} options={[['flush', 'Flügelfenster'], ['glass-block', 'Glasbausteine']]} onChange={(style) => set({ style })} />}
          {blocks ? <p>Raster {blocks.columns} × {blocks.rows} · automatisch nach Öffnungsmaß</p> : <>
            <Select label="Flügel" value={String(o.leaves)} options={(o.type === 'door' ? [1, 2] : [1, 2, 3, 4, 5, 6]).map((n) => [String(n), String(n)])} onChange={(n) => set({ leaves: Number(n) })} />
            <Select label="Bänder" value={o.hinge} options={[['left', 'links'], ['right', 'rechts']]} onChange={(hinge) => set({ hinge })} />
          </>}
          {o.type === 'door' && <><Select label="Öffnet" value={o.swing} options={[['in', 'in den Raum'], ['out', 'nach außen']]} onChange={(swing) => set({ swing })} /><Num label="Geöffnet" value={o.open} unit="°" digits={0} step={5} min={0} max={120} onCommit={(open) => set({ open })} /><Color label="Türfarbe" value={o.color} onCommit={(color) => set({ color })} /></>}
          <Color label={blocks ? 'Fugen' : o.type === 'door' ? 'Zarge' : 'Rahmen'} value={o.frameColor} onCommit={(frameColor) => set({ frameColor })} />
        </Section>
      )}
      <button className="danger" onClick={() => run('delete_opening', { opening: o.id }).then(() => onSelect({ room: room.id, wall: o.wall }))}>{TITLE[o.type]} entfernen</button>
    </>
  );
}

function ParamField({ spec, value, onChange }: { spec: ParamSpec; value: ParamValue; onChange: (v: ParamValue) => Promise<unknown> }) {
  if ('min' in spec) return <Num label={spec.label} value={Number(value)} unit={spec.unit ?? ''} digits={spec.step === 1 ? 0 : 2} step={spec.step ?? 0.01} min={spec.min} max={spec.max} onCommit={onChange} />;
  if ('options' in spec) return <Select label={spec.label} value={String(value)} options={Object.entries(spec.options)} onChange={(v) => void onChange(v)} />;
  if ('color' in spec) return <Color label={spec.label} value={String(value)} onCommit={(v) => void onChange(v)} />;
  return <Check label={spec.label} value={!!value} onChange={(v) => void onChange(v)} />;
}

function FurniturePanel({ room, f, item, run, onSelect }: { room: Room; f: Furniture; item?: CatalogItem; run: Run; onSelect: (s: Selection) => void }) {
  const set = (args: object) => run('update_furniture', { furniture: f.id, ...args }), behind = wallBehind(room, f), L = behind ? wallFrame(room, behind.index).length : 0;
  return (
    <>
      <header><h2>{f.name}</h2><p>{room.name} · <code>{f.id}</code></p></header>
      {behind ? (
        <Section title="Lage an der Wand">
          <Num label="Von links" value={behind.offset} min={0} max={100} onCommit={(offset) => set({ offset })} />
          <Num label="Von rechts" value={round(L - behind.offset - f.size[0])} min={0} max={100} onCommit={(offsetRight) => set({ offsetRight })} />
          <Num label="Wandabstand" value={Math.max(0, behind.distance)} digits={3} step={0.005} min={0} max={20} onCommit={(distance) => set({ distance })} />
        </Section>
      ) : (
        <Section title="Lage im Raum">
          <Num label="Mitte x" value={f.position[0]} min={-500} max={500} onCommit={(x) => set({ at: [x, f.position[1]] })} />
          <Num label="Mitte y" value={f.position[1]} min={-500} max={500} onCommit={(y) => set({ at: [f.position[0], y] })} />
        </Section>
      )}
      <Section title="Aufstellung">
        <Num label="Drehung" value={f.rotation} unit="°" digits={0} step={15} min={-360} max={360} onCommit={(rotation) => set({ rotation })} />
        <Num label="Unterkante" value={f.elevation} min={0} max={20} onCommit={(elevation) => set({ elevation })} />
      </Section>
      <Section title="Modell">
        <p>{formatM(f.size[0])} × {formatM(f.size[1])} × {formatM(f.size[2])} m{typeof f.version === 'number' && `, Version ${f.version}`}</p>
        {Object.entries(item?.params ?? {}).map(([k, spec]) => <ParamField key={k} spec={spec} value={f.params?.[k] ?? spec.default} onChange={(v) => set({ params: { [k]: v } })} />)}
        {item?.versions && item.versions.length > 1 && <Select label="Version" value={String(f.version)} options={item.versions.map((v) => [String(v), v === item.version ? `${v} (neueste)` : String(v)])} onChange={(v) => set({ version: Number(v) })} />}
      </Section>
      <button className="danger" onClick={() => run('delete_furniture', { furniture: f.id }).then(() => onSelect({ room: room.id }))}>Möbel entfernen</button>
    </>
  );
}

function MarkerPanel({ project, room, m, catalog, run, onSelect }: { project: Project; room: Room; m: Marker; catalog: CatalogItem[]; run: Run; onSelect: (s: Selection) => void }) {
  const set = (args: object) => run('update_marker', { marker: m.id, ...args }), { on, furniture, near } = markerPlace(room, m), wall = on === 'wall' && near ? { ...near, id: room.walls[near.index].id, length: wallFrame(room, near.index).length } : null;
  const place = wall ? `An der ${wallFacing(room, wall.index, project.site.north)}wand` : on === 'ceiling' ? 'An der Decke' : on === 'floor' ? 'Auf dem Boden' : furniture ? `An oder auf „${getFurniture(project, furniture).furniture.name}“` : 'Frei im Raum';
  return (
    <>
      <header><h2>Markierung {markerNumber(m.id)}</h2><p>{room.name} · <code>{m.id}</code></p></header>
      <Section title="Was soll hierhin?">
        <Note label="Was soll hierhin?" value={m.note} placeholder="z. B. Stehlampe mit schwarzem Schirm" autoFocus={!m.note} onCommit={(note) => set({ note })} />
        <p>Ein verbundener Agent liest Stelle und Notiz. Sag ihm zum Beispiel: „Platziere die Gegenstände an den Markierungen.“</p>
      </Section>
      <Section title="Lage">
        <p>{place}</p>
        {wall ? (
          <>
            <Num label="Von links" value={round(wall.offset)} min={0} max={round(wall.length)} onCommit={(offset) => set({ wall: wall.id, offset })} />
            <Num label="Von rechts" value={round(wall.length - wall.offset)} min={0} max={round(wall.length)} onCommit={(v) => set({ wall: wall.id, offset: Math.max(0, round(wall.length - v)) })} />
          </>
        ) : (
          <>
            <Num label="x" value={m.position[0]} min={-500} max={500} onCommit={(x) => set({ at: [x, m.position[1]] })} />
            <Num label="y" value={m.position[1]} min={-500} max={500} onCommit={(y) => set({ at: [m.position[0], y] })} />
          </>
        )}
        <Num label="Höhe" value={m.height} min={0} max={20} onCommit={(height) => set({ height })} />
      </Section>
      <AddFurniture room={room} marker={m.id} catalog={catalog} run={run} onSelect={onSelect} />
      <button className="danger" onClick={() => run('delete_marker', { marker: m.id }).then(() => onSelect({ room: room.id }))}>Markierung entfernen</button>
    </>
  );
}
