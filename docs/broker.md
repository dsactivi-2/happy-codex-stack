# Kurzlebiger Modellzugang im lokalen Worker

`worker/broker.mjs` läuft im vertrauenswürdigen Node-Supervisor. Nur dieser Prozess liest den API-Schlüssel und setzt den ausgehenden `Authorization`-Header. Er benötigt eine für die Projekt-UID unlesbare Schlüsseldatei. Weder Schlüssel noch Pfad gehören in den Checkout, die CLI-Konfiguration oder die Prozessumgebung der Jobs. Der Broker legt keine Dateien an und protokolliert weder Anfragen noch Antworten.

## Einbindung

Der Supervisor ruft `withModel` genau um `codex exec` auf. Installation, Git-Kommandos und Tests liegen außerhalb dieses Aufrufs. Für das Arbeitsverzeichnis, die getrennte Prozess-UID und eine frische, explizit zusammengestellte Umgebung ist der Aufrufer verantwortlich. Keine Umgebung aus `process.env` übernehmen. Der Callback muss den Kindprozess bis zum Ende abwarten und dessen Prozessgruppe beim Abbruch über das mitgegebene Signal beenden.

```js
await withModel({apiKey,signal},({args,env:local,signal:modelSignal})=>
  run('codex',['exec','--ephemeral','--sandbox','workspace-write',...args,'-'],{
    ...opts,signal:modelSignal,input:job.text,env:{...env,...local}
  }))
```

Die `-c`-Argumente wählen für Codex CLI 0.180.0 den lokalen Anbieter `happy` mit `wire_api="responses"` und einer wechselnden Basis-URL unter `http://127.0.0.1:<Port>/v1`. Der CLI-Prozess erhält über `HAPPY_BROKER_TOKEN` ausschließlich einen neu erzeugten Zufallswert mit 256 Bit. `shell_environment_policy.exclude` soll die Weitergabe an Codex-Shells unterbinden. Der Kurzzeitzugang steht weder im URL-Pfad noch in den Argumenten. Er ist nach Ende des Aufrufs wertlos. Die Funktion gibt bei Erfolg den Callback-Wert zurück. Bei Fehlern oder Abbruch meldet sie `model` ohne Detaildaten.

## Erlaubter Datenverkehr

- Der Broker bindet nur an IPv4-Loopback und akzeptiert genau den erwarteten Host mit Port und einen passenden Bearer-Header. Er bedient ausschließlich `POST /v1/responses` ohne Query. Pro Verbindung ist eine Anfrage erlaubt.
- Er erwartet unkomprimiertes UTF-8-JSON mit Modell, `input` und `stream: true`. Er sperrt Hintergrundaufträge, setzt `store: false` und prüft das neu serialisierte JSON auf beide geheimen Werte. Das erfasst auch als Unicode-Escapes geschriebene Zeichen. Die Anfrage geht über einen neuen HTTPS-Aufruf mit Zertifikatsprüfung ausschließlich an `https://api.openai.com/v1/responses`. Er übernimmt keine Client-Header und folgt keinen Weiterleitungen.
- Nur erfolgreiche, unkomprimierte SSE-Antworten werden verarbeitet. Der Broker liest vollständige Ereignisse, prüft die JSON-Daten auf Fehler und geheime Werte und überträgt sie fortlaufend. Ein vollständiger Stream enthält `response.completed`. HTTP-Fehler, fremde Header und Fehlermeldungen des Anbieters werden verworfen. Bei Fehlern vor dem ersten Ereignis erhält der Client einen lokalen Fehlerstatus mit `{}`. Ein bereits begonnener Stream wird abgebrochen.
- Es gibt höchstens acht gleichzeitige lokale Verbindungen, eine laufende Modellanfrage und 64 zugelassene Versuche pro Aufruf. Auch ungültige oder zu große Eingaben nach der Zugangs- und Headerprüfung verbrauchen einen Versuch. Pro Anfrage sind 8 MiB Eingabe und 16 MiB eingehender Antwortdaten erlaubt. Die Leerlaufzeit am HTTPS-Socket beträgt höchstens zwei Minuten. Der Broker schließt spätestens nach 20 Minuten oder bei Abbruch des Jobs. `maxRequests`, `maxRequestBytes`, `maxResponseBytes` und `timeoutMs` dürfen nur auf kleinere positive Ganzzahlen gesetzt werden. Ein abgebrochener Client beendet seinen laufenden HTTPS-Aufruf. Beim Verlassen des Callbacks schließt `withModel` auch noch offene lokale Verbindungen.

## Grenzen

Der lokale Zugang ist eine zeitlich begrenzte Berechtigung für kostenpflichtige Modellanfragen. Prozesse unter derselben UID könnten ihn etwa über Prozessinformationen lesen. Loopback und ein eigenes HOME ersetzen keine Isolation gegen feindlichen Code. Nur geprüfte Repositories und Eingaben zulassen. Einen separaten, eng berechtigten API-Zugang mit anbieterseitigen Kostenlimits verwenden. Die Größenbeschränkungen legen weder Modell noch Tokenkosten fest. Der Broker kontrolliert den HTTP-Zielserver, er bewertet weder Projektinhalte noch die Bedeutung einzelner Modellwerkzeuge. Modellanfragen können Projektinhalte an den Anbieter übertragen. Die Prüfung auf exakte Zeichenfolgen erkennt keine beliebigen Umcodierungen oder auf mehrere Ereignisse verteilten Werte. `store: false` ersetzt keine Datenschutzprüfung beim Anbieter.

## Offline-Prüfung

Mit Node.js 24 im Repository `node --test tests/broker.mjs` ausführen. Die Tests ersetzen `https.request` vor dem Verbindungsaufbau durch einen lokalen HTTP-Server. Sie verwenden synthetische Werte und prüfen Ziel, Header, Tokenwechsel, Ablehnung ungültiger Eingaben, Kontingente, Streaming, Fehler, Abbruch und Freigabe des Ports. Sie führen weder Codex noch einen echten API-Aufruf aus. Kompatibilität der installierten CLI, Modellverfügbarkeit, TLS-Verbindung zum Anbieter und tatsächliche Dateirechte im Deployment sind separat zu prüfen.
