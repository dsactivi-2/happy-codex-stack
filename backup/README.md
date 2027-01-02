# Verschlüsselte Backups auf dem Docker-Host

**Opt-in für den Linux-Installer mit dem Projekt `happy-codex`.** Der Installer richtet keine Sicherung ein. Ein Lauf verursacht eine Unterbrechung für die gesamte Dauer der Archivierung und Verschlüsselung. Aktive Aufträge können abbrechen. Erst nach Abschluss aller Arbeiten in einem vereinbarten Wartungsfenster aktivieren. Währenddessen keine Updates, manuellen Starts, weiteren Volume-Nutzer oder Schreibzugriffe vom Host zulassen.

## Umfang und Grenzen

Der Host-Prozess liest aus `/opt/happy-codex` ausschließlich `compose.yaml`, `.env` und `happy`. Er prüft die Compose-Labels aller 22 lokalen Standardvolumes und sichert deren Inhalt mitsamt numerischen Eigentümern. Dazu gehören `relaydata` mit `master.key` und PGlite, `admin` samt Zugangsdaten und möglicher Boat-Warteschlange, `home0` bis `home5`, `work0` bis `work5`, `buildjoin`, `testjoin`, `link0` bis `link3`, `certs` und `caddyconfig`. Unix-Sockets entstehen beim Start neu. Geräte, FIFOs und Links aus einem Volume heraus führen zum Abbruch. ACLs, erweiterte Attribute und Sonderrechte wie setuid werden nicht wiederhergestellt.

Die Provider-Konfiguration der Zentrale unter `home0/.happy-gateways.json`, die lokalen Journale im `admin`-Volume und eine vorhandene Caddy-Route unter `caddyconfig/portainer/ui.caddy` gehören zum Archiv. Das interne Netz `management` enthält keine eigenen Daten. Vor dem Wiederanlauf auf einem Ersatzhost die freigegebene IP und den Hostnamen der wiederhergestellten Route prüfen. Bis zur Bestätigung die Route außerhalb des Caddy-Importpfads halten. Die Verbindung des separat installierten Portainer-Containers mit dem Netz und dessen eigenes Volume `happy_portainer_data` gehören nicht zum Archiv. Die Route nur nach erneuter Prüfung der lokalen Bindung und der Zugriffsrechte einrichten. Bei der Funktionsprüfung Konten, Handykopplung, `happy runners` und den pausierten Projektlauf separat kontrollieren.

Ein optionaler `jobs`-Worker wird ebenfalls berücksichtigt, wenn er demselben Compose-Projekt angehört. Zuvor alle Jobs abschließen. Sein temporäres Dateisystem und das reine Socket-Volume `joblink` werden nicht archiviert. Die optionalen Compose-Zusätze, `/etc/happy-operations`, Portainer, GARM, externe Boat-VMs, Images, abweichende Compose-Projekte und entfernte oder speziell gemountete Volumes separat sichern. Die Vorlage benötigt Root auf dem Host und den lokalen Docker-Client. Kein Container erhält zusätzliche Berechtigungen. Der Backup-Schlüssel muss außerhalb aller Quellen liegen. Getrennte, zugriffsgeschützte Kopien des Schlüssels und der Archive offline aufbewahren. Wer beides besitzt, kann die Stack-Zugänge auslesen.

## Vorbereitung

Vorausgesetzt sind ein aktuelles, sicherheitsgepatchtes Python 3.10+ mit `tarfile.data_filter`, GnuPG 2.2+ mit Agent, OpenSSL zur Schlüsselerzeugung und systemd. Die Vorlage erwartet ein separat gemountetes, vertrauenswürdiges Linux-Dateisystem unter `/mnt/happy-backup` mit Hardlinks, `flock` und Verzeichnis-`fsync`. Nur für diesen Stack verwenden. Für die lokale Rückleseprobe unter `/var/lib/happy-backup` ein verschlüsseltes Dateisystem mit Platz für das unkomprimierte TAR und die entpackten Daten vorsehen. Dort entsteht kurzzeitig Klartext. Nach einem Absturz auf zurückgebliebene temporäre Dateien prüfen.

Im geprüften Repository als Root vorbereiten. Ein vorhandener Schlüssel darf niemals überschrieben werden.

```bash
set -eu
umask 077
mountpoint -q /mnt/happy-backup
install -d -m 0700 /etc/happy-backup /var/lib/happy-backup /usr/local/lib/happy-backup
install -d -m 0700 /mnt/happy-backup
install -m 0600 backup/backup.py /usr/local/lib/happy-backup/
install -m 0644 backup/happy-backup.{service,timer} /etc/systemd/system/
( set -C; openssl rand -hex 32 > /etc/happy-backup/backup.key )
systemctl daemon-reload
```

Den Schlüssel vor dem ersten Lauf separat sichern. Bei einem Update die Schlüsselerzeugung überspringen. Das Dienstkonto benötigt private Verzeichnisse (0700) und eine Schlüsseldatei (0600). Der Inhalt gelangt über einen Dateideskriptor zu GnuPG.

## Aktivierung und Überwachung

Nur im freigegebenen Wartungsfenster als Root ausführen. Die Freigabedatei erlaubt dem Dienst das Stoppen. Der erste Lauf prüft auch die Wiederherstellung. Erst nach erfolgreichem Lauf, geprüftem Dienststatus und Kontrolle der Runner den Timer einschalten.

```bash
install -m 0600 /dev/null /etc/happy-backup/allow-stop
systemctl start happy-backup.service
journalctl -u happy-backup.service -n 20 --no-pager
/opt/happy-codex/happy status
```

```bash
systemctl enable --now happy-backup.timer
systemctl list-timers happy-backup.timer
```

Voreinstellung täglich 03:30 UTC ohne Nachholen verpasster Termine. Ein Lauf sperrt Stack und Archivverzeichnis, stoppt nur zuvor laufende Container und prüft, dass keine aktiven Container mehr auf den Volumes liegen. Anschließend streamt er TAR in GnuPG (AES-256 mit Integritätsschutz). Auch im Fehlerfall versucht er den Wiederanlauf derselben Container. Bei Stromausfall, hartem Prozessabbruch oder Docker-Fehlern kann ein manueller Start nötig sein. Status und Healthchecks separat überwachen. Fehlgeschlagene Dienste und ausbleibende neue Archive alarmieren.

Nach dem Startversuch entschlüsselt und entpackt der Prozess das Archiv isoliert und prüft alle Verzeichnisse sowie Konfiguration, Schlüssel und den nicht leeren PGlite-Ordner. Erst nach Erfolg veröffentlicht er das Archiv und behält die letzten sieben passend benannten Archive (`--keep 7`). Fehlende Freigabe überspringt den systemd-Dienst. Direkte Aufrufe von `create` verlangen `--allow-stop`. Parallele Sicherungen sind gesperrt.

## Isolierte Wiederherstellung

Auf einem separaten, abgesicherten Testhost mit den gleichen Werkzeugen und privatem, verschlüsseltem Arbeitsbereich ausführen. Das ausgewählte Archiv und die getrennt verwahrte Schlüsselkopie bereitstellen. `test` löscht seine temporären Daten automatisch. `restore` lässt einen neuen Unterordner im Arbeitsbereich stehen. Beide Befehle laufen ohne Docker und starten keinen Dienst.

```bash
archive=/mnt/happy-backup/DATEINAME.tar.gpg
backup=(python3 -I /usr/local/lib/happy-backup/backup.py --key /etc/happy-backup/backup.key --scratch /var/lib/happy-backup)
"${backup[@]}" test "$archive"
"${backup[@]}" restore "$archive" --target /var/lib/happy-backup/probe
```

Die Probe bestätigt Lesbarkeit und Struktur. Für eine vollständige Funktionsprüfung auf einem isolierten Ersatzhost ohne externen Netzwerkzugang und mit vorab bereitgestellten Abhängigkeiten fortfahren. `probe/config` entspricht dem Installationsordner. Jeden weiteren Unterordner in das gleichnamige leere Projektvolume übernehmen, etwa `probe/relaydata/.` mit `cp -a` in den Mountpoint von `happy-codex_relaydata`. Nur bei gestoppten Diensten kopieren. Master-Key und Datenbank zusammen belassen. Keine fremden oder produktiven Volumes überschreiben. Vor einem Start ausgehende Zugriffe sperren und insbesondere vorhandene Boat-Aufträge, Tokens, Zertifikate und Domain prüfen. Dienstgesundheit, Anmeldung, vorhandene Sitzungen, Arbeitsdateien und Runner prüfen. Erst nach Freigabe umschalten. Klartext der Probe anschließend geschützt entfernen.

## Rollback

Als Root `systemctl disable --now happy-backup.timer` ausführen und die Freigabe mit `rm -f /etc/happy-backup/allow-stop` zurücknehmen. Einen bereits laufenden Dienst abschließen lassen. Bei einem abgebrochenen Lauf mit `/opt/happy-codex/happy status` prüfen und nur die zuvor aktiven Dienste wieder starten. Archive und zugehörige Schlüssel behalten. Bei einer fehlgeschlagenen Ersatzinstallation diese isoliert abschalten und den unveränderten ursprünglichen Host wieder verwenden. Vor einem Wechsel mögliche zwischenzeitliche Schreibvorgänge abgleichen.

Der lokale Test `bash tests/backup.sh` benötigt zusätzlich Bash, `flock` und Coreutils. Er verwendet temporäre Beispieldaten, einen lokalen Docker-Dummy und ein eigenes GnuPG-Verzeichnis.
