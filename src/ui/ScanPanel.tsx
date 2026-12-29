import { useMemo } from 'react';
import type { Project, Vec2 } from '../../shared/model.ts';
import type { AssetLookup } from '../../shared/assets.ts';
import { CommandError, execute, validate } from '../../shared/commands.ts';
import { formatM } from '../../shared/floorplan.ts';
import { signedArea, wallFacing, wallFrame } from '../../shared/geometry.ts';
import { fitScan, type Scan } from '../../shared/scan.ts';
import type { CatalogItem } from '../api.ts';
import { Section, Select } from './fields.tsx';

/** Ein Scan, der gerade auf einen Raum gelegt, aber noch nicht übernommen ist. */
export interface ScanDraft { project: string; room: string; /** Alle Räume der Datei, scan ist der gewählte. */ scans: Scan[]; scan: Scan; turn: number; openings: 'scan' | 'keep' }

export const scanCall = ({ room, scan, turn, openings }: ScanDraft) => ({ command: 'replace_with_scan', args: { room, scan, turn, openings } });

/** Für den Grundriss genügen Name und Maße. Bei der Vorwand sind das ihre einstellbaren Werte. */
const previewAssets = (catalog: CatalogItem[]): AssetLookup => ({
  choose(id, { params }) {
    const item = catalog.find((m) => m.id === id);
    if (!item) throw new CommandError('asset_not_found', `Das Modell "${id}" fehlt im Katalog.`);
    const of = (key: 'width' | 'depth' | 'height') => (typeof params?.[key] === 'number' ? params[key] : item.size[key]);
    return { asset: id, version: item.version ?? '', name: item.name, size: [of('width'), of('depth'), of('height')] };
  },
  current: () => null,
});

/** Rechnet das Ergebnis im Browser vor, mit demselben Befehl wie danach auf dem Server. */
export function useScanPreview(project: Project | undefined, draft: ScanDraft | null, catalog: CatalogItem[]) {
  return useMemo(() => {
    const room = draft && project?.rooms.find((r) => r.id === draft.room);
    if (!project || !room) return null;
    try {
      const r = execute(project, [scanCall(draft)], previewAssets(catalog)), known = new Set(validate(project));
      return { project: r.project, notes: [...r.warnings.filter((w) => !known.has(w)), ...r.notes], error: '', ghost: { points: room.points, bad: false } };
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      // Trotzdem zeigen, wo der Scan läge.
      let points: Vec2[] = room.points;
      try { points = fitScan(project, room, draft.scan, draft.turn).points; } catch { /* unlesbare Datei, die Meldung genügt */ }
      return { project, notes: [], error: e.message, ghost: { points, bad: true } };
    }
  }, [project, draft, catalog]);
}

export function ScanPanel({ project, draft, preview, onChange, onApply, onCancel }: { project: Project; draft: ScanDraft; preview: NonNullable<ReturnType<typeof useScanPreview>>; onChange: (d: ScanDraft) => void; onApply: () => void; onCancel: () => void }) {
  const old = project.rooms.find((r) => r.id === draft.room)!, next = preview.project.rooms.find((r) => r.id === draft.room)!;
  const area = (points: Vec2[]) => `${formatM(Math.abs(signedArea(points)))} m²`;
  const before = new Map(old.walls.map((w, i) => [w.id, wallFrame(old, i).length]));
  return (
    <>
      <header><h2>Durch Scan ersetzen</h2><p>{old.name}</p></header>
      {draft.scans.length > 1 && (
        <Section title="Raum aus der Datei">
          <Select label="Raum" value={String(draft.scans.indexOf(draft.scan))} options={draft.scans.map((s, i): [string, string] => [String(i), s.name])} onChange={(v) => onChange({ ...draft, scan: draft.scans[Number(v)], turn: 0 })} />
        </Section>
      )}
      <Section title="Lage">
        {preview.error ? <><p role="alert" className="scan-error">{preview.error}</p><p>Gestrichelt ist der Scan in dieser Lage. Drehe ihn weiter.</p></> : <p>Gestrichelt ist der bisherige Umriss. Liegt der Scan falsch herum, drehe ihn.</p>}
        <button onClick={() => onChange({ ...draft, turn: (draft.turn + 1) % 4 })}>Um 90° drehen</button>
      </Section>
      <Section title="Türen und Fenster">
        <Select label="Maße" value={draft.openings} options={[['scan', 'aus dem Scan'], ['keep', 'wie bisher']]} onChange={(v) => onChange({ ...draft, openings: v as ScanDraft['openings'] })} />
      </Section>
      {!preview.error && (
        <Section title="Änderungen">
          <table className="changes">
            <thead><tr><th scope="col">Wand</th><th scope="col">bisher</th><th scope="col">neu</th></tr></thead>
            <tbody>
              {next.walls.map((w, i) => <tr key={w.id}><th scope="row">{wallFacing(next, i, project.site.north)} <i>{w.id.split('.')[1]}</i></th><td>{before.has(w.id) ? formatM(before.get(w.id)!) : 'fehlte'}</td><td>{formatM(wallFrame(next, i).length)}</td></tr>)}
              <tr><th scope="row">Höhe</th><td>{formatM(old.height)}</td><td>{formatM(next.height)}</td></tr>
              <tr><th scope="row">Fläche</th><td>{area(old.points)}</td><td>{area(next.points)}</td></tr>
            </tbody>
          </table>
        </Section>
      )}
      {preview.notes.length > 0 && <Section title="Hinweise">{preview.notes.map((n) => <p key={n}>{n}</p>)}</Section>}
      <div className="row scan-actions"><button onClick={onCancel}>Abbrechen</button><button className="primary" disabled={!!preview.error} onClick={onApply}>Übernehmen</button></div>
    </>
  );
}
