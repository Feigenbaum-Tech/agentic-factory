# 10 Welche Befehle gibt es?

Danach findest du zu jeder Aufgabe den passenden Skill oder Befehl.

*Gilt für Version 3.2.0.*

| Du siehst | Das ist | Du rufst es auf |
|---|---|---|
| `/create-plan` | ein [Skill](#skills) | in Claude Code, geöffnet im Ordner der werkbank |
| `agentic-factory …` | ein [Befehl der Factory](#agentic-factory) | im Terminal |
| `bun .agentic-factory/bin/…` | ein [Skript der werkbank](#skripte-der-werkbank) | im Terminal, im Ordner der werkbank |

`<slug>` steht für den Namen des Tasks, zum Beispiel `60-order-export`.

## Skills

Hinter den meisten Skills nennst du den Task, zum Beispiel `/create-plan 60-order-export`.

### Planen

Wann du welchen brauchst, zeigt [Seite 5](05-planen.md).

| Skill | Was er tut |
|---|---|
| `/create-task` | speichert ein Ticket im Wortlaut als neuen Task |
| `/create-research-questions` | schreibt auf, was am Code zu klären ist |
| `/create-research` | beschreibt, wie der Code heute arbeitet |
| `/create-design-discussion` | stellt die offenen Entscheidungen mit Optionen und Empfehlung zusammen |
| `/create-prd` | schreibt mit dir Problem, Nutzen und Anforderungen auf |
| `/create-tech-design` | entwirft die technische Lösung |
| `/create-structure-outline` | gliedert die Umsetzung kurz in Phasen |
| `/create-plan` | schreibt den ausführlichen Plan in Phasen |
| `/iterate-research-questions`, `/iterate-research`, `/iterate-design-discussion`, `/iterate-prd`, `/iterate-tech-design`, `/iterate-structure-outline`, `/iterate-plan` | ändern das vorhandene Dokument |
| `/review-artifact-comments` | arbeitet deine Kommentare zu einem Dokument ab |

Einzelheiten: [Task Status](../README.md#task-status)

### Umsetzen ohne Factory

Die Factory erledigt diese Schritte selbst. Du brauchst die Skills, wenn du einen Task von Hand umsetzt: Lege mit `worktree.ts` je Code-Repo einen Worktree an und öffne mit `task.ts start` die Session, beide stehen [unten](#skripte-der-werkbank).

| Skill | Was er tut |
|---|---|
| `/implement-plan` | setzt den Plan Phase für Phase um und wartet nach jeder auf dich, außer du nennst mehrere auf einmal |
| `/implement-outline` | dasselbe mit einer Outline |
| `/iterate-implementation` | bessert den umgesetzten Code nach |
| `/ci-commit` | committet die Änderungen, die du freigibst |
| `/review-implementation` | prüft den ganzen Diff des Tasks und korrigiert Mängel einmal |
| `/describe-pr` | schreibt den Text für den PR und öffnet ihn, wenn du es erlaubst |

Einzelheiten: [Two Kinds of Sessions](../README.md#two-kinds-of-sessions), [Review Before the Pull Request](../README.md#review-before-the-pull-request)

### Abnahme planen und durchführen

| Skill | Was er tut |
|---|---|
| `/create-test-plan` | schreibt Testfälle für die Abnahme und überträgt sie nach Zephyr |
| `/run-acceptance` | führt dich Schritt für Schritt durch die übertragenen Testfälle und hält die Ergebnisse fest |

Einzelheiten: [BA Test Flow](../README.md#ba-test-flow)

### Wissen, Einrichten und Hilfe

| Skill | Was er tut |
|---|---|
| `/okf-generate` | schreibt [Wissen](02-werkbank.md#wissen-liegt-neben-den-tasks) auf und prüft es |
| `/okf-consume` | beantwortet Fragen aus dem Wissen und nennt die Quellen |
| `/setup` | schlägt Regeln für dein Projekt vor und [schließt das Ticketsystem an](03-einrichten.md#5-ticketsystem-anschließen) |
| `/configure-workspaces` | prüft und ändert die Einstellungen für Worktrees |
| `/setup-worktree` | legt einen Worktree in einem einzelnen Repo an. In der werkbank nimmst du `worktree.ts` |
| `/use-task` | ordnet die offene Session einem Task zu, damit `task.ts list` sie dort zeigt |
| `/show-me` | erklärt das aktuelle Thema mit Diagrammen und Skizzen |

Einzelheiten: [Knowledge Skills](../README.md#knowledge-skills), [Session Names and Task Links](../README.md#session-names-and-task-links)

## agentic-factory

`agentic-factory --help` zeigt alle Befehle mit ihren Optionen.

### Einrichten und aktualisieren

| Befehl | Was er tut |
|---|---|
| `agentic-factory setup <ordner>` | richtet eine werkbank ein, ändert ihre Einrichtung oder aktualisiert ihre Skills. Beim ersten Mal rufst du das Setup [aus dem Klon](03-einrichten.md#2-werkbank-anlegen) auf |
| `agentic-factory install <version>` | installiert diese Version der Factory, auch eine ältere |
| `agentic-factory update` | wechselt auf die neueste Version, sobald laufende Tasks beendet sind |
| `agentic-factory add <ordner>` | meldet eine werkbank bei der Factory an |
| `agentic-factory check` | zeigt, was in Ordnung ist und was fehlt, und ändert nichts |
| `agentic-factory example github` | zeigt ein Beispiel für `config.json`, mit `jira` das für Jira |
| `agentic-factory try <ticket> --config <datei>` | probiert die Config an einem Test-Ticket aus, das danach geschlossen ist |

Einzelheiten: [Installing the Factory](../README.md#installing-the-factory), [Updating the Factory](../README.md#updating-the-factory), [Config of the Ticket System](../README.md#config-of-the-ticket-system)

### Betreiben

| Befehl | Was er tut |
|---|---|
| `agentic-factory status` | zeigt, woran die Factory arbeitet und was sie aufhält |
| `agentic-factory start` | arbeitet freigegebene Tickets ab, bis du es beendest. Das ruft der Dienst für dich auf |
| `systemctl --user stop agentic-factory` | hält den Dienst an, mit `start` und `restart` startest du ihn |
| `journalctl --user -u agentic-factory` | zeigt die Ausgabe des Dienstes |

Mehr dazu steht auf [Seite 7](07-betrieb.md).

### Einen Task von Hand starten

Diese drei rufst du im Ordner der werkbank auf. Was sie pushen und worauf du achten musst, steht auf [Seite 6](06-factory.md#von-hand-starten).

| Befehl | Was er tut |
|---|---|
| `agentic-factory run <slug>` | bringt den Task bis zu deinem nächsten Schritt, bei der Umsetzung bis zum fertigen PR |
| `agentic-factory implement <slug>` | setzt nur die offenen Phasen um |
| `agentic-factory review <slug>` | prüft nur den ganzen Diff und korrigiert Mängel einmal |

Einzelheiten: [Unattended Run](../README.md#unattended-run), [From Plan to Pull Request](../README.md#from-plan-to-pull-request)

### Wissen pflegen

| Befehl | Was er tut |
|---|---|
| `agentic-factory maintain` | pflegt die Seiten unter `knowledge/` einmal und pusht das Ergebnis auf `main` der werkbank. Pflegt gerade ein anderer Rechner, nennt es ihn und endet. Der Dienst macht das jede Woche von selbst. Fehler und offene Fragen stehen danach auch im [Ticket zum Wissen](07-betrieb.md#ticket-zum-wissen). Den Skill `/maintain-knowledge` ruft es selbst auf |

Einzelheiten: [Care of the pages](../README.md#care-of-the-pages)

## Skripte der werkbank

Vor jedem Befehl steht `bun .agentic-factory/bin/`, zum Beispiel:

```bash
bun .agentic-factory/bin/task.ts list
```

### task.ts

| Befehl | Was er tut |
|---|---|
| `task.ts list` | zeigt offene Tasks, ihren nächsten Schritt, ihre Sessions und PRs |
| `task.ts status <slug>` | zeigt den Zustand eines Tasks, mit `--workflow rpi` änderst du den Workflow |
| `task.ts release <slug>` | committet und pusht den Task-Ordner vor der Freigabe. Das Ticket ändert es nicht |
| `task.ts start <slug>` | öffnet eine Session, die die nächste Phase umsetzt |
| `task.ts check <slug>` | prüft, ob Worktrees und Branches zum Task passen, mit `--fix` bietet es Reparaturen an |
| `task.ts bind <slug> <repo>` | trägt ein Code-Repo beim Task ein. `worktree.ts` macht das von selbst |
| `task.ts use <slug>` | ordnet eine Session dem Task zu. Das ruft `/use-task` auf |
| `task.ts hook` | benennt Sessions nach ihrem Task. Das ruft Claude Code auf, den [Hook](../README.md#hooks-and-merge-rule) trägt das Setup in der werkbank ein |

Einzelheiten: [Task Status](../README.md#task-status), [Open Tasks and Sessions](../README.md#open-tasks-and-sessions), [Task Sync Check](../README.md#task-sync-check)

### workspace.ts

| Befehl | Was er tut |
|---|---|
| `workspace.ts sync` | klont fehlende Repos und holt neue Commits |
| `workspace.ts status` | zeigt zu jedem Repo Pfad, Branch und Commit |
| `workspace.ts lock <task-ordner>` | hält fest, auf welchem Commit die Repos unter `refs/` für diesen Task stehen. `worktree.ts` macht das von selbst |

Einzelheiten: [Team Workspace](../README.md#team-workspace)

### worktree.ts

| Befehl | Was er tut |
|---|---|
| `worktree.ts <slug> --repo <repo>` | legt den Worktree eines Code-Repos für den Task an und richtet ihn ein, mit `--dry-run` zeigt es nur, was es täte |
| `worktree.ts --list-stale` | nennt gemergte Worktrees, wenn ein einzelnes Repo ohne werkbank eingerichtet ist. Die der Code-Repos entfernst du wie auf [Seite 6](06-factory.md#was-die-factory-nie-tut) beschrieben |

Einzelheiten: [Code Worktrees](../README.md#code-worktrees)

### knowledge.ts

| Befehl | Was er tut |
|---|---|
| `knowledge.ts index` | zeigt die gültigen Seiten unter `knowledge/` mit ihrer Beschreibung. Das ruft Claude Code beim Start einer Session auf |
| `knowledge.ts check <dateien>` | prüft geänderte Wissensseiten und `log.md` und ändert nichts |
| `knowledge.ts save <dateien>` | prüft sie, committet genau diese Dateien und pusht `main` der werkbank. Bei einem Problem committet es nichts |

Einzelheiten: [Pages a session starts with](../README.md#pages-a-session-starts-with), [Checked before it is pushed](../README.md#checked-before-it-is-pushed)

## Mehr dazu

- [Command Reference](../README.md#command-reference): alle Befehle mit allen Optionen
- [Rollen und Szenarien](role-scenarios.md): wer im Team welchen Skill startet

---

[Zurück: Was darf die Factory, und was nicht?](09-sicherheit.md) · [Startseite](README.md)
