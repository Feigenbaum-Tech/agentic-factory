# 1 Wie hängt alles zusammen?

Danach kennst du das Grundkonzept, die Aufgaben von werkbank, Factory und Mensch und den Weg eines Tickets bis zum Merge.

*Gilt für Version 3.2.0.*

## Das Grundkonzept

```mermaid
flowchart LR
  accTitle: Grundkonzept als Kreislauf
  accDescr: Wissen fließt in die Spezifikation. Aus dem freigegebenen Plan entsteht Code in einem oder mehreren Repos. Neue Erkenntnisse gehen zurück ins Wissen.
  wissen["Wissen<br/>OKF-Bündel"] -->|"Grundlage"| spec["Spezifikation<br/>Research, Design, Plan"]
  spec -->|"freigegebener Plan"| code["Code<br/>ein oder mehrere Repos"]
  code -->|"neue Erkenntnisse"| wissen
```

Aus eurem Wissen entsteht eine Spezifikation, also Research, Design und Plan. Aus dem freigegebenen Plan entsteht Code in einem oder mehreren Repos. Was ihr dabei lernt, geht zurück ins Wissen und hilft beim nächsten Ticket.

Vier Bausteine tragen diesen Kreislauf:

| Baustein | Was er löst | Wo du ihn siehst | Mehr dazu |
|---|---|---|---|
| **Wissen im Open Knowledge Format (OKF)** | Menschen und Agenten nutzen dasselbe Wissen | `knowledge/`, `projects/` | [Seite 2](02-werkbank.md#wissen-liegt-neben-den-tasks) |
| **Mehrere Repos, ein Arbeitsbereich** | Ein Task kann mehrere Code-Repos betreffen, geplant wird an einer Stelle | `repos/`, `worktrees/` | [Seite 2](02-werkbank.md#code-entsteht-in-worktrees) |
| **Spec-Driven Development** | Erst Research, Design und Plan, dann Code. Entscheidungen bleiben nachlesbar | `tasks/<slug>/` | [Seite 2](02-werkbank.md#jeder-task-hat-einen-ordner), [Seite 5](05-planen.md) |
| **Agentic Factory** | Schreibt je nach Workflow die ersten Dokumente, setzt freigegebene Pläne um, testet und öffnet den PR | Ticket und PR | [Weg eines Tickets](#der-weg-eines-tickets), [Seite 6](06-factory.md) |

## Wer macht was?

| Beteiligter | Aufgabe |
|---|---|
| **werkbank** | Sie bewahrt auf: Wissen, Tasks, Pläne, Skills und Einstellungen. Von selbst tut sie nichts |
| **Factory** | Sie führt aus: Dokumente schreiben, Plan umsetzen und testen, pushen, PR öffnen, auf die CI warten, Stand am Ticket melden |
| **Mensch** | Er entscheidet: Ticket schreiben, Fragen klären, freigeben, PR prüfen und mergen |

Ein **Skill** ist ein Befehl für Claude Code, zum Beispiel `/create-plan`. Beim Planen rufst du Skills selbst auf. Bei der Umsetzung startet die Factory sie für dich. Alle Skills und Befehle stehen auf [Seite 10](10-befehle.md).

## Der Weg eines Tickets

Dein Team möchte „Bestellungen als CSV exportieren“. Das Ticket ist in GitHub `#60`, in Jira wäre es `KEY-41`. Der Weg hängt vom Workflow ab, den du beim Anlegen des Tasks wählst. Hier siehst du `rpi`, gedacht für eine Änderung mit klarem Ziel:

```mermaid
---
config:
  layout: dagre
---
flowchart TB
  accTitle: Weg eines Tickets im Workflow rpi
  accDescr: Der Mensch legt Ticket und Task an und gibt die Dokumente frei. Die Factory schreibt Fragen, Research und den Entwurf des Designs in die werkbank. Der Mensch entscheidet, lässt den Plan schreiben, der auch in der werkbank liegt, und gibt ihn frei. Die Factory setzt um und öffnet den Pull Request. Der Mensch prüft und mergt, danach wird das Ticket geschlossen.
  subgraph mensch["Mensch"]
    s1["1 Ticket und Task anlegen"] --> s2["2 Erste Freigabe:<br/>Dokumente"]
    s4["4 Fragen entscheiden,<br/>Plan schreiben lassen"]
    s5["5 Zweite Freigabe:<br/>Plan"]
    s7["7 PR prüfen und mergen"]
  end
  subgraph werkbank["werkbank"]
    dokumente["Fragen, Research und<br/>Entwurf des Designs"]
    plan["Plan"]
  end
  subgraph factory["Factory"]
    s3["3 Fragen, Research und<br/>Entwurf des Designs"]
    s6["6 Umsetzen, testen,<br/>PR öffnen, CI abwarten"]
    s8["8 Ticket schließen"]
  end
  s2 --> s3 --> dokumente --> s4
  s4 --> plan --> s5
  s5 --> s6 --> s7 --> s8
```

Mensch und Factory arbeiten abwechselnd. Was dabei an Dokumenten entsteht, liegt im Task-Ordner der werkbank. Die Schritte im Einzelnen:

| Nr. | Wer | Was passiert |
|---|---|---|
| 1 | Mensch | Du schreibst das Ticket und legst mit `/create-task #60 rpi` den Task in der werkbank an |
| 2 | Mensch | **Erste Freigabe:** Die Factory darf die Dokumente schreiben |
| 3 | Factory | Sie schreibt Forschungsfragen, Research und den Entwurf des Designs. Unklares bleibt als offene Frage stehen |
| 4 | Mensch | Du entscheidest die offenen Fragen und lässt mit `/create-plan` den Plan schreiben |
| 5 | Mensch | **Zweite Freigabe:** Du hast den Plan gelesen, die Factory darf ihn umsetzen |
| 6 | Factory | Sie setzt den Plan um, testet, prüft den ganzen Diff, öffnet einen Entwurfs-PR und wartet auf die CI. Ist alles grün, markiert sie den PR als bereit |
| 7 | Mensch | Du prüfst den PR und mergst ihn |
| 8 | Factory | Das Ticket wird geschlossen, sobald alle PRs gemergt und alle Phasen des Plans abgehakt sind. In GitHub kann das auch der Merge selbst auslösen |

Freigeben heißt: Der Task-Ordner ist gepusht, das Ticket ist dem Konto der Factory zugewiesen, und es bekommt das vereinbarte Label oder den vereinbarten Status. Was gilt, legst du [beim Einrichten](03-einrichten.md#5-ticketsystem-anschließen) fest. Die Skills bieten dir das am Ende an. Kommt die Factory ohne dich nicht weiter, steht das Ticket auf `blocked`, und ein Kommentar nennt den Grund. Was dann hilft, steht auf [Seite 8](08-fehler-beheben.md#das-ticket-steht-auf-blocked). Mit Bildern und allen Befehlen geht [Seite 4](04-erster-task.md) diesen Weg durch.

Bei `prd` schreibt die Factory nur Forschungsfragen und Research, die übrigen Dokumente entstehen mit dir. Bei `freestyle` startest du jeden Schritt selbst. Welcher Workflow zu deinem Ticket passt, zeigt [Seite 5](05-planen.md#welchen-workflow-nehme-ich).

## Was nicht von selbst läuft

- **Entscheidungen:** Die Factory lässt fachliche Fragen im Entwurf des Designs offen. Du klärst sie, bevor du den Plan schreiben lässt.
- **Freigaben:** Ohne Freigabe beginnt die Factory kein Ticket.
- **Merge:** Die Factory mergt nie, und Konflikte im PR löst du.
- **Aufgaben für Menschen:** Phasen ohne Code-Repo im Plan bleiben offen, bis du sie abhakst.
- **Rückfluss ins Wissen:** Bleibende fachliche Entscheidungen aus deinen Gesprächen trägt Claude [von selbst ein](02-werkbank.md#wissen-liegt-neben-den-tasks). Alles andere schreibst du mit `/okf-generate` auf. Läufe der Factory tragen nichts ein.

## Begriffe

| Begriff | Bedeutung |
|---|---|
| Task | Arbeit an einem Ticket: der Ordner `tasks/<slug>/` mit Dokumenten und Zustand |
| Slug | Name des Tasks, vorn die Nummer des Tickets: `60-order-export`, in Jira `KEY-41-order-export` |
| Workflow | `rpi`, `prd` oder `freestyle`: legt fest, welcher Schritt folgt und wer ihn startet |
| Plan | Anleitung für die Umsetzung, aufgeteilt in Phasen |
| Outline | kürzere Gliederung in Phasen, im Workflow `prd` die Grundlage der Umsetzung |
| Phase | Abschnitt im Plan, der sich einzeln umsetzen und testen lässt |
| Freigeben | der Factory den nächsten Schritt erlauben, über Label oder Status am Ticket |
| Worktree | eigene Arbeitskopie eines Code-Repos für einen Task |
| CI | automatische Prüfungen, die GitHub am PR ausführt |

## Mehr dazu

- [From Label to Pull Request](../README.md#from-label-to-pull-request): wann ein Ticket startet und wann es schließt
- [Task Status](../README.md#task-status): alle Zustände eines Tasks
- [Rollen und Szenarien](role-scenarios.md): wer im Team welchen Skill startet

---

[Zurück zur Startseite](README.md) · [Weiter: Was liegt wo in der werkbank?](02-werkbank.md)
