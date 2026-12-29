# Hinweise für AI-Agents

## Git

- Prüfe zu Beginn den aktuellen Arbeitsstand mit `git status --short --branch` und die letzten Änderungen mit `git log -3 --oneline`. Erhalte vorhandene Arbeiten des Projektinhabers.
- Lege für jede Änderung, egal wie klein sie ist, vor Arbeitsbeginn einen eigenen Git-Worktree unter `.worktrees/` im Stammverzeichnis des Haupt-Checkouts an. Aktualisiere vor jedem neuen Worktree den lokalen Branch `main` im Haupt-Checkout mit `git fetch origin` und anschließend `git merge --ff-only origin/main`. Erstelle erst danach den Worktree mit `git worktree add -b <name> .worktrees/<name> origin/main`. Der Haupt-Checkout bleibt auf `main`.
- Prüfe Änderungen und Tests. Erstelle nach Abschluss einer Aufgabe einen Commit mit den zugehörigen Dateien. Lass fremde Änderungen aus. Du darfst den Commit in diesem Projekt ohne weitere Rückfrage direkt nach `main` pushen.
- Vor jedem Push müssen `bun run typecheck` und `bun test` fehlerfrei durchlaufen.
- Schreibe aussagekräftige Commit-Nachrichten auf Deutsch.
- Kein Force-Push auf `main`. Wurde der Push abgelehnt, zuerst die Änderungen von `origin/main` übernehmen.
- Das Repository ist öffentlich: keine Zugangsdaten und keine Daten aus `data/`.
