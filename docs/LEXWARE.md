# Kunden aus Lexware Office

Der ServiceDesk übernimmt Kunden (Firmen) und ihre Ansprechpartner aus **Lexware Office** (früher lexoffice) über dessen öffentliche Schnittstelle (Public API). Die Richtung ist fest: **nur Lexware → ServiceDesk**. In Lexware wird nie etwas geschrieben, und im ServiceDesk wird durch den Abgleich nie etwas gelöscht.

| | |
|---|---|
| Einrichtung | Administrator hinterlegt den API-Schlüssel unter „Verwaltung“ → „Lexware Office“ |
| Takt | stündlich im Worker (Job `lexware.sync`) und jederzeit mit „Jetzt abgleichen“ |
| Ausschalten | „Abgleich ausschalten“ (kein stündlicher und kein manueller Lauf) oder Schlüssel entfernen |
| Code | `src/modules/lexware` (`client.ts` Adapter, `mapping.ts` Abbildung, `sync.ts` Abgleich, `admin.ts` Einstellungen), Oberfläche `src/components/admin/lexware-admin.tsx` |
| Schnittstelle | [API.md](API.md), Abschnitt „Lexware Office“ |

## 1. Einrichten

### 1.1 Schlüssel für gespeicherte Zugangsdaten (Betrieb)

Der API-Schlüssel wird in der Datenbank nur verschlüsselt abgelegt (AES-256-GCM). Den Schlüssel dafür liefert die Serverkonfiguration: **`SETTINGS_ENCRYPTION_KEY`** – 32 Byte, Base64 oder 64 Hex-Zeichen.

- **Host-Installation (`infra/host/install.sh`, auch Azure-VM):** wird beim ersten Lauf zufällig erzeugt, in `/etc/servicedesk/servicedesk.env` abgelegt und bei jedem späteren Lauf – auch mit `--keep-config` – unverändert übernommen. Nichts zu tun.
- **Docker Compose:** in `.env` setzen, z. B. mit `openssl rand -base64 32`.
- **Container Apps (`infra/azure/servicedesk-azure.sh`):** setzt den Wert noch nicht. Ohne ihn zeigt die Seite einen Hinweis, und ein Schlüssel lässt sich nicht speichern.
- **Lokale Entwicklung:** in `.env` setzen (siehe `.env.example`).

Ohne `SETTINGS_ENCRYPTION_KEY` läuft die Anwendung normal; nur der Lexware-Abgleich lässt sich nicht einrichten. Ein ungültiger Wert (falsche Länge) verhindert den Start mit einer klaren Meldung.

> **Nicht wechseln.** Ein neuer `SETTINGS_ENCRYPTION_KEY` macht den gespeicherten API-Schlüssel unlesbar. Die Seite meldet das („lässt sich nicht entschlüsseln … Bitte neu eingeben“); der Schlüssel muss dann neu hinterlegt werden. Das gilt auch nach einer **Wiederherstellung auf einem anderen Host** – die Sicherung enthält die Datenbank, aber bewusst nicht die Einstellungen des Hosts.

### 1.2 API-Schlüssel in Lexware Office erzeugen

1. In Lexware Office mit einem Benutzer anmelden, der Einstellungen ändern darf.
2. „Einstellungen“ → „Erweiterungen“ → **„Öffentliche API“** (Public API) öffnen.
3. Einen neuen API-Schlüssel erzeugen. **Lexware zeigt ihn nur dieses eine Mal an** – sofort kopieren.
4. Im ServiceDesk unter „Verwaltung“ → „Lexware Office“ einfügen und „Schlüssel speichern“ wählen. Der erste Schlüssel schaltet den Abgleich ein.
5. „Verbindung testen“: prüft Anmeldung (`GET /v1/profile`, zeigt den Firmennamen in Lexware) und Leserecht für Kontakte.
6. „Jetzt abgleichen“ startet den ersten Abgleich; danach läuft er stündlich.

Schlüssel von Lexware laufen nicht ab. Wird einer in Lexware widerrufen, meldet der nächste Lauf „API-Schlüssel ungültig“ – dann einen neuen erzeugen und hier ersetzen. Die Public API ist nicht in jedem Lexware-Paket enthalten; fehlt sie, antwortet Lexware mit 403, und die Seite sagt das.

## 2. Was übernommen wird

Abgefragt wird `GET /v1/contacts?customer=true&page=N&size=250` – alle Seiten nacheinander, archivierte und nicht archivierte Kontakte.

| Lexware | ServiceDesk | Regel |
|---|---|---|
| Kontakt mit `company` | Kunde (`Organization`) | Nur Firmen. Kontakte ohne `company` (Privatpersonen) werden übersprungen und gezählt |
| `company.name` | Name | Lexware ist führend; Steuerzeichen entfernt, höchstens 200 Zeichen |
| `roles.customer.number` | Kundennummer | Gespeichert als `lexwareCustomerNumber`. Zur **Kundennummer** wird sie nur, wenn diese leer ist oder bisher aus Lexware stammte – eine eigene Nummer (z. B. der CardCode aus SAP Business One) bleibt. Gehört die Nummer schon einem anderen Kunden: nicht übernommen, Hinweis |
| erste Rechnungsadresse (`addresses.billing[0]`) | Anschrift | Zusatz, Straße, PLZ Ort, bei Ländern außer DE der Ländercode. Fehlt sie in Lexware, bleibt die Anschrift im ServiceDesk |
| `phoneNumbers.business/office/other` (erste) | Telefon | wie Anschrift |
| `emailAddresses.business/office/other` und Adressen der Ansprechpartner | E-Mail-Domains | nur **hinzugefügt**, nie entfernt; ohne Freemail-Anbieter (die eine Liste `isPublicMailDomain` in `src/modules/mail/addresses.ts`); höchstens 20 je Kunde. Private Adressen (`emailAddresses.private`) zählen nie |
| `company.contactPersons[]` mit `emailAddress` | Ansprechpartner | Abgleich über die E-Mail-Adresse (ohne Groß-/Kleinschreibung) innerhalb des Kunden; Vorname, Nachname und Telefon aus Lexware; `primary` wird Hauptansprechpartner, wenn der Kunde noch keinen hat. Ansprechpartner ohne E-Mail-Adresse werden nicht übernommen |
| `archived: true` | – / Kunde deaktiviert | Nicht verknüpft: wird **nicht angelegt**. Verknüpft: der Kunde wird deaktiviert (`isActive = false`, `lexwareArchived = true`) und erhält keine neuen Ansprechpartner oder Domains mehr. Wird der Kontakt in Lexware wieder aktiv, reaktiviert der Abgleich den Kunden – aber nur, wenn er selbst ihn deaktiviert hatte |
| in Lexware gelöscht (fehlt im Abgleich) | Kunde gelöscht / deaktiviert | Nur nach einem vollständigen, fehlerfreien Lauf. Ohne Tickets, Zeitbuchungen und Verträge wird der Kunde samt Ansprechpartnern **gelöscht**; mit Verlauf nur **deaktiviert** (`lexwareArchived = true`), damit Tickets und Abrechnungsdaten erhalten bleiben. Taucht er wieder auf, reaktiviert ihn der Abgleich. Schutz: Fehlen mehr als 10 Kunden bzw. 10 % der verknüpften auf einmal, geschieht nichts – nur ein Hinweis im Lauf |

**Nicht übernommen** werden u. a. Notizen (`note`), Steuer- und Bankangaben, Lieferadressen, private E-Mail-Adressen und Mobilnummern der Firma sowie Kontakte, die nur Lieferanten sind.

### Zuordnung zu vorhandenen Kunden

1. **Über die Kennung:** Ein verknüpfter Kunde trägt die Lexware-Kennung (`Organization.lexwareId`, eindeutig). Er wird immer darüber gefunden – auch nach einer Umbenennung in Lexware.
2. **Erster Abgleich eines Kontakts:** Ein noch nicht verknüpfter Kunde wird übernommen (verknüpft), wenn
   - genau ein Kunde die Lexware-Kundennummer als Kundennummer trägt, sonst
   - genau ein Kunde denselben Namen trägt (ohne Groß-/Kleinschreibung, Leerraum am Rand und doppelter Leerraum zählen nicht).
   Bei mehreren gleichnamigen Kunden wird nicht geraten: Der Kunde wird neu angelegt, und der Lauf meldet einen Hinweis.
3. **Sonst:** neuer Kunde.

### Was im ServiceDesk gepflegt bleibt

Lexware ist führend für **Name, Anschrift und Telefon** verknüpfter Kunden – Änderungen daran im ServiceDesk überschreibt der nächste Abgleich, wenn Lexware einen Wert hat. Die Kundenseite zeigt deshalb „Aus Lexware Office“. Unberührt bleiben: eigene Kundennummer, Website, Notizen, Systemlandschaft, Stundensatz, Verträge, Logo, von Hand ergänzte Domains und Ansprechpartner sowie der Status „inaktiv“, wenn er von Hand gesetzt wurde. Ansprechpartner werden nie gelöscht; ist einer in Lexware entfernt, bleibt er im ServiceDesk (Feld `lexwareSyncedAt` zeigt, wann er zuletzt aus Lexware kam). Nennt Lexware für einen Ansprechpartner keinen Namen, überschreibt der Abgleich einen gepflegten Namen nicht.

### Konflikte

Eine E-Mail-Domain oder Ansprechpartner-Adresse bestimmt, welchem Kunden eingehende E-Mails zugeordnet werden ([MAIL.md](MAIL.md)). Der Abgleich nimmt deshalb **keinem anderen Kunden etwas weg**:

- Domain bereits bei einem anderen Kunden hinterlegt → nicht übernommen, Hinweis „Domain … ist bereits beim Kunden „…“ hinterlegt“.
- Ansprechpartner-Adresse gehört bereits einem anderen Kunden → nicht angelegt, Hinweis.
- Kundennummer gehört einem anderen Kunden → nicht übernommen, Hinweis.

Die Hinweise (höchstens 100 je Lauf) und die Zähler stehen unter „Letzter Abgleich“. Auflösen lässt sich ein Konflikt von Hand (Domain beim falschen Kunden entfernen); der nächste Lauf übernimmt sie dann.

## 3. Ablauf und Betrieb

```
Job lexware.sync (stündlich, Worker)   „Jetzt abgleichen“ (Webprozess, wartet auf das Ende)
        └──────────────┬──────────────────────────┘
          Datenbanksperre „lexware.sync“: nie zwei Läufe gleichzeitig (der zweite: 409 bzw. übersprungen)
          ausgeschaltet oder kein Schlüssel ──► nichts tun
          Schlüssel entschlüsseln ──► Seiten 0, 1, 2 … holen (je höchstens 250 Kontakte)
            je Kontakt eine eigene Transaktion: abbilden ─► zuordnen ─► anlegen/aktualisieren ─► Ansprechpartner
            Fehler bei einem Kontakt ─► gezählt, Hinweis, weiter mit dem nächsten
          Fehler beim Abruf einer Seite ─► Lauf abgebrochen (bereits Übernommenes bleibt), Fehler gespeichert
          Zustand speichern: Beginn, Ende, Auslöser, Zähler, Hinweise, Fehler; Audit-Eintrag
```

- **Idempotent:** Ein Lauf ohne Änderungen in Lexware schreibt nichts in Kunden und Ansprechpartner. Der stündliche Lauf protokolliert im Audit-Log nur, wenn er etwas geändert hat oder gescheitert ist; ein Lauf von Hand immer.
- **Ratenbegrenzung:** Lexware erlaubt 2 Anfragen je Sekunde und Schlüssel. Der Adapter hält mindestens 510 ms Abstand; bei 429 wartet er `Retry-After` bzw. 1, 2, 4, 8, 16 Sekunden und gibt danach auf (der nächste Lauf versucht es erneut). 5xx und Netzwerkfehler werden zweimal wiederholt. Jede Anfrage hat 30 Sekunden Zeit; Weiterleitungen werden nicht verfolgt.
- **Dauer:** je Seite (250 Kontakte) mindestens eine halbe Sekunde für den Abruf plus die Datenbankarbeit – bei einigen hundert Kunden wenige Sekunden.
- **Zustand:** „Verwaltung“ → „Lexware Office“ zeigt Ein/Aus, „hinterlegt, endet auf …“, den letzten Lauf mit Zählern (neu, aktualisiert, unverändert, übersprungen, Fehler; Ansprechpartner, Domains, Konflikte), Hinweise, letzten Fehler und den letzten vollständigen Abgleich.
- **Adresse der API:** `https://api.lexware.io` (die frühere Adresse `api.lexoffice.io` funktioniert laut Lexware weiterhin). `LEXWARE_API_BASE_URL` ändert sie – nur für Tests; in Produktion ist nur `https://` zulässig.

### Fehlerbehebung

| Meldung | Ursache und Abhilfe |
|---|---|
| „API-Schlüssel ungültig …“ | Schlüssel in Lexware widerrufen oder falsch kopiert: neuen erzeugen und ersetzen |
| „Lexware Office verweigert den Zugriff (403) …“ | Das Lexware-Paket enthält die Public API nicht, oder der Schlüssel darf keine Kontakte lesen |
| „… zu viele Anfragen (429) …“ | Ein anderes Programm nutzt denselben Schlüssel stark. Eigenen Schlüssel für den ServiceDesk verwenden; der nächste Lauf versucht es erneut |
| „… lässt sich nicht entschlüsseln …“ | `SETTINGS_ENCRYPTION_KEY` wurde geändert (z. B. Wiederherstellung auf einem anderen Host): Schlüssel neu hinterlegen |
| Hinweis auf SETTINGS_ENCRYPTION_KEY auf der Seite | Wert fehlt in der Serverkonfiguration (siehe 1.1) |
| „Ein Abgleich läuft bereits“ | Der stündliche Lauf ist gerade aktiv – kurz warten |
| Kunde doppelt | Beim ersten Abgleich gab es mehrere gleichnamige Kunden oder Name und Nummer passten nicht. Kunden von Hand bereinigen; Treffer über Kundennummer sind am zuverlässigsten |

## 4. Sicherheit und Datenschutz

- **Schlüssel:** nur verschlüsselt gespeichert (AES-256-GCM, zufälliger IV, Verwendungszweck als zusätzliche authentifizierte Angabe), nie an den Browser ausgeliefert – auch nicht verschlüsselt –, nie protokolliert (das Audit-Log vermerkt nur „hinterlegt/ersetzt/entfernt“; die Protokolle schwärzen `apiKey` und `authorization`). Gesendet wird er ausschließlich an `LEXWARE_API_BASE_URL` im Header `Authorization`.
- **Rechte:** Einstellungen, Verbindungstest und „Jetzt abgleichen“ nur für Administratoren (Berechtigung `lexware.manage`).
- **Nicht vertrauenswürdige Daten:** Antworten von Lexware werden mit Zod geprüft; Texte von Steuerzeichen befreit und gekürzt, E-Mail-Adressen streng geprüft, Domains nur in gültiger Form. Ein fehlerhafter Kontakt wird übersprungen, nicht übernommen. Die Antwortgröße ist begrenzt (20 MB je Seite).
- **Datenschutz:** Übernommen werden nur Geschäftsdaten von **Firmenkunden**: Firmenname, Kundennummer, Rechnungsanschrift, Telefon der Firma, E-Mail-Domains und – als personenbezogene Daten – Name, geschäftliche E-Mail-Adresse und Telefon der in Lexware hinterlegten **Ansprechpartner**. Privatpersonen, Notizen, Bank- und Steuerdaten werden nicht abgerufen bzw. verworfen, bevor etwas gespeichert wird. Zweck ist die Zuordnung eingehender Support-Anfragen zum Kunden. Die übernommenen Ansprechpartner unterliegen danach denselben Regeln wie von Hand angelegte (Löschen bzw. Deaktivieren im ServiceDesk). Für das Verzeichnis der Verarbeitungstätigkeiten: Lexware Office ist hier Quelle, der ServiceDesk Empfänger; es fließen keine Daten zurück.

## 5. Stand der Prüfung

Getestet mit Unit-Tests (Abbildung, Domains, Freemail, Bereinigung, Verschlüsselung) und Integrationstests gegen einen lokalen Nachbau der Public API (`tests/support/fake-lexware.ts`: mehrere Seiten, 429 mit und ohne `Retry-After`, 5xx, 401, archivierte Kontakte, Zuordnung über Kennung, Nummer und Namen, Domain-, Kundennummer- und Ansprechpartner-Konflikte, Idempotenz, Sperre, Verschlüsselung und dass der Schlüssel nie in Antworten oder im Audit-Log erscheint) sowie einem End-to-End-Test der Verwaltungsseite. **Gegen das echte Lexware Office wurde die Anbindung nicht ausgeführt** – die Entwicklungsumgebung hatte keinen Internetzugang. Feldnamen, Seitenformat, Ratenbegrenzung und Fehlercodes folgen der Dokumentation auf developers.lexware.io. Beim ersten Einrichten bewusst prüfen: Verbindungstest, erster Abgleich mit Blick auf die Hinweise, Stichprobe einiger Kunden.
