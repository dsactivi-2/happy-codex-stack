# Happy Codex Stack

Variante D verbindet drei unabhängige Codex-Container mit einer Happy-Zentrale und zwei zusätzlichen Compute-Runnern auf einem Docker-Host. Alle sechs Dienste haben eigene Home- und Arbeitsvolumes. Caddy stellt Happy Web und die zentrale Verwaltung mit automatischem HTTPS unter einer Domain bereit.

**Neu im Leitstand** · [Betrieb, Live-Messwerte und Issue-Aufträge](docs/operations.md) trennt die Prüfung beider Runner von Chat und Kopplung. Der optionale Worker verarbeitet einzeln ausgewählte Issues oder nach ausdrücklichem Start [alle geeigneten offenen und neu eingehenden Issues](docs/operations.md#alle-geeigneten-offenen-issues) eines freigegebenen Projekts. Die [PR-Übergabe](docs/publish.md) erfordert eine gesonderte Schreibfreigabe. Sonst bleibt das Ergebnis ein lokaler Patch. [GitHub und Graphify](docs/review.md) unterstützen die manuelle PR-Entscheidung. [Verschlüsselte Backups](backup/README.md), externe Telemetrie, der Worker und der kostenpflichtige Cloud-Überlauf sind separat zu aktivieren. Ein normales Update registriert keinen Shared-Rechner.

## 1. Installation

Auf einem dedizierten Linux-Server mit amd64 oder arm64 den DNS-Namen auf die öffentliche IP zeigen lassen. AAAA nur mit funktionierendem IPv6 setzen. TCP 80 und 443 müssen frei und von außen erreichbar sein. UDP 443 ist für HTTP/3 optional. DNS, Firewall und Router bleiben unverändert.

Auf dem Server ausführen und die eigene Domain eingeben.

```bash
curl -fsSL https://raw.githubusercontent.com/dsactivi-2/happy-codex-stack/main/install.sh -o install.sh &&
sudo bash install.sh
```

Alternativ die Domain direkt übergeben, etwa `sudo bash install.sh happy.example.org`. Prüfe das Skript vor dem Ausführen mit Root-Rechten. Für reproduzierbare Installationen im Download-Link main durch die gewünschte Commit-ID ersetzen.

Das Skript installiert bei Bedarf Docker und Compose auf Debian oder Ubuntu. Auf anderen Systemen Docker Engine, Compose v2 und curl vorinstallieren. Der erste Start lädt Pakete in mehreren Containern und kann über 15 Minuten dauern. Der Installer prüft die Dienste, beide Runner-Verbindungen und das HTTPS-Zertifikat. Er schreibt die Konfiguration nach /opt/happy-codex. Mit `--no-portainer` entfällt Portainer.

## 2. Zugang und Anmeldung

| Adresse | Verwendung |
| --- | --- |
| https://happy.example.org/control/ | Zentrale Verwaltung mit eigenem Admin-Schlüssel |
| https://happy.example.org/ | Happy Web und Serveradresse für die Happy-App |
| https://localhost:9443 | Optionales Portainer über SSH-Tunnel |

Den zufällig erzeugten Verwaltungsschlüssel im privaten Terminal abrufen und in den Leitstand einfügen.

```bash
sudo /opt/happy-codex/happy key
```

In der Happy-App zuerst dieselbe HTTPS-Adresse wie für Happy Web einstellen. Im Leitstand **Agenten → Handy koppeln** wählen und den QR-Code in der App scannen. Jeder Klick ersetzt einen offenen Versuch. Im Dialog zeigt ein Countdown die Restzeit an. **Neuen QR-Code anfordern** funktioniert auch nach Ablauf. Eine bestehende Kopplung bleibt erhalten.

Unter **Konten** den gewünschten Agenten oder die Zentrale auswählen. Für ChatGPT den OpenAI-Gerätecode bestätigen, für Claude die Anmeldung im Browser abschließen. Die Geräteanmeldung muss gegebenenfalls in ChatGPT aktiviert werden. Jeden Dienst separat autorisieren. Zugangsdaten werden nicht automatisch an andere Agenten verteilt.

In der Zentrale lässt sich OpenRouter über einen einmaligen Autorisierungscode oder einen API-Schlüssel verbinden. Mistral benötigt einen API-Schlüssel. Eine beim Anbieter verfügbare Modell-ID angeben. Vor dem Speichern oder Entfernen laufende Arbeiten in der Zentrale beenden, da der Hub neu startet. Schlüssel liegen im Hub-Volume in `/home/node/.happy-gateways.json` (0600) und stehen dem Happy-Prozess als Umgebungsvariablen zur Verfügung. Nur vertrauenswürdige Projekte unter diesem Benutzer ausführen und Backups schützen. Das Entfernen löscht die lokale Verbindung. Schlüssel beim Anbieter separat widerrufen.

Alternativ ist die Codex-Anmeldung im Terminal möglich.

```bash
sudo /opt/happy-codex/happy login 1
sudo /opt/happy-codex/happy login 2
sudo /opt/happy-codex/happy login 3
sudo /opt/happy-codex/happy login hub
```

Für einen neuen QR-Code im Leitstand **Handy koppeln** wählen oder `sudo /opt/happy-codex/happy pair 1` ausführen. Build und Test verbinden sich automatisch mit dem Hub. Sie brauchen keine eigene Geräteanmeldung.

## 3. Im Leitstand arbeiten

1. **Codex 1–3** für eine unabhängige Codex-CLI-Sitzung oder **Zentrale** für Happy mit auswählbarem Compute-Runner öffnen. Der Leitstand zeigt Codex-Verfügbarkeit, Kopplungsstatus, Speicherverbrauch und Sitzungen an. Die Verfügbarkeit allein garantiert keine gültige Anmeldung.
2. **+ Projekt** wählen. Leer lassen öffnet /workspace. Für einen GitHub-Klon owner/repository eingeben. Private Repositories erfordern einen passenden Git-Zugang auf dem Zielsystem. Unter **Zentrale** den Ausführungsort lokal, Build oder Test auswählen.
3. Nach der Initialisierung **+ Sitzung** wählen, Titel vergeben, Modell auswählen und einen Auftrag senden. Der Leitstand zeigt die letzten Textnachrichten und erlaubt das Stoppen von Läufen. Die Ansicht aktualisiert sich alle zehn Sekunden.

Alle Nutzer mit dem Admin-Schlüssel können Aufträge senden und Nachrichten lesen. Der Leitstand arbeitet im Berechtigungsmodus auto. Nur vertrauenswürdige Projekte ausführen. Die Agenten verarbeiten Klartext. Die Container teilen den Host-Kernel. Die zwei festen lokalen Runner bieten keine automatische Skalierung, VM-Isolation oder getrennten Benutzerrollen. Dashboard und Agenten haben keinen Docker-Socket. Der Happy-Server ist öffentlich erreichbar und hat eine eigene Authentifizierung.

## Variante D – Boat und Happy Desktop

Die Installation fragt weiterhin nur nach der Domain. Für ein Update von Variante C denselben Installer mit dem bisherigen Projektnamen und den vorhandenen Volumes erneut ausführen. Während des Updates werden Container neu erstellt. Laufende Aufgaben vorher abschließen und Sicherung anlegen. Boat bleibt bis zur Einrichtung deaktiviert.

### Boat Cloud

1. Unter **/control/ → Boat Cloud → Zugang und Limits** einen eigenen, möglichst eingeschränkten [Boat-API-Schlüssel](https://boat.dev/dashboard) hinterlegen. Der Test liest nur die Liste. Eine Verbindung aus Happy Desktop wird nicht automatisch übernommen.
2. Für Codex bei Boat eine [Umgebung mit passenden Zugangsdaten](https://docs.boat.dev/integrated-agents/keys) und gewünschten Projektquellen bereitstellen und den Umgebungsnamen eintragen. Ein leeres Feld startet neue VMs ohne Kontozugänge. Login-Dateien, Repositories und Sitzungen der lokalen Agenten bleiben lokal.
3. **VM starten** erstellt nach Bestätigung eine private VM. Ein optionaler Startauftrag wird nach Betriebsbereitschaft einmal an Boats integrierten Codex übergeben. Bei unklarem Versand den Verlauf prüfen. Das Dashboard wartet bis zu vier Minuten auf Betriebsbereitschaft.
4. **Auftrag einreihen** erlaubt für genau diesen Auftrag einen späteren kostenpflichtigen Start. Der Server prüft alle zehn Sekunden, ob ein Platz frei ist, und erstellt je Auftrag eine eigene VM. Maximal zehn wartende Aufträge, jeweils bis zu einer Stunde. Die Warteschlange läuft nach Abmeldung und Neustart weiter. Vor dem Start lässt sich der Auftrag zurückziehen. Bei Netzwerkfehlern wird dieselbe Vorgangs-ID wiederverwendet. Bei unklaren Antworten zusätzlich im Boat-Konto prüfen.
5. Auf der VM lassen sich Codex-Aufträge senden, die letzten Ereignisse lesen, alle laufenden Agentenaufträge unterbrechen und private Desktop-Links öffnen. Desktop-Links sind vertraulich. **Stoppen** verlangt Speichererhalt. Verfügbare Snapshots lassen sich über Fortsetzen oder Klonen nutzen. Ein Klon kann Daten und Zugänge seiner Quelle übernehmen. Aufbewahrung und Wiederherstellung hängen vom Boat-Konto ab.

Die Standardwerte sind zwei aktive VMs, 30 Minuten Auto-Stopp und 10 USD monatliche Startgrenze. Die Grenze bezieht sich auf die gemeldeten Listenpreise der noch sichtbaren VMs mit der Kennung dieser Installation im UTC-Kalendermonat. Fehlende Kosten oder mehr als 200 Treffer sperren neue Starts und Aufträge. **Kein hartes Ausgabenlimit.** Laufende VMs, gelöschte VMs, sonstige Ressourcen und Modellgebühren können die Grenze überschreiten. Laufende Prompts können den Auto-Stopp verschieben. Desktop- oder Shell-Arbeit allein verlängert die Frist möglicherweise nicht. Vor dem Trennen oder Wechseln des Schlüssels alle VMs im Boat-Dashboard prüfen.

Der Schlüssel und wartende Aufträge liegen im Dashboard-Volume admin in boat.json mit Modus 0600 im Klartext. Host und Sicherungen schützen. Der Browser erhält den gespeicherten Schlüssel nicht zurück. Der Admin-Schlüssel berechtigt auch zum Start kostenpflichtiger VMs. Das Dashboard verwendet die [Boat-API](https://docs.boat.dev/api/v1) unabhängig vom Desktop-Plugin. Die Boat-VMs sind keine lokalen Happy-Runner. Sie übernehmen weder automatisch lokale Arbeit noch erscheinen ihre Gespräche in der Happy-App. GitHub Actions bleibt separat.

### Plugins und Desktop

**Plugins** fragt den ausgewählten Happy-Agent-Dienst ab. Unterstützt werden Katalog, installierte Versionen, Installation und Entfernung nach Bestätigung. Anmeldungen beim jeweiligen Plugin bleiben in Happy Desktop. Der getestete eigenständige Happy Agent 2026.12.6 liefert für /v0/plugins den Fehler not_found. Dann zeigt die Oberfläche die fehlende Unterstützung und verfügbare Skills an. Für den Katalog ist ein kompatibler Dienst erforderlich. Ein ausschließlich in Happy Cloud eingerichtetes Team-Plugin ist über den lokalen Socket eventuell nicht sichtbar.

Optional lässt sich der lokale Happy-Agent-Dienst eines Linux- oder macOS-Rechners im Tab **Plugins → Happy Desktop · SSH** abfragen. Auf dem Desktop bei geöffneter Happy-App im geklonten Repository mit Node.js 22+ und OpenSSH ausführen. Der SSH-Benutzer benötigt Docker-Zugriff auf dem Server. Der Standardweg verwendet den Compose-Containernamen happy-codex-dashboard-1.

```bash
node desktop.mjs benutzer@server
```

Alternativ nutzt `--sudo` den installierten Helfer, sofern der Benutzer diesen bereits mit sudo -n ausführen darf. Nur auf einem vertrauenswürdigen Server optional `--manage` ergänzen, um den Dashboard-Administratoren während der Verbindung auch Installation und Entfernung auf diesem PC zu erlauben. Eine Verbindung gleichzeitig. Strg+C beendet die Sitzung. Der Helfer verwendet ~/.happy/agent/server.sock und schickt ausschließlich ausgewählte Plugin-Metadaten und Antworten über SSH. Der Daemon-Token bleibt auf dem Desktop. Kein zusätzlicher öffentlicher Port.

Technische Referenzen sind der [Desktop-Katalog](https://github.com/slopus/happy-desktop/blob/main/packages/happy-desktop-state/src/happyAgent/happyAgentDaemonPluginsStore.ts) und die [Happy-Agent-Client-API](https://github.com/slopus/happy-agent/blob/main/packages/happy-agent-client/sources/HappyAgentClient.ts).

## 4. Portainer

Der Installer belässt vorhandenes Portainer unverändert. Ein neu angelegtes Portainer besitzt Docker-Administratorrechte und lauscht auf 127.0.0.1. Vom eigenen Rechner einen Tunnel öffnen und das Admin-Konto sofort unter https://localhost:9443 einrichten. Portainer verwendet dort sein eigenes Zertifikat.

```bash
ssh -N -L 9443:127.0.0.1:9443 benutzer@server
```

Bei abgelaufener Einrichtung hilft `sudo docker restart happy-portainer`. Der Bash-Stack erscheint als extern verwaltet.

Optional kann der Bash-Installer das eigene `happy-portainer` über Caddy bereitstellen. Einen separaten A-Record direkt auf den VPS setzen, ohne vorgeschalteten Proxy. Vom eigenen Rechner per SSH ausführen.

```bash
ssh -4 root@happy.example.org '/opt/happy-codex/happy portainer portainer.example.org'
```

Caddy bezieht automatisch das Zertifikat und erlaubt nur die aktuelle SSH-Quelladresse. Alle Geräte hinter derselben öffentlichen IP können die Anmeldeseite erreichen. Bei IP-Wechsel den Befehl wiederholen. Mit `sudo /opt/happy-codex/happy portainer off` die Route entfernen. Der Tunnel bleibt verfügbar.

Für Verwaltung im Portainer-Editor alternativ **Stacks → Add stack → Upload** verwenden und happy-portainer.yaml mit der einzigen Pflichtvariable HAPPY_DOMAIN bereitstellen. Docker Standalone verwenden und nur einen Installationsweg wählen. In **Containers → dashboard → Console** als node mit /bin/sh den Schlüssel mit `cat /home/node/admin.key` auslesen. Danach die Dienste im Leitstand unter **Konten** anmelden und unter **Agenten** koppeln.

## 5. Betrieb

```bash
sudo /opt/happy-codex/happy status
sudo /opt/happy-codex/happy runners
sudo /opt/happy-codex/happy logs caddy
sudo /opt/happy-codex/happy logs happy
sudo /opt/happy-codex/happy logs hub
sudo /opt/happy-codex/happy shell 1
sudo /opt/happy-codex/happy runner-shell build
```

Vor Updates die Dienste stoppen und die Konfiguration sowie die Projektvolumes verschlüsselt sichern. Besonders wichtig sind relaydata mit master.key und Datenbank, admin, home0 bis home5, work0 bis work5, buildjoin, testjoin und certs. Portainer hat ein eigenes Datenvolume. Keine Volumes löschen. Erneutes Ausführen des aktuellen Installers ersetzt die Compose-Datei und behält die benannten Volumes. Fremde Stacks werden nicht automatisch migriert.

Für eigene Builds im Repository die folgenden Befehle ausführen und danach happy-prebuilt.yaml auf demselben Docker-Host mit HAPPY_DOMAIN verwenden. Die Standardlimits je Agent und Runner sind 2 CPUs und 4 GiB, einstellbar über AGENT_CPUS und AGENT_RAM.

```bash
docker build -t local/happy-agent:providers agent
docker build -t local/happy-relay:1.1.11 relay
```

## 6. GARM optional hinzufügen

GARM verwaltet GitHub-Actions-Runner. Für Codex und Happy ist es optional. Wegen des weitreichenden LXD-Zugriffs möglichst eine separate CI-VM als zweite Portainer-Umgebung verwenden. Snap-LXD muss eingerichtet und der Socket /var/snap/lxd/common/lxd/unix.socket vorhanden sein.

1. Über **Stacks → Add stack → Upload** die Datei **garm-portainer.yaml** separat unter dem Namen **happy-ci** bereitstellen. Der Dienst setup erzeugt Schlüssel im persistenten Volume state. **Exited (0)** ist für setup normal.
2. Im Container garm die Konsole mit /bin/sh öffnen. Den Hostnamen ci.example.org durch deinen eigenen ersetzen. Das Admin-Konto vor einer Freigabe einrichten.

```sh
garm-cli init --name=meine-ci --url=http://127.0.0.1 \
  --callback-url=https://ci.example.org/api/v1/callbacks \
  --metadata-url=https://ci.example.org/api/v1/metadata \
  --agent-url=https://ci.example.org/agent \
  --webhook-url=https://ci.example.org/webhooks
garm-cli controller show
```

3. Vom eigenen Rechner mit ssh -N -L 8088:127.0.0.1:8088 benutzer@ci-server verbinden und http://127.0.0.1:8088/ui/ öffnen. UI und Verwaltungs-API privat halten. Nur die Webhook-Pfade für GitHub und Callback-, Agent- und Metadatenpfade für Runner erreichbar machen. Anschließend GitHub-Zugang, Repository und Runner-Pool für lxd_local einrichten. Volumes state und cli sichern.

## Entwicklung

Quellen in agent, dashboard und scripts bearbeiten. Mit `python3 scripts/render.py` die beiden Stack-Dateien und install.sh neu erzeugen. `bash tests/check.sh` prüft mit Node.js, Python 3, curl und Docker Compose die Generierung, Syntax, Domain-Validierung und Zugriffskontrolle. Ein Live-Test mit eigener Domain und OpenAI-Konto bleibt separat erforderlich.

### Prüfungen auf GitHub

Der Workflow in .github/workflows/stack.yml startet für Pull Requests nach main und bei Änderungen auf main. Er prüft den Stack mit ShellCheck, Ruff, Gitleaks und den lokalen Tests. Die Jobnamen folgen den Repository-Regeln. Python-Anforderungen werden bei vorhandenen requirements-Dateien geprüft. Der Renderer verwendet nur die Standardbibliothek.

Der npm-Audit löst die beiden global installierten Tools aus den Dockerfiles sowohl für den Basis-Commit als auch für den neuen Stand auf. Er protokolliert bestehende Befunde und blockiert neue hohe sowie sämtliche kritischen Befunde. Der manuelle Lauf ohne Basis prüft den gesamten Stand. Für den lokalen Vergleich nach git fetch origin gilt `node tests/audit.mjs "$(git rev-parse origin/main)"`. Da der Installer globale Pakete ohne Lockfile installiert, können die aufgelösten Unterabhängigkeiten später abweichen.
