# Installation und Betrieb

## 1. Voraussetzungen

- Docker mit Compose-Plugin auf einem Linux-Host (europäischer Standort, siehe Abschnitt 8)
- Ein Reverse Proxy mit TLS vor der Anwendung (z. B. Caddy, Traefik, nginx) – die Anwendung selbst spricht HTTP und lauscht standardmäßig nur auf `127.0.0.1:3000`
- Eine App-Registrierung in Microsoft Entra ID (siehe README, Abschnitt „Anmeldung über Microsoft Entra ID“)

Dieses Dokument beschreibt den Betrieb mit Docker Compose. Es gibt zwei weitere Wege mit eigenen Anleitungen: ohne Docker auf einem Ubuntu-Host ([HOST.md](HOST.md) – mit Installationsskript, TLS, Sicherung und Wiederherstellung) und in Azure ([AZURE-VM.md](AZURE-VM.md) für einen kleinen Host, [AZURE.md](AZURE.md) für Container Apps).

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

```bash
docker compose up -d --build
docker compose logs -f app worker
```

Der Dienst `migrate` wendet vor jedem Start die Datenbankmigrationen an und stellt die Basis-Stammdaten sicher (SLA-Richtlinien, Kategorien, Leistungsarten, Standardansichten). `docker-compose.yml` setzt `APP_ENV=production` und schaltet die Entwicklungs-Anmeldung fest ab. Bei einer unzulässigen Konfiguration (fehlende Entra-ID-Angaben, Entwicklungs-Anmeldung in Produktion, `APP_URL` ohne `https://` – außer `localhost`) beendet sich der Dienst `app` sofort und nennt den Grund im Log – er nimmt dann keine Anfragen an.

Danach: mit einem Konto aus `INITIAL_ADMIN_EMAILS` anmelden, unter *Verwaltung* Benutzer, Leistungsarten und SLA-Richtlinien prüfen, unter *Kunden* die ersten Kunden mit Verträgen anlegen.

## 3. Dienste

| Dienst | Aufgabe | Zustand |
|---|---|---|
| `app` | Web-Oberfläche und API | `GET /api/health` liefert 200, wenn die Datenbank erreichbar ist |
| `worker` | Wiedervorlagen, Fälligkeiten, SLA-Überwachung, Auto-Schließen, Aufräumen | Log-Einträge „Job ausgeführt“ |
| `db` | PostgreSQL 16 (Image mit pgvector; die Erweiterung wird erst ab Phase 3 aktiviert) | Volume `db-data` |
| `redis` | Job-Planung des Workers | Volume `redis-data` (unkritisch, kann neu aufgebaut werden) |
| `migrate` | Einmaliger Lauf je Start | muss mit Exit-Code 0 enden |

Fällt der Worker aus, arbeitet die Anwendung weiter; Benachrichtigungen, Wiedervorlagen und Auto-Schließen holen nach dem Neustart auf. Verliert Redis seine Daten, legt der Worker die Zeitpläne der Hintergrundjobs innerhalb einer Minute selbst neu an. Erreicht der Worker beim Start Redis nicht (falsche Adresse, abgelehntes Kennwort), beendet er sich nach 30 Sekunden mit einer klaren Meldung, statt scheinbar gesund weiterzulaufen.

## 4. Datensicherung

Zu sichern sind **die Datenbank** und **das Volume mit den Anhängen**. Redis enthält keine fachlichen Daten.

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

| Symptom | Ursache und Abhilfe |
|---|---|
| Anwendung startet nicht, Log nennt `ENTRA_…` | Entra-ID-Angaben fehlen in `.env` |
| Anwendung startet nicht, Log nennt `APP_URL` | In Produktion ist nur `https://…` zulässig (Ausnahme `localhost`) |
| Anwendung startet nicht, Log nennt `AUTH_DEV_LOGIN` | Entwicklungs-Anmeldung in einem Produktions-Build aktiviert – aus `.env` entfernen |
| Login endet mit „Für dieses Konto ist kein Zugang eingerichtet“ | Benutzer unter *Verwaltung → Benutzer* anlegen oder in `INITIAL_ADMIN_EMAILS` aufnehmen |
| Login endet mit „Die Anmeldung bei Microsoft ist fehlgeschlagen“ | Umleitungs-URI in Entra ID stimmt nicht mit `APP_URL/api/auth/callback` überein, oder Clientschlüssel abgelaufen |
| Uploads schlagen fehl (413) | Limit des Reverse Proxys kleiner als `MAX_UPLOAD_MB` |
| Keine Benachrichtigungen, Wiedervorlagen bleiben liegen | Worker läuft nicht: `docker compose ps`, `docker compose logs worker` |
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

- **Datenhaltung**: Sämtliche Daten liegen in der eigenen PostgreSQL-Datenbank und im Anhang-Volume. Phase 1 überträgt keine Daten an Dritte; die einzige externe Verbindung ist die Anmeldung bei Microsoft Entra ID. Für DSGVO-konforme Datenhaltung den Host in der EU betreiben und Datenträger verschlüsseln.
- **Zugriff**: Rollen und Kundentrennung siehe [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 4. Benutzer lassen sich auf einzelne Kunden beschränken.
- **Nachvollziehbarkeit**: Audit-Log unter *Verwaltung → Audit-Log* – einschließlich abgelehnter Anmeldungen und jedes Abrufs eines Abrechnungsexports.
- **Aufbewahrung**: Der Worker entfernt verwaiste Uploads nach 24 Stunden, verarbeitete Outbox-Einträge nach 30 Tagen, gelesene Benachrichtigungen nach 90 Tagen und abgelaufene Sitzungen. Frei konfigurierbare Aufbewahrungs- und Löschfristen für Tickets, Anhänge und Audit-Log gibt es in Phase 1 noch nicht; vor dem Produktivbetrieb mit personenbezogenen Kundendaten ist ein Löschkonzept festzulegen.
- **KI-Verarbeitung**: In Phase 1 findet keine statt. Ab Phase 3 laufen alle Modellaufrufe über ein zentrales AI-Gateway mit Datenschutzregeln je Kunde.

## 9. Abhängigkeiten

`npm audit` meldet zum Stand dieser Lieferung noch eine Kette ohne verfügbare Korrektur: `braces` (über `fast-glob` im ESLint-Plugin von Next.js). Sie betrifft ausschließlich das Lint-Werkzeug der Entwicklung: Es wird im Betrieb nie ausgeführt und verarbeitet keine fremden Eingaben. Für zwei weitere Meldungen in Hilfspaketen der Prisma-CLI (`mysql2`, `deepmerge-ts`) erzwingt `package.json` über `overrides` die korrigierten Versionen. `npm audit` gehört zu jeder Aktualisierung; die Overrides können entfallen, sobald Prisma die Versionen selbst anhebt.

## 10. Entwicklung

Siehe README. Kurzfassung der Prüfungen vor einem Commit:

```bash
npm run check                          # Typprüfung, Lint, Unit- und Integrationstests
npm run build && npm run test:e2e      # End-to-End-Tests
```
