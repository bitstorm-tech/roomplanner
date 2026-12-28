/** Prüft gebündelte Modelle von der Standardeingabe und schreibt je Modell eine Zeile JSON. Läuft als eigener Prozess, siehe models.ts. */
import { modelProblems } from '../src/render/kit.ts';

for (const { id, code } of (await Bun.stdin.json()) as { id: string; code: string }[]) {
  let problems: string[];
  try {
    problems = modelProblems((await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default);
  } catch (e) {
    problems = [`Die Datei lässt sich nicht laden: ${e instanceof Error ? e.message : String(e)}`];
  }
  await Bun.write(Bun.stdout, `${JSON.stringify({ id, problems })}\n`);
}
process.exit(0);
