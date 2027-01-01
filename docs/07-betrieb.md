# 7 Wie betreibe ich die Factory im Alltag?

Danach liest du ab, woran die Factory arbeitet, hältst sie oder einen einzelnen Lauf an und wechselst die Version.

*Gilt für Version 3.2.0.*

Die Factory läuft als Dienst im Hintergrund, meist musst du nichts tun. Das brauchst du ab und zu:

| Du willst | Befehl oder Handlung |
|---|---|
| wissen, was sie gerade tut | `agentic-factory status` |
| sehen, was sie ausgegeben hat | `journalctl --user -u agentic-factory` |
| sie anhalten | `systemctl --user stop agentic-factory` |
| sie wieder starten | `systemctl --user start agentic-factory` |
| sie neu starten, auch für ein Update | `systemctl --user restart agentic-factory` |
| nur einen Lauf anhalten | das Ticket auf `blocked` setzen oder schließen |

## `status` lesen

```text
agentic-factory 3.0.0
newest: 3.0.1; the next start changes to it
running; last seen 2027-01-22T10:41:07.000Z

working on: #60, tasks/60-order-export, since 2027-01-22T10:02:11.000Z, ports 42110-42119
  https://github.com/example/shop/issues/60

/home/sam/team-werkbank: ready
  warn  the login of Claude ends on 2027-01-29
        -> claude auth login

not started:
  #61: is assigned to kim-example, not to sam-example
    https://github.com/example/shop/issues/61
```

Im Beispiel läuft 3.0.0, und es gibt schon eine neuere Version 3.0.1. Die Factory arbeitet an `#60`. Die Anmeldung von Claude endet bald. `#61` ist freigegeben, aber jemand anderem zugewiesen. Die Zeiten sind in UTC, in Deutschland ist es also eine oder zwei Stunden später.

| Zeile | Bedeutung | Was tun? |
|---|---|---|
| `running; last seen …` | Der Dienst läuft und hat sich zuletzt um diese Zeit gemeldet | nichts |
| `not running; last seen …` | Der Dienst läuft nicht oder schweigt seit über 5 Minuten | [Seite 8](08-fehler-beheben.md#der-dienst-läuft-nicht) |
| `working on: …` | An diesem Ticket arbeitet sie | nichts |
| `interrupted: …` | Dieser Lauf ist unterbrochen, der nächste Start setzt ihn fort | Dienst starten |
| `ended, but the ticket does not say so yet: …` | Der Lauf ist fertig, das Ticket ließ sich noch nicht ändern | meist nichts, sie versucht es jede Minute. Den Grund nennt `last error` |
| `<ordner>: ready` | In dieser werkbank kann etwas starten | nichts, bei `warn` bald den Befehl hinter `->` ausführen |
| `<ordner>: nothing starts here` | Darunter steht ein `FAIL` | [Seite 8](08-fehler-beheben.md#check-meldet-fail) |
| `not started:` | Diese Tickets warten, der Grund steht daneben | [Seite 8](08-fehler-beheben.md#mein-ticket-startet-nicht) |
| `quota used up: …` | Das Kontingent bei Claude ist leer | [warten](#wenn-das-kontingent-leer-ist) |
| `takes care of the knowledge of …` | Die wöchentliche [Pflege des Wissens](../README.md#care-of-the-pages) läuft | nichts |
| `interrupted: care of the knowledge of …` | Die Pflege ist unterbrochen, der nächste Start beginnt sie neu | Dienst starten |
| `knowledge of <ordner>: …` | So ist die letzte Pflege ausgegangen, oder ein anderer Rechner hat die nächste reserviert | Fragen hinter `open:` beantworten, bei `failed` den Grund ansehen. Beides steht auch im [Ticket zum Wissen](#ticket-zum-wissen) |
| `last error, <zeit>:` | der letzte Fehler, er kann längst behoben sein | auf die Zeit achten |

## Ticket zum Wissen

Bleibt nach der wöchentlichen [Pflege des Wissens](../README.md#care-of-the-pages) etwas für einen Menschen übrig, legt die Factory ein Ticket an. Es heißt `Knowledge: what the care of the pages leaves to a person` und hat in GitHub das Label `factory:knowledge`, in Jira `factory-knowledge`. Je werkbank ist höchstens eins offen.

| Die Pflege endet | Was am Ticket passiert |
|---|---|
| mit einem Fehler oder offenen Fragen | Die Factory legt es an. Ist schon eins offen, kommentiert sie dort |
| ohne Offenes | Ist eins offen, kommentiert und schließt sie es |

- **Fragen beantworten:** Öffne Claude Code in der werkbank und entscheide dort. Claude trägt die Entscheidung ein, und die nächste Pflege schließt das Ticket.
- **Nicht freigeben:** Für dieses Ticket startet die Factory nie einen Lauf. Wird aus einer Frage ein Task, lege dafür ein neues Ticket an.
- **Antwortet das Ticketsystem nicht,** versucht es die Factory jede Runde wieder. Das Ergebnis der Pflege liegt schon auf `main`.

Voraussetzung sind `knowledge` und `create` in `config.json`, beides trägt `/setup` ein. Einzelheiten: [The ticket for what stays open](../README.md#the-ticket-for-what-stays-open).

## Logs finden

**Ausgabe des Dienstes:** Mit `-f` zeigt `journalctl` neue Zeilen sofort. Hier steht auch, was ein Ticket nach dem Merge noch offen hält, zum Beispiel `#60 stays open: phase 2 is open`.

```bash
journalctl --user -u agentic-factory -f
```

**Logs der Läufe:** Sie liegen unter `~/.local/state/agentic-factory/runs/`, je werkbank in einem eigenen Ordner. Läufe von Hand stehen auch dort. Die Namen beginnen mit dem Slug:

| Datei | Inhalt |
|---|---|
| `60-order-export-<zeit>.jsonl` | Schritte des Laufs mit Begründung |
| `60-order-export-<session>.jsonl` | alles, was die Session ausgegeben hat |
| `60-order-export-<session>-checks.log` | Ausgabe der roten Checks, die sie reparieren soll |

Die Factory löscht diese Dateien nie. Meist brauchst du sie nicht: Testprotokoll und Review liegen im Task-Ordner, und mit `claude --resume` aus dem Kommentar fragst du die Session selbst.

## Anhalten und neu starten

Den Dienst steuerst du mit `systemctl`, `agentic-factory` hat keine eigenen Befehle zum Anhalten und Neustarten. Nach `stop` beendet die Factory ihre Sessions, pusht, was fertig ist, und endet. Mit dem Task-Ordner gehen dabei alle Commits der werkbank mit, die noch nicht gepusht sind. Das dauert höchstens 5 Minuten. Die Tickets behalten ihren Stand, zum Beispiel `factory:running`, und bekommen keinen Kommentar. Beim nächsten Start gehen dieselben Sessions weiter.

- **Du darfst jederzeit anhalten oder den Rechner ausschalten.** Nach einem Neustart des Rechners läuft der Dienst von selbst wieder an, in WSL erst, wenn du WSL öffnest.
- **Mit jedem Start wechselt die Factory auch die Version,** wenn es eine [neuere](#auf-eine-neue-version-wechseln) gibt.
- **Neu starten musst du,** wenn du mit `agentic-factory add` eine weitere werkbank angemeldet hast. Eine geänderte `config.json` liest sie von selbst.

## Einen einzelnen Lauf anhalten

Setze am Ticket das Label für `blocked`, in GitHub `factory:blocked`, in Jira `factory-blocked`. Oder schließe das Ticket. Das geht auch vom Handy.

Etwa eine Minute später beendet die Factory nur diesen Lauf, pusht die fertigen Commits und schreibt `Factory: blocked` mit dem Grund `stopped by a person`. Was noch nicht committet war, bleibt im Worktree. Alle anderen Läufe gehen weiter.

- **Plan ändern:** Warte erst auf diesen Kommentar.
- **Weitermachen:** Öffne ein geschlossenes Ticket wieder, entferne `blocked` und gib es [neu frei](04-erster-task.md#wenn-das-ticket-auf-blocked-steht). Dieselbe Session geht weiter und liest den Plan neu.
- **Das reicht nicht:** Entfernst du nur die Zuweisung oder das Label `factory:running`, läuft alles weiter.

## Auf eine neue Version wechseln

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TB
  accTitle: Update mit Probe und Rückfall
  accDescr: Bei jedem Start sucht der Dienst eine neuere Version. Passt sie nicht oder scheitert ihre Probe, läuft die bisherige weiter. Unterbrochene Läufe bringt die bisherige Version zuerst zu Ende. Besteht die neue die Probe, wird sie aktiv und aktualisiert die Skills in jeder werkbank.
  start["Dienst startet"] --> neu{"Gibt es eine<br/>neuere Version?"}
  neu -->|"nein"| alt["Bisherige Version läuft"]
  neu -->|"ja"| passt{"Lässt sie sich laden, und passt<br/>sie zu allen werkbanken?"}
  passt -->|"nein"| alt
  passt -->|"ja"| offen{"Sind Läufe<br/>unterbrochen?"}
  offen -->|"ja"| zuerst["Bisherige Version<br/>bringt sie zu Ende"]
  zuerst -->|"dann neuer Start"| start
  offen -->|"nein"| probe{"Probe: Schafft die neue<br/>Version die erste Runde?"}
  probe -->|"nein, Rückfall"| alt
  probe -->|"ja"| aktiv["Neue Version ist aktiv"]
  aktiv --> skills["Skills jeder werkbank<br/>aktualisieren und pushen"]
```

Die Factory sucht **bei jedem Start** nach einer neueren Version und wechselt von selbst. Sind Läufe unterbrochen, bringt die bisherige Version sie vorher zu Ende. Die neue läuft zuerst auf Probe: Erst wenn sie eine Runde lang alle werkbanken geprüft und ihre Tickets gelesen hat, wird sie aktiv. Passt sie nicht oder scheitert die Probe, läuft die bisherige weiter, und `status` nennt den Grund hinter `not used:`.

Läuft die Factory wochenlang durch, wechselt sie also nicht. So stößt du es an:

| Befehl | Was mit laufenden Tasks passiert |
|---|---|
| `agentic-factory update` | Sie laufen ungestört zu Ende, andere beginnen nicht. Dann wechselt die Factory |
| `systemctl --user restart agentic-factory` | Sie werden kurz unterbrochen. Die bisherige Version setzt sie fort, dann wechselt die Factory |

**Danach zieht die Factory die Skills nach:** Sind in einer werkbank alle Läufe beendet, aktualisiert sie dort Skills und Skripte, committet sie als `agentic-factory 3.0.1: update skills and scripts` und pusht `main`. Dabei gehen alle Commits der werkbank mit, die noch nicht gepusht sind. Auf anderen Rechnern holst du die neuen Skills mit `git pull`.

Hat jemand eine dieser Dateien von Hand geändert, wartet das Update, und in dieser werkbank startet nichts. `status` nennt dann den Grund.

**Neue Hooks** trägt dasselbe Update in `.claude/settings.json` ein, die Nachricht des Commits nennt sie. Hast du dort offene Änderungen oder ist die Datei kein gültiges JSON, warten nur die Hooks. `check` und `status` zeigen dann eine Zeile mit `warn` und dem Befehl zum Nachholen, und Tasks starten weiter. Einzelheiten: [Hooks and Merge Rule](../README.md#hooks-and-merge-rule).

Von 2.x auf 3.0.0 wechselst du einmal von Hand: [Moving from 2.x](../README.md#moving-from-2x).

## Zurück auf die alte Version

Macht eine neue Version Ärger, installierst du die vorige:

```bash
agentic-factory install 3.0.0
```

Die Factory bleibt dabei, bis eine Version erscheint, die neuer ist als alle bisherigen. Arbeitet sie gerade an einem Ticket, ändert `install` nichts und sagt das. Warte dann, oder halte den Dienst vorher an. Der Lauf geht mit der installierten Version weiter.

Die neueren Skills dürfen bleiben, solange `agentic-factory check` nicht `do not fit together` meldet. Sonst machst du auch sie rückgängig. Halte den Dienst **zuerst** an, sonst aktualisiert die neue Version sie gleich wieder:

```bash
systemctl --user stop agentic-factory
cd ~/team-werkbank
git log --oneline --grep "update skills and scripts"
git revert <commit>
git push
agentic-factory install 3.0.0
```

`install` startet den Dienst wieder.

## Wenn das Kontingent leer ist

Du musst nichts tun. Solange dein Kontingent bei Claude aufgebraucht ist, beginnt die Factory in keiner werkbank etwas Neues. `status` zeigt `quota used up: nothing starts before …`.

- **Kommt es innerhalb von 300 Minuten wieder,** wartet die laufende Session, und das Ticket bleibt auf `started`.
- **Dauert es länger,** endet der Lauf mit dem Kommentar `Factory: quota used up`, und das Ticket geht zurück auf `released`. Später macht die Factory von selbst weiter, ohne neue Freigabe.
- **Nennt Claude keine Zeit,** versucht sie es nach 30 Minuten mit einem einzelnen Lauf.

Die Factory und deine eigenen Sessions nutzen dieselbe Anmeldung und damit dasselbe Kontingent.

## Mehr dazu

- [Installing the Factory](../README.md#installing-the-factory): was wo auf dem Rechner liegt
- [Updating the Factory](../README.md#updating-the-factory): wann eine gescheiterte Version noch einmal versucht wird
- [Skills and Scripts of the Workspaces](../README.md#skills-and-scripts-of-the-workspaces): was das Update der Skills aufhält
- [From Label to Pull Request](../README.md#from-label-to-pull-request): unterbrochene Läufe, auch beim Wechsel auf einen anderen Rechner

---

[Zurück: Was macht die Factory mit meinem Ticket?](06-factory.md) · [Startseite](README.md) · [Weiter: Was tue ich, wenn etwas hängt?](08-fehler-beheben.md)
