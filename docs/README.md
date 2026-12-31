# werkbank und Factory: Womit fange ich an?

Danach weißt du, was werkbank und Factory sind, ob sie zu dir passen und welche Seite du als Nächstes liest.

*Gilt für Version 3.2.0.*

Die werkbank führt Wissen, Spezifikationen und mehrere Code-Repos an einem Ort zusammen. Jede Änderung wird zuerst beschrieben und dann umgesetzt, und einen Teil dieser Arbeit übernimmt die Factory.

```mermaid
flowchart TB
  accTitle: Gesamtbild von Mensch, werkbank, Factory, Ticketsystem und GitHub
  accDescr: Der Mensch plant in der werkbank, gibt Tickets frei und mergt Pull Requests. Die Factory liest Tickets und Pläne, schreibt Code in die Code-Repos, öffnet Pull Requests und meldet den Stand am Ticket.
  mensch["Mensch"]
  werkbank["werkbank<br/>Wissen, Tasks, Pläne"]
  ticket["Ticketsystem<br/>GitHub Issues oder Jira"]
  factory["Factory<br/>Dienst auf deinem Rechner"]
  subgraph github["GitHub"]
    repos["Code-Repos"]
    pr["Pull Requests"]
  end
  mensch -->|"plant"| werkbank
  mensch -->|"gibt frei"| ticket
  werkbank <-->|"Pläne, Ergebnisse"| factory
  ticket <-->|"Freigabe, Stand"| factory
  factory -->|"pusht Branch"| repos
  factory -->|"öffnet"| pr
  mensch -->|"prüft und mergt"| pr
```

Das Bild zeigt, wer mit wem arbeitet:

- **Du** planst in der werkbank, gibst Tickets frei, prüfst Pull Requests (PRs) und mergst sie.
- **Die werkbank** ist ein Git-Repo mit Wissen, Tasks, Plänen und Einstellungen.
- **Das Ticketsystem** ist GitHub Issues oder Jira. Dort gibst du frei, und dort meldet die Factory den Stand.
- **Die Factory** läuft als Dienst auf deinem Rechner. Sie holt sich Pläne aus der werkbank, legt dort ihre Ergebnisse ab, pusht Code auf einen eigenen Branch und öffnet den PR. Sie mergt nie.
- **Die Code-Repos** enthalten euren Produktcode. Code und PRs liegen auf GitHub, auch wenn ihr Tickets in Jira führt.

## Für wen ist das?

Für Entwickler und Product Owner, die mit Git und GitHub umgehen können und werkbank und Factory noch nicht kennen. Beschrieben ist der Weg mit Claude Code unter Linux, auch in WSL. Was du sonst brauchst, steht auf [Seite 3](03-einrichten.md#1-was-du-brauchst).

## Hier geht es los

Lies diese Seiten der Reihe nach:

| Seite | Danach weißt du |
|---|---|
| [1 Wie hängt alles zusammen?](01-ueberblick.md) | was werkbank, Factory und du jeweils tun und welchen Weg ein Ticket nimmt |
| [2 Was liegt wo in der werkbank?](02-werkbank.md) | wo Wissen, Tasks, Code und Einstellungen liegen und was Agenten dort dürfen |
| [3 Wie richte ich werkbank und Factory ein?](03-einrichten.md) | wie du vom leeren Rechner zu einer Factory kommst, die auf Tickets wartet |
| [4 Wie bringe ich mein erstes Ticket bis zum Merge?](04-erster-task.md) | wie du ein Ticket durch alle Schritte bringst und am Ticket erkennst, wer dran ist |

## Zum Nachschlagen

Diese Seiten schlägst du auf, wenn du sie brauchst:

| Seite | Danach weißt du |
|---|---|
| [5 Wie plane ich eine Änderung?](05-planen.md) | welcher Workflow zu deinem Ticket passt und welchen Plan die Factory ausführen kann |
| [6 Was macht die Factory mit meinem Ticket?](06-factory.md) | wann ein Ticket startet, was bis zum PR passiert und wo die Factory auf dich wartet |
| [7 Wie betreibe ich die Factory im Alltag?](07-betrieb.md) | wie du `status` liest, die Factory oder einen Lauf anhältst und die Version wechselst |
| [8 Was tue ich, wenn etwas hängt?](08-fehler-beheben.md) | was die Meldung bedeutet, die du siehst, und was als Nächstes hilft |
| [9 Was darf die Factory, und was nicht?](09-sicherheit.md) | wer was freigibt, welche Rechte eine Session hat und was du selbst schützt |
| [10 Welche Befehle gibt es?](10-befehle.md) | welcher Skill oder Befehl zu deiner Aufgabe passt |

Diese Texte sind englisch:

| Text | Inhalt |
|---|---|
| [README](../README.md) | jede Funktion mit allen Einzelheiten |
| [Rollen und Szenarien](role-scenarios.md) | wer im Team welchen Skill startet |

## Welche Version?

Jede Seite nennt die Version, für die sie gilt. Mit `agentic-factory status` siehst du, welche bei dir läuft. Nutzt du eine andere, wähle auf GitHub den passenden [Tag](https://github.com/Feigenbaum-Tech/agentic-factory/tags) und lies dort weiter. An den Tags bis 3.0.0 gibt es nur das englische README.

---

[Weiter: Wie hängt alles zusammen?](01-ueberblick.md)
