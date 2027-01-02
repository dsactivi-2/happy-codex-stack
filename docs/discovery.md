# Welche Issues übernimmt ein Projektlauf?

Die Auswahl gilt für genau das im Leitstand freigegebene Repository. Jeder Abruf liefert alle offenen Issues mit ihrem ersten Sperrgrund. Ein leerer Grund bedeutet, dass das Issue für diesen Abruf geeignet ist. Ein neuer Abruf kann zu einem anderen Ergebnis kommen. Die Auswahl selbst startet keinen Auftrag und schreibt nichts nach GitHub.

## Freigabe und Reihenfolge

GitHub muss die Autorenschaft als `OWNER`, `MEMBER` oder `COLLABORATOR` ausweisen. Für andere Autoren kann eine Person mit der aktuellen Repository-Rolle `maintain` oder `admin` nach Prüfung des Inhalts das exakte Label `happy:approved` setzen. Es muss das zuletzt hinzugefügte Label sein. Der Zeitpunkt dieses Ereignisses muss mit der letzten Aktualisierung des Issues übereinstimmen. Eine gleichzeitige oder spätere Textänderung sperrt die Freigabe. Nach weiteren Änderungen das Label entfernen, erneut prüfen und zuletzt wieder setzen. Der Leser benötigt dafür Zugriff auf die Zeitleiste und die Repository-Rolle des Labelgebers. Bei fehlenden Rechten bleibt dieses Issue gesperrt.

Die Sortierung folgt den Labels `P0` bis `P4`, bei Gleichstand der aufsteigenden Issue-Nummer. Auch `priority: high` und `Priorität: hoch` sind möglich. Kritisch oder dringend entspricht P0, hoch P1, normal oder mittel P2, niedrig P3 und sehr niedrig P4. Ohne Prioritätslabel gilt P2. Widersprüchliche oder unbekannte explizite Prioritätsangaben erfordern Klärung.

## Sperren und Abhängigkeiten

- Jede Zuweisung und jede GitHub-Sperre verhindert eine Übernahme. Das gilt auch bei Hinweisen wie `in progress`, `in Arbeit`, `needs decision`, `Entscheidung offen`, `on hold`, `verschoben` oder `do not start` in Labels, Titel oder Beschreibung.
- Native GitHub-Abhängigkeiten werden über `issue_dependencies_summary` und bei Bedarf über `dependencies/blocked_by` geprüft. Bei fehlender Zusammenfassung ist der Abruf der Liste erforderlich. Ein Fehler oder eine widersprüchliche Anzahl sperrt das Issue.
- Für Abhängigkeiten im Text eine eigene Zeile mit lokalen Nummern verwenden, etwa `Depends on #12, #15`, `Blocked by #12` oder `Abhängig von #12 und #15`. Jede Nummer muss ein geschlossenes Issue desselben Projekts mit Abschlussgrund `completed` oder explizit leerem GitHub-Abschlussgrund sein. Fehlende, offene, verworfene oder projektfremde Voraussetzungen und unklare Abhängigkeitsangaben sperren die Auswahl. Links aus dem Text werden niemals abgerufen.
- Entwürfe und PRs aus Forks zählen als offene PRs. Die Zuordnung berücksichtigt `closingIssuesReferences`, Verweise in Titel und Beschreibung in beiden Richtungen sowie Branches wie `fix/issue-12-login` und `feature/12-login`. Auch ein bloßer Querverweis kann vorsorglich sperren. `prOnly` ist nur dann wahr, wenn außer einem offenen PR keine Sperre vorliegt. Für eine Korrektur muss der Aufrufer zusätzlich die Identität des eigenen PR, Repository, Branch und aktuellen Commit prüfen.

Die Textsuche arbeitet mit deutschen und englischen Schlüsselwörtern. Sie kann freie Formulierungen übersehen oder zitierte Hinweise als Sperre werten. Kommentare und Projektboard-Spalten werden nicht ausgewertet. Verbindliche Sperren daher in GitHub durch Zuweisungen, eindeutige Labels oder native Abhängigkeiten festhalten.

## Technische Prüfung

`discover({repo, github, graphql})` erwartet einen auf das Projekt beschränkten REST-Leser und einen GraphQL-Leser, der nur vollständige `data` liefert und Antworten mit Fehlern verwirft. Beide müssen Umleitungen ablehnen. Listen werden in Seiten zu höchstens 100 Einträgen gelesen. Doppelte Nummern, unstimmige PR-Listen, wechselnde PR-Köpfe oder unvollständige GraphQL-Verknüpfungen verwerfen den gesamten Abruf. Bei einem Fehler einer einzelnen Abhängigkeits- oder Freigabeprüfung bleibt das betroffene Issue mit Sperrgrund sichtbar. GitHub bietet über diese Abfragen hinweg keine atomare Momentaufnahme. Vor der Ausführung erneut prüfen.

`node --test tests/discover.mjs` prüft diese Auswahl ausschließlich mit simulierten Antworten, ohne Zugangsdaten und ohne Netzwerk.
