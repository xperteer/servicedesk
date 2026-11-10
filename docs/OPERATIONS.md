# Installation und Betrieb

## 1. Voraussetzungen

- Docker mit Compose-Plugin auf einem Linux-Host (europäischer Standort, siehe Abschnitt 8)
- Ein Reverse Proxy mit TLS vor der Anwendung (z. B. Caddy, Traefik, nginx) – die Anwendung selbst spricht HTTP und lauscht standardmäßig nur auf `127.0.0.1:3000`
- Eine App-Registrierung in Microsoft Entra ID (siehe README, Abschnitt „Anmeldung über Microsoft Entra ID“)

Dieses Dokument beschreibt den Betrieb mit Docker Compose. Es gibt zwei weitere Wege mit eigenen Anleitungen: ohne Docker auf einem Ubuntu-Host ([HOST.md](HOST.md) – mit Installationsskript, TLS, Sicherung und Wiederherstellung) und in Azure ([AZURE-VM.md](AZURE-VM.md) für einen kleinen Host, [AZURE.md](AZURE.md) für Container Apps). Die Anbindung eines Support-Postfachs in Microsoft 365 beschreibt für alle Betriebsarten [MAIL.md](MAIL.md).

## 2. Erstinstallation

```bash
git clone <repository> && cd xperteer-servicedesk
cp .env.example .env
```

In `.env` setzen:

| Variable | Bedeutung |
|---|---|
| `POSTGRES_PASSWORD` | Kennwort der Datenbank (lang, zufällig) |
| `APP_URL` | Öffentliche Adresse, z. B. `https://servicedesk.xperteer.example` – muss mit der Umleitungs-URI in Entra ID übereinstimmen |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | App-Registrierung |
| `INITIAL_ADMIN_EMAILS` | E-Mail-Adressen, die beim ersten Login Administrator werden |
| `ENTRA_AUTO_PROVISION` | `false` (empfohlen): nur angelegte Benutzer; `true`: jedes Konto des Mandanten wird Agent |
| `SESSION_TTL_HOURS` | Abmeldung nach so vielen Stunden ohne Aktivität (Standard 12) |
| `SESSION_MAX_HOURS` | Spätestens nach so vielen Stunden erneute Anmeldung, auch bei Aktivität (Standard 168 = 7 Tage) |
| `APP_BIND`, `APP_PORT` | Adresse und Port auf dem Host (Standard `127.0.0.1` und `3000`). Nur ändern, wenn der Reverse Proxy auf einem anderen Rechner läuft – die Anwendung darf nie ohne TLS-Proxy erreichbar sein |
| `MAX_UPLOAD_MB` | Maximale Dateigröße (Standard 25) – das Limit des Reverse Proxys muss mindestens so groß sein |
| `AUTO_CLOSE_SOLVED_AFTER_DAYS` | Gelöste Tickets nach N Tagen schließen (0 = aus) |
| `TICKET_TRASH_RETENTION_DAYS` | So viele Tage bleiben gelöschte Tickets im Papierkorb und lassen sich wiederherstellen; danach löscht der Worker sie endgültig (Standard 30, 1–365) |
| `LOGO_FETCH_ENABLED` | `true` (Standard): Kundenlogos auf der Website der Kunden-Domain suchen; `false`: keine Abrufe von Kunden-Websites, Logos nur per Hochladen (siehe Abschnitt 8). Die Installationsskripte für Host und Azure setzen den Wert nicht – dort gilt der Standard, abschalten über einen Eintrag in der Umgebungsdatei |
| `MAIL_MAILBOX` | Adresse des Support-Postfachs in Exchange Online. Leer (Standard): E-Mail-Anbindung ausgeschaltet. Einrichtung, Berechtigung für das Postfach und erster Test: [MAIL.md](MAIL.md) |
| `MAIL_TICKET_TAG`, `MAIL_SYNC_INTERVAL_SECONDS`, `MAIL_MAX_ATTACHMENTS_MB` | Kürzel der Ticketkennung im Betreff (Standard `SD`), Abstand des Abrufs in Sekunden (Standard 60, mindestens 30), Obergrenze für die Anhänge einer ausgehenden E-Mail in MB (Standard 20) |
| `MAIL_GRAPH_TENANT_ID`, `MAIL_GRAPH_CLIENT_ID`, `MAIL_GRAPH_CLIENT_SECRET` | Nur bei eigener App-Registrierung für das Postfach; leer gelten die `ENTRA_…`-Werte |
| `SETTINGS_ENCRYPTION_KEY` | Schlüssel (32 Byte, Base64 oder 64 Hex-Zeichen, z. B. `openssl rand -base64 32`), mit dem Zugangsdaten aus der Oberfläche verschlüsselt gespeichert werden – derzeit der API-Schlüssel für Lexware Office ([LEXWARE.md](LEXWARE.md)). Leer: Die Anwendung läuft, nur der Lexware-Abgleich lässt sich nicht einrichten. Einmal setzen und **nicht wechseln**; mit der übrigen `.env` sicher aufbewahren |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT` | Web Push (Benachrichtigungen auf Smartphone und PC, [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md)): Schlüsselpaar einmal mit `npx web-push generate-vapid-keys` erzeugen und **nicht wechseln** (sonst müssen alle Geräte Push neu aktivieren); `WEB_PUSH_SUBJECT` optional (`mailto:…`). Leer: Web Push aus, alles andere unverändert |

```bash
docker compose up -d --build
docker compose logs -f app worker
```

Der Dienst `migrate` wendet vor jedem Start die Datenbankmigrationen an und stellt die Basis-Stammdaten sicher (SLA-Richtlinien, Kategorien, Leistungsarten, Standardansichten). `docker-compose.yml` setzt `APP_ENV=production` und schaltet die Entwicklungs-Anmeldung fest ab. Bei einer unzulässigen Konfiguration (fehlende Entra-ID-Angaben, Entwicklungs-Anmeldung in Produktion, `APP_URL` ohne `https://` – außer `localhost` –, ungültige `MAIL_…`-Angaben) beendet sich der Dienst `app` sofort und nennt den Grund im Log – er nimmt dann keine Anfragen an.

Danach: mit einem Konto aus `INITIAL_ADMIN_EMAILS` anmelden, unter *Verwaltung* Benutzer, Leistungsarten und SLA-Richtlinien prüfen, unter *Kunden* die ersten Kunden mit Verträgen anlegen.

## 3. Dienste

| Dienst | Aufgabe | Zustand |
|---|---|---|
| `app` | Web-Oberfläche und API | `GET /api/health` liefert 200, wenn die Datenbank erreichbar ist |
| `worker` | Wiedervorlagen, Fälligkeiten, SLA-Überwachung, Auto-Schließen, Leeren des Papierkorbs, Aufräumen, Suche nach Kundenlogos; mit eingerichtetem Postfach Abruf und Versand von E-Mails; mit eingeschalteter KI Ticket-Analysen und KI-Suchindex | Log-Einträge „Job ausgeführt“ |
| `db` | PostgreSQL 16 (Image mit pgvector; die Erweiterung legt die Migration der Phase 3 an) | Volume `db-data` |
| `redis` | Job-Planung des Workers | Volume `redis-data` (unkritisch, kann neu aufgebaut werden) |
| `migrate` | Einmaliger Lauf je Start | muss mit Exit-Code 0 enden |

Fällt der Worker aus, arbeitet die Anwendung weiter; Benachrichtigungen, Wiedervorlagen und Auto-Schließen holen nach dem Neustart auf. Dasselbe gilt für E-Mails: Eingegangene bleiben im Postfach und werden nach dem Neustart übernommen, zum Versand vorgemerkte warten in der Datenbank. Verliert Redis seine Daten, legt der Worker die Zeitpläne der Hintergrundjobs innerhalb einer Minute selbst neu an. Erreicht der Worker beim Start Redis nicht (falsche Adresse, abgelehntes Kennwort), beendet er sich nach 30 Sekunden mit einer klaren Meldung, statt scheinbar gesund weiterzulaufen.

### E-Mail-Anbindung im Betrieb

Mit gesetztem `MAIL_MAILBOX` führt der Worker zwei weitere Jobs aus (Einzelheiten in [MAIL.md](MAIL.md)):

| Job | Intervall | Wirkung | Im Log |
|---|---|---|---|
| `mail.sync` | `MAIL_SYNC_INTERVAL_SECONDS` (Standard 60 s) | Posteingang des Postfachs abgleichen: neue E-Mails zu Tickets oder Kundennachrichten machen, automatische Nachrichten aussortieren, fehlgeschlagene Übernahmen wiederholen | „Job ausgeführt“ mit Zählern (`tickets`, `replies`, `unassigned`, `ignored`, `bounces`, `failed`); bei Störungen „Synchronisation des Postfachs fehlgeschlagen“ mit dem Grund |
| `mail.send` | 60 s, zusätzlich sofort nach dem Speichern einer Antwort | Vorgemerkte E-Mails senden, Fehlversuche nach Wartezeit wiederholen | „Job ausgeführt“ mit Zählern (`sent`, `failed`, `retrying`); „E-Mail-Versand fehlgeschlagen“ mit dem Grund |

Ohne `MAIL_MAILBOX` tun beide Jobs nichts und rufen Microsoft Graph nicht auf. Beim Start meldet der Worker „E-Mail-Anbindung aktiv“ mit Postfach und Stichtag – oder „E-Mail-Anbindung ausgeschaltet“. Läufe ohne Arbeit erscheinen nur mit `LOG_LEVEL=debug`.

Was regelmäßig zu prüfen ist:

- **Zustand des Postfachs** unter „Verwaltung“ → „E-Mail“: letzter vollständiger Abruf und letzter Fehler. `GET /api/health` bleibt auch bei gestörter E-Mail-Anbindung auf 200 – eine Überwachung der Health-Abfrage allein bemerkt einen Ausfall des Abrufs nicht.
- **Nicht zugeordnete E-Mails** (täglich): Dort warten Anfragen von Absendern, die keinem Kunden zugeordnet werden konnten.
- **Fehlgeschlagene E-Mails:** Die Verfasser werden benachrichtigt; nach dem Beheben der Ursache lassen sie sich erneut senden.
- **Ablauf des Clientschlüssels:** Die E-Mail-Anbindung verwendet ohne eigene App-Registrierung den Clientschlüssel der Anmeldung. Läuft er ab, scheitern Anmeldung, Abruf und Versand gleichzeitig (im Log: „Anmeldung der App-Registrierung bei Microsoft ist fehlgeschlagen (invalid_client)“). Den Ablauf deshalb im Kalender vormerken und den Schlüssel vorher erneuern; bei eigener App-Registrierung für das Postfach gilt das für deren Schlüssel (`MAIL_GRAPH_CLIENT_SECRET`) ebenso.
- **Ausgehende Verbindungen:** Host bzw. Container müssen `login.microsoftonline.com` und `graph.microsoft.com` über HTTPS erreichen (weitere Angaben in [MAIL.md](MAIL.md), Abschnitt 2).

### Kunden aus Lexware Office

Ist unter „Verwaltung“ → „Lexware Office“ ein API-Schlüssel hinterlegt und der Abgleich eingeschaltet, übernimmt der Worker stündlich (Job `lexware.sync`) Firmenkunden und Ansprechpartner aus Lexware Office; „Jetzt abgleichen“ startet einen Lauf sofort. Ausgehend braucht der Server dafür HTTPS zu `api.lexware.io`. Zustand, Zähler und letzter Fehler stehen auf derselben Seite; im Log erscheinen „Job ausgeführt“ mit Zählern bzw. „Abgleich mit Lexware Office fehlgeschlagen“. Regeln, Einrichtung und Fehlerbehebung: [LEXWARE.md](LEXWARE.md).

### KI (Phase 3)

Ist unter „Verwaltung“ → „KI“ die KI eingeschaltet, analysiert der Worker neue Tickets (eigene Schleife neben den Jobs, alle 3 s) und pflegt den KI-Suchindex (Job `ai.embeddings`, jede Minute). Ausgehend braucht der Server dafür HTTPS zum gewählten Anbieter: `bedrock-runtime.<region>.amazonaws.com` (Amazon Bedrock) bzw. `api.anthropic.com` (Anthropic API) und den Azure-Endpunkt `<ressource>.openai.azure.com` (Embeddings und – wenn gewählt – Sprachmodell). Zustand, Budget, Index und Kosten stehen auf derselben Seite; fehlgeschlagene Aufrufe erscheinen mit Grund in der Analyse des Tickets, in der Kostenübersicht (fehlgeschlagene Aufrufe) und im Log („KI-Aufruf fehlgeschlagen“). Ist das Monatsbudget erreicht, ruhen alle KI-Aufrufe bis zum Monatsende. Einrichtung, Kosten und Fehlerbehebung: [AI.md](AI.md).

## 4. Datensicherung

Zu sichern sind **die Datenbank** und **das Volume mit den Anhängen**. Redis enthält keine fachlichen Daten (nur Zeitpläne und die kurzlebige Anwesenheit im Ticket). Die in der Datenbank verschlüsselt gespeicherten Zugangsdaten (Lexware-Schlüssel, Schlüssel der KI-Anbieter) lassen sich nach einer Wiederherstellung nur mit demselben `SETTINGS_ENCRYPTION_KEY` lesen – die `.env` deshalb getrennt sichern (oder die Schlüssel danach neu hinterlegen). Die Embeddings des KI-Suchindex sind Teil der Datenbanksicherung; fehlen sie, baut „Index neu aufbauen“ sie wieder auf. Übernommene E-Mails und ihre Anhänge liegen in Datenbank und Volume und sind damit in der Sicherung enthalten; das Postfach selbst sichert die Anwendung nicht. Was nach einer Wiederherstellung mit zwischenzeitlich eingegangenen und gesendeten E-Mails geschieht, steht in [MAIL.md](MAIL.md), Abschnitt 10.

```bash
# Datenbank
docker compose exec -T db pg_dump -U servicedesk -Fc servicedesk > backup/servicedesk-$(date +%F).dump

# Anhänge
docker run --rm -v xperteer-servicedesk_storage:/data:ro -v "$PWD/backup":/backup alpine \
  tar czf /backup/storage-$(date +%F).tar.gz -C /data .
```

Wiederherstellung:

```bash
docker compose stop app worker
docker compose exec -T db pg_restore -U servicedesk -d servicedesk --clean --if-exists < backup/servicedesk-JJJJ-MM-TT.dump
docker run --rm -v xperteer-servicedesk_storage:/data -v "$PWD/backup":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/storage-JJJJ-MM-TT.tar.gz -C /data"
docker compose up -d
```

Datenbank und Anhänge immer zusammen sichern und zurückspielen. Die Wiederherstellung sollte einmal geübt werden, bevor echte Kundendaten im System liegen.

## 5. Aktualisierung

```bash
git pull
docker compose up -d --build
```

Migrationen laufen automatisch. Vor Aktualisierungen ein Backup ziehen.

Neue Migrationen entstehen in der Entwicklung mit `npm run db:migrate` (Prisma). Regeln, die Prisma nicht abbildet (Trigger, CHECK-Constraints, partielle Indizes), werden von Hand in die erzeugte SQL-Datei ergänzt.

## 6. Logs und Fehlersuche

Strukturierte JSON-Logs auf der Standardausgabe (`docker compose logs`). Jede API-Antwort trägt den Header `x-request-id`; dieselbe Kennung steht im Log und bei unerwarteten Fehlern in der Fehlermeldung der Oberfläche. `LOG_LEVEL=debug` protokolliert jede API-Anfrage mit Dauer.

**Geschwindigkeit messen.** Jede Antwort der angemeldeten API trägt zusätzlich `Server-Timing: app;dur=<ms>`: die
Dauer der Verarbeitung auf dem Server, ohne Inhalte. In den Entwicklerwerkzeugen des Browsers (Netzwerk → Anfrage →
„Zeiten“/„Timing“) steht sie neben der Übertragungszeit. So lässt sich beim Öffnen eines Tickets ablesen, welche
Abfrage wie lange braucht und ob die Zeit auf dem Server oder im Netz vergeht.

**Prüfung vor dem Ausrollen.** Der Workflow „Prüfung“ (`.github/workflows/pruefung.yml`) läuft auf den Arbeitszweigen
(`claude/…`), den Ausroll-Kandidaten (`tmp/…`) und in Pull Requests: Typprüfung, Lint, Unit- und Integrationstests mit
PostgreSQL (pgvector) und Redis. Auf `production` geht nur ein Stand, der sie bestanden hat.

| Symptom | Ursache und Abhilfe |
|---|---|
| Anwendung startet nicht, Log nennt `ENTRA_…` | Entra-ID-Angaben fehlen in `.env` |
| Anwendung startet nicht, Log nennt `APP_URL` | In Produktion ist nur `https://…` zulässig (Ausnahme `localhost`) |
| Anwendung startet nicht, Log nennt `AUTH_DEV_LOGIN` | Entwicklungs-Anmeldung in einem Produktions-Build aktiviert – aus `.env` entfernen |
| Login endet mit „Für dieses Konto ist kein Zugang eingerichtet“ | Benutzer unter *Verwaltung → Benutzer* anlegen oder in `INITIAL_ADMIN_EMAILS` aufnehmen |
| Login endet mit „Die Anmeldung bei Microsoft ist fehlgeschlagen“ | Umleitungs-URI in Entra ID stimmt nicht mit `APP_URL/api/auth/callback` überein, oder Clientschlüssel abgelaufen |
| Uploads schlagen fehl (413) | Limit des Reverse Proxys kleiner als `MAX_UPLOAD_MB` |
| Keine Benachrichtigungen, Wiedervorlagen bleiben liegen | Worker läuft nicht: `docker compose ps`, `docker compose logs worker` |
| Anwendung startet nicht, Log nennt `MAIL_…` | `MAIL_MAILBOX` ist keine gültige Adresse, `MAIL_TICKET_TAG` oder `MAIL_SYNC_INTERVAL_SECONDS` liegen außerhalb der Grenzen, oder zum Postfach fehlen Zugangsdaten. Korrigieren oder `MAIL_MAILBOX` leeren |
| E-Mails werden nicht abgerufen oder nicht gesendet | `docker compose logs worker` zeigt den Grund (Anmeldung, Berechtigung für das Postfach, Erreichbarkeit von Microsoft Graph). Ursachen und Abhilfe: [MAIL.md](MAIL.md), Abschnitt 9 |
| Beim Antworten erscheint „Die E-Mail-Anbindung ist nicht eingerichtet“ | `MAIL_MAILBOX` ist leer; nach dem Eintragen `docker compose up -d` |
| Schreibende Aktionen enden mit „Anfrage von fremdem Ursprung abgelehnt“ | `APP_URL` stimmt nicht mit der Adresse im Browser überein, oder der Proxy reicht den `Host`-Header nicht durch |

## 7. Reverse Proxy

Der Proxy muss `Host` weiterreichen, TLS terminieren und `X-Forwarded-For` selbst setzen bzw. die Adresse des Clients anhängen (Standard bei Caddy, Traefik und nginx mit `proxy_add_x_forwarded_for`). Das Audit-Log verwendet den letzten Eintrag dieses Headers als IP-Adresse – also den, den der eigene Proxy geschrieben hat; vom Client mitgeschickte Werte davor werden ignoriert. `APP_URL` muss mit `https://` beginnen, damit Sitzungscookies als `Secure` gesetzt werden. Beispiel für Caddy:

```
servicedesk.xperteer.example {
  request_body { max_size 30MB }
  reverse_proxy 127.0.0.1:3000
}
```

Empfohlen: Zugriff zusätzlich auf das Firmennetz bzw. VPN beschränken – die Anwendung ist ein internes Werkzeug.

## 8. Datenschutz

- **Datenhaltung**: Sämtliche Daten liegen in der eigenen PostgreSQL-Datenbank und im Anhang-Volume. Externe Verbindungen gibt es zu Microsoft – die Anmeldung bei Microsoft Entra ID und, wenn ein Support-Postfach eingerichtet ist, Abruf und Versand von E-Mails über Microsoft Graph – für die Kundenlogos zu den Websites der Kunden selbst (nächster Punkt), – wenn eingerichtet – lesend zu Lexware Office für den Kundenabgleich und – wenn eingeschaltet – zu den KI-Anbietern (vorletzter Punkt). An andere Dritte überträgt die Anwendung keine Daten. Für DSGVO-konforme Datenhaltung den Host in der EU betreiben und Datenträger verschlüsseln.
- **Kundenlogos**: Für Kunden mit hinterlegter E-Mail-Domain sucht der Server einmalig nach einem Logo – ausschließlich auf `https://<domain>` selbst: die Startseite (höchstens 512 KB), die dort verlinkten Icons bzw. `/favicon.ico` (je höchstens 256 KB). Es werden keine Logo-Dienste Dritter (etwa Google oder Clearbit) befragt; dadurch erfährt niemand außer dem Kunden selbst, welche Kunden das Unternehmen betreut. Die Website sieht dabei einen gewöhnlichen Abruf von der IP-Adresse des Servers (Kennung `xperteer-ServiceDesk-Logo`), ohne Cookies und ohne personenbezogene Daten. Freemail-Domains (gmail.com, gmx.de, t-online.de …) werden nie abgerufen. Das Logo wird in der eigenen Dateiablage gespeichert und nur angemeldeten Benutzern ausgeliefert; Browser laden es nie von der Kunden-Website. Erneute Versuche ohne Erfolg frühestens nach 7 Tagen, nach „Logo entfernen“ gar nicht mehr. Abschalten mit `LOGO_FETCH_ENABLED=false`.
- **E-Mails**: Inhalte eingehender E-Mails gelten als nicht vertrauenswürdig; entfernte Inhalte (auch Zählpixel) werden nie nachgeladen. Gespeichert wird der bereinigte Text jeder verarbeiteten E-Mail – auch aussortierter und nicht zugeordneter – samt Absender, Empfängern und Anhängen übernommener E-Mails; das Original bleibt im Postfach. Einzelheiten: [MAIL.md](MAIL.md), Abschnitt 8.
- **Lexware Office**: Der Abgleich liest nur und übernimmt ausschließlich Firmenkunden: Firmenname, Kundennummer, Rechnungsanschrift, Telefon, E-Mail-Domains und Name, geschäftliche E-Mail-Adresse und Telefon der Ansprechpartner. Privatpersonen, Notizen, Bank- und Steuerdaten werden nicht übernommen. Einzelheiten: [LEXWARE.md](LEXWARE.md), Abschnitt 4.
- **Zugriff**: Rollen und Kundentrennung siehe [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 4. Benutzer lassen sich auf einzelne Kunden beschränken.
- **Nachvollziehbarkeit**: Audit-Log unter *Verwaltung → Audit-Log* – einschließlich abgelehnter Anmeldungen und jedes Abrufs eines Abrechnungsexports.
- **Aufbewahrung**: Der Worker entfernt verwaiste Uploads nach 24 Stunden, verarbeitete Outbox-Einträge nach 30 Tagen, gelesene Benachrichtigungen nach 90 Tagen und abgelaufene Sitzungen. Gelöschte Tickets liegen `TICKET_TRASH_RETENTION_DAYS` Tage (Standard 30) im Papierkorb und werden dann samt Nachrichten, Anhängen (auch den Dateien), E-Mail-Inhalten und Suchindex endgültig gelöscht; Administratoren können das sofort tun. Tickets mit Zeitbuchungen lassen sich nicht löschen (Abrechnungsbelege). Das Audit-Log bleibt dabei unverändert – es enthält zu gelöschten Tickets Nummer, Aktionen und Zeitpunkte, aber keine Inhalte. Frei konfigurierbare Aufbewahrungs- und Löschfristen für Tickets, E-Mails, Anhänge und Audit-Log gibt es noch nicht; vor dem Produktivbetrieb mit personenbezogenen Kundendaten ist ein Löschkonzept festzulegen. E-Mails werden wie die übrigen Daten ihres Tickets aufbewahrt.
- **KI-Verarbeitung** (Phase 3, standardmäßig ausgeschaltet): Alle Aufrufe laufen über das KI-Gateway. Das Sprachmodell läuft wahlweise als Claude über Amazon Bedrock in der EU oder über die Anthropic API in den USA oder als GPT-Modell über Azure OpenAI in der EU-Datenzone, Embeddings über Azure OpenAI in einer EU-Region. Übermittelt werden Betreff und öffentliche Nachrichten der Tickets (bereinigt um zitierte E-Mails, Signaturen und Zugangsdaten), Auszüge gelöster Tickets **desselben** Kunden und freigegebene Wissensartikel – **nie interne Notizen, Anhänge oder Stammdaten**. Je Kunde lässt sich die KI-Verarbeitung ausschalten; dann geht kein Inhalt dieses Kunden an einen KI-Anbieter (in der Datenbank zusätzlich per Trigger abgesichert). Die KI macht nur Vorschläge; sie sendet keine E-Mails und ändert nichts ohne einen Mitarbeiter. Jeder Aufruf wird ohne Inhalte protokolliert (`AiCall`). Vor dem Einschalten: Auftragsverarbeitungsverträge mit den Anbietern, bei der Anthropic API eine Rechtsgrundlage für den Drittlandtransfer, Eintrag im Verzeichnis der Verarbeitungstätigkeiten. Einzelheiten: [AI.md](AI.md), Abschnitte 4 und 8.

## 9. Abhängigkeiten

`npm audit` meldet zum Stand dieser Lieferung noch eine Kette ohne verfügbare Korrektur: `braces` (über `fast-glob` im ESLint-Plugin von Next.js). Sie betrifft ausschließlich das Lint-Werkzeug der Entwicklung: Es wird im Betrieb nie ausgeführt und verarbeitet keine fremden Eingaben. Für zwei weitere Meldungen in Hilfspaketen der Prisma-CLI (`mysql2`, `deepmerge-ts`) erzwingt `package.json` über `overrides` die korrigierten Versionen. `npm audit` gehört zu jeder Aktualisierung; die Overrides können entfallen, sobald Prisma die Versionen selbst anhebt.

## 10. Entwicklung

Siehe README. Kurzfassung der Prüfungen vor einem Commit:

```bash
npm run check                          # Typprüfung, Lint, Unit- und Integrationstests
npm run build && npm run test:e2e      # End-to-End-Tests
```
