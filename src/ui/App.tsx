import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveView, type CameraPose } from '../../shared/camera.ts';
import { formatM } from '../../shared/floorplan.ts';
import { signedArea, sunPosition } from '../../shared/geometry.ts';
import { markerNumber, type MarkerSpot } from '../../shared/markers.ts';
import { ApiError, call, connect, readScan, type CatalogItem, type Snapshot } from '../api.ts';
import { Engine, type RenderStatus } from '../render/engine.ts';
import { Dimensions } from './Dimensions.tsx';
import { EyeHeight } from './EyeHeight.tsx';
import { Inspector } from './Inspector.tsx';
import { Markers } from './Markers.tsx';
import { PhotoPanel } from './PhotoPanel.tsx';
import { Plan, type Selection } from './Plan.tsx';
import { PROJECTION } from '../../shared/furniture.ts';
import { isHome, type HomeScan, type Scan } from '../../shared/scan.ts';
import { ProjectMenu } from './ProjectMenu.tsx';
import { ScanPanel, scanCall, useScanPreview, type ScanDraft } from './ScanPanel.tsx';

type Mode = 'plan' | 'model' | 'room';
/** Wohin ein Scan soll: als weiterer Raum, als neues Projekt oder anstelle eines vorhandenen Raums. */
type ScanTarget = 'room' | 'project' | { replace: string };
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const clock = (h: number) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null), [online, setOnline] = useState(true), [mode, setMode] = useState<Mode>('room'), [selection, setSelection] = useState<Selection>({});
  const [status, setStatus] = useState<RenderStatus>({ mode: 'live', phase: 'idle', samples: 0, target: 0 }), [gpuError, setGpuError] = useState(''), [error, setError] = useState<{ text: string; hint?: string; info?: boolean } | null>(null), [agentOpen, setAgentOpen] = useState(false), [locked, setLocked] = useState(false), unlockedAt = useRef(-Infinity), [catalog, setCatalog] = useState<CatalogItem[]>([]), [marking, setMarking] = useState(false), [measuring, setMeasuring] = useState(() => localStorage.getItem('bemassung') !== 'aus'), [bare, setBare] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null), scanFile = useRef<HTMLInputElement>(null), scanTarget = useRef<ScanTarget>('room'), [draft, setDraft] = useState<ScanDraft | null>(null), engine = useRef<Engine | null>(null), ready = useRef<Promise<Engine> | null>(null), latest = useRef<Snapshot | null>(null), framed = useRef('');

  const run = useCallback(async (tool: string, args: object = {}) => {
    try {
      const r = await call(tool, args);
      setError(null);
      return r;
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e), hint: e instanceof ApiError ? e.hint : undefined });
      return null;
    }
  }, []);

  /** Setzt eine Markierung und öffnet sie, damit die Notiz gleich folgen kann. */
  const mark = useCallback(async (spot: MarkerSpot | null) => {
    if (!spot) return setError({ text: 'Hier ist kein Raum. Klicke auf Boden, Wand, Decke oder ein Möbel.' });
    const r = await run('add_marker', spot);
    if (!r) return;
    setMarking(false);
    setSelection({ room: r.changed[0], marker: r.changed[1] });
  }, [run]);

  useEffect(() => {
    const e = new Engine();
    engine.current = e;
    if (import.meta.env.DEV) Object.assign(window, { engine: e });
    e.onStatus = setStatus;
    e.onLock = (on) => { unlockedAt.current = on ? Infinity : performance.now(); setLocked(on); };
    e.onPick = (h, edit) => setSelection(h?.furniture ? { room: h.room, furniture: h.furniture } : h?.opening ? { room: h.room, opening: h.opening, at: h.at, edit } : h?.wall ? { room: h.room, wall: h.wall, at: h.at, edit } : h?.room ? { room: h.room, part: h.part, at: h.at, edit } : {});
    e.onMark = (spot) => void mark(spot);
    e.onMissing = (names) => setError({ text: `Das Modell fehlt oder lässt sich nicht laden: ${names.join(', ')}` });
    e.onPhotoError = (text) => setError({ text });
    ready.current = e.init(canvas.current!).then(() => e);
    const apply = (s: Snapshot) => {
      const first = framed.current !== s.project.id || (latest.current?.project.rooms.length === 0 && s.project.rooms.length > 0);
      if (latest.current && latest.current.project.id !== s.project.id) {
        // Anderes Projekt: alte Auswahl verwerfen und in der Raumansicht beginnen.
        setSelection({});
        setBare(false);
        setMode((m) => (m === 'model' ? 'room' : m));
      }
      latest.current = s;
      setSnap(s);
      // Erledigte Markierung abwählen, sonst träfe die Auswahl später eine neue mit derselben Nummer.
      setSelection((x) => (x.marker && !s.project.rooms.some((r) => r.markers.some((m) => m.id === x.marker)) ? { room: x.room } : x));
      void ready.current!.then(async (en) => {
        await en.setProject(s.project);
        if (first && s.project.rooms.length) { framed.current = s.project.id; en.setPose(resolveView(s.project, { view: 'room', aspect: en.aspect })); }
      }).catch((err) => { if (engine.current?.ready) setError({ text: err instanceof Error ? err.message : String(err) }); });
    };
    const link = connect({
      project: apply,
      assets: () => void call<{ assets: CatalogItem[] }>('list_assets').then((r) => setCatalog(r.assets), () => {}),
      online: setOnline,
      view: (pose: CameraPose) => { setMode(pose.inside ? 'room' : 'model'); void ready.current!.then((en) => en.setPose(pose)); },
      render: async (job) => { const en = await ready.current!; if (latest.current) await en.setProject(latest.current.project); return en.render(job); },
    });
    ready.current.then(() => link.setCanRender(true), (err) => setGpuError(err instanceof Error ? err.message : String(err)));
    return () => { link.close(); void ready.current?.then((en) => en.dispose(), () => {}); };
  }, []);

  const project = snap?.project, computing = status.phase === 'loading' || status.phase === 'compiling' || status.phase === 'rendering', canMark = !!project?.rooms.length && !computing && !draft && (mode === 'plan' || !gpuError), canMeasure = canMark && mode !== 'plan';
  const toggleMeasuring = useCallback(() => {
    setMeasuring((on) => !on);
    // Beim Wiedereinschalten soll kein Eingabefeld den Fokus an sich ziehen.
    setSelection((x) => (x.edit ? { ...x, edit: false } : x));
  }, []);
  useEffect(() => {
    if (engine.current) engine.current.measuring = measuring;
    localStorage.setItem('bemassung', measuring ? 'an' : 'aus');
  }, [measuring]);
  useEffect(() => { if (engine.current) engine.current.marking = marking; }, [marking]);

  const canBare = !!project && !computing && !draft && (bare || project.rooms.some((r) => r.furniture.some((f) => f.asset !== PROJECTION)));
  const toggleBare = useCallback(() => {
    setBare((on) => !on);
    // Ein unsichtbares Möbel soll nicht ausgewählt bleiben, sonst träfe es die Entf-Taste.
    setSelection((x) => (x.furniture ? { room: x.room } : x));
  }, []);
  useEffect(() => { engine.current?.setBare(bare); }, [bare]);
  // Wer ein Möbel in der Liste wählt oder neu aufstellt, will es sehen.
  useEffect(() => { if (selection.furniture) setBare(false); }, [selection.furniture]);
  const planned = useMemo(() => (project && bare ? { ...project, rooms: project.rooms.map((r) => ({ ...r, furniture: r.furniture.filter((f) => f.asset === PROJECTION) })) } : project), [project, bare]);

  const fitting = draft && draft.project === project?.id ? draft : null, preview = useScanPreview(project, fitting, catalog);
  // Raum gelöscht oder anderes Projekt geöffnet: Der Vergleich hat kein Ziel mehr.
  useEffect(() => { if (draft && project && !preview) setDraft(null); }, [draft, project, preview]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches('input, select, textarea')) return;
      if (e.key === 'Escape' && draft) return setDraft(null);
      // Solange ein Scan zur Ansicht liegt, soll keine Taste den Raum darunter ändern.
      if (draft) return;
      if (e.key === 'Escape' && marking) return setMarking(false);
      if (e.key.toLowerCase() === 'm' && !e.metaKey && !e.ctrlKey && !e.altKey && canMark && !document.querySelector('dialog[open]')) { e.preventDefault(); setMarking((on) => !on); }
      if (e.key.toLowerCase() === 'b' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && canMeasure && !document.querySelector('dialog[open]')) { e.preventDefault(); toggleMeasuring(); }
      if (e.key.toLowerCase() === 'n' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && canBare && !document.querySelector('dialog[open]')) { e.preventDefault(); toggleBare(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void run(e.shiftKey ? 'redo' : 'undo'); }
      // Das Esc, das die eingefangene Maus freigibt, soll die Auswahl nicht aufheben.
      if (e.key === 'Escape' && e.timeStamp - unlockedAt.current > 300) setSelection({});
      if ((e.key === 'Delete' || e.key === 'Backspace') && selection.opening) { e.preventDefault(); void run('delete_opening', { opening: selection.opening }).then(() => setSelection({})); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selection.furniture) { e.preventDefault(); void run('delete_furniture', { furniture: selection.furniture }).then(() => setSelection({ room: selection.room })); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selection.marker) { e.preventDefault(); void run('delete_marker', { marker: selection.marker }).then(() => setSelection({ room: selection.room })); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [run, draft, selection, marking, canMark, canMeasure, toggleMeasuring, canBare, toggleBare]);

  /** Datei der iPhone-App "Raumscan" wählen. */
  const chooseScan = (target: ScanTarget) => { scanTarget.current = target; scanFile.current?.click(); };
  /** Was beim Zusammensetzen einer Wohnung zu prüfen ist, sieht man dem Grundriss nicht an. */
  const showHome = (r: { notes: string[]; warnings: string[] }) => {
    setMode('plan');
    setSelection({});
    setError({ text: 'Die Wohnung ist übernommen. Bitte prüfen:', hint: [...r.notes, ...r.warnings].join('\n'), info: true });
  };
  const openScan = async (file: File) => {
    const target = scanTarget.current;
    let scan: Scan | HomeScan;
    try { scan = await readScan(file); } catch (e) { return setError({ text: `„${file.name}“: ${e instanceof Error ? e.message : String(e)}`, hint: e instanceof ApiError ? e.hint : undefined }); }
    setError(null);
    if (typeof target === 'object' && project) {
      setMarking(false);
      setMode('plan');
      // Aus einer Wohnung zuerst den gleichnamigen Raum vorschlagen, wechseln geht in der Vorschau.
      const scans = isHome(scan) ? scan.rooms.map((r) => r.scan) : [scan], name = project.rooms.find((r) => r.id === target.replace)?.name;
      return setDraft({ project: project.id, room: target.replace, scans, scan: scans.find((s) => s.name === name) ?? scans[0], turn: 0, openings: 'scan' });
    }
    if (target === 'project') {
      // Raum oder Wohnung geben dem Projekt den Namen, umbenennen geht im Projektmenü.
      const r = await run('create_project', { name: scan.name, scan });
      if (!r) return;
      setDraft(null);
      if (isHome(scan)) showHome(r); else setSelection({ room: r.changed[0] });
      return;
    }
    const r = isHome(scan) ? await run('import_home', { scan }) : await run('import_scan', scan);
    if (!r) return;
    if (isHome(scan)) return showHome(r);
    setMode('plan');
    setSelection({ room: r.changed[0] });
  };

  const applyScan = async () => {
    if (!draft) return;
    const c = scanCall(draft);
    if (await run(c.command, c.args)) { setSelection({ room: draft.room }); setDraft(null); }
  };

  const go = (m: Mode, room = selection.room) => {
    setMode(m);
    if (m !== 'plan' && project?.rooms.length) engine.current?.setPose(resolveView(project, { ...(m === 'room' ? { view: 'room', room } : { view: 'overview' }), aspect: engine.current.aspect }));
  };
  const day = project?.daylight, sun = project && day ? sunPosition(project.site.latitude, day.month, day.day, day.hour) : null;
  const save = async () => {
    const e = engine.current;
    if (!project?.rooms.length || !e) return;
    const download = (href: string) => Object.assign(document.createElement('a'), { href, download: `${project.id}.png` }).click();
    // Ein fertiges Foto wird übernommen, sonst eigens eines gerendert.
    const photo = await e.photoImage();
    if (photo) {
      const url = URL.createObjectURL(photo);
      download(url);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return;
    }
    // Genau der Bildausschnitt, der gerade zu sehen ist.
    const { position, target, fov } = e.pose, long = 1920, size = e.aspect > 1 ? [long, long / e.aspect] : [long * e.aspect, long];
    const r = await run('render_view', { view: 'custom', position, target, fov, width: Math.round(size[0]), height: Math.round(size[1]), quality: 'photo', furniture: !bare });
    if (r?.image) download(`data:image/png;base64,${r.image.data}`);
  };

  return (
    <div className="app">
      <aside className="left">
        <div className="brand">{project ? <ProjectMenu id={project.id} name={project.name} run={run} onScan={() => chooseScan('project')} /> : <b>Raumplaner</b>}<span className={online ? 'dot' : 'dot off'} title={online ? 'Verbunden' : 'Keine Verbindung zum Server'} /></div>
        <nav aria-label="Räume">
          {project?.rooms.map((r) => (
            <div key={r.id} className={selection.room === r.id ? 'room on' : 'room'}>
              <button onClick={() => { setSelection({ room: r.id }); if (mode === 'room' && !computing) go('room', r.id); }}><span>{r.name}</span><i>{formatM(Math.abs(signedArea(r.points)))} m²</i></button>
              {selection.room === r.id && r.openings.length + r.furniture.length + r.markers.length > 0 && <ul>{r.openings.map((o) => <li key={o.id}><button className={selection.opening === o.id ? 'on' : ''} onClick={() => setSelection({ room: r.id, opening: o.id })}>{o.type === 'door' ? 'Tür' : o.type === 'window' ? 'Fenster' : 'Durchgang'}<i>{formatM(o.width)} × {formatM(o.height)}</i></button></li>)}{r.furniture.map((f) => <li key={f.id}><button className={selection.furniture === f.id ? 'on' : ''} onClick={() => setSelection({ room: r.id, furniture: f.id })}><span>{f.name}</span><i>{formatM(f.size[0])} × {formatM(f.size[2])}</i></button></li>)}{r.markers.map((m) => <li key={m.id}><button className={selection.marker === m.id ? 'on' : ''} onClick={() => setSelection({ room: r.id, marker: m.id })}><span>Markierung {markerNumber(m.id)}</span><i className="note">{m.note}</i></button></li>)}</ul>}
            </div>
          ))}
          <button className="add" disabled={!!draft} onClick={() => setSelection({})}>Raum hinzufügen</button>
          <button className="add" disabled={!project || !!draft} onClick={() => chooseScan('room')}>Scan importieren</button>
          <input ref={scanFile} type="file" accept=".raumscan,.json,application/json" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void openScan(file); }} />
        </nav>
        {day && (
          <div className="light">
            <h3>Tageslicht</h3>
            <label><span>Uhrzeit<i>{clock(day.hour)}</i></span><Slider min={4} max={22} step={0.25} value={day.hour} label="Uhrzeit" onCommit={(hour) => run('set_daylight', { hour })} /></label>
            <label><span>Bewölkung<i>{Math.round(day.clouds * 100)} %</i></span><Slider min={0} max={1} step={0.05} value={day.clouds} label="Bewölkung" onCommit={(clouds) => run('set_daylight', { clouds })} /></label>
            <label><span>Monat</span><select value={day.month} onChange={(e) => run('set_daylight', { month: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
            <p>{sun && sun.elevation > 0 ? `Sonne ${Math.round(sun.elevation)}° über dem Horizont` : 'Sonne unter dem Horizont'}</p>
          </div>
        )}
        <button className="agent" onClick={() => setAgentOpen(true)}>Agent verbinden</button>
      </aside>

      <main>
        <canvas ref={canvas} className={marking ? 'marking' : ''} tabIndex={0} aria-label="3D-Ansicht" />
        {mode !== 'plan' && project && engine.current && !gpuError && (status.mode === 'live' || marking) && <Markers engine={engine.current} project={project} selection={selection} onSelect={setSelection} />}
        {mode !== 'plan' && project && engine.current && !gpuError && status.mode === 'live' && measuring && !marking && <Dimensions engine={engine.current} project={project} selection={selection} locked={locked} onCommand={(c) => run(c.command, c.args as object)} />}
        {preview && <Plan project={preview.project} selection={{}} marking={false} ghost={preview.ghost} onMark={() => {}} onSelect={() => {}} onCommand={async () => {}} />}
        {mode === 'plan' && planned && !preview && <Plan project={planned} selection={selection} marking={marking} onMark={mark} onSelect={setSelection} onCommand={(c) => run(c.command, c.args as object)} />}
        {project && !project.rooms.length && mode !== 'plan' && <div className="empty"><h1>Noch kein Raum</h1><p>Lege rechts den ersten Raum an oder lass einen Agenten nach deinen Maßen modellieren.</p></div>}
        {gpuError && mode !== 'plan' && <div className="empty"><h1>3D-Ansicht nicht verfügbar</h1><p>{gpuError} Der Grundriss funktioniert trotzdem. Für das Bild wird Chrome, Edge oder Safari 26 benötigt.</p></div>}
        <div className="top">
        <div className="bar" role="tablist" aria-label="Ansicht">
          {([['room', 'Raum'], ['model', 'Modell'], ['plan', 'Grundriss']] as [Mode, string][]).map(([m, t]) => <button key={m} role="tab" aria-selected={mode === m} disabled={computing || !!draft} onClick={() => go(m)}>{t}</button>)}
        </div>
        <div className="tools">
          <button className="mark" aria-pressed={marking} disabled={!canMark} aria-keyshortcuts="M" title="Zeigt einem Agenten, wo etwas hinsoll" onClick={() => setMarking(!marking)}>Markierung setzen (M)</button>
          <button className="measure" aria-pressed={measuring} disabled={!canMeasure} aria-keyshortcuts="B" title={mode === 'plan' ? 'Nur in der 3D-Ansicht' : 'Zeigt die Maße der angeschauten Fläche und macht sie änderbar'} onClick={toggleMeasuring}>Bemaßung (B)</button>
          <button className="bare" aria-pressed={bare} disabled={!canBare} aria-keyshortcuts="N" title={canBare || computing ? 'Blendet alle Möbel aus' : 'Noch keine Möbel aufgestellt'} onClick={toggleBare}>Nackter Raum (N)</button>
          <button disabled={!snap?.history.canUndo || !!draft} onClick={() => run('undo')}>Rückgängig</button>
          <button disabled={!snap?.history.canRedo || !!draft} onClick={() => run('redo')}>Wiederholen</button>
          <button disabled={!project?.rooms.length || status.phase === 'job' || computing || !!draft} onClick={save}>Bild speichern</button>
        </div>
        {marking && <div className="hint-bar" role="status">{mode === 'plan' ? 'Klicke im Grundriss auf die Stelle, an die etwas hinsoll.' : 'Klicke auf Boden, Wand, Decke oder ein Möbel.'} Esc bricht ab.</div>}
        </div>
        {mode !== 'plan' && !!project?.rooms.length && !gpuError && <PhotoPanel s={status} inside={mode === 'room'} locked={locked} measuring={measuring} eyeHeight={engine.current && <EyeHeight engine={engine.current} />} estimate={(q) => engine.current?.photoSeconds(q) ?? 0} onStart={(q) => engine.current?.startPhoto(q)} onCancel={() => engine.current?.cancelPhoto()} />}
        {locked && <div className="crosshair" aria-hidden="true" />}
        {error && <div className={error.info ? 'toast info' : 'toast'} role={error.info ? 'status' : 'alert'}><p>{error.text}</p>{error.hint && <p className="hint">{error.hint}</p>}<button aria-label="Meldung schließen" onClick={() => setError(null)}>×</button></div>}
      </main>

      <aside className="right">{fitting && preview && project ? <ScanPanel project={project} draft={fitting} preview={preview} onChange={setDraft} onApply={applyScan} onCancel={() => setDraft(null)} /> : project && <Inspector project={project} catalog={catalog} selection={selection} run={run} onSelect={setSelection} onScan={(replace) => chooseScan({ replace })} />}</aside>
      {agentOpen && <AgentDialog onClose={() => setAgentOpen(false)} />}
    </div>
  );
}

function Slider({ value, label, onCommit, ...p }: { value: number; label: string; min: number; max: number; step: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (v === value) return;
    const t = setTimeout(() => onCommit(v), 180);
    return () => clearTimeout(t);
  }, [v]);
  return <input type="range" aria-label={label} value={v} {...p} onChange={(e) => setV(Number(e.target.value))} />;
}

const CLIENTS: [string, (url: string) => string][] = [
  ['Claude Code', (url) => `claude mcp add --transport http roomplanner ${url}`],
  ['Codex', (url) => `codex mcp add roomplanner --url ${url}`],
  ['Antigravity', (url) => `agy mcp add --type http roomplanner ${url}`],
];

function AgentDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), url = `${location.origin}/mcp`, [copied, setCopied] = useState('');
  useEffect(() => ref.current?.showModal(), []);
  // Nach kurzer Bestätigung wieder das Kopieren-Symbol zeigen.
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <dialog ref={ref} aria-labelledby="agent-title" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2 id="agent-title">Agent verbinden</h2>
      <p>Jeder MCP-fähige Agent kann alles, was du hier von Hand machst. Führe den passenden Befehl einmal im Terminal aus:</p>
      {CLIENTS.map(([name, command]) => (
        <section key={name} className="client">
          <h3>{name}</h3>
          <div className="command">
            <pre>{command(url)}</pre>
            <button className={copied === name ? 'copy done' : 'copy'} title={copied === name ? 'Kopiert' : 'Kopieren'} aria-label={`Befehl für ${name} kopieren`} onClick={() => navigator.clipboard.writeText(command(url)).then(() => setCopied(name))}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {copied === name ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" /></>}
              </svg>
            </button>
          </div>
        </section>
      ))}
      <span className="sr" role="status">{copied && `Befehl für ${copied} kopiert`}</span>
      <p className="small">Andere Clients: MCP unter <code>{url}</code>, REST unter <code>/api/openapi.json</code>, Anleitung unter <code>/llms.txt</code>.</p>
      <div className="row end"><button className="primary" onClick={() => ref.current?.close()}>Schließen</button></div>
    </dialog>
  );
}
