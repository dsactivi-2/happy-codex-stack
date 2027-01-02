# Pull Requests mit GitHub und Graphify prüfen

Die Prüfung liefert eine Momentaufnahme für eine manuelle Entscheidung. Sie schreibt keine Kommentare, erteilt keine Freigaben und führt keinen Merge aus. Bei `blocked: true` zuerst die Gründe lesen, offene Punkte in GitHub prüfen und die Abfrage wiederholen. Bei `blocked: false` vor der Entscheidung den angezeigten Commit mit dem aktuellen PR-Kopf vergleichen und die geltenden Repository-Regeln beachten.

## Aufruf im Server

```js
import {review} from './dashboard/review.mjs'

const result = await review({repo, number}, {allowed, token})
```

`allowed` ist der serverseitig freigegebene Name `owner/name` in exakt der von GitHub angezeigten Schreibweise. `repo` muss identisch sein. `number` ist eine positive Ganzzahl. Der Server übergibt das Token ausschließlich im zweiten Argument. Es gehört weder in Browserdaten noch in die URL oder ins Protokoll. Die Funktion liest keine Umgebungsvariablen und speichert keine Daten.

Das Token braucht Lesezugriff auf das freigegebene Repository für **Pull requests**, **Checks** und **Commit statuses** sowie die von GitHub automatisch vergebenen Metadatenrechte. Die Funktion nutzt ausschließlich `https://api.github.com`. Alle REST-Aufrufe verwenden GET. Ein POST an `/graphql` führt eine feste Leseabfrage mit Variablen aus. Die Funktion folgt weder Weiterleitungen noch Links aus Berichten, Annotationen oder Seitenangaben.

## Ergebnis lesen

| Feld | Bedeutung |
| --- | --- |
| `blocked`, `reasons` | Sperrvermerk und lokal formulierte Gründe. Bei Abruffehlern können weitere Felder unvollständig sein. |
| `head` | Geprüfte Commit-ID oder leer, falls der erste Abruf scheitert. |
| `checks` | Namen und Status der neuesten Check-Runs und der aktuellen Commit-Statuskontexte. Namen aus GitHub in der Oberfläche ausschließlich als Text anzeigen. |
| `graphify` | Lokale Kurzbefunde pro ausgewertetem Graphify-Lauf. Die vollständigen Originalmeldungen bleiben in GitHub. |
| `reviews` | Anzahl offener Signale aus Review-Anforderungen, sichtbaren ausstehenden Reviews und aktuellen Änderungswünschen. Eine noch offene GitHub-Entscheidung zählt mindestens als ein Signal. Eine Person kann mehrere Signale auslösen. |
| `threads` | Anzahl aller ungelösten Review-Diskussionen, einschließlich Diskussionen zu inzwischen geänderten Zeilen. |

## Wann die Prüfung sperrt

Der PR muss offen und zur Prüfung bereit sein. Zu Beginn und am Ende werden PR-Kopf, Review-Entscheidung, Anforderungen, aktuelle zustimmende oder ablehnende Reviews und Threads gelesen. Änderungen am Kopf oder an den verglichenen PR- und Review-Werten sperren. GitHub kann bei fehlender Review-Regel ausdrücklich `null` als Entscheidung melden. Dann gelten weiter die Einzelprüfungen. Ein fehlendes Feld oder eine unvollständige GraphQL-Antwort sperrt.

Die neuesten Checks und der kombinierte Commit-Status werden für genau diesen Commit abgerufen. Nur `success` gilt als erfolgreich. Auch übersprungene oder neutrale Checks sperren. Bei null Statuskontexten ist GitHubs kombinierter Zustand `pending` erwartbar. In diesem Fall entscheiden die Check-Runs. Ein einzelner Commit-Status mit dem Namen Graphify reicht für die Berichtsauswertung nicht aus.

Die Prüfung erkennt Graphify am Check-Namen oder am App-Slug. Das allein belegt die Herkunft des Berichts nicht. Vor einer Freigabe in GitHub auch die ausführende App und die vorgeschriebenen Checks kontrollieren. Für jeden erkannten Lauf liest die Funktion den Detaildatensatz, Titel, Zusammenfassung, vollständigen Text und alle gemeldeten Annotationen einschließlich `raw_details`. Auch ein erfolgreicher Lauf mit hohen, kritischen oder blockierenden Hinweisen sperrt. Jede Annotation erfordert eine manuelle Prüfung.

Ohne verbindliches Berichtsformat akzeptiert die Funktion nur eindeutige Nullbefunde in Zusammenfassung oder Text, etwa `No findings.`, `Findings: 0` oder `Keine Befunde`. Weitere Zeilen dürfen nur solche Nullbefunde oder schlichte Graphify-Überschriften enthalten. Freitext, unbekannte Formate, erkennbare Kürzungen, fehlende Daten und reine Verweise auf externe Berichte sperren vorsorglich. Das kann auch harmlose Meldungen betreffen. Extern gespeicherte Inhalte und von GitHub nicht gemeldete Daten kann die Prüfung nicht beurteilen.

Die Funktion prüft Seitenzahlen anhand der gemeldeten Gesamtmengen und verarbeitet GraphQL-Cursor unabhängig. Fehler, unvollständige Seiten, mehr als 80 Anfragen oder ein überschrittenes gemeinsames Zeitbudget von 25 Sekunden sperren. GitHub liefert keine atomare Momentaufnahme über mehrere Endpunkte. Prüfungen können sich auch bei gleichem PR-Kopf nachträglich ändern.

## Offline testen

Im Repository mit Node.js 24 `node tests/review.mjs` ausführen. Die Tests ersetzen `request` durch lokale simulierte Antworten. Sie benötigen weder Netzwerk noch Zugangsdaten oder zusätzliche Pakete.
