import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

interface Entry { id: string; name: string; rooms: number }
type Ask = 'create' | 'rename' | 'delete';
type Run = (tool: string, args?: object) => Promise<any>;

const roomCount = (n: number) => (n === 1 ? '1 Raum' : `${n} Räume`);

/** Projektname als Menü: wechseln, anlegen, umbenennen, duplizieren, löschen. */
export function ProjectMenu({ id, name, run, onScan }: { id: string; name: string; run: Run; onScan: () => void }) {
  const [open, setOpen] = useState(false), [list, setList] = useState<Entry[]>([]), [ask, setAsk] = useState<Ask | null>(null);
  const box = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);

  // Beim Öffnen laden und auffrischen, falls ein Agent währenddessen Projekte ändert.
  useEffect(() => {
    if (!open) return;
    let stale = false;
    void run('list_projects').then((r) => { if (r && !stale) setList([...r.projects].sort((a: Entry, b: Entry) => a.name.localeCompare(b.name, 'de', { numeric: true }))); });
    return () => { stale = true; };
  }, [open, id, name, run]);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector('button')?.focus();
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [open, list]);

  const close = () => { setOpen(false); trigger.current?.focus(); };
  const act = (tool: string, args: object) => { close(); void run(tool, args); };
  const keys = (e: KeyboardEvent) => {
    // Tasten gelten nur dem Menü, nicht der Auswahl im Raum.
    e.stopPropagation();
    if (e.key === 'Escape') return close();
    if (e.key === 'Tab') return setOpen(false);
    const items = [...box.current!.querySelectorAll('button')], at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); items[to].focus(); }
  };

  return (
    <>
      <button ref={trigger} className="project" aria-haspopup="menu" aria-expanded={open} title="Projekt wechseln oder verwalten" onClick={() => setOpen(!open)}>
        <span>{name}</span>
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
      </button>
      {open && (
        <div ref={box} className="menu" role="menu" aria-label="Projekte" onKeyDown={keys}>
          <div className="list">
            {list.map((p) => (
              <button key={p.id} role="menuitemradio" aria-checked={p.id === id} title={p.name} onClick={() => (p.id === id ? close() : act('open_project', { id: p.id }))}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{p.id === id && <path d="M3 8.5l3.2 3.2L13 5" />}</svg>
                <span className="name">{p.name}</span><i>{roomCount(p.rooms)}</i>
              </button>
            ))}
          </div>
          <hr />
          <button role="menuitem" onClick={() => { setOpen(false); setAsk('create'); }}>Neues Projekt …</button>
          <button role="menuitem" title="Legt aus einer Datei der iPhone-App Raumscan ein Projekt mit den gescannten Räumen an" onClick={() => { close(); onScan(); }}>Neues Projekt aus Scan …</button>
          <button role="menuitem" onClick={() => { setOpen(false); setAsk('rename'); }}>Umbenennen …</button>
          <button role="menuitem" onClick={() => act('duplicate_project', { id })}>Duplizieren</button>
          <button role="menuitem" className="remove" onClick={() => { setOpen(false); setAsk('delete'); }}>Löschen …</button>
        </div>
      )}
      {ask && <ProjectDialog ask={ask} id={id} name={name} run={run} onClose={() => { setAsk(null); trigger.current?.focus(); }} />}
    </>
  );
}

function ProjectDialog({ ask, id, name, run, onClose }: { ask: Ask; id: string; name: string; run: Run; onClose: () => void }) {
  // Das Projekt beim Öffnen des Dialogs gilt, auch wenn ein Agent inzwischen wechselt.
  const ref = useRef<HTMLDialogElement>(null), [target] = useState({ id, name }), [text, setText] = useState(ask === 'rename' ? name : '');
  useEffect(() => ref.current?.showModal(), []);
  const switched = ask === 'rename' && target.id !== id;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (ask === 'delete') void run('delete_project', { id: target.id });
    else if (!value || switched) return;
    else if (ask === 'create') void run('create_project', { name: value });
    else if (value !== target.name) void run('rename_project', { name: value });
    ref.current?.close();
  };
  return (
    <dialog ref={ref} className="small-dialog" aria-labelledby="project-title" onClose={onClose} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <form onSubmit={submit}>
        <h2 id="project-title">{ask === 'create' ? 'Neues Projekt' : ask === 'rename' ? 'Projekt umbenennen' : `„${target.name}“ löschen?`}</h2>
        {ask === 'delete'
          ? <p>Das Projekt verschwindet aus der Liste. „Rückgängig“ holt es nicht zurück, die Datei bleibt aber im Datenordner unter <code>geloescht</code> erhalten.</p>
          : <p><label>Name<input autoFocus value={text} maxLength={80} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} /></label></p>}
        {switched && <p>Inzwischen ist ein anderes Projekt geöffnet. Bitte den Dialog schließen und neu beginnen.</p>}
        <div className="row end">
          <button type="button" autoFocus={ask === 'delete'} onClick={() => ref.current?.close()}>Abbrechen</button>
          <button type="submit" className={ask === 'delete' ? 'destroy' : 'primary'} disabled={ask !== 'delete' && (!text.trim() || switched)}>{ask === 'create' ? 'Anlegen' : ask === 'rename' ? 'Umbenennen' : 'Löschen'}</button>
        </div>
      </form>
    </dialog>
  );
}
