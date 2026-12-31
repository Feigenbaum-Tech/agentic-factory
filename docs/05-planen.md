# 5 Wie plane ich eine Änderung?

Danach wählst du für jedes Ticket den passenden Workflow und erkennst, ob die Factory deinen Plan ausführen kann.

*Gilt für Version 3.2.0.*

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TB
  accTitle: Ablauf der Skills mit ihren Dokumenten
  accDescr: Nach dem Anlegen des Tasks schreibt die Factory Forschungsfragen und Research. In rpi schreibt sie auch den Entwurf des Designs, danach schreibst du den Plan. In prd schreibst du PRD, Tech Design und Outline. Aus Plan oder Outline folgt die Umsetzung. Auf dem kurzen Weg folgt der Plan direkt auf das Anlegen.
  task["Du: Ticket im Wortlaut<br/>/create-task"]
  fragen["Factory: Forschungsfragen<br/>/create-research-questions"]
  research["Factory: Research<br/>/create-research"]
  design["Factory: Entwurf des Designs<br/>/create-design-discussion"]
  plan["Du: Plan<br/>/create-plan"]
  prd["Du: PRD<br/>/create-prd"]
  tdd["Du: Tech Design<br/>/create-tech-design"]
  outline["Du: Outline<br/>/create-structure-outline"]
  code["Factory: Umsetzung"]
  task --> fragen --> research
  research -->|"rpi"| design --> plan --> code
  research -->|"prd"| prd --> tdd --> outline --> code
  task -.->|"kurzer Weg"| plan
```

Jeder Skill schreibt ein Dokument, und das nächste baut darauf auf. Der Anfang ist in `rpi` und `prd` gleich: Die Factory schreibt Forschungsfragen und Research. In `rpi` kommen der Entwurf des Designs und dein Plan dazu, in `prd` drei Dokumente, die mit dir entstehen. Ist alles klar, gehst du auf dem kurzen Weg direkt zum Plan.

In `freestyle` gibt es dieselben Skills, dort startest du jeden selbst.

## Welchen Workflow nehme ich?

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TD
  accTitle: Entscheidungsbaum für den Workflow
  accDescr: Soll die Factory nicht mitarbeiten, nimm freestyle. Sind Nutzen und Anforderungen unklar, nimm prd. Ist noch die Lösung oder eine fachliche Frage offen, nimm rpi. Ist alles klar, nimm rpi und rufe direkt create-plan auf.
  q1{"Soll die Factory<br/>mitarbeiten?"} -->|"nein"| free["freestyle<br/>jeden Schritt selbst starten"]
  q1 -->|"ja"| q2{"Sind Nutzen und<br/>Anforderungen klar?"}
  q2 -->|"nein"| prd["prd<br/>PRD, Tech Design, Outline"]
  q2 -->|"ja"| q3{"Ist auch die Lösung klar und<br/>keine fachliche Frage offen?"}
  q3 -->|"nein"| rpi["rpi<br/>Factory schreibt Fragen,<br/>Research und Design-Entwurf"]
  q3 -->|"ja"| kurz["rpi, direkt /create-plan"]
```

Es zählt, wie klar die Aufgabe ist, nicht wie groß:

| Deine Lage | Wähle | Die Factory schreibt | Du schreibst |
|---|---|---|---|
| Nutzen oder Anforderungen sind unklar | `prd` | Fragen, Research | PRD, Tech Design, Outline |
| Das Ziel ist klar, die Lösung noch nicht | `rpi` | Fragen, Research, Entwurf des Designs | Antworten auf die Fragen, Plan |
| Ziel und Lösung sind klar | `rpi`, [kurzer Weg](#der-kurze-weg) | nichts | Plan |
| Du willst jeden Schritt selbst starten | `freestyle` | nichts | was du brauchst |

Den Workflow nennst du beim Anlegen, zum Beispiel `/create-task #60 rpi`. Lässt du ihn weg, fragt der Skill. Ändern kannst du ihn später:

```bash
bun .agentic-factory/bin/task.ts status 60-order-export --workflow prd
```

## Der kurze Weg

Ein einzelner Knopf mit bekannter Lösung braucht keine Research. Schritte auszulassen ist erlaubt, denn es zählt nur, wo der Task steht:

1. Rufe `/create-task #60 rpi` auf. **Lehne die Freigabe am Ende ab.**
2. Rufe `/create-plan 60-order-export` auf und lies den Plan.
3. Gib den Task jetzt frei. Die Factory beginnt mit der Umsetzung.

**Der Plan muss da sein, bevor du freigibst.** Sonst beginnt die Factory mit den Forschungsfragen.

## Welcher Skill schreibt was?

Die Dateien bekommen vorn die nächste freie Nummer, `NN` steht für sie.

| Skill | Datei | Inhalt | Ändern mit |
|---|---|---|---|
| `/create-task` | `01-task.md` | das Ticket im Wortlaut | |
| `/create-research-questions` | `NN-research-questions-….md` | was am Code zu klären ist | `/iterate-research-questions` |
| `/create-research` | `NN-research-….md` | wie der Code heute arbeitet | `/iterate-research` |
| `/create-design-discussion` | `NN-design-discussion-….md` | Fragen mit Optionen, deine Entscheidungen | `/iterate-design-discussion` |
| `/create-prd` | `NN-prd-….md` | Problem, Nutzen, Anforderungen | `/iterate-prd` |
| `/create-tech-design` | `NN-tdd-….md` | technischer Entwurf | `/iterate-tech-design` |
| `/create-structure-outline` | `NN-structure-outline-….md` | Phasen in Kurzform | `/iterate-structure-outline` |
| `/create-plan` | `NN-plan-….md` | Phasen mit allen Einzelheiten | `/iterate-plan` |

**`create` schreibt ein neues Dokument, `iterate` ändert das vorhandene.** Möchtest du etwas anders haben, sag es also dem passenden `iterate`-Skill, zum Beispiel:

```text
/iterate-plan 60-order-export Trenne die Spalten mit Semikolon statt Komma.
```

Eine Freigabe bieten nur `/create-task`, `/create-plan` und `/create-structure-outline` an. Änderst du den Plan danach noch einmal, gibst du ihn [von Hand frei](04-erster-task.md#2-task-anlegen-und-zum-ersten-mal-freigeben). Solange die Factory am Ticket arbeitet, änderst du nichts am Task-Ordner.

## So sieht ein guter Plan aus

Gekürzt auf das Wichtigste, für den Export aus [Seite 4](04-erster-task.md):

````markdown
# Bestellungen als CSV exportieren

## What We're NOT Doing

- Export als Excel-Datei
- Auswahl einzelner Spalten

## Phase 1: Export als CSV

Repositories: shop
Verification:

- shop: `npm test`

### Changes Required

- `src/orders/export.ts` ist neu und schreibt Kopfzeile und Bestellungen,
  getrennt mit Semikolon
- `src/orders/list.ts` bekommt den Knopf „Als CSV exportieren“

### Success Criteria

#### Automated Verification

- [ ] Die Datei enthält alle Bestellungen, auch mit Umlauten: `npm test`
- [ ] Eine leere Liste ergibt nur die Kopfzeile: `npm test`

#### Manual Verification

- [ ] Umlaute und Beträge stimmen in der Tabellenkalkulation

## Phase 2: Kunden informieren

Repositories: none

### Success Criteria

#### Manual Verification

- [ ] Die Händler wissen, wo sie den Export finden
````

Daran erkennst du, dass du ihn freigeben kannst:

- **Jede Phase lässt sich einzeln testen.** Hängt eine Phase von einer späteren ab, ist die Reihenfolge falsch.
- **Die Prüfbefehle laufen wirklich.** Probiere sie im Zweifel im Code-Repo aus.
- **Jedes Kästchen nennt ein Ergebnis,** das man sehen oder messen kann. „Export funktioniert“ reicht nicht.
- **Von Hand zu prüfen ist nur, was ein Mensch sehen muss.** Alles andere prüft die Factory.
- **Es steht da, was nicht gebaut wird.** Das hält die Änderung klein.
- **Es ist nichts mehr zu entscheiden.** Offene Fragen im Dokument halten keinen Lauf auf. Die Factory würde trotzdem beginnen.

## Was die Factory aus dem Plan liest

Die Überschriften der Phasen und zwei Angaben darunter müssen genau so aussehen wie im Beispiel. Den übrigen Text lesen die Agenten bei der Umsetzung.

| Im Plan | Bedeutung für die Factory |
|---|---|
| `## Phase 1: Export als CSV` | Hier beginnt eine Phase. Ohne solche Überschriften endet der Lauf in `blocked` |
| `Repositories: shop` | Diese Repos ändert die Phase, mehrere mit Komma getrennt. Die Zeile ist in jeder offenen Phase Pflicht, und die Namen stehen in `workspace.json` |
| `Repositories: none` | Die Phase ist deine Aufgabe und bleibt offen, bis du sie abhakst |
| `Verification:` | Prüfbefehl je Repo, ausgeführt im Worktree des Tasks |
| `## ✅ Phase 1: Export als CSV` | Die Phase ist fertig |

Aus dem Beispiel liest sie also zwei offene Phasen: Phase 1 für `shop` mit `npm test` und Phase 2 für dich. Zwei Regeln übersieht man leicht:

- **✅ zählt nur vor dem Wort „Phase“.** Bei `## Phase 1: Export als CSV ✅` bleibt die Phase offen. Fertig ist sie auch, wenn alle ihre Kästchen abgehakt sind, die manuellen eingeschlossen.
- **Phasen mit `Repositories: none` stehen hinter den offenen Code-Phasen.** Steht eine davor, endet der Lauf in `blocked`, bis du sie abhakst oder nach hinten schiebst.

**Welches Dokument gilt?** In `rpi` der Plan mit der höchsten Nummer, ohne Plan die Outline. In `prd` immer die Outline, ein Plan zählt dort nicht. Für die Phasen einer Outline gelten dieselben Regeln.

Was nach der Freigabe mit dem Plan passiert, zeigt [Seite 6](06-factory.md).

## Mehr dazu

- [Workflows](../README.md#workflows): Regeln für den Wechsel des Workflows
- [Rollen und Szenarien](role-scenarios.md): wer im Team welchen Skill startet, auch für Test und Abnahme
- [From Plan to Pull Request](../README.md#from-plan-to-pull-request): was die Factory vor dem Start prüft

---

[Zurück: Wie bringe ich mein erstes Ticket bis zum Merge?](04-erster-task.md) · [Startseite](README.md) · [Weiter: Was macht die Factory mit meinem Ticket?](06-factory.md)
