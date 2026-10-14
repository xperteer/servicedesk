# xperteer AI ServiceDesk

Service-Management-Plattform für die xperteer GmbH. Dieses Repository enthält **Phase 1: den vollständig nutzbaren Helpdesk-Kern** – Tickets, Kunden, Supportverträge, SLA, Zeiterfassung und Abrechnungsexport in einem Agent Workspace nach dem Vorbild von Zendesk – und **Phase 2: die E-Mail-Anbindung über Microsoft Graph**, mit der ein gemeinsames Support-Postfach in Microsoft 365 Tickets erzeugt und öffentliche Antworten per E-Mail versendet werden. Die Architektur ist so angelegt, dass die KI-Funktionen der Phasen 3–5 andocken, ohne die Anwendung neu zu bauen (siehe [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Funktionsumfang (Phasen 1 und 2)

| Bereich | Enthalten |
|---|---|
| Tickets | Nummer, Betreff, Verlauf, Status, Priorität, Kategorie, Tags, Bearbeiter, Ansprechpartner, Vertrag, Fälligkeit, SLA, Abrechnungsstatus |
| Arbeitsabläufe | Zuweisen, Zusammenführen, Verknüpfen, Folgetickets, Wiedervorlagen, gespeicherte Ansichten, Filter, Massenaktionen; Löschen in einen Papierkorb (30 Tage wiederherstellbar, danach endgültig gelöscht; sofort endgültig nur durch Administratoren) |
| Kommunikation | Öffentliche Antworten, interne Notizen und erfasste Kundennachrichten – strikt getrennt; Anhänge; „Senden als …“; große Bilder (Screenshots) erscheinen verkleinert und beim Darüberfahren groß |
| E-Mail (Phase 2) | Support-Postfach in Exchange Online über Microsoft Graph: eingehende E-Mails werden zu Tickets oder Kundennachrichten (Zuordnung über Ansprechpartner und Kundendomains, Antworten über Nachrichtenbezug und Ticketkennung im Betreff), unbekannte Absender landen im Arbeitsbereich „E-Mail-Eingang“ unter „Nicht zugeordnet“ (zuordnen, aussortieren, erneut verarbeiten), automatische Nachrichten werden aussortiert; öffentliche Antworten gehen auf Wunsch per E-Mail hinaus – mit Empfängern und CC, Betreff- und Signaturvorschau vor dem Senden, Antwortvorlagen, Anhängen und dem Stand des Versands an jeder Antwort („Gesendet“, fehlgeschlagen mit „Erneut senden“). Auf Wunsch erhält der Absender eines neuen Tickets automatisch eine Eingangsbestätigung mit der Ticketnummer (standardmäßig aus; höchstens eine je Adresse und Stunde). Postfach, Verbindungstest, Signatur, Eingangsbestätigung und Antwortvorlagen pflegen Administratoren unter „Verwaltung“ → „E-Mail“. Interne Notizen können technisch nicht versendet werden |
| Lexware Office | Kunden (Firmen) und ihre Ansprechpartner werden stündlich – oder mit „Jetzt abgleichen“ – aus Lexware Office übernommen: Name, Kundennummer, Rechnungsanschrift, Telefon, E-Mail-Domains für die Zuordnung eingehender E-Mails (ohne Freemail-Anbieter, nie einem anderen Kunden weggenommen) und Ansprechpartner mit E-Mail-Adresse. Nur lesend; im ServiceDesk wird nichts gelöscht, in Lexware archivierte Kunden werden deaktiviert. Den API-Schlüssel hinterlegen Administratoren unter „Verwaltung“ → „Lexware Office“ (verschlüsselt gespeichert, nie wieder angezeigt) – siehe [docs/LEXWARE.md](docs/LEXWARE.md) |
| Kunden | Kunden, Ansprechpartner, Systemlandschaft, Supportverträge mit Sätzen, Kontingenten und Rundungsregeln; Kundenlogo in Ticketansicht, Ticketliste und Kundenseite – automatisch von der Website der Kunden-Domain geholt (nie über Dienste Dritter) oder hochgeladen |
| SLA | Richtlinien mit Geschäftszeiten, Reaktions- und Lösungsfristen je Priorität, Pause bei „Wartet auf Kunde“ und „Zurückgestellt“ |
| Zeiterfassung | Start/Stopp-Timer, manuelle Buchungen, Leistungsarten, individuelle Sätze, Kontingentverbrauch, Freigabe, CSV-Export mit Prüfsumme |
| Workspace | Schmale Navigation, Ticket-Tabs, dreispaltige Ticketansicht, Editor, globale Suche (Strg+K), Tastaturkürzel, Kontextmenüs, Hell/Dunkel, responsiv |
| Sicherheit | Entra-ID-Anmeldung, Rollen, Kundentrennung, Audit-Log, CSP, sichere Dateiverarbeitung |
| Hintergrund | Worker für E-Mail-Abruf und -Versand, Kundenabgleich mit Lexware Office, Wiedervorlagen, Fälligkeiten, SLA-Überwachung, automatisches Schließen, Leeren des Papierkorbs, Logosuche, Aufräumen |

Noch **nicht** enthalten (spätere Phasen): sämtliche KI-Funktionen (Phasen 3–4), Reporting und SAP-Business-One-Schnittstelle (Phase 5). Die Oberfläche enthält dafür bewusst keine Platzhalter-Schaltflächen.

Die E-Mail-Anbindung ist ausgeschaltet, solange kein Postfach eingestellt ist (`MAIL_MAILBOX`); die Anwendung verhält sich dann wie in Phase 1, und öffentliche Antworten werden nur im Ticket dokumentiert. Per E-Mail versendet wird ausschließlich, was ein Mitarbeiter als öffentliche Antwort schreibt und ausdrücklich zum Versand wählt – es gibt keine automatischen E-Mails an Kunden.

## Technik

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 · shadcn/ui-Muster auf Radix · PostgreSQL 16 (Image mit pgvector, aktiviert ab Phase 3) · Prisma 7 · Redis + BullMQ · Microsoft Entra ID (OpenID Connect) · Microsoft Graph (E-Mail) · Vitest · Playwright · Docker Compose

Modularer Monolith: `Oberfläche → REST-API (/api/v1) → Services je Modul → Prisma → PostgreSQL`. Hintergrundarbeit läuft über eine transaktionale Outbox und einen eigenen Worker-Prozess.

## Schnellstart (lokale Entwicklung)

Voraussetzungen: Node.js 22, Docker.

```bash
cp .env.example .env                                  # Vorgaben passen für die lokale Entwicklung
docker compose -f docker-compose.dev.yml up -d        # PostgreSQL (pgvector) und Redis
npm install
npm run db:deploy                                     # Migrationen anwenden
npm run db:seed:demo                                  # Basis-Stammdaten + fiktive Demo-Daten
npm run dev                                           # http://localhost:3000
npm run worker:dev                                    # zweites Terminal: Hintergrundjobs
```

Anmeldung lokal über die **Entwicklungs-Anmeldung** auf der Login-Seite (Demo-Benutzer „Alex Demo“ = Administrator, „Kim Beispiel“ = Agent). Dieser Weg ist ein klar gekennzeichneter Entwicklungsadapter: Er funktioniert nur mit `AUTH_DEV_LOGIN=true` unter `npm run dev` oder – für die automatischen Tests – mit `APP_ENV=test` und einer `APP_URL` auf `localhost`. In jeder anderen Konfiguration beendet sich der Server beim Start mit einer Fehlermeldung.

Ohne Demo-Daten genügt `npm run db:seed` (SLA-Richtlinien, Kategorien, Leistungsarten, Standardansichten).

## Anmeldung über Microsoft Entra ID

1. Im Entra Admin Center eine App-Registrierung anlegen (Kontotyp: nur dieses Organisationsverzeichnis).
2. Plattform „Web“ hinzufügen, Umleitungs-URI: `<APP_URL>/api/auth/callback`.
3. Einen geheimen Clientschlüssel erzeugen.
4. In `.env` eintragen: `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `APP_URL`.
5. Ersten Administrator festlegen: `INITIAL_ADMIN_EMAILS=vorname.nachname@xperteer.com`. Weitere Benutzer legt der Administrator unter *Verwaltung → Benutzer* an (oder `ENTRA_AUTO_PROVISION=true`, dann wird jedes Konto des Mandanten beim ersten Login Agent).

Es wird ausschließlich der konfigurierte Mandant akzeptiert. Es gibt keine offene Registrierung. Die Entra-Anmeldung ist vollständig implementiert, konnte in der Entwicklungsumgebung ohne Mandanten-Zugangsdaten aber nicht gegen Microsoft getestet werden (siehe „Stand der Prüfung“).

## E-Mail über Microsoft 365

1. Ein freigegebenes Postfach in Exchange Online bereitstellen, z. B. `support@firma.de`.
2. Der App-Registrierung in Exchange Online den Zugriff auf **genau dieses Postfach** erteilen (Rollen `Application Mail.ReadWrite` und `Application Mail.Send`, beschränkt über einen Bereich). In Entra ID wird dafür keine Graph-Berechtigung erteilt – sie gälte für alle Postfächer.
3. `MAIL_MAILBOX` setzen (in den Azure-Skripten `SD_MAIL_MAILBOX`) und die Einstellungen anwenden.
4. Unter „Verwaltung“ → „E-Mail“ die Verbindung testen und mit einem Testkunden eine E-Mail hin- und zurückschicken.

Übernommen werden nur E-Mails, die nach dem Einschalten eingehen; im Postfach wird nichts gelöscht oder verschoben. Die vollständige Anleitung mit den PowerShell-Befehlen, dem Verhalten im Einzelnen, Grenzen, Datenschutz und Fehlerbehebung steht in [docs/MAIL.md](docs/MAIL.md). Die Anbindung ist gegen eine Nachbildung von Microsoft Graph getestet, aber noch nicht gegen einen echten Mandanten (siehe „Stand der Prüfung“).

## Kunden aus Lexware Office

1. Auf dem Server muss `SETTINGS_ENCRYPTION_KEY` gesetzt sein (die Host-Installation erzeugt ihn selbst; bei Docker Compose `openssl rand -base64 32` in `.env`).
2. In Lexware Office unter „Einstellungen“ → „Erweiterungen“ → „Öffentliche API“ einen API-Schlüssel erzeugen (er wird nur einmal angezeigt).
3. Im ServiceDesk unter „Verwaltung“ → „Lexware Office“ einfügen, „Verbindung testen“, „Jetzt abgleichen“.

Regeln für Zuordnung, Konflikte, Archivierung und Datenschutz: [docs/LEXWARE.md](docs/LEXWARE.md). Die Anbindung ist gegen einen Nachbau der Lexware-API getestet, aber noch nicht gegen das echte Lexware Office (siehe „Stand der Prüfung“).

## Betrieb mit Docker Compose

```bash
cp .env.example .env     # POSTGRES_PASSWORD, APP_URL, ENTRA_* und INITIAL_ADMIN_EMAILS setzen
docker compose up -d --build
```

Startet Datenbank, Redis, einen einmaligen Migrationslauf, die Web-Anwendung und den Worker. Die Anwendung lauscht standardmäßig nur auf `127.0.0.1:3000` – gedacht für einen Reverse Proxy mit TLS davor (`APP_BIND` ändert das). Details zu Backup, Updates, TLS und Datenschutz: [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Betrieb in Azure

```bash
infra/azure/servicedesk-vm.sh deploy       # z. B. in der Azure Cloud Shell
```

Legt mit der Azure CLI einen kleinen Host an (Ubuntu 24.04, ohne Docker) und richtet darauf alles ein: Anwendung, PostgreSQL, Redis, Webserver mit TLS-Zertifikat, nächtliche Sicherung in ein Speicherkonto und die App-Registrierung für die Entra-ID-Anmeldung – Region Frankfurt, Größenordnung 35–45 € im Monat. Neue Versionen spielt `update` ein – oder GitHub automatisch bei jedem Push auf den Zweig `production` (einmalig einrichten mit `github-setup`). Sicherungen spielt `restore` zurück. Ablauf, Einstellungen, Sicherheit und offene Punkte: [docs/AZURE-VM.md](docs/AZURE-VM.md).

Als Alternative setzt `infra/azure/servicedesk-azure.sh` die Anwendung mit Container Apps und einer von Azure betriebenen PostgreSQL-Datenbank auf ([docs/AZURE.md](docs/AZURE.md), mit Gegenüberstellung beider Varianten).

## Betrieb auf einem eigenen Host ohne Docker

```bash
sudo infra/host/install.sh --config /root/servicedesk.conf
```

Dasselbe Installationsskript, das die Azure-Variante auf ihrem Host ausführt, richtet jedes Ubuntu 24.04 ein – auch bei einem anderen Anbieter: [docs/HOST.md](docs/HOST.md).

## Tests

```bash
npm run test:unit            # reine Logik: SLA, Rundung, Berechtigungen, Schemata, Formate, E-Mail-Erkennung und -Bereinigung
npm run test:integration     # Services, API-Routen, Worker gegen echte PostgreSQL- und Redis-Instanz; E-Mail gegen eine Nachbildung von Microsoft Graph, Lexware gegen eine Nachbildung der Lexware-API
npm run build && npm run test:e2e    # Playwright gegen den Produktions-Build, mit dem echten Worker und einer Nachbildung von Microsoft Graph
npm run check                # Typprüfung + Lint + Unit- und Integrationstests
npm run test:infra           # Trockenlauf der Azure-Skripte gegen eine nachgebildete Azure CLI
```

Die Integrations- und E2E-Tests verwenden eigene Datenbanken (`servicedesk_test`, `servicedesk_e2e`), die `docker-compose.dev.yml` automatisch anlegt. Sie leeren diese Datenbanken und verweigern den Lauf, wenn der Datenbankname nicht auf `_test` bzw. `_e2e` endet. Für E2E einmalig `npx playwright install chromium` ausführen. Die E2E-Tests starten neben der Anwendung den Worker und brauchen dafür Redis (`E2E_REDIS_URL`, Standard `redis://localhost:6379/15` – eine eigene Redis-Datenbank, damit ein laufender Entwicklungs-Worker nicht mitarbeitet); belegt werden die Ports 3200, 3201, 3210, 3211 und 3212 (Nachbau von Lexware Office; `E2E_PORT` verschiebt sie gemeinsam).

## Projektstruktur

```
prisma/
  schema.prisma              Datenmodell
  migrations/                SQL-Migrationen (inkl. Trigger und Constraints)
  seed.ts / seed-demo.ts     Basis-Stammdaten / Demo-Daten
src/
  app/                       Next.js: Seiten und REST-API (/api/v1, /api/auth)
  components/                Oberfläche (workspace, tickets, mail, customers, time, admin, ui)
  lib/                       Querschnitt: Konfiguration, DB, API-Wrapper, Fehler, Formate
  modules/                   Fachlogik je Modul (Services, Schemata)
    auth/ audit/ events/ tickets/ organizations/ contracts/ catalog/
    attachments/ time/ search/ notifications/ users/ mail/ lexware/
  worker/                    Hintergrundjobs (BullMQ)
  proxy.ts                   Content-Security-Policy und Login-Umleitung
tests/
  integration/               Vitest gegen echte Datenbank
  support/                   Nachbildungen von Microsoft Graph und der Lexware-API für die Tests
  e2e/                       Playwright (support/: Hilfsprozess mit Graph-Nachbildung und Worker)
infra/host/                  Installation auf einem Host ohne Docker (Ubuntu 24.04): Skript, Dienste, Sicherung
infra/azure/                 Bereitstellung in Azure (Azure CLI) mit Trockenlauf-Tests
docs/                        Architektur, Betrieb (Docker, Host, Azure), E-Mail-Anbindung, Lexware Office, API
```

## Tastaturkürzel

`Strg+K` oder `/` Suche · `N` neues Ticket · `G T` / `G K` / `G Z` Tickets, Kunden, Zeiterfassung · `[` `]` Ticket-Tab wechseln · `Alt+W` Tab schließen · `J` `K` `Enter` `X` in der Liste · `R` Antwort · `I` interne Notiz · `A` mir zuweisen · `T` Timer · `Strg+Enter` senden · `?` Übersicht

## Stand der Prüfung

Automatisiert geprüft mit Unit-, Integrations- und End-to-End-Tests gegen PostgreSQL 16, Redis 7 und Chromium (`npm run check`, `npm run test:e2e`): alle fachlichen Abläufe der Phase 1 einschließlich Kundentrennung, Trennung öffentlich/intern, Zeiterfassung, Export und Worker – und für Phase 2 Abruf, Zuordnung, Versand, Wiederaufnahme nach Abbrüchen und die Sperre für interne Notizen gegen eine Nachbildung von Microsoft Graph. Zusätzlich wurde der Code der Phase 1 von zwei unabhängigen Prüfläufen (Sicherheit, Qualität) durchgesehen; die Befunde sind behoben und durch `tests/integration/hardening.test.ts` abgesichert.

Nicht ausgeführt werden konnten in der Entwicklungsumgebung, in der dieses Repository entstand (was davon inzwischen im Echtbetrieb bestätigt ist, steht jeweils dabei):

- **`docker compose up` und der Image-Build** – Docker Hub war dort gesperrt, es ließen sich keine Basis-Images laden. Die Schritte des Dockerfiles sind auf Dateiebene nachgestellt (Installation nur aus den Paketdateien, Build ohne `.env`, Start von Web-App, Stammdaten und Worker allein aus den ins Image kopierten Dateien); der eigentliche Image-Build und die Compose-Dateien sind ungetestet.
- **Bereitstellung in Azure** – Azure war dort nicht erreichbar. *Inzwischen bestätigt:* Die Host-Variante betreibt seit Oktober 2026 die Produktivumgebung – Anlegen, Aktualisieren, Statusabfrage, nächtliche Sicherung, Paketarchiv für Node.js und öffentliches TLS-Zertifikat liefen gegen das echte Abonnement (siehe [docs/AZURE-VM.md](docs/AZURE-VM.md) und [docs/HOST.md](docs/HOST.md)). Die Container-Apps-Variante ist weiterhin nur gegen die Dokumentation der Azure CLI und im Trockenlauf geprüft.
- **Anmeldung gegen einen echten Entra-ID-Mandanten** – es lagen keine Zugangsdaten vor. Getestet sind Zuordnung und Berechtigung der Benutzer, Sitzungen und der Entwicklungsadapter.
- **E-Mail gegen ein echtes Postfach** – Microsoft Graph und die Microsoft-Anmeldung waren dort nicht erreichbar. Die Anbindung ist gegen eine Nachbildung von Graph getestet; die Befehle zum Erteilen der Berechtigung in Exchange Online sind ausschließlich gegen die Dokumentation von Microsoft geprüft. Die Einstellungen in den Installations- und Bereitstellungsskripten sind auf einem echten Ubuntu 24.04 und in den Trockenläufen geprüft. Was beim ersten Einrichten zu beobachten ist, steht in [docs/MAIL.md](docs/MAIL.md). *Inzwischen bestätigt:* Berechtigung und Abruf funktionieren mit dem echten Support-Postfach; der Versand über Microsoft Graph ist im Echtbetrieb noch nicht bestätigt.
- **Lexware Office** – die Public API war dort nicht erreichbar (kein Internetzugang). Der Abgleich ist gegen eine Nachbildung nach der Dokumentation auf developers.lexware.io getestet (Seiten, Ratenbegrenzung, 401, archivierte Kontakte); ein Lauf gegen ein echtes Lexware-Konto steht aus.
- **`prisma migrate deploy` über die Prisma-CLI** – der Download der Prisma-Engine war dort gesperrt. Die Migrationen wurden mit der offiziellen WebAssembly-Variante derselben Engine erzeugt, angewendet und auf Abweichungen zum Schema geprüft (keine). *Inzwischen bestätigt:* Auf dem Host wendet die Prisma-CLI die Migrationen bei jedem Update an.

Diese Punkte sollten beim ersten Aufsetzen bewusst geprüft werden.
