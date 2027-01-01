# Happy Codex Stack

Variante C verbindet drei unabhängige Codex-Container mit einer Happy-Zentrale und zwei zusätzlichen Compute-Runnern auf einem Docker-Host. Alle sechs Dienste haben eigene Home- und Arbeitsvolumes. Caddy stellt Happy Web und die zentrale Verwaltung mit automatischem HTTPS unter einer Domain bereit.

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

In der Happy-App zuerst den eigenen Server einschließlich https:// auswählen. Jeden benötigten Dienst einmal autorisieren. Öffne den angezeigten Link, bestätige den Gerätecode bei OpenAI und scanne danach den QR-Code mit Happy. Gegebenenfalls die Geräteanmeldung im ChatGPT-Konto aktivieren.

```bash
sudo /opt/happy-codex/happy login 1
sudo /opt/happy-codex/happy login 2
sudo /opt/happy-codex/happy login 3
sudo /opt/happy-codex/happy login hub
```

Für einen neuen QR-Code im Leitstand **Handy koppeln** wählen oder `sudo /opt/happy-codex/happy pair 1` ausführen. Build und Test verbinden sich automatisch mit dem Hub. Sie brauchen keine eigene Geräteanmeldung.

## 3. Im Leitstand arbeiten

1. **Codex 1–3** für eine unabhängige Codex-CLI-Sitzung oder **Zentrale** für Happy mit auswählbarem Compute-Runner öffnen. Der Leitstand zeigt Login-Datei, Kopplungsstatus, Speicherverbrauch und Sitzungen an. Eine vorhandene Login-Datei garantiert keine gültige Anmeldung.
2. **+ Projekt** wählen. Leer lassen öffnet /workspace. Für einen GitHub-Klon owner/repository eingeben. Private Repositories erfordern einen passenden Git-Zugang auf dem Zielsystem. Unter **Zentrale** den Ausführungsort lokal, Build oder Test auswählen.
3. Nach der Initialisierung **+ Sitzung** wählen, Titel vergeben, Modell auswählen und einen Auftrag senden. Der Leitstand zeigt die letzten Textnachrichten und erlaubt das Stoppen von Läufen. Die Ansicht aktualisiert sich alle zehn Sekunden.

Alle Nutzer mit dem Admin-Schlüssel können Aufträge senden und Nachrichten lesen. Der Leitstand arbeitet im Berechtigungsmodus auto. Nur vertrauenswürdige Projekte ausführen. Die Agenten verarbeiten Klartext. Die Container teilen den Host-Kernel. Die zwei festen Runner bieten keine automatische Skalierung, VM-Isolation oder getrennten Benutzerrollen. Dashboard und Agenten haben keinen Docker-Socket. Der Happy-Server ist öffentlich erreichbar und hat eine eigene Authentifizierung.

## 4. Portainer

Der Installer belässt vorhandenes Portainer unverändert. Ein neu angelegtes Portainer besitzt Docker-Administratorrechte und lauscht auf 127.0.0.1. Vom eigenen Rechner einen Tunnel öffnen und das Admin-Konto sofort unter https://localhost:9443 einrichten. Portainer verwendet dort sein eigenes Zertifikat.

```bash
ssh -N -L 9443:127.0.0.1:9443 benutzer@server
```

Bei abgelaufener Einrichtung hilft `sudo docker restart happy-portainer`. Der Bash-Stack erscheint als extern verwaltet.

Für Verwaltung im Portainer-Editor alternativ **Stacks → Add stack → Upload** verwenden und happy-portainer.yaml mit der einzigen Pflichtvariable HAPPY_DOMAIN bereitstellen. Docker Standalone verwenden und nur einen Installationsweg wählen. In **Containers → dashboard → Console** als node mit /bin/sh den Schlüssel mit `cat /home/node/admin.key` auslesen. In codex1, codex2, codex3 und hub jeweils als node `codex login --device-auth` ausführen, den Dienst neu starten und im Leitstand koppeln.

## 5. Betrieb

```bash
sudo /opt/happy-codex/happy status
sudo /opt/happy-codex/happy logs caddy
sudo /opt/happy-codex/happy logs happy
sudo /opt/happy-codex/happy logs hub
sudo /opt/happy-codex/happy shell 1
sudo /opt/happy-codex/happy runner-shell build
```

Vor Updates die Dienste stoppen und die Konfiguration sowie die Projektvolumes verschlüsselt sichern. Besonders wichtig sind relaydata mit master.key und Datenbank, admin, home0 bis home5, work0 bis work5, buildjoin, testjoin und certs. Portainer hat ein eigenes Datenvolume. Keine Volumes löschen. Erneutes Ausführen des aktuellen Installers ersetzt die Compose-Datei und behält die benannten Volumes. Fremde Stacks werden nicht automatisch migriert.

Für eigene Builds im Repository die folgenden Befehle ausführen und danach happy-prebuilt.yaml auf demselben Docker-Host mit HAPPY_DOMAIN verwenden. Die Standardlimits je Agent und Runner sind 2 CPUs und 4 GiB, einstellbar über AGENT_CPUS und AGENT_RAM.

```bash
docker build -t local/happy-agent:hybrid agent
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
