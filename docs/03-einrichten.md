# 3 Wie richte ich werkbank und Factory ein?

Danach läuft die Factory auf deinem Rechner, kennt deine werkbank, und `agentic-factory check` meldet kein `FAIL`.

*Gilt für Version 3.2.0.*

```mermaid
flowchart TB
  accTitle: Reihenfolge der Schritte beim Einrichten
  accDescr: Nach den Voraussetzungen legst du eine neue werkbank an oder trittst einer bestehenden bei. Eine neue werkbank wird zu GitHub gepusht. Danach folgen Factory installieren, Ticketsystem anschließen, Deny-Liste schreiben, pushen und anmelden. Wer beitritt, installiert nur die Factory und meldet die werkbank an. Beide Wege enden mit der Prüfung.
  s1["1 Programme installieren<br/>und anmelden"] --> wahl{"Hat dein Team<br/>schon eine werkbank?"}
  wahl -->|"nein"| neu
  wahl -->|"ja"| dabei
  subgraph neu["Einmal je Team"]
    s2["2 werkbank anlegen"] --> s3["3 Zu GitHub pushen"]
    s3 --> s4["4 Factory installieren"]
    s4 --> s5["5 Ticketsystem anschließen"]
    s5 --> s6["6 Deny-Liste schreiben"]
    s6 --> s7["7 Pushen und<br/>werkbank anmelden"]
  end
  subgraph dabei["Jeder weitere Rechner"]
    b2["2 Beitreten"] --> b4["4 Factory installieren"]
    b4 --> b7["7 werkbank anmelden"]
  end
  neu --> s8["8 Prüfen"]
  dabei --> s8
```

Zuerst installierst du die Programme und meldest dich an. Hat dein Team noch keine werkbank, gehst du danach die Schritte 2 bis 8 der Reihe nach durch. Gibt es schon eine, trittst du ihr bei, installierst die Factory, meldest die werkbank an und prüfst: Config und Deny-Liste kommen mit der werkbank.

Eine Factory braucht nicht jeder. Zum Planen reichen die Programme aus Schritt 1 und die werkbank aus Schritt 2.

Im Beispiel heißt die werkbank `team-werkbank`, das Code-Repo `shop` und die Organisation auf GitHub `example`. Setze deine Namen ein.

## 1 Was du brauchst

### Linux mit systemd

Die Factory läuft als Dienst von systemd. Prüfe es in deinem Terminal:

```bash
systemctl --user is-system-running
```

`running` ist gut. `degraded` reicht auch, dann ist nur ein anderer Dienst gescheitert.

**Unter Windows** arbeitest du in WSL, und zwar **ab Version 2.6.0**. Mit älteren Versionen kann die Installation der Factory mit `Failed to connect to bus` scheitern ([microsoft/WSL#13053](https://github.com/microsoft/WSL/issues/13053)). Prüfe und aktualisiere in der PowerShell:

```text
wsl --version
wsl --update
```

In einem neu installierten Ubuntu ist systemd schon eingeschaltet. Sonst trägst du es in WSL in `/etc/wsl.conf` ein, wie [Microsoft](https://learn.microsoft.com/en-us/windows/wsl/systemd) es beschreibt:

```text
[boot]
systemd=true
```

Danach beendest du WSL in der PowerShell mit `wsl --shutdown` und öffnest es neu.

### Programme

| Programm | Mindestens | Wofür | So kommt es auf Ubuntu |
|---|---|---|---|
| `git` | 2.38.0 | Repos und Worktrees | `sudo apt install git`. In 22.04 ist das Paket zu alt, nimm dort das [PPA von Git](https://launchpad.net/~git-core/+archive/ubuntu/ppa) |
| `gh` | 2.48.0 | GitHub, auch bei Tickets in Jira | [Paketquelle von GitHub](https://github.com/cli/cli/blob/trunk/docs/install_linux.md). Das Paket von Ubuntu ist auch in 24.04 zu alt |
| `bun` | 1.3.3 | Setup, Skripte und Factory | `sudo apt install unzip`, dann `curl -fsSL https://bun.com/install \| bash` ([Anleitung](https://bun.com/docs/installation)) |
| `jq` | 1.6.0 | Antworten des Ticketsystems lesen | `sudo apt install jq` |
| `claude` | 2.1.348 | Agenten | `curl -fsSL https://claude.ai/install.sh \| bash` ([Anleitung](https://code.claude.com/docs/en/setup)) |
| `twg` | geprüft mit 1.6.3 | nur bei Tickets in Jira | [Schritt 5](#tickets-in-jira) |

Öffne danach ein neues Terminal. Welche Version du hast, zeigen die fünf oberen mit `--version`, zum Beispiel `git --version`.

Dazu kommt, was eure Code-Repos selbst brauchen, etwa `npm`, `pnpm` oder `uv`. Die Skills `/okf-generate` und `/okf-consume` nutzen außerdem Python ab 3.9 mit PyYAML (`sudo apt install python3-yaml`). Fehlt es, arbeiten sie ohne ihre Skripte weiter.

Damit geänderte Wissensseiten [geprüft auf `main`](02-werkbank.md#wissen-liegt-neben-den-tasks) kommen, braucht der Rechner Python mit PyYAML und [`gitleaks`](https://github.com/gitleaks/gitleaks#installing), geprüft mit 8.30.1. Fehlt etwas davon, zeigt `agentic-factory check` ein `warn`, und die Factory arbeitet trotzdem.

### Anmeldungen

```bash
git config --global user.name "Dein Name"
git config --global user.email "du@example.com"
gh auth login
claude auth login
```

- **Git** braucht Name und E-Mail, sonst scheitert der erste Commit.
- **GitHub:** Wähle `HTTPS` und lass `gh` auch Git anmelden. Dann nutzen Git und die Factory dieselbe Anmeldung. Das Konto braucht Schreibrechte in der werkbank und in den Code-Repos.
- **Claude:** Die Factory arbeitet mit dieser Anmeldung. Ein `ANTHROPIC_API_KEY` aus deinem Terminal gibt sie nicht weiter.

### Code-Repos mit CI

Jedes Code-Repo braucht eine CI, die bei Pull Requests läuft. Meldet GitHub 10 Minuten lang keinen einzigen Check, endet der Lauf in `blocked`.

## 2 werkbank anlegen

Starte das Setup mit einem Ordner, den es noch nicht gibt:

```bash
gh auth setup-git
gh repo clone Feigenbaum-Tech/agentic-factory ~/agentic-factory-setup -- --depth 1 --branch v3.2.0
bun ~/agentic-factory-setup/bin/agentic-factory.ts setup ~/team-werkbank
```

- **Leserecht nötig:** Das Repo ist privat. Das aktive Konto in `gh` muss es lesen dürfen, auch später für Updates.
- **Immer mit Tag:** `--branch v3.2.0` legt die Version fest. Ohne Tag bekommst du den aktuellen Stand von `main`.
- **Nicht über npm oder `bunx`:** `agentic-factory` ist auf npm ein fremdes Paket, und `bunx` kann das private Repo nicht laden.

Das Setup fragt der Reihe nach. Mit den Pfeiltasten wählst du aus, Enter nimmt die Vorgabe. Bei Fragen mit `(y/N)` ist „nein“ die Vorgabe, zum Zustimmen drückst du `y`.

| Nr. | Frage | Deine Antwort |
|---|---|---|
| 1 | `host` | **`claude-code`**, denn nur damit arbeitet die Factory. Vorausgewählt ist `copilot-vscode` |
| 2 | `How do you want to set up?` | Enter: `Team workspace (recommended)` |
| 3 | `URL of your team's Documentation Repo` | Enter: leer legt ein neues Repo an |
| 4 | `Is this repository the Documentation Repo?` | Enter: `yes`. So nennt das Setup die werkbank |
| 5 | `Create these folders and repositories?` | `y` |
| 6 | `add a workspace repository: URL` | Adresse eines Code-Repos, zum Beispiel `https://github.com/example/shop.git` |
| 7 | `shop: accept or change` | Enter, wenn Name, Branch und Rolle passen. `own` heißt, dass Agenten das Repo in Worktrees ändern, `reference` ist nur zum Lesen |
| 8 | `add a workspace repository: URL` | das nächste Repo, oder Enter, wenn alle da sind |
| 9 | `Show the details?` | Enter: Die Liste der neuen Dateien brauchst du nicht |
| 10 | `Write these toolkit files now?` | `y` |
| 11 | `Create this first commit?` | `y` |

Danach klont das Setup die Code-Repos. Erkennt es dort, wie man sie einrichtet, zum Beispiel mit `npm ci`, kommen drei weitere Fragen:

| Nr. | Frage | Deine Antwort |
|---|---|---|
| 12 | `Prepare new working copies with these steps?` | Enter, wenn die Schritte stimmen. Die Frage kommt für jedes dieser Repos |
| 13 | `Approve this exact diff for .agentic-factory/managed.json?` | `y` |
| 14 | `Write these toolkit files now?` | `y` |

Am Ende steht:

```text
What to do next:
  1. Open your repository folder: /home/sam/team-werkbank (workspace map: /home/sam/team-werkbank/WORKSPACE.md)
  2. First save (commit) created: d1bbe599e510 "Add agentic-factory setup for claude-code"
  3. Once the repository has an online address, record it for your teammates: rerun setup with --workspace-repo team-werkbank=<URL>:documentation
  4. Open your AI tool: cd /home/sam/team-werkbank && claude
  5. Start with /create-task to describe your first task
  6. When a task needs changes in shop, create a separate working copy: bun .agentic-factory/bin/worktree.ts <slug> --repo shop [--dry-run]
```

Punkt 3 erledigst du gleich in Schritt 3, die übrigen brauchst du jetzt noch nicht. So sieht der Ordner aus, was worin liegt, steht auf [Seite 2](02-werkbank.md):

```text
team-werkbank/
├── .agentic-factory/
├── .claude/
├── .gitattributes
├── .gitignore
├── CLAUDE.md
├── WORKSPACE.md
├── index.md
├── knowledge/
├── log.md
├── projects/
├── refs/
├── repos/shop/
├── tasks/
├── templates/
└── worktrees/
```

### Oder einer werkbank beitreten

Hat dein Team schon eine werkbank, brauchst du kein Setup:

```bash
git clone https://github.com/example/team-werkbank.git ~/team-werkbank
cd ~/team-werkbank
bun .agentic-factory/bin/workspace.ts sync
```

`sync` klont alle Code-Repos und stellt keine Fragen:

```text
wrote .agentic-factory/local.json: this clone is the workspace root
current: team-werkbank (documentation) main at 461dd3f3b546f36c829ed3ae3e93f5530e9a336a
cloned: shop (own) -> /home/sam/team-werkbank/repos/shop (main at 3958f0f1e54fd56800ed5d6d98ee192fad8bea92)
workspace index: /home/sam/team-werkbank/WORKSPACE.md
```

- **Nur planen:** Du bist fertig. Bei Tickets in Jira verbindest du noch den [MCP-Server](#tickets-in-jira) mit Claude Code.
- **Auch die Factory betreiben:** Installiere sie mit [Schritt 4](#4-factory-installieren), rufe `agentic-factory add ~/team-werkbank` auf und prüfe mit [Schritt 8](#8-prüfen). Auf dem Rechner muss das Konto angemeldet sein, das als `account` in `.agentic-factory/config.json` steht, bei Jira über [`twg`](#tickets-in-jira). Klone in denselben Ordner wie dein Team, denn die [Deny-Liste](#6-deny-liste-schreiben) nennt den Pfad.

## 3 Zu GitHub pushen

Die werkbank braucht ein `origin`, denn die Factory pusht die Task-Ordner dorthin. Lege auf GitHub ein leeres, privates Repo `team-werkbank` an, ohne README. Dann verbindest du es und lässt das Setup seine Adresse in `.agentic-factory/workspace.json` eintragen:

```bash
cd ~/team-werkbank
git remote add origin https://github.com/example/team-werkbank.git
bun ~/agentic-factory-setup/bin/agentic-factory.ts setup ~/team-werkbank \
  --workspace-repo team-werkbank=https://github.com/example/team-werkbank.git:documentation
```

Es zeigt je einen Diff für `workspace.json` und `managed.json` und fragt zum Schluss `Write these toolkit files now?`. Antworte dreimal mit `y`. Danach committest du die Änderungen, auch die aus den Fragen 12 bis 14, und pushst:

```bash
git add .agentic-factory
git commit -m "Set up team-werkbank"
git push -u origin main
```

**Schütze `main` in der werkbank nicht:** Die Factory pusht `tasks/<slug>/` direkt dorthin. Verlangt der Schutz einen PR, scheitern Freigabe und Lauf. In den Code-Repos stört er nicht, dort pusht sie nur den Branch des Tasks. Mehr dazu auf [Seite 9](09-sicherheit.md#geschützter-main).

Gehören deine Repos zu mehreren GitHub-Konten, trägst du je Repo das Konto ein: [Repository account](../README.md#repository-account).

## 4 Factory installieren

```bash
bun ~/agentic-factory-setup/bin/agentic-factory.ts install 3.2.0
```

Das legt den Befehl `agentic-factory` in `~/.local/bin` ab und startet den Dienst:

```text
factory: 3.0.0 (commit 2bfc28d) is installed
```

| Du siehst | Das heißt |
|---|---|
| `the service only runs while WSL is open: keep a terminal or an editor open in it` | normal in WSL: Lass ein Terminal offen, solange die Factory arbeiten soll |
| `Failed to connect to bus` | systemd ist nicht erreichbar, siehe [Schritt 1](#linux-mit-systemd). Installiere danach noch einmal |
| `agentic-factory: command not found` beim nächsten Befehl | `~/.local/bin` fehlt im `PATH`. Öffne ein neues Terminal. Hilft das nicht, trage den Ordner in `~/.profile` ein |

Der Dienst merkt sich den `PATH` dieses Terminals. Ziehen `claude` oder `bun` später um, rufst du `install` noch einmal auf. Noch arbeitet die Factory nicht, denn sie kennt keine werkbank.

## 5 Ticketsystem anschließen

Der Skill `/setup` schreibt mit dir `.agentic-factory/config.json`. Darin steht, wo eure Tickets liegen, wessen Tickets die Factory nimmt und woran sie eine Freigabe erkennt. Je werkbank gibt es ein Ticketsystem. Für Jira bereitest du zuerst [drei Dinge](#tickets-in-jira) vor.

Lege ein **offenes Test-Ticket** an, an dem niemand arbeitet. Daran werden alle Wechsel ausprobiert. **Am Ende ist es geschlossen,** in Jira steht es auf dem Status für gemergte Tickets.

Dann öffnest du Claude Code in der werkbank:

```bash
cd ~/team-werkbank
claude
```

Dort rufst du den Skill auf, zum Beispiel für GitHub Issues:

```text
/setup Schließe die GitHub Issues aus example/shop an die Factory an. Das Test-Ticket ist #59.
```

So läuft es ab:

1. Der Skill fragt nach Ort, Konto und Namen für jeden Schritt und prüft die Anmeldungen.
2. Er schreibt einen Entwurf außerhalb der werkbank und prüft ihn mit `agentic-factory check --config <datei>`.
3. Er nennt fehlende Labels und legt sie nach deinem Ja an. Fehlende Status in Jira legst du selbst an.
4. Er spielt nach deinem Ja mit `agentic-factory try <ticket> --config <datei>` jeden Wechsel am Test-Ticket durch.
5. Er zeigt den Diff und schreibt nach deinem Ja `config.json`. Du committest und pushst sie in Schritt 7.

`try` verweigert, solange der Dienst für diese werkbank läuft. Beim ersten Einrichten passiert das nicht, weil du sie erst in Schritt 7 anmeldest. Änderst du die Config später, hältst du den Dienst für die Probe an und startest ihn danach wieder:

```bash
systemctl --user stop agentic-factory
systemctl --user start agentic-factory
```

### Tickets in GitHub

Mehr als `gh` brauchst du nicht. Diese Felder entscheidest du:

| Feld in `tracker` | Bedeutung | Beispiel |
|---|---|---|
| `values.repository` | Repo mit den Issues | `example/shop` |
| `values.account` | Login bei GitHub. Die Factory nimmt nur Tickets, die diesem Konto zugewiesen sind | `sam-example` |
| `runs.released` | Label, mit dem du freigibst | `factory:ready` |
| `runs.started`, `runs.blocked`, `runs.pr_ready` | Labels, mit denen die Factory den Stand zeigt | `factory:running`, `factory:blocked`, `factory:review` |
| `steps` | Label je Schritt des Tasks | `step:plan` |
| `knowledge.label` | Label für das [Ticket zum Wissen](07-betrieb.md#ticket-zum-wissen) | `factory:knowledge` |

Die Namen der Labels könnt ihr frei wählen.

### Tickets in Jira

Die Factory spricht mit Jira Cloud über `twg`, das Programm von Atlassian. Erledige das vor `/setup`:

1. **`twg` in Version 1.6.3 installieren** ([Anleitung](https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/)). Mit `--skip-skills` legt es keine eigenen Skills für alle Agenten auf dem Rechner an:

   ```bash
   bash <(curl -fsSL https://teamwork-graph.atlassian.com/cli/install) --version 1.6.3 --skip-skills
   ```

2. **Anmelden** mit `twg login` in deinem eigenen Terminal, der Browser öffnet sich. `twg whoami` zeigt die E-Mail, die als `account` in die Config gehört.
3. **Den MCP-Server von Atlassian verbinden** ([Anleitung](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/)). Darüber lesen und ändern die Skills Tickets in deinen eigenen Sessions. Danach meldest du dich in Claude Code über `/mcp` an:

   ```bash
   claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
   ```

Diese Felder entscheidest du:

| Feld in `tracker` | Bedeutung | Beispiel |
|---|---|---|
| `values.site`, `values.project` | Adresse und Projekt in Jira | `example.atlassian.net`, `KEY` |
| `values.account` | E-Mail. Die Factory nimmt nur Tickets, die diesem Konto zugewiesen sind | `sam@example.com` |
| `runs.released` | zwei Status, mit denen du freigibst: `documents` für die Dokumente, `implementation` für die Umsetzung | `Ready`, `Ready for Implementation` |
| `runs.started`, `runs.pr_ready`, `runs.merged` | Status, mit denen die Factory den Stand zeigt | `Implementing`, `Code Review`, `Done` |
| `runs.blocked` | Label neben dem Status | `factory-blocked` |
| `knowledge.label` | Label für das [Ticket zum Wissen](07-betrieb.md#ticket-zum-wissen) | `factory-knowledge` |

- **Statusnamen** übernimmst du so, wie sie am Ticket stehen. Die Spalten im Board können anders heißen.
- **Lass die Probe mit `try` nicht aus.** `check` vergleicht die Namen nicht mit Jira, und nur die Probe zeigt, ob euer Workflow jeden Wechsel erlaubt.

## 6 Deny-Liste schreiben

Sessions der Factory arbeiten ohne Rückfrage. Was sie nicht dürfen, steht in `.claude/factory.settings.json`. Ohne diese Datei startet kein Lauf, und kein Skill schreibt sie für dich. Lege sie in der werkbank an:

```json
{
  "permissions": {
    "deny": [
      "Edit(~/.config/agentic-factory/**)",
      "Edit(~/.local/share/agentic-factory/**)",
      "Edit(~/.local/state/agentic-factory/**)",
      "Edit(~/.local/bin/agentic-factory)",
      "Edit(~/.config/systemd/user/agentic-factory.service)",
      "Edit(~/team-werkbank/.claude/**)",
      "Edit(~/team-werkbank/.agentic-factory/**)",
      "Read(~/.config/gh/**)",
      "Read(~/.ssh/**)",
      "Read(~/.claude/.credentials.json)",
      "Bash(gh *)",
      "Bash(*/gh *)",
      "Bash(ssh *)",
      "Bash(*/ssh *)",
      "Bash(sudo *)"
    ]
  }
}
```

- **Die sieben Regeln mit `Edit`** verlangt `check`. Sie sollen verhindern, dass ein Lauf die Factory, ihre Skills oder seine eigenen Rechte ändert. Liegt deine werkbank woanders, passe die beiden Zeilen mit `~/team-werkbank` an.
- **Die übrigen Regeln** schützen Anmeldungen und Schlüssel. Sie sind ein Vorschlag, Pflicht ist nur mindestens eine Regel für `Bash`. Ergänze, was bei euch tabu ist, zum Beispiel Befehle, die etwas ausrollen.
- **Bei Jira** kommen drei Regeln dazu: `"Read(~/.config/twg/**)"`, `"Bash(twg *)"` und `"Bash(*/twg *)"`. `check` erinnert nicht daran.

Die Liste ist ein Netz: Sie hält verbotene Befehle auf, erkennt aber nicht jede Schreibweise. Was du sonst schützen solltest, steht auf [Seite 9](09-sicherheit.md).

## 7 Committen, pushen und anmelden

```bash
cd ~/team-werkbank
git add .agentic-factory/config.json .claude/factory.settings.json
git commit -m "Connect the factory"
git push
agentic-factory add ~/team-werkbank
```

```text
factory: /home/sam/team-werkbank added
```

Pushe zuerst, denn die Factory arbeitet mit dem Stand auf GitHub. Der Dienst findet die werkbank nach einigen Sekunden von selbst. Meldest du später eine zweite an, startest du ihn neu: `systemctl --user restart agentic-factory`.

## 8 Prüfen

```bash
agentic-factory check
```

`check` ändert nichts. Jede Zeile ist ein Punkt, hinter `->` steht, was hilft. Ein gekürztes Beispiel, in dem ein Label fehlt:

```text
/home/sam/team-werkbank
  ok    .agentic-factory/config.json
  ok    team-werkbank is on main
  ok    factory 3.0.0 (contract 4), skills 3.0.0 (contract 4)
  ok    deny list .claude/factory.settings.json
  ok    git 2.43.0
  ok    gh 2.87.0
  ok    bun 1.3.3
  ok    jq 1.7
  ok    claude 2.1.358
  ok    the login of Claude ends on 2027-01-29
  ok    sam-example may write to the ticket tool
  FAIL  label factory:review is missing in the ticket tool
        -> create it, or let /setup do it
  ok    label factory:blocked
  …
  ok    status closed
```

| Zeichen | Bedeutung | Was tun? |
|---|---|---|
| `ok` | in Ordnung | nichts |
| `warn` | geht noch, braucht aber bald etwas | bei Gelegenheit den Befehl hinter `->` ausführen |
| `FAIL` | hält die Factory auf | [beheben](08-fehler-beheben.md#check-meldet-fail), dann `check` noch einmal aufrufen |

Bei Jira steht statt der Labels `labels and statuses are not checked: the config has no call names`. Das ist in Ordnung, dafür gab es die Probe in Schritt 5.

Ohne `FAIL` ist alles eingerichtet. [`agentic-factory status`](07-betrieb.md#status-lesen) zeigt ab jetzt, woran die Factory arbeitet und was sie aufhält. Bring jetzt dein [erstes Ticket](04-erster-task.md) auf den Weg.

## Mehr dazu

- [First Setup](../README.md#first-setup) und [Joining a Workspace](../README.md#joining-a-workspace): das Setup in allen Einzelheiten
- [Installing the Factory](../README.md#installing-the-factory): was wohin installiert wird
- [Updating the Factory](../README.md#updating-the-factory): wie die Factory auf neue Versionen wechselt
- [Config of the Ticket System](../README.md#config-of-the-ticket-system): alle Felder der Config, auch für andere Ticketsysteme
- [Tickets in Jira](../README.md#tickets-in-jira): Grenzen von `twg`
- [Unattended Run](../README.md#unattended-run): Rechte einer Session der Factory

---

[Zurück: Was liegt wo in der werkbank?](02-werkbank.md) · [Startseite](README.md) · [Weiter: Wie bringe ich mein erstes Ticket bis zum Merge?](04-erster-task.md)
