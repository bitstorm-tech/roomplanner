import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.ts';

let dir: string, store: Store;
const names = async () => (await store.list()).map((p) => p.name).sort();
const room = (name: string) => store.run([{ command: 'create_room', args: { name, size: { width: 4, depth: 3 } } }]);

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'raumplaner-'));
  store = new Store(dir);
  await store.init();
});
afterEach(() => fs.rm(dir, { recursive: true }));

describe('Projekte', () => {
  it('dupliziert mit Inhalt und trennt Kopie und Original', async () => {
    await room('Bad');
    const original = store.project.id;
    await store.duplicate();
    expect(store.project.name).toBe('Meine Wohnung (Kopie)');
    expect(store.project.rooms).toHaveLength(1);
    expect(store.history.canUndo).toBe(false);
    await room('Flur');
    await store.duplicate(original);
    expect(store.project.name).toBe('Meine Wohnung (Kopie 2)');
    expect(store.project.rooms).toHaveLength(1);
  });

  it('löscht in den Unterordner und öffnet ein anderes Projekt', async () => {
    await store.create('Ferienhaus');
    const file = await store.delete('ferienhaus');
    expect(await names()).toEqual(['Meine Wohnung']);
    expect(store.project.name).toBe('Meine Wohnung');
    expect(JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')).name).toBe('Ferienhaus');
  });

  it('legt nach dem Löschen des letzten Projekts ein leeres an', async () => {
    await room('Bad');
    await store.delete(store.project.id);
    expect(store.project.rooms).toHaveLength(0);
    expect(await names()).toEqual(['Meine Wohnung']);
  });

  it('meldet unbekannte Projekte und lässt alles unverändert', async () => {
    await expect(store.delete('gibt-es-nicht')).rejects.toMatchObject({ code: 'project_not_found' });
    await expect(store.delete('../fremd')).rejects.toMatchObject({ code: 'project_not_found' });
    expect(await names()).toEqual(['Meine Wohnung']);
  });

  it('öffnet nach einem Neustart das zuletzt geöffnete Projekt', async () => {
    await store.create('Ferienhaus');
    await room('Bad');
    await store.open('meine-wohnung');
    const again = new Store(dir);
    await again.init();
    expect(again.project.id).toBe('meine-wohnung');
  });

  it('behält den Verlauf, wenn das geöffnete Projekt erneut geöffnet wird', async () => {
    await room('Bad');
    await store.open(store.project.id);
    expect(store.history.canUndo).toBe(true);
  });
});
