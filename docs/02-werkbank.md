# 2 Was liegt wo in der werkbank?

Danach findest du Wissen, Tasks, Code und Einstellungen und weißt, was Agenten in der werkbank dürfen.

*Gilt für Version 3.2.0.*

Die werkbank ist ein einziger Ordner und zugleich ein Git-Repo. Das README nennt sie **Documentation Repo**, gemeint ist dasselbe.

```text
team-werkbank/
├── knowledge/                    Wissen: Produkte, Entscheidungen, Anleitungen, Notizen
├── projects/<projekt>/           Projekte, die mehrere Tasks umfassen
├── tasks/<slug>/                 je Task ein Ordner mit Dokumenten und Zustand
├── templates/                    Regeln und Vorlagen für das Wissen
├── index.md, log.md              Einstieg ins Wissen und Liste der Änderungen
├── CLAUDE.md                     Orientierung für Agenten
├── .claude/                      Skills, Agenten und Rechte
├── .agentic-factory/             Skripte und Einstellungen
│
├── WORKSPACE.md                  nur lokal: Karte aller Repos
├── repos/<repo>/                 nur lokal: Klone eurer Code-Repos
├── refs/<repo>/                  nur lokal: fremde Repos zum Lesen
└── worktrees/<repo>/<slug>/      nur lokal: Arbeitskopie je Task und Repo
```

Der obere Teil liegt in Git, den teilt das ganze Team. Der untere Teil steht in `.gitignore` und entsteht auf jedem Rechner neu. Produktcode landet deshalb nie im Git-Repo der werkbank.

Klone und Worktrees können auch außerhalb der werkbank liegen, das beschreibt [Separate Workspace Root](../README.md#separate-workspace-root). Diese Doku zeigt immer den einen Ordner.

## Code entsteht in Worktrees

```mermaid
flowchart LR
  accTitle: werkbank, Klone und Worktrees
  accDescr: In der werkbank liegen der Plan, die Klone der Code-Repos und je Task und Repo ein Worktree. Der Befehl sync holt neuen Code von GitHub in die Klone. Aus jedem Klon entsteht ein Worktree mit dem Branch des Tasks. Von dort geht der Code als Pull Request zurück zu GitHub.
  github["GitHub<br/>main von shop und billing"]
  subgraph werkbank["team-werkbank/"]
    plan["tasks/60-order-export/<br/>Plan nennt shop und billing"]
    subgraph klone["repos/ auf main"]
      shop["shop"]
      billing["billing"]
    end
    subgraph worktrees["worktrees/ auf Branch 60-order-export"]
      wshop["shop/60-order-export"]
      wbilling["billing/60-order-export"]
    end
  end
  prs["GitHub<br/>je Repo ein PR"]
  github -->|"sync"| klone
  shop --> wshop
  billing --> wbilling
  plan -.->|"bestimmt die Repos"| worktrees
  worktrees -->|"Push"| prs
```

- **Klone** unter `repos/` bleiben auf `main`. Dort ändert niemand etwas. `bun .agentic-factory/bin/workspace.ts sync` holt neue Commits von GitHub und klont fehlende Repos.
- **Worktrees** unter `worktrees/` sind Arbeitskopien mit eigenem Branch. Jeder Task bekommt je Code-Repo eine, so stören sich mehrere Tasks nicht.
- **Von dort** geht der Code als PR zurück zu GitHub.

Die Factory legt Worktrees selbst an. Von Hand geht es so:

```bash
bun .agentic-factory/bin/worktree.ts 60-order-export --repo shop
```

Repos unter `refs/` sind nur zum Lesen da, zum Beispiel eine fremde Schnittstelle.

### Ein Task über mehrere Repos

Braucht der Export Änderungen in `shop` und `billing`, bleibt es ein Task mit einem Plan:

- Jede Phase nennt ihre Repos, zum Beispiel `Repositories: shop, billing`.
- Der Branch heißt in jedem Repo gleich, und jedes geänderte Repo bekommt einen eigenen PR.
- Die PRs werden erst bereit, wenn die Checks in allen Repos grün sind.
- Muss ein PR vor dem anderen gemergt werden, achtest du selbst darauf. Die Factory kennt keine Reihenfolge.

## Jeder Task hat einen Ordner

So sieht der Ordner im Workflow `rpi` nach der Umsetzung aus:

```text
tasks/60-order-export/
├── 01-task.md                              das Ticket im Wortlaut
├── 02-research-questions-order-export.md   Forschungsfragen
├── 03-research-order-export.md             Stand des Codes
├── 04-design-discussion-order-export.md    Entscheidungen mit Begründung
├── 05-plan-order-export.md                 Phasen für die Umsetzung
├── 06-test-protocol.md                     was je Phase getestet wurde
├── 07-review.md                            Ergebnis der Prüfung des ganzen Diffs
├── pr-description-shop.md                  Text für den PR
└── status.json                             Zustand des Tasks
```

Die Nummern zeigen die Reihenfolge. Welche Dateien es gibt, hängt vom Weg ab, [Seite 5](05-planen.md#welcher-skill-schreibt-was) zeigt, welcher Skill welche schreibt. `status.json` pflegen die Skills und die Factory, ändere die Datei nicht von Hand. Offene Tasks und ihren nächsten Schritt zeigt:

```bash
bun .agentic-factory/bin/task.ts list
```

## Wissen liegt neben den Tasks

Ein Task endet mit dem Merge, Wissen bleibt. Es liegt unter `knowledge/` und `projects/` im [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) (OKF). Das sind Markdown-Dateien mit einem kurzen Kopf, der Art, Titel, Beschreibung und Status nennt. Menschen und Agenten können sie gleich gut lesen.

| Ort | Was hineingehört |
|---|---|
| `knowledge/products/` | Dienste und Produkte |
| `knowledge/platform/` | Themen, die mehrere Produkte betreffen |
| `knowledge/decisions/` | Entscheidungen mit Begründung |
| `knowledge/runbooks/` | Anleitungen Schritt für Schritt |
| `knowledge/notes/` | Fakten, Tricks und Fallen |
| `projects/<projekt>/` | Ziel und Tasks eines Projekts |

Zwei Skills arbeiten damit: `/okf-generate` schreibt Wissen auf und prüft es, `/okf-consume` beantwortet Fragen daraus und nennt die Quellen. Die Regeln stehen in `templates/README.md` und gehören eurem Team, ihr dürft sie ändern. Passwörter und Tokens gehören nie hinein.

Jede neue Session in Claude Code kennt die Liste der gültigen Seiten: Ein Hook gibt ihr beim Start Pfad und Beschreibung aller Seiten unter `knowledge/`, ohne die mit `status: deprecated`. An der `description` erkennt sie also, ob sie die Seite braucht. Wird die Liste zu lang, kürzt der Hook sie. Research, Plan und Review lesen daraus die passenden Seiten und nennen sie als Quelle. Widerspricht eine Seite dem Code, gilt der Code, und der Widerspruch steht im Dokument. Einzelheiten: [Pages a session starts with](../README.md#pages-a-session-starts-with).

Triffst du im Gespräch eine bleibende fachliche Entscheidung, trägt Claude sie ohne Aufforderung mit Datum ein und pusht die Seite. Dasselbe geschieht nach jeder geklärten Frage in `/iterate-design-discussion` und `/iterate-prd`. Hinein kommt nur, was der Code nicht zeigt, auch bei anderen Tasks hilft und von einem Menschen entschieden oder anders belegt ist. Im Zweifel trägt Claude nichts ein. Einzelheiten: [Decisions are recorded without a request](../README.md#decisions-are-recorded-without-a-request).

Geänderte Seiten bringt `knowledge.ts save <dateien>` auf `main`. Vorher prüft das Skript Ort, Format, Links und Secrets. Findet es etwas, nennt es das Problem und committet nichts. Einzelheiten: [Checked before it is pushed](../README.md#checked-before-it-is-pushed).

Mit `agentic-factory maintain` lässt du die Seiten pflegen: Claude korrigiert tote Links, Widersprüche und Aussagen, die nicht mehr zum Code passen, und setzt überflüssige Seiten auf `deprecated`. Was ein Mensch entscheiden muss, bleibt stehen und wird zur offenen Frage. Ein Skript prüft das Ergebnis und bringt es als einen Commit auf `main`, dein Checkout bleibt dabei unverändert. Der Dienst der Factory macht das einmal in der Woche von selbst. Arbeiten mehrere Personen mit derselben werkbank, pflegt immer nur ein Rechner. Fehler und offene Fragen stehen danach in einem [eigenen Ticket](07-betrieb.md#ticket-zum-wissen). Einzelheiten: [Care of the pages](../README.md#care-of-the-pages).

## Einstellungen

| Datei | Regelt | Wer schreibt sie |
|---|---|---|
| `.agentic-factory/workspace.json` | welche Repos dazugehören | Setup |
| `.agentic-factory/project.json` | Werkzeug, Skills, Präfix für Branches | Setup |
| `.agentic-factory/worktree-repos/<repo>.json` | wie ein neuer Worktree eingerichtet wird, etwa mit `npm ci` | Setup, nach deinem Ja |
| `.agentic-factory/config.json` | Ticketsystem, Labels oder Status, Zeitlimits für den Dienst der Factory | `/setup` |
| `.claude/settings.json` | Rechte und Hooks in Claude Code | du, das Setup ergänzt einmal [seine Hooks](../README.md#hooks-and-merge-rule) |
| `.claude/factory.settings.json` | was Sessions der Factory nicht dürfen ([Deny-Liste](03-einrichten.md#6-deny-liste-schreiben)) | du |
| `.agentic-factory/local.json` | Pfade auf diesem Rechner, nicht in Git | Setup oder `sync` |

**Nicht von Hand ändern:** `.claude/skills/`, `.claude/agents/` und `.agentic-factory/bin/` pflegt das Setup. Eine geänderte Datei hält das nächste Update an. `CLAUDE.md`, `knowledge/` und `templates/` legt es nur einmal an, danach gehören sie euch.

## Was Agenten dürfen

| | Deine Session in Claude Code | Session der Factory |
|---|---|---|
| Rückfragen | nach deinen Einstellungen in Claude Code | keine, niemand sitzt davor |
| Grenzen | deine Rechte in Claude Code und die Regeln in `CLAUDE.md` | Deny-Liste in `.claude/factory.settings.json` |
| Code | nur in Worktrees, nie in `repos/` oder `refs/` | ebenso, mit Commit auf dem Branch des Tasks |
| Push und PR | nur, wenn du es sagst | nie. Das macht das Programm der Factory |

Dass Agenten nur in Worktrees arbeiten, ist eine Anweisung und keine technische Sperre. Auch die Deny-Liste ist ein Netz: Sie hält verbotene Befehle auf, erkennt aber nicht jede Schreibweise. Mehr zu Rechten und Grenzen steht auf [Seite 9](09-sicherheit.md).

## Mehr dazu

- [Documentation Repo](../README.md#documentation-repo) und [Documentation Repo as Workspace Root](../README.md#documentation-repo-as-workspace-root): Aufbau in allen Einzelheiten
- [Code Worktrees](../README.md#code-worktrees): Worktrees anlegen und einrichten
- [Knowledge Skills](../README.md#knowledge-skills): was die OKF-Skills brauchen
- [Team Settings](../README.md#team-settings): alle Einstellungen
- [Unattended Run](../README.md#unattended-run): Rechte einer Session der Factory

---

[Zurück: Wie hängt alles zusammen?](01-ueberblick.md) · [Startseite](README.md) · [Weiter: Wie richte ich werkbank und Factory ein?](03-einrichten.md)
