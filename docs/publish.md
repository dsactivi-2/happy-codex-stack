# Geprüfte Patches als Pull Request übernehmen

`dashboard/publish.mjs` läuft ausschließlich im vertrauenswürdigen Dashboard mit Node.js 24 und Git. Die Funktion veröffentlicht jeweils einen bereits geprüften Patch. Sie erteilt keine Reviews, aktiviert keinen automatischen Merge und führt keinen Merge aus.

## Aufruf und Vertrauensgrenze

```js
const {number, head, branch: publishedBranch} = await publish(
  {repo, repoId, issue, base, defaultBranch, branch, patch, digest, pr},
  {allowed, allowedId, writeToken, signal, guard}
)
```

Der Server bezieht `repo` und die numerische `repoId` aus der freigegebenen GitHub-Zuordnung. `allowed` und `allowedId` stammen aus der Serverkonfiguration. Der Name muss einschließlich Großschreibung mit GitHub übereinstimmen. Die ID darf in der Konfiguration auch eine dezimale Zeichenkette sein. `issue` ist eine positive Ganzzahl. Der Server übernimmt vom Worker nur die Patchdaten, prüft die Basis und speichert den SHA-256-Prüfwert `digest` in hexadezimaler Kleinschreibung. Der Prüfwert schützt die Zuordnung zu den geprüften Bytes. Er belegt weder Qualität noch Unbedenklichkeit des Codes.

Für einen neuen PR wählt das Dashboard einmalig `happy/issues/<Issue>-<UUIDv4>` mit `crypto.randomUUID()`. `pr` fehlt oder ist `null`. `base` ist die aktuelle Commit-ID des Standardbranchs `defaultBranch`. Für eine Korrektur lädt das Dashboard die gespeicherte Zuordnung aus demselben Vorgang. Es verwendet die zurückgegebene positive PR-Nummer, denselben Branch und den bisherigen PR-Kopf als neue Patchbasis. Diese Werte dürfen weder vom Browser noch vom Worker frei vorgegeben werden. Der Abgleich mit GitHub kontrolliert bei Korrekturen Nummer, offenen Status, Quell- und Zielrepository, Branches und exakten Kopf.

Das Dashboard braucht ein auf das eine Repository beschränktes Schreib-Token mit **Contents** und **Pull requests** jeweils zum Lesen und Schreiben sowie Leserechten für Metadaten. Das Token bleibt außerhalb des Workers. Git erhält es ausschließlich für Fetch und Push über eine Prozessvariable und einen festen Credential-Helper. API-Aufrufe verwenden den Authorization-Header. Weiterleitungen sind deaktiviert. Niemals vollständige Optionen oder Anfragedaten protokollieren.

## Ablauf und Grenzen

1. Das Dashboard kontrolliert die Repository-ID, den Namen, den Standardbranch und die erwartete Basis über die GitHub-API. Git lädt in ein frisches temporäres Repository genau die angegebene Commit-ID mit Tiefe eins, ohne Tags und Submodule.
2. `git read-tree` und `git apply --cached` arbeiten ausschließlich im Index. Die Übernahme checkt keine Projektdateien aus und startet weder Projektcode noch Hooks. Git erzeugt aus dem Index erneut den Diff. Weil sich die Länge der Git-Abkürzungen unterscheiden kann, ignoriert der Textvergleich die Objekt-IDs in den `index`-Zeilen. Die tatsächlichen Objekt-IDs liest die Prüfung direkt aus Git. Umbenennungen im Rename-Format, Binärpatches und abweichende Kopfzeilen scheitern.
3. Zulässig sind maximal 20 geänderte reguläre UTF-8-Quelldateien im Modus `100644` unter `src/`, `lib/`, `app/`, `test/` oder `tests/`. Erlaubt sind einfache ASCII-Namen mit den Endungen `.js`, `.cjs`, `.mjs`, `.jsx`, `.ts`, `.tsx`, `.py`, `.go`, `.rs` oder `.java`, optional mit `.test` oder `.spec` davor. Die Pfadprüfung schließt unter anderem versteckte Dateien, CI-, Konfigurations- und Manifestnamen aus. Der Patch darf höchstens 256 KiB umfassen, jede alte und neue Dateiversion höchstens 512 KiB und alle zusammen höchstens 2 MiB. Auch harmlose Änderungen außerhalb dieser Grenzen erfordern eine separate manuelle Übernahme.
4. `git commit-tree` erzeugt einen Commit mit genau einem Elterncommit und festem Text zur Issue-Nummer. Vor der Veröffentlichung prüft das Dashboard die GitHub-Zuordnung erneut. Die explizite Git-Lease verlangt bei der Erstellung einen fehlenden Branch. Bei Korrekturen muss der bisherige Kopf exakt dem Elterncommit entsprechen. Damit ist nur ein Fast-Forward möglich. Das Dashboard prüft zusätzlich die Git-Bestätigung der tatsächlichen Änderung.
5. Nur nach bestätigter Neuanlage öffnet das Dashboard einen PR mit `Closes #<Issue>`. Eine Korrektur aktualisiert den bestehenden PR über dessen Branch. Die zurückgemeldete Zuordnung einschließlich Commit-ID muss stimmen.

`guard()` muss unmittelbar vor jeder externen Änderung die aktuelle Freigabe, eine mögliche Pause und den erwarteten Kopf prüfen und bei Abweichungen einen Fehler werfen. Das übergebene Abbruchsignal und ein gemeinsames Zeitlimit von zwei Minuten begrenzen den Vorgang. Git-Push und GitHub-API bilden keine atomare Transaktion. Bei unklarer Bestätigung oder einem Abbruch kann bereits ein Branch oder PR existieren. Den Vorgang als **manuell prüfen** markieren, in GitHub Branch, Kopf und PR abgleichen und keinen automatischen Wiederholungsversuch starten.

Eine Pfadprüfung kann nicht feststellen, was ein Programm beim Ausführen tut. Bestehende CI-Workflows können bereits beim Push oder PR starten. Solche Jobs für ungeprüfte Änderungen müssen isoliert und ohne Schreibrechte oder vertrauliche Zugangsdaten laufen. Branchschutz und menschliche Prüfung bleiben erforderlich.

## Offline testen

`node tests/publish.mjs` verwendet ausschließlich temporäre lokale Git-Repositories und simulierte GitHub-Antworten. `transport` ist dafür ein absoluter Pfad zum lokalen Bare-Repository und setzt ein eigenes `request` voraus. Beide Optionen bleiben in Produktion ungesetzt. Die Tests benötigen weder Netzwerk noch echte Zugangsdaten.
