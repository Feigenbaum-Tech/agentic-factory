# 8 Was tue ich, wenn etwas hängt?

Danach findest du zu der Meldung, die du siehst, die Ursache und den nächsten Schritt.

*Gilt für Version 3.2.0.*

Sieh zuerst an zwei Stellen nach: Steht das Ticket auf `blocked`, lies den **Kommentar am Ticket**. Sonst rufe **`agentic-factory status`** auf. Beide nennen den Grund und oft gleich den nächsten Schritt.

| Was du siehst | Abschnitt |
|---|---|
| Ein freigegebenes Ticket bleibt liegen | [Mein Ticket startet nicht](#mein-ticket-startet-nicht) |
| Das Ticket trägt `blocked` | [Das Ticket steht auf `blocked`](#das-ticket-steht-auf-blocked) |
| `check` zeigt `FAIL`, `status` zeigt `nothing starts here` | [`check` meldet `FAIL`](#check-meldet-fail) |
| `status` zeigt `not running` | [Der Dienst läuft nicht](#der-dienst-läuft-nicht) |
| `quota used up` | [Das Kontingent ist leer](#das-kontingent-ist-leer) |
| In Jira startet gar nichts mehr | [Die Anmeldung bei Jira ist abgelaufen](#die-anmeldung-bei-jira-ist-abgelaufen) |
| `set_status` oder `did not get the status` | [Ein Statuswechsel wird abgelehnt](#ein-statuswechsel-wird-abgelehnt) |

In den Meldungen auf dieser Seite stehen spitze Klammern für eure Namen, Zahlen und Pfade. `…` heißt, dass die Meldung weitergeht.

## Mein Ticket startet nicht

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TB
  accTitle: Entscheidungsbaum „Mein Ticket startet nicht“
  accDescr: Steht das Ticket auf blocked, lies den Kommentar. Sonst rufe status auf und prüfe der Reihe nach. Läuft der Dienst nicht, starte ihn. Ist das Kontingent leer, warte. Meldet die werkbank nothing starts here, behebe das FAIL. Steht das Ticket unter not started, behebe den Grund daneben. Steht unten ein frischer last error, behebe ihn. Sonst prüfe die Freigabe.
  q0{"Steht das Ticket<br/>auf blocked?"} -->|"ja"| a0["Kommentar am Ticket lesen"]
  q0 -->|"nein, status aufrufen"| q1{"not running?"}
  q1 -->|"ja"| a1["Dienst starten"]
  q1 -->|"nein"| q2{"quota used up?"}
  q2 -->|"ja"| a2["Warten, es geht<br/>von selbst weiter"]
  q2 -->|"nein"| q3{"nothing starts here?"}
  q3 -->|"ja"| a3["FAIL darunter beheben"]
  q3 -->|"nein"| q4{"Ticket unter not started?"}
  q4 -->|"ja"| a4["Grund daneben beheben"]
  q4 -->|"nein"| q5{"Frischer last error?"}
  q5 -->|"ja"| a5["Diesen Fehler beheben"]
  q5 -->|"nein"| a6["Freigabe prüfen"]
```

Gehe die Ausgabe von `status` in dieser Reihenfolge durch, der erste Treffer zählt: Läuft der Dienst nicht, ist das Kontingent leer oder meldet die werkbank ein `FAIL`, beginnt kein Ticket. Erst danach kommt es auf das einzelne Ticket an. Unter `not started` steht sein Grund:

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `is released, but assigned to nobody; assign it to <konto>` | Niemand ist zugewiesen | Ticket dem Konto der Factory zuweisen |
| `is assigned to <person>, not to <konto>` | Es ist nur anderen zugewiesen | das Konto der Factory zuweisen, in GitHub gern zusätzlich |
| `is released, but still blocked; take off <name> to start it` | Es trägt Freigabe und `blocked` | das genannte Label entfernen |
| `waits for <ticket> (<titel>) to be closed` | Ein anderes Ticket blockiert es | nichts, es beginnt danach von selbst. Stimmt die Abhängigkeit nicht, entferne sie am Ticket |
| `stands as started, but no run of this computer works on it` | Die Factory eines anderen Rechners arbeitet daran, oder jemand hat den Stand von Hand gesetzt | dort nachsehen. Arbeitet keine daran, das Ticket neu freigeben, in GitHub vorher `factory:running` entfernen |

**Das Ticket fehlt in `status` ganz?** Dann prüfe:

- Ist die Freigabe schon länger als eine Minute her? So oft liest die Factory die Tickets.
- Ist das Ticket offen, und steht sein Label oder Status als `released` in `.agentic-factory/config.json`?
- Liegt es in dem Repo oder Projekt, das dort steht?
- Zeigt `status` oben `update to <version> …`? Dann beginnt vor dem [Update](07-betrieb.md#auf-eine-neue-version-wechseln) nichts Neues.

## Das Ticket steht auf `blocked`

Der Kommentar `Factory: blocked` nennt den Grund. Behebe ihn, entferne `blocked` und gib das Ticket [neu frei](04-erster-task.md#wenn-das-ticket-auf-blocked-steht). Die Factory macht dort weiter, wo der Task steht.

### Task und Plan

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `no open task in tasks/ has <ticket> as its first reference; run /create-task <nummer> first` | Es gibt keinen Task zum Ticket | Task anlegen. Liegt er nur auf einem anderen Rechner, dort pushen |
| `tasks/<slug> has the workflow freestyle, …` | In `freestyle` startet die Factory nichts | [Workflow wählen](05-planen.md#welchen-workflow-nehme-ich), der Befehl steht in der Meldung |
| `tasks/<slug> is at <stand>, and the next step is yours: <schritt>` | Du bist dran, meist fehlt der Plan | den genannten Schritt machen |
| `released for the documents, but the next step of the task is <schritt>` | in Jira der falsche Status für die Freigabe | auf den anderen Status schieben, meist `Ready for Implementation` |
| `phase <n> of tasks/<slug>/<plan> has no Repositories: line; add it …` | Die Factory weiß nicht, welche Repos die Phase ändert | [Zeile ergänzen](05-planen.md#was-die-factory-aus-dem-plan-liest) |
| `phase <n> "<titel>" of … changes no code repository (Repositories: none) and stands before the open phase <m>; …` | Eine Aufgabe für dich steht vor einer Phase mit Code | erledigen und abhaken, oder hinter die Phasen mit Code schieben |
| `tasks/<slug> names <repo>, which is not an own repository in .agentic-factory/workspace.json` | Der Name im Plan ist falsch, oder das Repo fehlt in der werkbank | Namen im Plan berichtigen oder das Repo [aufnehmen](../README.md#repositories) |

Hast du Plan oder Task geändert, pushe das vor der Freigabe:

```bash
bun .agentic-factory/bin/task.ts release 60-order-export
```

### Klon und Worktree

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `uncommitted changes in <pfad>; commit or discard them first` | Ein früherer Lauf ist mitten in einer Phase gescheitert, oder du hast dort gearbeitet | mit `git -C <pfad> status` ansehen, dann committen oder verwerfen |
| `<repo> is not cloned at <pfad>; run: bun .agentic-factory/bin/workspace.ts sync` | Der Klon fehlt auf diesem Rechner | den Befehl in der werkbank ausführen |
| `the worktree <pfad> was created, but its setup failed (<grund>); …` | Etwa `npm ci` ist gescheitert | Einrichtung im Worktree von Hand zu Ende bringen |
| `the setup of the worktree <pfad> was interrupted, …` | Die Factory endete mitten in der Einrichtung | den Befehl aus der Meldung ausführen, er entfernt den Worktree. Der nächste Lauf legt ihn neu an |
| `<branch> of <repo> has diverged from origin; …` | Auf GitHub und auf diesem Rechner liegen verschiedene Commits | im Worktree zusammenführen |
| `cannot push <branch> of <repo>: <meldung>` | GitHub hat den Push nicht angenommen | Schreibrecht des Kontos prüfen. In der werkbank darf `main` [nicht geschützt](09-sicherheit.md#geschützter-main) sein |
| `no token for the GitHub account <konto> of <repo>; log in with: gh auth login` | Dieses Konto ist bei `gh` nicht angemeldet | `gh auth login` |

### Session

| Du siehst | Ursache | Das hilft |
|---|---|---|
| ein freier Satz | Die Session kam nicht weiter, ein Test blieb rot, oder das Review hat einen Mangel gefunden | `NN-test-protocol.md` oder `NN-review.md` im Task-Ordner lesen, beheben und committen |
| `time limit: session ended after 120 minutes without progress` | So lange kam kein neues ✅ dazu | mit `claude --resume` aus dem Kommentar fragen, woran es hing. Zu große Phasen im Plan teilen |
| `idle limit: session ended after 30 minutes without output` | Meist hing ein Befehl | ebenso fragen und den Befehl selbst im Worktree ausprobieren |
| `tasks/<slug> already has a running session (PID <pid>); end it with: kill <pid>` | Am selben Task arbeitet schon eine Session der Factory | ihr Ende abwarten oder sie mit dem genannten Befehl beenden |
| `stopped by a person` | Jemand hat den Lauf am Ticket [angehalten](07-betrieb.md#einen-einzelnen-lauf-anhalten) | freigeben, wenn es weitergehen soll |

Nach einem Zeitlimit liegen oft offene Änderungen im Worktree. Committe oder verwirf sie, sonst endet der nächste Lauf mit `uncommitted changes`.

### PR und CI

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `failed checks: <repo> (<check>); 3 repairs did not help, <repo> stays a draft` | Die CI bleibt rot | im Worktree selbst reparieren und committen. Den Push macht der nächste Lauf |
| `no check has started for commit <commit> of <repo> after 10 minutes` | Das Repo hat keine CI, oder sie läuft nicht bei Pull Requests | CI einrichten |
| `checks of <repo> are still open (<check>) after 60 minutes` | Die CI hängt oder braucht länger | auf GitHub nachsehen, danach neu freigeben |
| `pull request #<n> of <repo> conflicts with its base branch in <datei>; …` | Jemand hat dieselbe Stelle geändert | im Worktree `git fetch`, dann `git merge origin/main`, Konflikt lösen, committen |
| `pull request #<n> of <repo> was closed without a merge; reopen it or open a new one` | Der PR ist zu | auf GitHub wieder öffnen |
| `pull request #<n> of <repo> is merged already, but the task branch has newer commits: …` | Nach dem Merge kamen Commits dazu | selbst einen PR dafür öffnen |

## `check` meldet `FAIL`

Solange ein `FAIL` da ist, beginnt in dieser werkbank nichts, die Tickets bleiben freigegeben. `status` zeigt dieselben Meldungen unter `nothing starts here`. Meist steht hinter `->`, was hilft. Nach der Reparatur musst du nichts neu starten, die Factory prüft jede Minute.

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `Claude is not logged in` oder `the login of Claude ended on <datum>` | Die Anmeldung fehlt oder ist abgelaufen | `claude auth login` |
| `no GitHub token for the account <konto>; log in with: gh auth login` | Das Konto der Config ist bei `gh` nicht angemeldet | `gh auth login` mit genau diesem Konto |
| `the ticket tool is logged in as <konto>, not as <konto>` | Angemeldet ist ein anderes Konto als in der Config, meist in Jira | mit dem richtigen anmelden oder `account` in der Config ändern |
| `<konto> may not write to the ticket tool` | Dem Konto fehlt das Schreibrecht | Schreibrecht im Repo mit den Issues geben |
| `label <name> is missing in the ticket tool` | Das Label gibt es nicht | anlegen oder `/setup` machen lassen |
| `<ordner> has no .agentic-factory/config.json; …` | Das Ticketsystem ist nicht angeschlossen, oder jemand hat die Config auf einem anderen Rechner geschrieben | [Seite 3](03-einrichten.md#5-ticketsystem-anschließen). Ist die Config schon gepusht, reicht `git pull` in der werkbank |
| `factory config schema_version must be 2; let /setup write the file anew` | Die Config stammt aus 2.x | `/setup` |
| `deny list <pfad> cannot be read: <meldung>` | Die Datei fehlt oder ist kein gültiges JSON | [Seite 3](03-einrichten.md#6-deny-liste-schreiben) |
| `the deny list lets a run change the factory or its skills` | Pflichtregeln fehlen, oft weil die werkbank in einem anderen Ordner liegt | die Regeln hinter `->` übernehmen |
| `<programm> <version> is too old` oder `cannot run <programm>: …` | Das Programm ist zu alt, fehlt oder wird nicht gefunden | installieren, siehe unten |
| `<programm>, which sets up new worktrees, is not on the PATH of the factory` | Ein Code-Repo braucht es für seine Einrichtung | installieren, siehe unten |
| `<werkbank> is on <branch>; a run needs main` | In der werkbank ist ein anderer Branch ausgecheckt | `git switch main` |
| `cannot merge origin/main in <werkbank>: <meldung>` | Offene Änderungen liegen im Weg, oder es gibt einen Konflikt. Das zeigt nur `status` | committen oder verwerfen, bei einem Konflikt selbst zusammenführen |
| `skills <version> are older than factory <version>` | Die Factory hat gewechselt, die Skills noch nicht | nichts, sie zieht sie nach, sobald dort kein Lauf mehr arbeitet |
| `the update of the skills to <version> waits: <grund>` | Meist hat jemand Dateien des Setups geändert. Das zeigt nur `status` | tun, was hinter `->` steht |
| `<datei> lacks entries of the factory (…)` mit `warn` | Das Update hat Hooks oder die Merge-Regel ausgelassen, etwa wegen offener Änderungen in `.claude/settings.json`. Tasks starten trotzdem | tun, was hinter `->` steht |
| `<programm> is missing: without it no knowledge is committed from here` mit `warn` | `gitleaks`, Python oder PyYAML fehlt. Geänderte Wissensseiten kommen von diesem Rechner nicht auf `main`, Tasks starten trotzdem | installieren, siehe [Seite 3](03-einrichten.md) |
| `.agentic-factory/config.json has no knowledge and calls.create: …` mit `warn` | Der Config fehlt, was die Factory für das [Ticket zum Wissen](07-betrieb.md#ticket-zum-wissen) braucht. Pflege und Tasks laufen trotzdem | erst jeden Rechner auf 3.2.0 oder neuer bringen, dann `/setup`: Ältere Versionen lehnen die neuen Felder ab |
| `label factory:knowledge is missing in the ticket tool: …` mit `warn` | Das Label für dieses Ticket gibt es nicht | anlegen oder `/setup` machen lassen |

**`check` ist grün, aber `status` findet ein Programm nicht?** Der Dienst kennt nur den `PATH` des Terminals, in dem du `install` aufgerufen hast. Öffne ein Terminal, das das Programm findet, und rufe dort `agentic-factory install 3.0.0` noch einmal auf, mit der Version, die bei dir läuft. Gibt es schon eine neuere, wechselt die Factory danach nicht mehr von selbst dorthin. Nimm dann gleich diese.

## Der Dienst läuft nicht

Starte ihn, und sieh nach, was er sagt:

```bash
systemctl --user start agentic-factory
journalctl --user -u agentic-factory -n 50
```

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `not running; last seen <zeit>` | Der Dienst wurde angehalten, WSL war zu, oder er hängt | starten. Hilft das nicht, `systemctl --user restart agentic-factory` |
| `the factory has not run here yet` | Er hat noch nie gearbeitet, meist ist keine werkbank angemeldet | `agentic-factory add ~/team-werkbank` |
| `no workspace yet; add one with: agentic-factory add <folder>` | Keine werkbank ist angemeldet | ebenso. Der Dienst startet alle 10 Sekunden neu und findet sie dann |
| `the factory already runs on this computer (PID <pid>)` | Eine zweite Factory läuft, etwa in einem Terminal | eine davon beenden. Je Rechner gibt es nur eine |

- **In WSL** läuft der Dienst nur, solange WSL offen ist. Lass ein Terminal oder einen Editor darin offen.
- **Scheitert schon `systemctl`,** fehlt systemd: [Seite 3](03-einrichten.md#linux-mit-systemd).
- **Läuft eine neue Version nicht,** nennt `status` hinter `newest:` den Grund. Die bisherige arbeitet weiter: [Seite 7](07-betrieb.md#auf-eine-neue-version-wechseln).

## Das Kontingent ist leer

Du siehst `quota used up: nothing starts before <zeit>` in `status` oder `Factory: quota used up` am Ticket. Das ist kein Fehler, und du musst nichts freigeben: Die Factory macht von selbst weiter, sobald Claude wieder antwortet. Was bis dahin mit laufenden Tickets passiert, steht auf [Seite 7](07-betrieb.md#wenn-das-kontingent-leer-ist).

## Die Anmeldung bei Jira ist abgelaufen

Neue Tickets starten nicht mehr. `agentic-factory check` zeigt ein `FAIL`, das mit `me:` beginnt, dahinter steht die Meldung von `twg`. In `status` steht sie unter `last error`, auch wenn die werkbank dort noch `ready` ist.

1. Melde dich in deinem eigenen Terminal an: `twg login`.
2. Prüfe mit `twg whoami`, ob es das Konto aus der Config ist.
3. Rufe `agentic-factory check` auf.

Mehr ist nicht nötig. Laufende Tasks arbeiten währenddessen weiter. Ist einer fertig, zeigt `status` so lange `ended, but the ticket does not say so yet`. Nach der Anmeldung trägt die Factory das Ergebnis ein.

## Ein Statuswechsel wird abgelehnt

Jira erlaubt nicht jeden Wechsel von jedem Status aus. Verweigert es einen während eines Laufs, endet er in `blocked`. Nur beim letzten Wechsel nach dem Merge gibt es keinen Lauf mehr: Dann bleibt das Ticket auf seinem Status, und die Meldung steht in `status` unter `last error`.

| Du siehst | Ursache | Das hilft |
|---|---|---|
| `set_status <ticket> <status>: <meldung>` | Jira hat den Wechsel abgelehnt: Er fehlt im Workflow, ein Pflichtfeld ist leer, oder den Status gibt es nicht | die Meldung lesen, dann den Workflow in Jira oder den Namen in der Config ändern |
| `<ticket> did not get the status <status>` | Der Aufruf ging durch, das Ticket steht aber nicht auf diesem Status | ebenso |

Prüfe danach alle Wechsel an einem offenen Test-Ticket, an dem niemand arbeitet. Der Dienst muss dafür stehen, und das Test-Ticket endet auf dem Status für gemergte Tickets:

```bash
systemctl --user stop agentic-factory
cd ~/team-werkbank
agentic-factory try KEY-40 --config .agentic-factory/config.json
systemctl --user start agentic-factory
```

Gib dann das blockierte Ticket neu frei. Seine Arbeit ist nicht verloren, die Factory macht dort weiter, wo der Task steht. Fehlte nur der Wechsel nach dem Merge, versucht sie ihn von selbst noch einmal.

## Nichts davon passt

Die Tabellen zeigen die häufigen Meldungen, nicht alle. Für jede andere gilt:

1. Lies den ganzen Kommentar bei `blocked` oder die Zeilen in `status`. Dort steht der Grund, oft mit dem Befehl, der hilft.
2. Rufe `agentic-factory check` auf.
3. Sieh in die [Logs](07-betrieb.md#logs-finden).

## Mehr dazu

- [From Label to Pull Request](../README.md#from-label-to-pull-request): was `check` prüft und wann ein Ticket wartet
- [From Plan to Pull Request](../README.md#from-plan-to-pull-request): woran ein Lauf enden kann und was der nächste tut
- [Skills and Scripts of the Workspaces](../README.md#skills-and-scripts-of-the-workspaces): was das Update der Skills aufhält
- [Tickets in Jira](../README.md#tickets-in-jira): bekannte Grenzen

---

[Zurück: Wie betreibe ich die Factory im Alltag?](07-betrieb.md) · [Startseite](README.md) · [Weiter: Was darf die Factory, und was nicht?](09-sicherheit.md)
