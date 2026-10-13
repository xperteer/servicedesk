# xperteer AI ServiceDesk

Service-Management-Plattform für die xperteer GmbH. Dieses Repository enthält **Phase 1: den vollständig nutzbaren Helpdesk-Kern** – Tickets, Kunden, Supportverträge, SLA, Zeiterfassung und Abrechnungsexport in einem Agent Workspace nach dem Vorbild von Zendesk. Die Architektur ist so angelegt, dass die KI-Funktionen der Phasen 2–5 andocken, ohne die Anwendung neu zu bauen (siehe [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Funktionsumfang Phase 1

| Bereich | Enthalten |
|---|---|
| Tickets | Nummer, Betreff, Verlauf, Status, Priorität, Kategorie, Tags, Bearbeiter, Ansprechpartner, Vertrag, Fälligkeit, SLA, Abrechnungsstatus |
| Arbeitsabläufe | Zuweisen, Zusammenführen, Verknüpfen, Folgetickets, Wiedervorlagen, gespeicherte Ansichten, Filter, Massenaktionen |
| Kommunikation | Öffentliche Antworten, interne Notizen und erfasste Kundennachrichten – strikt getrennt; Anhänge; „Senden als …“ |
| Kunden | Kunden, Ansprechpartner, Systemlandschaft, Supportverträge mit Sätzen, Kontingenten und Rundungsregeln |
| SLA | Richtlinien mit Geschäftszeiten, Reaktions- und Lösungsfristen je Priorität, Pause bei „Wartet auf Kunde“ und „Zurückgestellt“ |
| Zeiterfassung | Start/Stopp-Timer, manuelle Buchungen, Leistungsarten, individuelle Sätze, Kontingentverbrauch, Freigabe, CSV-Export mit Prüfsumme |
| Workspace | Schmale Navigation, Ticket-Tabs, dreispaltige Ticketansicht, Editor, globale Suche (Strg+K), Tastaturkürzel, Kontextmenüs, Hell/Dunkel, responsiv |
| Sicherheit | Entra-ID-Anmeldung, Rollen, Kundentrennung, Audit-Log, CSP, sichere Dateiverarbeitung |
| Hintergrund | Worker für Wiedervorlagen, Fälligkeiten, SLA-Überwachung, automatisches Schließen, Aufräumen |

Noch **nicht** enthalten (spätere Phasen): E-Mail-Anbindung über Microsoft Graph (Phase 2), sämtliche KI-Funktionen (Phasen 3–4), Reporting und SAP-Business-One-Schnittstelle (Phase 5). Die Oberfläche enthält dafür bewusst keine Platzhalter-Schaltflächen. Eine öffentliche Antwort wird in Phase 1 im Ticket dokumentiert, aber nicht per E-Mail versendet – der Editor weist darauf hin.

## Technik

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 · shadcn/ui-Muster auf Radix · PostgreSQL 16 (Image mit pgvector, aktiviert ab Phase 3) · Prisma 7 · Redis + BullMQ · Microsoft Entra ID (OpenID Connect) · Vitest · Playwright · Docker Compose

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

Legt mit der Azure CLI einen kleinen Host an (Ubuntu 24.04, ohne Docker) und richtet darauf alles ein: Anwendung, PostgreSQL, Redis, Webserver mit TLS-Zertifikat, nächtliche Sicherung in ein Speicherkonto und die App-Registrierung für die Entra-ID-Anmeldung – Region Frankfurt, Größenordnung 35–45 € im Monat. Neue Versionen spielt `update` ein, Sicherungen `restore` zurück. Ablauf, Einstellungen, Sicherheit und offene Punkte: [docs/AZURE-VM.md](docs/AZURE-VM.md).

Als Alternative setzt `infra/azure/servicedesk-azure.sh` die Anwendung mit Container Apps und einer von Azure betriebenen PostgreSQL-Datenbank auf ([docs/AZURE.md](docs/AZURE.md), mit Gegenüberstellung beider Varianten).

## Betrieb auf einem eigenen Host ohne Docker

```bash
sudo infra/host/install.sh --config /root/servicedesk.conf
```

Dasselbe Installationsskript, das die Azure-Variante auf ihrem Host ausführt, richtet jedes Ubuntu 24.04 ein – auch bei einem anderen Anbieter: [docs/HOST.md](docs/HOST.md).

## Tests

```bash
npm run test:unit            # reine Logik: SLA, Rundung, Berechtigungen, Schemata, Formate
npm run test:integration     # Services, API-Routen, Worker gegen echte PostgreSQL- und Redis-Instanz
npm run build && npm run test:e2e    # Playwright gegen den Produktions-Build
npm run check                # Typprüfung + Lint + Unit- und Integrationstests
npm run test:infra           # Trockenlauf der Azure-Skripte gegen eine nachgebildete Azure CLI
```

Die Integrations- und E2E-Tests verwenden eigene Datenbanken (`servicedesk_test`, `servicedesk_e2e`), die `docker-compose.dev.yml` automatisch anlegt. Sie leeren diese Datenbanken und verweigern den Lauf, wenn der Datenbankname nicht auf `_test` bzw. `_e2e` endet. Für E2E einmalig `npx playwright install chromium` ausführen.

## Projektstruktur

```
prisma/
  schema.prisma              Datenmodell
  migrations/                SQL-Migrationen (inkl. Trigger und Constraints)
  seed.ts / seed-demo.ts     Basis-Stammdaten / Demo-Daten
src/
  app/                       Next.js: Seiten und REST-API (/api/v1, /api/auth)
  components/                Oberfläche (workspace, tickets, customers, time, admin, ui)
  lib/                       Querschnitt: Konfiguration, DB, API-Wrapper, Fehler, Formate
  modules/                   Fachlogik je Modul (Services, Schemata)
    auth/ audit/ events/ tickets/ organizations/ contracts/ catalog/
    attachments/ time/ search/ notifications/ users/
  worker/                    Hintergrundjobs (BullMQ)
  proxy.ts                   Content-Security-Policy und Login-Umleitung
tests/
  integration/               Vitest gegen echte Datenbank
  e2e/                       Playwright
infra/host/                  Installation auf einem Host ohne Docker (Ubuntu 24.04): Skript, Dienste, Sicherung
infra/azure/                 Bereitstellung in Azure (Azure CLI) mit Trockenlauf-Tests
docs/                        Architektur, Betrieb (Docker, Host, Azure), API
```

## Tastaturkürzel

`Strg+K` oder `/` Suche · `N` neues Ticket · `G T` / `G K` / `G Z` Tickets, Kunden, Zeiterfassung · `[` `]` Ticket-Tab wechseln · `Alt+W` Tab schließen · `J` `K` `Enter` `X` in der Liste · `R` Antwort · `I` interne Notiz · `A` mir zuweisen · `T` Timer · `Strg+Enter` senden · `?` Übersicht

## Stand der Prüfung

Automatisiert geprüft – 49 Unit-, 98 Integrations- und 19 End-to-End-Tests gegen PostgreSQL 16, Redis 7 und Chromium: alle fachlichen Abläufe der Phase 1 einschließlich Kundentrennung, Trennung öffentlich/intern, Zeiterfassung, Export und Worker. Zusätzlich wurde der Code von zwei unabhängigen Prüfläufen (Sicherheit, Qualität) durchgesehen; die Befunde sind behoben und durch `tests/integration/hardening.test.ts` abgesichert.

Nicht ausgeführt werden konnten in der Entwicklungsumgebung, in der dieses Repository entstand:

- **`docker compose up` und der Image-Build** – Docker Hub war dort gesperrt, es ließen sich keine Basis-Images laden. Die Schritte des Dockerfiles sind auf Dateiebene nachgestellt (Installation nur aus den Paketdateien, Build ohne `.env`, Start von Web-App, Stammdaten und Worker allein aus den ins Image kopierten Dateien); der eigentliche Image-Build und die Compose-Dateien sind ungetestet.
- **Bereitstellung in Azure** – Azure war dort nicht erreichbar. Beide Skripte sind gegen die Dokumentation der Azure CLI und in Trockenläufen geprüft, aber noch nie gegen ein Abonnement gelaufen. Bei der Host-Variante ist alles, was auf dem Host geschieht, auf einem echten Ubuntu 24.04 ausgeführt worden – Installation, Aktualisierung, Zurückrollen, Sicherung und Wiederherstellung (siehe [docs/AZURE-VM.md](docs/AZURE-VM.md) und [docs/HOST.md](docs/HOST.md)); ungeprüft sind dort unter anderem das Paketarchiv für Node.js und das öffentliche TLS-Zertifikat.
- **Anmeldung gegen einen echten Entra-ID-Mandanten** – es lagen keine Zugangsdaten vor. Getestet sind Zuordnung und Berechtigung der Benutzer, Sitzungen und der Entwicklungsadapter.
- **`prisma migrate deploy` über die Prisma-CLI** – der Download der Prisma-Engine war dort gesperrt. Die Migrationen wurden mit der offiziellen WebAssembly-Variante derselben Engine erzeugt, angewendet und auf Abweichungen zum Schema geprüft (keine).

Diese Punkte sollten beim ersten Aufsetzen bewusst geprüft werden.
