# 9 Was darf die Factory, und was nicht?

Danach weißt du, wer was freigibt, welche Rechte eine Session hat und was du selbst schützen musst.

*Gilt für Version 3.2.0.*

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TB
  accTitle: Wer gibt was frei
  accDescr: Der Mensch gibt das Ticket frei. In der Factory schreibt eine Session den Code und committet, das Programm pusht den Branch des Tasks und öffnet einen Entwurfs-PR. GitHub prüft ihn mit der CI. Sind die Checks grün, markiert das Programm den PR als bereit. Der Mensch prüft und mergt, und GitHub lässt den Merge nur zu, wenn eure Regeln für main erfüllt sind.
  frei["1 Mensch<br/>gibt das Ticket frei"]
  session["2 Session der Factory<br/>schreibt Code und committet"]
  programm["3 Programm der Factory<br/>pusht den Branch<br/>und öffnet den Entwurfs-PR"]
  ci["4 GitHub<br/>prüft den PR mit der CI"]
  bereit["5 Programm der Factory<br/>markiert den PR als bereit"]
  merge["6 Mensch<br/>prüft den PR und mergt"]
  regeln["7 GitHub<br/>lässt den Merge zu, wenn eure Regeln für main erfüllt sind"]
  frei --> session --> programm --> ci
  ci -->|"alles grün"| bereit --> merge --> regeln
```

Am Anfang und am Ende entscheidet ein Mensch: Ohne Freigabe beginnt kein Ticket, und gemergt wird nur von Menschen. Dazwischen arbeiten zwei Teile der Factory mit verschiedenen Rechten. Die **Session** ist Claude Code, sie schreibt den Code. Das **Programm** der Factory hat den Zugang zu GitHub und zum Ticketsystem. GitHub prüft mit der CI und setzt eure Regeln für `main` durch.

## Wer darf was?

| Wer | Darf | Darf nicht |
|---|---|---|
| Session | Dokumente schreiben, Code auf dem Branch des Tasks committen | pushen, PRs öffnen, Tickets ändern, Rückfragen stellen |
| Programm der Factory | Branch des Tasks und `main` der werkbank pushen, PRs öffnen, Ticket ändern | mergen, mit Gewalt pushen |
| Mensch | freigeben, mergen, Einstellungen und Rechte ändern | |

**Eine Session läuft unter deinem Benutzer.** Sie erreicht also, was du auf dem Rechner erreichst, außer es ist gesperrt:

- **Anmeldungen fehlen ihr:** Tokens, `ANTHROPIC_API_KEY` und den SSH-Agenten aus deiner Umgebung bekommt sie nicht. `gh` ist für sie nicht angemeldet, und deine MCP-Server hat sie nicht.
- **Einige Programme scheitern:** `ssh`, `scp`, `sftp`, `ssh-add`, `keyctl` und bei Jira `twg` melden `is not available in a session without a person`. Ein Aufruf mit vollem Pfad umgeht diese Sperre, dafür gibt es Regeln wie `Bash(*/ssh *)`.
- **Alles Übrige regelt die [Deny-Liste](#die-deny-liste).**

## Eine Freigabe ist ein Auftrag

**Wer am Ticket Label oder Status setzen und es zuweisen darf, kann einen Lauf auslösen.** Die Factory prüft nicht, wer es war. Es muss nur in der werkbank einen Task dazu geben, bei dem die Factory an der Reihe ist.

- **Halte den Kreis klein.** Gib diese Rechte im Ticketsystem nur Personen, die Läufe auslösen dürfen. Dasselbe gilt für Schreibrechte in der werkbank.
- **Es zählt der Plan, der beim Start gilt.** Wer in die werkbank pushen darf, kann ihn nach deiner Freigabe noch ändern. Der Kommentar `Factory: started` nennt den Commit.
- **Lies auch das Ticket.** `/create-task` übernimmt es im Wortlaut, und die Agenten lesen es. Prüfe Tickets von Fremden, bevor du daraus einen Task machst.

Wie du freigibst, zeigt [Seite 4](04-erster-task.md#2-task-anlegen-und-zum-ersten-mal-freigeben), wie du einen Lauf anhältst, [Seite 7](07-betrieb.md#einen-einzelnen-lauf-anhalten).

## Tokens und Anmeldungen

Die Factory hat keine eigenen Zugänge, sie nutzt die Anmeldungen auf deinem Rechner:

| Zugang | Wie sie ihn nutzt |
|---|---|
| GitHub | Das Programm holt das Token des Kontos von `gh`, gibt es nur dem einzelnen Aufruf mit und speichert es nicht |
| Jira | Das Programm ruft `twg` auf, das seine eigene Anmeldung hat |
| Claude | Die Sessions nutzen deine Anmeldung und damit dein Kontingent |

- **Schreibe kein Token in die werkbank,** auch nicht in `config.json`, Pläne oder Wissen. Dort stehen nur Kontonamen.
- **Melde Git nur über `gh` an,** wie auf [Seite 3](03-einrichten.md#anmeldungen). Liegt ein Token in `~/.git-credentials`, könnte auch eine Session damit pushen.
- **Was die Factory schreibt, lesen andere:** Der Grund bei `blocked` kann Ausgaben von Programmen enthalten und steht als Kommentar am Ticket. In einem öffentlichen Repo sieht ihn jeder, ebenso den Text des PR.
- **Das [Ticket zum Wissen](07-betrieb.md#ticket-zum-wissen)** nennt Seiten, offene Fragen und den Grund eines Fehlers. Liegen die Tickets in einem öffentlichen Repo, steht das dort für alle, auch wenn die werkbank privat ist. Den Text prüft vorher `gitleaks` auf Secrets.
- **Die Logs** bleiben auf deinem Rechner, und nur dein Benutzer darf sie lesen.

## Die Deny-Liste

`.claude/factory.settings.json` sagt, was Sessions der Factory nicht dürfen. Ohne sie startet kein Lauf. Ein vollständiges Beispiel steht auf [Seite 3](03-einrichten.md#6-deny-liste-schreiben). Sie hat drei Aufgaben:

| Schützt | Beispiel | Prüft `check` das? |
|---|---|---|
| die Factory, ihre Skills und die Liste selbst | `Edit(~/team-werkbank/.claude/**)` | ja, sieben Regeln sind Pflicht |
| Zugangsdaten in deinem Home-Ordner | `Read(~/.ssh/**)`, bei Jira `Read(~/.config/twg/**)` | nein |
| vor Befehlen mit Folgen außerhalb des Tasks | `Bash(ssh *)`, dazu eure Befehle zum Ausrollen | nur, dass es mindestens eine Regel für `Bash` gibt |

**Die Liste ist ein Netz, kein Zaun.** Sie erkennt nicht jede Schreibweise eines Befehls. Verlasse dich bei wichtigen Dingen nicht auf sie allein: Zugänge, die eine Session auf keinen Fall nutzen darf, etwa zu Produktivsystemen, gehören nicht auf diesen Rechner.

Die Liste gilt nur für die Factory. In deinen eigenen Sessions gelten [deine Rechte in Claude Code](02-werkbank.md#was-agenten-dürfen).

## Geschützter `main`

| Repo | `main` schützen? | Warum |
|---|---|---|
| Code-Repos | **ja, am besten mit PR und CI als Pflicht** | Die Factory pusht dort nur den Branch des Tasks. So kommt auch durch ein Versehen nichts ohne PR nach `main` |
| werkbank | **nein** | Die Factory pusht direkt auf `main` |

Fünf Vorgänge pushen `main` der werkbank: ein Lauf mit seinem Task-Ordner, das [Update der Skills](07-betrieb.md#auf-eine-neue-version-wechseln), die Freigabe mit `task.ts release`, geänderte Wissensseiten mit `knowledge.ts save` und die [Pflege des Wissens](../README.md#care-of-the-pages) mit `agentic-factory maintain` oder jede Woche durch den Dienst. Wissensseiten prüft vorher ein Skript auf [Secrets](../README.md#checked-before-it-is-pushed), und die Pflege darf nur `knowledge/` und `log.md` ändern. **Außer bei der Pflege gehen jedes Mal alle Commits mit, die noch nicht gepusht sind.** Committe dort deshalb nichts auf `main`, was noch niemand sehen soll.

Nimmt GitHub den Push nicht an, holt die Factory neue Commits und versucht es höchstens dreimal. Gibt es nichts Neues, hört sie sofort auf, und der Lauf endet in `blocked` mit `cannot push main of <werkbank>: …`. Mit Gewalt pusht sie nie.

## Kurz geprüft

- Die Deny-Liste ist geschrieben und um eure eigenen Befehle ergänzt.
- `main` ist in jedem Code-Repo geschützt, in der werkbank nicht.
- Label und Status kann nur setzen, wer Läufe auslösen darf.
- Auf dem Rechner der Factory liegen keine Zugänge zu Produktivsystemen.

## Mehr dazu

- [Unattended Run](../README.md#unattended-run): Regeln und Ende einer Session
- [From Label to Pull Request](../README.md#from-label-to-pull-request): Freigabe und Pflichtregeln der Deny-Liste
- [Repository account](../README.md#repository-account): mehrere GitHub-Konten in einer werkbank

---

[Zurück: Was tue ich, wenn etwas hängt?](08-fehler-beheben.md) · [Startseite](README.md) · [Weiter: Welche Befehle gibt es?](10-befehle.md)
