# Welche Issues übernimmt ein Projektlauf?

Die Auswahl gilt für genau das im Leitstand freigegebene Repository. Bei GitHub-Antworten dürfen sich Groß- und Kleinschreibung von Eigentümer und Projektname unterscheiden. Jeder Abruf liefert alle offenen Issues mit Priorität, direkten Vorgängern und einem Sperrgrund. Nur ein leeres `reason` bedeutet, dass das Issue bei diesem Abruf geeignet ist. Die Auswahl selbst startet keinen Auftrag und schreibt nichts nach GitHub.

## Freigabe und Reihenfolge

GitHub muss die Autorenschaft als `OWNER`, `MEMBER` oder `COLLABORATOR` ausweisen. Für andere Autoren kann eine Person mit der aktuellen Repository-Rolle `maintain` oder `admin` nach Prüfung des Inhalts das exakte Label `happy:approved` setzen. Es muss das zuletzt hinzugefügte Label sein. Der Zeitpunkt dieses Ereignisses muss mit der letzten Aktualisierung des Issues übereinstimmen. Eine gleichzeitige oder spätere Textänderung sperrt die Freigabe. Nach weiteren Änderungen das Label entfernen, erneut prüfen und zuletzt wieder setzen. Der Leser benötigt dafür Zugriff auf die Zeitleiste und die Repository-Rolle des Labelgebers. Bei fehlenden Rechten bleibt dieses Issue gesperrt. Anweisungen und Freigabevermerke im Issue-Text erteilen keine Berechtigung.

Die Sortierung folgt den Labels `P0` bis `P4`, bei Gleichstand der aufsteigenden Issue-Nummer. Auch `priority: high` und `Priorität: hoch` sind möglich. Kritisch oder dringend entspricht P0, hoch P1, normal oder mittel P2, niedrig P3 und sehr niedrig P4. Ohne Prioritätslabel gilt P2. Widersprüchliche oder unbekannte explizite Prioritätsangaben erfordern Klärung.

## Vorgänger und Freigabe beim nächsten Abruf

Native GitHub-Abhängigkeiten und klare Angaben in Titel oder Beschreibung werden zusammen ausgewertet. Für Textangaben eine eigene Zeile mit lokalen Nummern verwenden, etwa `Depends on #12, #15`, `Blocked by #12`, `Hängt von #12 ab` oder `Abhängig von #12 und #15`. Fremde Projektverweise, Links und mehrdeutige Bedingungen wie `Depends on #12 or #15` bleiben ungeklärt und sperren die Auswahl. Links aus dem Text werden niemals abgerufen.

`dependencies` enthält für jeden konkreten Vorgänger einmal `number` und `state`, aufsteigend nach Nummer sortiert. Die Liste bleibt auch bei einer anderen Sperre sichtbar.

| Zustand | Bedeutung |
| --- | --- |
| `open` | Der Vorgänger ist noch offen. |
| `completed` | GitHub bestätigt für das Issue im selben Projekt `closed` und `state_reason: completed`. |
| `failed` | GitHub hat das Issue als `not_planned` oder `duplicate` geschlossen. |
| `missing` | Der Einzelabruf findet kein Issue, etwa bei HTTP 404. Auch fehlende Sichtbarkeit kann dafür verantwortlich sein. |
| `cycle` | Die Abhängigkeit gehört zu einem Kreis offener Issues, einschließlich eines Selbstverweises. |
| `unknown` | Ein Nachweis fehlt, etwa bei leerem Abschlussgrund, einem PR, fremden Daten, widersprüchlichen Angaben oder einem Zugriffsfehler. |

Sind alle Vorgänger nachweislich erfolgreich abgeschlossen, entfällt die Abhängigkeitssperre automatisch beim nächsten Abruf. Enthält `#16` die Zeile `Depends on #12, #15` und keine weitere Sperre, wird es nach dem bestätigten Erfolg beider Issues bereit. Ein leerer Abschlussgrund oder das Verschwinden aus der Liste offener Issues reicht nie aus. Meldet GitHub innerhalb eines Abrufs widersprüchliche Zustände für denselben lokalen Vorgänger, bleiben alle davon abhängigen Issues gesperrt.

Steht bei `#16` zusätzlich `blocked` oder `blockiert` als eigenes Label oder eigene Zeile, bleibt es gesperrt. `manualUnlock` wird nur dann wahr, wenn mindestens ein konkreter Vorgänger vorliegt, alle erfolgreich abgeschlossen sind und keine weitere Sperre besteht. Auch `status: blocked` wird erkannt. Dieser Hinweis fordert zur manuellen Prüfung auf. Er ändert kein Label und erteilt keine Startfreigabe. Eine unklare Blockierung, eine ausdrückliche manuelle Sperre oder eine GitHub-Sperre bleibt ohne Vorschlag bestehen.

## Andere laufende Arbeit und Sperren

Jede Zuweisung und jede GitHub-Sperre verhindert eine Übernahme. Das gilt auch bei Hinweisen wie `in progress`, `in Arbeit`, `needs decision`, `Entscheidung offen`, `on hold`, `verschoben` oder `do not start` in Labels, Titel oder Beschreibung.

Entwürfe und PRs aus Forks zählen als offene PRs. Die Zuordnung berücksichtigt `closingIssuesReferences`, Verweise in Titel und Beschreibung in beiden Richtungen und zwei eindeutige Branch-Formate.

- Ein ausdrücklicher Marker wie `#20`, `gh-18`, `issue/21`, `ticket-26` oder `aufgabe-27` darf auch in einem längeren Pfad stehen. `happy/issues/17-<UUID>` verweist nur auf Issue 17. `release/2024.1/issue-18` verweist nur auf Issue 18.
- Ohne Marker muss der gesamte Branch dem Muster `Typ/Nummer-Beschreibung` entsprechen. Unterstützt werden `feat`, `feature`, `fix`, `bugfix`, `hotfix`, `refactor` und `topic`. Die Beschreibung beginnt mit einem Buchstaben und besteht aus Buchstaben, Ziffern und durch Bindestriche getrennten Wörtern. Beispiele sind `feat/1109-issue-automation` und `feature/12-login`.

Reine Zahlen, beliebige Zahlensegmente, Punktversionen und numerische Datumsangaben erzeugen keine Zuordnung. Das gilt auch für `feature/2024`, `release/2024.1`, `misc/123/login`, `feature/2024-01-15` und `topic/fix16`. Bei anderen Namenskonventionen im PR einen ausdrücklichen Verweis wie `Closes #19` verwenden.

Auch ein bloßer Querverweis kann vorsorglich sperren. `prOnly` ist nur dann wahr, wenn außer einem offenen PR keine Sperre vorliegt. Für eine Korrektur muss der Aufrufer zusätzlich die Identität des eigenen PR, Repository, Branch und aktuellen Commit prüfen.

Die Textsuche arbeitet mit deutschen und englischen Schlüsselwörtern. Sie kann freie Formulierungen übersehen oder zitierte Hinweise als Sperre werten. Kommentare und Projektboard-Spalten werden nicht ausgewertet. Verbindliche Sperren daher in GitHub durch Zuweisungen, eindeutige Labels oder native Abhängigkeiten festhalten.

## Technische Prüfung

Bei fehlender `issue_dependencies_summary` oder mindestens einem gemeldeten Vorgänger liest die Auswahl die Seiten von `dependencies/blocked_by`. Sie prüft die Gesamtzahl und die Zahl offener Vorgänger gegen die Zusammenfassung, sofern vorhanden. Eine fehlerhafte Liste oder eine abweichende Anzahl sperrt das Issue. Die Prüfung nutzt nur Daten des aktuellen Abrufs. Für eine verlässliche Zuordnung von HTTP 404 sollte der REST-Leser den numerischen Fehlerstatus als `error.status` weiterreichen.

`discover({repo, github, graphql})` erwartet einen auf das Projekt beschränkten REST-Leser und einen GraphQL-Leser, der nur vollständige `data` liefert und Antworten mit Fehlern verwirft. Beide müssen Umleitungen ablehnen. Listen werden in Seiten zu höchstens 100 Einträgen gelesen. Doppelte Nummern, unstimmige PR-Listen, wechselnde PR-Köpfe oder unvollständige GraphQL-Verknüpfungen verwerfen den gesamten Abruf. Bei einem Fehler einer einzelnen Abhängigkeits- oder Freigabeprüfung bleibt das betroffene Issue mit Sperrgrund sichtbar. GitHub bietet über diese Abfragen hinweg keine atomare Momentaufnahme. Vor der Ausführung erneut prüfen.

`node --test tests/discover.mjs` prüft diese Auswahl ausschließlich mit simulierten Antworten, ohne Zugangsdaten und ohne Netzwerk.
