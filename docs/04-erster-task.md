# 4 Wie bringe ich mein erstes Ticket bis zum Merge?

Danach hast du ein Ticket durch alle Schritte gebracht, vom Schreiben bis zum gemergten Pull Request (PR), und erkennst am Ticket, wer gerade dran ist.

*Gilt für Version 3.1.0.*

```mermaid
sequenceDiagram
  accTitle: Der erste Task in acht Schritten
  accDescr: Der Mensch schreibt das Ticket, legt den Task an und gibt ihn frei. Die Factory schreibt die Dokumente. Der Mensch entscheidet die Fragen, lässt den Plan schreiben und gibt ihn frei. Die Factory setzt ihn um und öffnet den Pull Request. Der Mensch prüft, mergt und hakt seine Phase ab. Die Factory schließt das Ticket.
  participant du as Du
  participant ticket as Ticket
  participant factory as Factory
  du->>ticket: 1 schreiben und zuweisen
  du->>ticket: 2 Task anlegen, erste Freigabe
  factory->>ticket: 3 Dokumente sind fertig
  Note over du: 4 Fragen entscheiden
  du->>ticket: 5 Plan lesen, zweite Freigabe
  factory->>ticket: 6 PR ist bereit
  Note over du: 7 prüfen, mergen, abhaken
  factory->>ticket: 8 schließen
```

Du und die Factory übergebt euch die Arbeit am Ticket: Zweimal gibst du frei, zweimal meldet die Factory ein Ergebnis. Dazwischen entscheidest du die offenen Fragen, am Ende prüfst und mergst du. Zum Schluss wird das Ticket geschlossen.

Das Beispiel ist der Export der Bestellungen im Repo `shop`, mit dem Workflow `rpi`. Die werkbank ist nach [Seite 3](03-einrichten.md) eingerichtet, und `agentic-factory check` meldet kein `FAIL`. Je werkbank gibt es ein Ticketsystem, lies also nur die Spalte oder das Bild für deines.

## Woran du den Stand erkennst

| Stand | GitHub | Jira | Wer ist dran |
|---|---|---|---|
| Dokumente freigegeben | Label `factory:ready` | Status `Ready` | Factory |
| Dokumente entstehen | Label `factory:running` | Status `Planning`, Label `factory-running` | Factory |
| Dokumente fertig | Label `factory:review` | Status `Planning`, ohne `factory-running` | **du** |
| Plan freigegeben | Label `factory:ready` | Status `Ready for Implementation` | Factory |
| Plan wird umgesetzt | Label `factory:running` | Status `Implementing` | Factory |
| PR bereit | Label `factory:review` | Status `Code Review` | **du** |
| Fertig | Issue geschlossen | Status `Done` | niemand |
| Es geht nicht weiter | Label `factory:blocked` | Label `factory-blocked` | **du**, siehe [unten](#wenn-das-ticket-auf-blocked-steht) |

Daneben zeigt ein Label den Schritt des Tasks, in GitHub zum Beispiel `step:plan`, in Jira `step-plan`. Die Namen stammen aus den Beispielen für die Config, deine stehen in `.agentic-factory/config.json`.

## 1 Ticket schreiben

Schreibe in GitHub oder Jira, was fehlt und woran man erkennt, dass es fertig ist. Der Titel ist „Bestellungen als CSV exportieren“, der Text:

```text
Händler übertragen ihre Bestellungen heute von Hand in die Buchhaltung.

## Beschreibung
In der Liste der Bestellungen gibt es einen Knopf, der alle Bestellungen
als CSV-Datei herunterlädt.

## Akzeptanzkriterien
- Die Datei enthält alle Bestellungen.
- Umlaute und Beträge stimmen in der Tabellenkalkulation.
```

Weise das Ticket dem Konto der Factory zu. Das ist `account` in der Config: in GitHub der Login, in Jira die Person mit dieser E-Mail. Ohne diese Zuweisung bleibt das Ticket liegen, auch wenn es freigegeben ist.

## 2 Task anlegen und zum ersten Mal freigeben

Öffne Claude Code in der werkbank und lege den Task an:

| GitHub | Jira |
|---|---|
| `/create-task #60 rpi` | `/create-task KEY-41 rpi` |

Der Skill speichert das Ticket unverändert als `tasks/60-order-export/01-task.md`. In Jira heißt der Ordner `KEY-41-order-export`, im Folgenden steht nur der Name aus GitHub.

Am Ende fragt er, ob er den Task für die Factory freigeben soll. Er nennt dazu alles, was gepusht wird: den Task-Ordner und **jeden anderen Commit der werkbank, der noch nicht gepusht ist**. Nach deinem Ja pusht er und setzt in GitHub das Label `factory:ready`, in Jira den Status `Ready`.

Willst du später oder von Hand freigeben, pushst du zuerst den Task-Ordner und setzt danach selbst Label oder Status:

```bash
bun .agentic-factory/bin/task.ts release 60-order-export
```

## 3 Die Factory schreibt die Dokumente

Die Factory liest die Tickets einmal pro Minute. Sie schreibt nacheinander Forschungsfragen, Research und einen Entwurf des Designs. Jedes Dokument pusht sie und meldet es am Ticket. Ändere den Task-Ordner in dieser Zeit nicht.

Nach dem letzten Dokument steht dort dieser Kommentar. Die Zusammenfassung ist ein Beispiel, die drei Dateinamen sind Links:

```text
Factory: ready for review

Der Export passt in die vorhandene Bestellliste. Offen sind zwei Fragen: welche
Spalten die Datei enthält und wer sie herunterladen darf.

- 02-research-questions-order-export.md
- 03-research-order-export.md
- 04-design-discussion-order-export.md

Next: Clear the questions, then /create-plan
```

Passiert nach der Freigabe einige Minuten nichts, frage `agentic-factory status`. Unter `not started` steht dann der Grund, zum Beispiel `is released, but assigned to nobody; assign it to sam-example`. Alle Fälle zeigt [Seite 8](08-fehler-beheben.md#mein-ticket-startet-nicht).

## 4 Offene Fragen entscheiden

Lies den Entwurf des Designs. Entscheidungen trifft die Factory nicht, sie stehen als Fragen mit Optionen und Empfehlung im Dokument. Gehe sie in Claude Code durch:

```text
/iterate-design-discussion 60-order-export
```

Wähle die zweite Möglichkeit, dann stellt der Skill eine Frage nach der anderen und trägt jede Antwort mit Begründung ein. Arbeitest du auf einem anderen Rechner als die Factory, hole vorher mit `git pull` die Dokumente.

## 5 Plan schreiben lassen und zum zweiten Mal freigeben

```text
/create-plan 60-order-export
```

Das Ergebnis ist `05-plan-order-export.md` mit Phasen. Im Beispiel sind es zwei: Phase 1 „Export als CSV“ ändert das Repo `shop`, Phase 2 „Kunden informieren“ trägt `Repositories: none` und ist damit deine Aufgabe.

**Lies den Plan, bevor du zustimmst.** Woran du einen guten Plan erkennst, zeigt [Seite 5](05-planen.md#so-sieht-ein-guter-plan-aus). Der Skill bietet wieder die Freigabe an, und dein Ja erlaubt der Factory, alle Phasen mit Code umzusetzen. Danach sieht das Ticket so aus.

**In GitHub:**

![Issue 60 „Bestellungen als CSV exportieren“, offen, zugewiesen an sam-example, mit den Labels factory:ready und step:plan](images/github-issue.png)

*Vereinfachte Darstellung.* Das Issue `#60` ist offen, rechts stehen die Zuweisung an `sam-example` und die Labels `factory:ready` und `step:plan`. Links steht der Text aus Schritt 1.

**In Jira:**

![Ticket KEY-41 „Bestellungen als CSV exportieren“ im Status Ready for Implementation, zugewiesen an Sam Example, mit dem Label step-plan](images/jira-ticket.png)

*Vereinfachte Darstellung.* Das Ticket `KEY-41` steht im Status `Ready for Implementation`, ist Sam Example zugewiesen und trägt das Label `step-plan`. Der Text ist derselbe.

## 6 Die Factory setzt den Plan um

Zuerst schreibt sie `Factory: started` ans Ticket, mit Plan und Commit. Dann läuft alles ohne dich:

1. Ein Agent setzt die Phase um, ein zweiter testet sie. Der Code landet auf dem Branch `60-order-export`.
2. Die Factory lässt den ganzen Diff prüfen und öffnet einen Entwurfs-PR.
3. Sie wartet auf die CI. Ist ein Check rot, versucht sie, den Fehler zu beheben.
4. Ist alles grün, markiert sie den PR als bereit und schreibt einen Kommentar.

Jeden Schritt im Einzelnen, auch die Zeitlimits, beschreibt [Seite 6](06-factory.md#wie-der-plan-zum-pr-wird).

**In GitHub:**

![Kommentar von sam-example: Factory: ready for review, shop mit Link auf Pull Request 61, Open for you: phase 2](images/github-kommentar.png)

*Vereinfachte Darstellung.* Der Kommentar `Factory: ready for review` nennt je Repo den PR, hier `https://github.com/example/shop/pull/61`. `Open for you: phase 2` heißt: Phase 2 ist noch offen und gehört dir.

**In Jira:**

![Kommentar von Sam Example: Factory: ready for review, shop mit Link auf Pull Request 61, Open for you: phase 2, darunter ein Codeblock mit einer Zeile Daten](images/jira-kommentar.png)

*Vereinfachte Darstellung.* Der Text ist derselbe. Darunter steht ein Codeblock, der mit `agentic-factory {"v":1,"event":"handed_over"` beginnt und Slug, PR und offene Phasen wiederholt. Diese Zeile liest die Factory selbst, lass sie stehen. In GitHub gibt es sie auch, dort ist sie unsichtbar.

Die Kommentare erscheinen unter dem Konto, mit dem die Factory angemeldet ist, hier also unter Sams Namen.

## 7 PR prüfen, mergen, abhaken

Der PR liegt immer auf GitHub, auch wenn das Ticket in Jira ist:

![Pull Request 61 „Bestellungen als CSV exportieren“ von 60-order-export nach main, mit Beschreibung, einem offenen Kästchen und grünen Checks](images/github-pr.png)

*Vereinfachte Darstellung.* Der PR `#61` ist offen und führt vom Branch `60-order-export` nach `main`. Alle Checks sind grün (`All checks have passed`), der Knopf `Merge pull request` ist frei. Die Beschreibung hat feste Abschnitte:

| Abschnitt | Was drinsteht | Im Beispiel |
|---|---|---|
| `Why the change` | der Grund in einem Satz | Bestellungen ließen sich nur einzeln ansehen |
| `Special things to note` | was dich überraschen könnte | Ein Semikolon trennt die Spalten |
| `Where to look closer` | Stellen für einen zweiten Blick. Fehlt, wenn es keine gibt | fehlt |
| `Change outline` | die Änderung im Überblick | `export.ts` ist neu, `list.ts` bekommt den Knopf |
| `Testing` | `Checked:` ist geprüft, `Open for you:` prüfst du | `npm test` ist grün, die Datei öffnest du selbst in der Tabellenkalkulation |

Darunter stehen das Ticket, hier `Refs example/shop#60`, in Jira `Refs KEY-41`, und hinter `Plan:` der Commit des Plans in der werkbank.

So schließt du ab:

1. **Prüfen:** Lies den Diff und erledige, was unter `Open for you:` steht. Die Kästchen sind deine Merkliste, die Factory wartet nicht darauf. Den PR hat das Konto der Factory geöffnet. Verlangt euer Repo eine Freigabe, muss sie deshalb von einem anderen Konto kommen.
2. **Mergen:** Das machst immer du, die Factory mergt nie.
3. **Abhaken:** Erledige deine Phase aus dem Plan. Im Beispiel informierst du die Kunden. Auf einem anderen Rechner als dem der Factory rufst du zuerst `git pull` auf. Dann setzt du in `05-plan-order-export.md` ein ✅ in die Überschrift, **vor** das Wort „Phase“:

   ```text
   ## ✅ Phase 2: Kunden informieren
   ```

   Pushe den Haken aus der werkbank:

   ```bash
   git add tasks/60-order-export
   git commit -m "60-order-export: phase 2 done"
   git push
   ```

## 8 Das Ticket wird geschlossen

Sind alle PRs gemergt und alle Phasen abgehakt, schließt die Factory das Issue. In Jira setzt sie den Status `Done`. Sie schaut etwa einmal pro Minute nach. Der letzte Kommentar lautet:

```text
Factory: finished

Every pull request is merged, and every phase is done.

- shop: https://github.com/example/shop/pull/61
```

**In GitHub geht es manchmal schneller:** Bleibt es bei einem PR und ist beim Öffnen keine Phase mehr offen, steht darin `Closes example/shop#60` statt `Refs`. Dann schließt schon der Merge das Issue, und der Kommentar `finished` entfällt.

## Wenn das Ticket auf `blocked` steht

Kommt die Factory ohne dich nicht weiter, setzt sie das Label `factory:blocked`, in Jira `factory-blocked`, und nennt den Grund. Ein Beispiel: Du hast das Label `factory:ready` von Hand gesetzt, aber der Plan fehlt noch.

```text
Factory: blocked

tasks/60-order-export is at design, and the next step is yours: Clear the questions, then /create-plan
```

So geht es weiter:

1. **Grund lesen.** Oft nennt er den nächsten Schritt, die häufigen Gründe erklärt [Seite 8](08-fehler-beheben.md#das-ticket-steht-auf-blocked). Lief eine Session, steht darunter `claude --resume` mit ihrer Nummer. Mit diesem Befehl fragst du auf demselben Rechner nach, was passiert ist.
2. **Beheben.** Im Beispiel entscheidest du die Fragen und rufst `/create-plan` auf.
3. **`blocked` entfernen und neu freigeben.** Gibst du über einen Skill frei, macht er beides. Von Hand:

   | GitHub | Jira |
   |---|---|
   | Label `factory:blocked` entfernen, Label `factory:ready` setzen | Label `factory-blocked` entfernen, Status wieder auf `Ready` oder `Ready for Implementation` setzen |

Trägt ein Ticket beides, gilt `blocked`, und es startet nichts. Nach der Freigabe macht die Factory dort weiter, wo der Task steht.

## Mehr dazu

- [From Label to Pull Request](../README.md#from-label-to-pull-request): Freigabe, Kommentare und Schließen in allen Einzelheiten
- [Tickets in Jira](../README.md#tickets-in-jira): Grenzen von `twg`

---

[Zurück: Wie richte ich werkbank und Factory ein?](03-einrichten.md) · [Startseite](README.md) · [Weiter: Wie plane ich eine Änderung?](05-planen.md)
