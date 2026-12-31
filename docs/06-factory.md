# 6 Was macht die Factory mit meinem Ticket?

Danach weißt du, wann ein Ticket startet, was die Factory bis zum fertigen Pull Request (PR) tut und wo sie auf dich wartet.

*Gilt für Version 3.1.0.*

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TB
  accTitle: Ablauf eines Laufs
  accDescr: Ist ein Dokument dran, schreibt die Factory alle Dokumente bis zu deinem nächsten Schritt. Ist der Plan dran, setzt sie jede Phase um und testet sie, lässt den ganzen Diff prüfen, öffnet den Entwurfs-PR und wartet auf die CI. Rote Checks startet sie einmal neu, danach repariert sie höchstens dreimal und lässt erneut prüfen. Sind alle Checks grün, ist der PR bereit.
  start["Freigegebenes Ticket"] --> was{"Was ist<br/>der nächste Schritt?"}
  was -->|"Dokument"| dok["Dokument schreiben<br/>und pushen"]
  dok -->|"noch eins"| dok
  dok -->|"alle fertig"| dudok["Du bist dran:<br/>Fragen entscheiden, weiter planen"]
  was -->|"Umsetzung"| phase["Phase umsetzen,<br/>testen und pushen"]
  phase -->|"nächste Phase"| phase
  phase -->|"alle fertig"| review["Ganzen Diff prüfen,<br/>Mängel einmal korrigieren"]
  review --> pr["Entwurfs-PR öffnen,<br/>wenn es noch keinen gibt"]
  pr --> ci{"CI"}
  ci -->|"rot, beim ersten Mal"| neu["Checks neu starten"]
  neu --> ci
  ci -->|"weiter rot"| fix["Reparieren,<br/>höchstens 3-mal"]
  fix -->|"neuer Commit"| review
  ci -->|"grün"| bereit["PR als bereit markieren"]
  bereit --> dupr["Du bist dran:<br/>prüfen und mergen"]
```

Je nachdem, wo der Task steht, schreibt die Factory Dokumente oder setzt den Plan um. Zwei Schleifen sorgen dafür, dass der PR stimmt: Jede Phase wird getestet, bevor die nächste beginnt. Und nach jeder Reparatur für die CI wird der ganze Diff noch einmal geprüft. Geht es an einer Stelle nicht weiter, endet der Lauf in `blocked`, und der Kommentar am Ticket nennt den Grund. Was dann hilft, steht auf [Seite 8](08-fehler-beheben.md).

## Wann ein Ticket startet

Die Factory liest die offenen Tickets einmal pro Minute. Sie beginnt eines, wenn alles davon stimmt:

- Es ist **freigegeben** und trägt nicht zugleich `blocked`.
- Es ist dem **Konto der Factory zugewiesen**. Weitere Personen dürfen dabeistehen.
- `agentic-factory check` meldet für die werkbank **kein `FAIL`**.
- Für die Umsetzung: Alle Tickets, die es blockieren, sind geschlossen („Blocked by“ in GitHub). Dokumente warten darauf nicht.

Trifft etwas nicht zu, bleibt das Ticket liegen, ohne Kommentar. Das gilt auch, solange kein Platz für einen weiteren Lauf frei ist oder das Kontingent bei Claude aufgebraucht ist. Den Grund nennt `agentic-factory status`. Passt dagegen der Task nicht, etwa weil der Plan fehlt oder der Workflow `freestyle` ist, geht das Ticket auf `blocked`, und der Kommentar nennt den Grund.

Mehrere Tickets laufen gleichzeitig, das älteste beginnt zuerst. Die Factory merkt nicht, wenn zwei davon dieselben Dateien ändern. Gib solche Tickets nacheinander frei, oder trage die Abhängigkeit am Ticket ein.

## Welche Stände das Ticket durchläuft

```mermaid
stateDiagram-v2
  accTitle: Zustände des Tickets
  accDescr: Du gibst frei, die Factory beginnt. Der Lauf endet mit fertigen Dokumenten, mit bereiten PRs oder in blocked. Nach den Dokumenten und nach blocked gibst du neu frei. Sind alle PRs gemergt und alle Phasen abgehakt, ist das Ticket fertig.
  [*] --> released: du gibst frei
  released --> started: Factory beginnt
  released --> blocked: Task oder Plan passt nicht
  started --> documents_done: Dokumente fertig
  started --> pr_ready: PRs bereit
  started --> blocked: geht ohne dich nicht weiter
  started --> released: Kontingent aufgebraucht
  documents_done --> released: du gibst den nächsten Schritt frei
  blocked --> released: behoben, du gibst neu frei
  pr_ready --> merged: alles gemergt und abgehakt
  merged --> [*]
```

Im Normalfall bewegst du das Ticket nur nach `released`, alles andere macht die Factory. **Einen laufenden Task hältst du an,** indem du selbst `blocked` setzt oder das Ticket schließt ([Seite 7](07-betrieb.md#einen-einzelnen-lauf-anhalten)). Ist das Kontingent bei Claude für [lange Zeit](#wie-lange-ein-lauf-dauern-darf) aufgebraucht, legt die Factory das Ticket zurück und nimmt es später von selbst wieder auf.

Die Namen im Bild sind die Ereignisse unter `runs` in `.agentic-factory/config.json`. Dort steht, wie jedes davon am Ticket aussieht. Mit den Beispielen für die Config ist es so:

| Ereignis | GitHub | Jira: Dokumente | Jira: Umsetzung |
|---|---|---|---|
| `released` | Label `factory:ready` | Status `Ready` | Status `Ready for Implementation` |
| `started` | Label `factory:running` | Status `Planning`, Label `factory-running` | Status `Implementing` |
| `blocked` | Label `factory:blocked` | Label `factory-blocked` | Label `factory-blocked` |
| `documents_done` | Label `factory:review` | Status `Planning` | |
| `pr_ready` | Label `factory:review` | | Status `Code Review` |
| `merged` | Issue geschlossen | | Status `Done` |

**In Jira ist `blocked` ein Label neben dem Status.** Der Status bleibt, wo er war. Es reicht deshalb nicht, das Label zu entfernen: Schiebe das Ticket auch zurück auf den Status für die Freigabe. Wer bei welchem Stand dran ist, zeigt [Seite 4](04-erster-task.md#woran-du-den-stand-erkennst).

## Wie der Plan zum PR wird

### 1 Umsetzen und testen

Die Factory holt den neuesten Stand, legt fehlende Worktrees an und arbeitet die offenen Phasen der Reihe nach ab. Für jede Phase gilt:

1. Ein Agent setzt die Phase um.
2. **Ein zweiter Agent testet sie** und prüft jedes Kästchen im Plan. Findet er Fehler, gibt es höchstens zwei Runden zum Korrigieren.
3. Die Prüfbefehle aus `Verification:` laufen.
4. Es folgen ein Commit je Repo, ein Eintrag in `NN-test-protocol.md` und das ✅ im Plan.
5. Die Factory pusht den Code, danach den Task-Ordner. Dabei gehen alle Commits der werkbank mit, die noch nicht gepusht sind.

Kästchen unter `Manual Verification` bleiben für dich offen. Besteht eine Phase nicht, beginnt keine weitere, und das Testprotokoll zeigt, woran es lag.

### 2 Den ganzen Diff prüfen

Sind alle Phasen mit Code fertig, prüft eine neue Session alle Änderungen zusammen. Mängel werden **einmal** korrigiert. Bleibt danach einer offen, endet der Lauf in `blocked`, ohne einen PR zu öffnen. Das Ergebnis steht in `NN-review.md`.

### 3 Entwurfs-PR öffnen

Jedes geänderte Repo bekommt einen PR, zuerst als Entwurf. Den Text schreibt eine Session mit `/describe-pr`. Ist euer Repo öffentlich, lies ihn: Er soll keine Interna enthalten, geprüft wird das nicht.

### 4 Auf die CI warten

Alle 30 Sekunden fragt die Factory nach den Checks:

| Die CI zeigt | Die Factory |
|---|---|
| alles grün | markiert die Entwürfe als bereit, bei mehreren Repos alle zusammen |
| etwas ist rot | startet die roten Checks einmal neu. Bleiben sie rot, sucht eine Session den Fehler in den Logs und repariert ihn, höchstens 3-mal |
| nach 3 Reparaturen noch rot | endet in `blocked`, der PR bleibt ein Entwurf |
| Konflikt mit `main` | endet in `blocked` und nennt die Dateien. Den Konflikt löst du |
| nach 10 Minuten noch kein Check | endet in `blocked`. Das passiert auch in einem Repo ohne CI |
| nach 60 Minuten noch offene Checks | endet in `blocked` und nennt sie |

### 5 Übergeben und schließen

Sind alle PRs bereit, nennt der letzte Kommentar die PRs und die Phasen, die dir gehören. Dann wartet die Factory auf dich. Sie schließt das Ticket, wenn

- mindestens ein PR gemergt ist, keiner mehr offen ist und keiner ohne Merge geschlossen wurde,
- auf dem Branch keine Commits liegen, die im PR fehlen,
- **jede Phase abgehakt ist, auch die mit `Repositories: none`**.

Bei einem einzigen PR ohne offene Phase kann in GitHub schon [der Merge das Issue schließen](04-erster-task.md#8-das-ticket-wird-geschlossen).

## Wie lange ein Lauf dauern darf

| Grenze | Wert | Einstellbar |
|---|---|---|
| Umsetzung ohne ein neues ✅, sonst die ganze Session | 120 Minuten | `session_minutes` |
| Session ohne Ausgabe | 30 Minuten | `idle_minutes` |
| Worktree einrichten, etwa mit `npm ci` | 15 Minuten | nein |
| Warten auf neues Kontingent | 300 Minuten | nein |

Bei den ersten drei Grenzen endet der Lauf in `blocked`. Ein langer Plan darf trotzdem Stunden brauchen, denn mit jedem ✅ beginnen die 120 Minuten von vorn. Das Warten auf Kontingent zählt nicht mit. Würde es länger als 300 Minuten dauern, geht das Ticket zurück auf `released`, und die Factory macht später weiter.

## Was die Factory nie tut

- **Mergen.** Das machst immer du.
- **Mit Gewalt pushen** oder Konflikte in PRs lösen.
- **Entscheiden, was gebaut wird.** Unklares schreibt sie als offene Frage in die Dokumente.
- **Tickets übernehmen, die ihr nicht zugewiesen sind.** Sie weist sich auch keine zu.
- **Labels oder Status anlegen.** Das passiert [beim Einrichten](03-einrichten.md#5-ticketsystem-anschließen).
- **Aufräumen.** Worktrees und Branches bleiben nach dem Merge liegen. Einen Worktree entfernst du im Ordner der werkbank mit `git -C repos/shop worktree remove ../../worktrees/shop/60-order-export`.

## Von Hand starten

Ohne Freigabe am Ticket geht es auch, in deinem Terminal im Ordner der werkbank:

| Befehl | Umfang | Pusht |
|---|---|---|
| `agentic-factory run 60-order-export` | wie nach einer Freigabe: Dokumente schreiben oder den Plan bis zum fertigen PR bringen | ja |
| `agentic-factory implement 60-order-export` | nur die offenen Phasen, mit `--phase 1` nur diese | nein |
| `agentic-factory review 60-order-export` | nur die Prüfung des ganzen Diffs, mit einer Korrektur | nein |

- **Der Aufruf ist deine Freigabe des Plans.** Lies ihn vorher.
- **Am Ticket ändert sich nichts,** es gibt weder Kommentare noch neue Labels. Das Ergebnis steht im Terminal.
- **Starte nur einen dieser Läufe gleichzeitig,** und gib währenddessen kein anderes Ticket dieser werkbank frei. Arbeitet der Dienst dort schon, verweigern die Befehle.
- **Die Zeitlimits sind fest:** Es gelten immer 120 und 30 Minuten. Andere Werte in `config.json` nutzt nur der Dienst.
- **`freestyle`:** `implement` und `review` gehen in jedem Workflow, `run` nicht in `freestyle`.

## Mehr dazu

- [From Label to Pull Request](../README.md#from-label-to-pull-request): Freigabe, Stände und Schließen in allen Einzelheiten
- [From Plan to Pull Request](../README.md#from-plan-to-pull-request): jeder Schritt bis zum fertigen PR und wie ein unterbrochener Lauf weitergeht
- [Unattended Run](../README.md#unattended-run) und [Unattended Review](../README.md#unattended-review): die einzelnen Befehle und wie sie enden
- [Config of the Ticket System](../README.md#config-of-the-ticket-system): Labels, Status und Zeitlimits einstellen

---

[Zurück: Wie plane ich eine Änderung?](05-planen.md) · [Startseite](README.md) · [Weiter: Wie betreibe ich die Factory im Alltag?](07-betrieb.md)
