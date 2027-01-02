# Pull Requests mit GitHub und Graphify prüfen

Die Prüfung liefert eine Momentaufnahme für eine manuelle Entscheidung. Sie schreibt keine Kommentare, erteilt keine Freigaben und führt keinen Merge aus. Bei `blocked: true` zuerst die Gründe lesen, offene Punkte in GitHub prüfen und die Abfrage wiederholen. Bei `blocked: false` vor der Entscheidung den angezeigten Commit mit dem aktuellen PR-Kopf vergleichen und die geltenden Repository-Regeln beachten.

## Aufruf im Server

```js
import {review} from './dashboard/review.mjs'

const manual = await review({repo, number}, {allowed, token})
const project = await review({repo, number}, {allowed, token, requiredChecks: ['Tests', 'build']})
```

`allowed` ist der serverseitig freigegebene Name `owner/name`. Die Benutzereingabe `repo` muss einschließlich Groß- und Kleinschreibung exakt übereinstimmen. Nur bei der Antwort von GitHub darf die Schreibweise desselben Namens in der Groß- und Kleinschreibung abweichen. `number` ist eine positive Ganzzahl. Der Server übergibt das Token ausschließlich im zweiten Argument. Es gehört weder in Browserdaten noch in die URL oder ins Protokoll. Die Funktion liest keine Umgebungsvariablen und speichert keine Daten.

Die beiden Aufrufe zeigen alternative Verwendungen. Für den Projektlauf muss der Server alle CI-Pflichtchecks aus einer vertrauenswürdigen Konfiguration als `requiredChecks` übergeben. Jeder Name muss genau einmal als Check-Run oder Commit-Statuskontext erscheinen, einschließlich der konfigurierten Groß- und Kleinschreibung. Graphify wird immer zusätzlich geprüft und gehört nicht in die Liste. Eine leere oder ungültige Liste sperrt den Projektlauf ebenso wie mehrfach vorkommende Check-Namen. Das Dashboard übergibt die Liste auch bei manuellen Prüfungen. Nur beim direkten Aufruf der Bibliothek ohne Option werden ausschließlich die vorliegenden Meldungen ausgewertet. Das bestätigt keine Vollständigkeit der CI-Pflichtchecks.

Das Token braucht Lesezugriff auf das freigegebene Repository für **Pull requests**, **Checks** und **Commit statuses** sowie die von GitHub automatisch vergebenen Metadatenrechte. Die Funktion nutzt ausschließlich `https://api.github.com`. Alle REST-Aufrufe verwenden GET. Ein POST an `/graphql` führt eine feste Leseabfrage mit Variablen aus. Die Funktion folgt weder Weiterleitungen noch Links aus Berichten, Annotationen oder Seitenangaben.

## Ergebnis lesen

| Feld | Bedeutung |
| --- | --- |
| `blocked`, `reasons` | Sperrvermerk und lokal formulierte Gründe. Bei Abruffehlern können weitere Felder unvollständig sein. |
| `pending`, `waiting` | `pending` kennzeichnet laufende oder eingereihte Prüfungen und bekannte Graphify-Zwischenstände. `waiting` kennzeichnet einen fehlenden Pflichtcheck oder einen fehlenden Graphify-Lauf. Beide Angaben setzen eine ansonsten eindeutige, stabile Momentaufnahme voraus und erlauben keine Korrektur. |
| `head` | Geprüfte Commit-ID oder leer, falls der erste Abruf scheitert. |
| `checks` | Namen und Status der neuesten Check-Runs und der aktuellen Commit-Statuskontexte. Namen aus GitHub in der Oberfläche ausschließlich als Text anzeigen. |
| `graphify` | Lokale Kurzbefunde pro ausgewertetem Graphify-Lauf. Die vollständigen Originalmeldungen bleiben in GitHub. |
| `correctable`, `hints` | Ob der ausdrücklich gestartete Projektlauf automatisch nachbessern darf. Strukturierte Hinweise enthalten ausschließlich Kategorie, relativen Quellpfad und Zeilennummer. |
| `failures`, `diagnostics` | Bei korrekturfähigen CI-Fehlern enthält `failures` die sortierten SHA-256-Hexwerte der exakten Check-Namen in UTF-8. Der Vergleich bleibt über wechselnde Laufnummern hinweg stabil. `diagnostics` enthält die daraus lokal abgeleiteten Kategorien `test`, `build`, `lint`, `types` oder `other`, alphabetisch sortiert und ohne Dopplungen. Sonst bleiben beide Listen leer. |
| `reviews` | Anzahl offener Signale aus Review-Anforderungen, sichtbaren ausstehenden Reviews und aktuellen Änderungswünschen. Eine noch offene GitHub-Entscheidung zählt mindestens als ein Signal. Eine Person kann mehrere Signale auslösen. |
| `threads` | Anzahl aller ungelösten Review-Diskussionen, einschließlich Diskussionen zu inzwischen geänderten Zeilen. |

## Wann die Prüfung sperrt

Der PR muss offen und zur Prüfung bereit sein. Zu Beginn und am Ende werden PR-Kopf, Review-Entscheidung, Anforderungen, aktuelle zustimmende oder ablehnende Reviews und Threads gelesen. Änderungen am Kopf oder an den verglichenen PR- und Review-Werten sperren. GitHub kann bei fehlender Review-Regel ausdrücklich `null` als Entscheidung melden. Dann gelten weiter die Einzelprüfungen. Ein fehlendes Feld oder eine unvollständige GraphQL-Antwort sperrt.

Die neuesten Checks und der kombinierte Commit-Status werden für genau diesen Commit abgerufen. Nur `success` gilt als erfolgreich. Auch übersprungene oder neutrale Checks sperren. GitHub meldet insgesamt `failure`, sobald ein Statuskontext `failure` oder `error` meldet. Sonst ergibt ein offener Kontext `pending`. Bei null Statuskontexten ist ebenfalls `pending` zu erwarten. Dann entscheiden die Check-Runs und es gilt dadurch allein keine Prüfung als laufend. In allen anderen Fällen muss der kombinierte Zustand `success` sein. Abweichungen sperren die Weiterverarbeitung. Ein einzelner Commit-Status mit dem Namen Graphify reicht für die Berichtsauswertung nicht aus.

### Graphify am geprüften PR-Kopf

Genau ein aktueller Check **Graphify** der GitHub-App `graphify-labs` mit der in `dashboard/graphify.mjs` hinterlegten öffentlichen App-ID ist nötig. Liste und Detailabruf müssen zu demselben Check, derselben App und dem vollständigen PR-Kopf gehören. Die Funktion liest Titel, Zusammenfassung, Detailtext und sämtliche gemeldeten Annotationen. Sie vergleicht den in `last reviewed` genannten Commit-Präfix mit dem Kopf. Ein im Abschnitt zur formalen Verifikation genannter Kopf muss vollständig übereinstimmen. Vor dem letzten PR-Abruf werden die neuesten Checks und die einzelnen Commit-Statuskontexte erneut verglichen. Damit sperrt auch ein neuer Zwischenstand am selben Commit. Ein sauberer Bericht für den vorigen Commit gilt nur dort.

| Bericht | Ergebnis |
| --- | --- |
| Vollbericht mit `5/5`, `No issues reported`, Review-Nummer, passendem Kopf sowie bestätigendem Detailtext | Die Graphify-Prüfung ist bestanden. Bei vorhandener Historie müssen null Befunde offen sein. Alle übrigen Prüfungen gelten weiter. |
| `High impact`, der bekannte Hinweis auf eine Änderung an `AGENTS.md`, der statische Hinweis auf fehlende Tests oder der bekannte HTML-Metadatenblock | Diese Abschnitte enthalten keine eigenständige Fehlerstufe oder Freigabe. Der dokumentierte Hinweis auf fehlende Testausführung ersetzt keinen Testlauf. |
| P2-Befund bei `success` | Sperre. Bei abweichender Anzahl im Detailtext oder fehlender Fundstelle ist eine manuelle Prüfung nötig. |
| `Fix check passed`, `full review queued`, fremde App, unbekanntes Format, Annotation, gekürzte oder widersprüchliche Daten | Sperre ohne automatische Korrektur, auch bei gleichzeitig fehlgeschlagener CI. Den aktuellen Vollbericht abwarten oder manuell prüfen. |

`dashboard/graphify.mjs` kennt die geprüften englischen Berichtsvorlagen. Änderungen an Vorlage oder App-Identität können die Prüfung vorsorglich sperren. Vor einer Anpassung Herkunft und Vollbericht direkt in GitHub prüfen und anonymisierte Tests ergänzen. Der Server folgt keinen eingebetteten Links. Extern gespeicherte Inhalte und von GitHub nicht gemeldete Daten kann die Prüfung nicht beurteilen.

### Korrektur im gestarteten Projektlauf

Eine automatische Nachbesserung setzt einen vollständig geprüften, offenen eigenen PR ohne ausstehende Reviews, Threads oder unklare Ergebnisse voraus. Bei eindeutig fehlgeschlagener CI und sauberem Graphify-Bericht erhält der Worker einen lokalen Prüfauftrag. Für konkrete Graphify-Befunde müssen Kategorie (`P0`, `P1`, `P2`), Anzahl und Detailtext zusammenpassen. Für jeden der höchstens fünf Befunde muss eine eigene, eindeutige Fundstelle wie `src/index.js:42` in Markdown-Codeformat vorliegen. Die Pfadregeln entsprechen der [Patch-Übernahme](publish.md). Der Worker erhält aus dem Bericht ausschließlich diese strukturierten Angaben. Check-Namen, Kommentare, Metadaten und Berichtstext werden nicht an ihn weitergereicht. Die tatsächliche Ursache muss er im Quelltext prüfen. Die Fundstelle allein beweist keinen Fehler.

Der Projektlauf vergleicht den Kopf, die Check-Namen und Zustände sowie die strukturierten Hinweise erneut vor Ausführung und Übergabe. Eine geänderte Fundstelle stoppt auch am selben Kopf die automatische Weiterverarbeitung. Bei wiederholtem Fehlerbild, fehlendem Fortschritt oder erreichtem Budget pausiert die Nachbesserung. Schreibfreigabe und [Betriebsregeln](operations.md#alle-geeigneten-offenen-issues) gelten unverändert. Die Entscheidung über den Merge bleibt beim Menschen.

Die Funktion prüft Seitenzahlen anhand der gemeldeten Gesamtmengen und verarbeitet GraphQL-Cursor unabhängig. Fehler, unvollständige Seiten, mehr als 80 Anfragen oder ein überschrittenes gemeinsames Zeitbudget von 25 Sekunden sperren. GitHub liefert keine atomare Momentaufnahme über mehrere Endpunkte. Prüfungen können sich auch bei gleichem PR-Kopf nachträglich ändern.

## Offline testen

Im Repository mit Node.js 24 `node --test tests/review.mjs tests/cycle.mjs` ausführen. Die Tests verwenden anonymisierte Berichtsformate, lokale Git-Testrepositorys, simulierte GitHub-Antworten und einen simulierten Codex-Aufruf. Sie benötigen weder Netzwerk noch Zugangsdaten oder zusätzliche Pakete.
