# xperteer AI ServiceDesk

Service-Management-Plattform für die xperteer GmbH. Dieses Repository enthält **Phase 1: den vollständig nutzbaren Helpdesk-Kern** – Tickets, Kunden, Supportverträge, SLA, Zeiterfassung und Abrechnungsexport in einem Agent Workspace nach dem Vorbild von Zendesk –, **Phase 2: die E-Mail-Anbindung über Microsoft Graph**, mit der ein gemeinsames Support-Postfach in Microsoft 365 Tickets erzeugt und öffentliche Antworten per E-Mail versendet werden, und **Phase 3: den KI-Kern** – KI-Gateway mit frei wählbarem Anbieter, Ticket-Analyse und Wissenssuche. Die Architektur ist so angelegt, dass die agentischen Funktionen und die Geschäftsintegration der Phasen 4–5 andocken, ohne die Anwendung neu zu bauen (siehe [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Funktionsumfang (Phasen 1 bis 3)

| Bereich | Enthalten |
|---|---|
| Tickets | Nummer, Betreff, Verlauf, Status, Priorität, Kategorie, Tags, Bearbeiter, Ansprechpartner, Vertrag, Fälligkeit, SLA, Abrechnungsstatus |
| Arbeitsabläufe | Zuweisen, Zusammenführen, Verknüpfen, Folgetickets, Wiedervorlagen, gespeicherte Ansichten, Filter, Massenaktionen; Löschen in einen Papierkorb (30 Tage wiederherstellbar, danach endgültig gelöscht; sofort endgültig nur durch Administratoren) |
| Kommunikation | Öffentliche Antworten, interne Notizen und erfasste Kundennachrichten – strikt getrennt; „Weiterleiten“ an Dritte (z. B. Hersteller-Support, siehe E-Mail); Anhänge; „Senden als …“; große Bilder (Screenshots) erscheinen verkleinert und beim Darüberfahren groß |
| E-Mail (Phase 2) | Support-Postfach in Exchange Online über Microsoft Graph: eingehende E-Mails werden zu Tickets oder Kundennachrichten (Zuordnung über Ansprechpartner und Kundendomains, Antworten über Nachrichtenbezug und Ticketkennung im Betreff), unbekannte Absender landen im Arbeitsbereich „E-Mail-Eingang“ unter „Nicht zugeordnet“ (zuordnen, aussortieren, erneut verarbeiten), automatische Nachrichten werden aussortiert; öffentliche Antworten gehen auf Wunsch per E-Mail hinaus – mit Empfängern und CC, Betreff- und Signaturvorschau vor dem Senden, Antwortvorlagen, Anhängen und dem Stand des Versands an jeder Antwort („Gesendet“, fehlgeschlagen mit „Erneut senden“). Auf Wunsch erhält der Absender eines neuen Tickets automatisch eine Eingangsbestätigung mit der Ticketnummer (standardmäßig aus; höchstens eine je Adresse und Stunde). **Von Mitarbeitern weitergeleitete E-Mails** (Outlook, Gmail, Apple Mail; deutsch und englisch) werden dem ursprünglichen Absender zugeordnet – Kundennachricht seines Ansprechpartners, eigener Text des Mitarbeiters als interne Notiz, Antworten an den Kunden; nur mit von Exchange bestätigtem Absender (im Mandanten angemeldet oder DMARC bestanden), sonst keine Sonderbehandlung ([docs/MAIL.md](docs/MAIL.md), Abschnitt 6.11). **Weiterleiten an Dritte** (z. B. „SAP Support“): eigener Reiter im Editor mit Empfängern frei oder aus gespeicherten Weiterleitungszielen, eigenem Text, wählbarem Zitat der Kundennachricht(en) und wählbaren Anhängen des Tickets; Betreff „WG: <Betreff> [SD-…]“; im Verlauf als interner Eintrag „Weitergeleitet an …“ – keine Antwort an den Kunden (zählt nicht für SLA und erste Reaktion), nie an Adressen des Kunden; auf Wunsch Status „Wartet auf Dritte“. Antworten des Dritten kommen als interne Nachricht „Antwort von … (Weiterleitung)“ ins Ticket und setzen „Wartet auf Dritte“ zurück auf „Offen“. Postfach, Verbindungstest, Signatur, Eingangsbestätigung, Weiterleitungsziele und Antwortvorlagen pflegen Administratoren unter „Verwaltung“ → „E-Mail“. Interne Notizen können technisch nicht versendet werden |
| Arbeitsfluss | **Abarbeiten**: Tickets einer Liste nacheinander bearbeiten – Leiste „Arbeitsmodus“ mit Fortschritt, nach dem Senden einer Antwort automatisch zum nächsten Ticket, Tasten J/K. **Kundensteckbrief** im Ticket: Verweise auf Zugangsdaten in **Keeper** (nur Links, nur Keeper-Adressen, Öffnen im Audit-Log) und die **Systemdiagnose** des Kunden. **Antwortentwürfe vorab** (KI, optional): Zu jeder neuen Kundennachricht liegt beim Öffnen ein Entwurf bereit |
| Monitoring | Agent im Kundennetz (Windows/Linux, `agent/`) prüft Ports, Webanwendungen, Dienste, Ping und Plattenplatz; Ausfall → Ticket und Benachrichtigung. **Systemdiagnose**: Betriebssystem, Laufwerke, Dienste, SAP-/SQL-/HANA-Komponenten mit Versionen, „Aktualisieren“ per Klick – siehe [docs/MONITORING.md](docs/MONITORING.md) |
| Fernwartung (TeamViewer) | „Fernwartung starten“ im Ticket legt einen Servicefall in TeamViewer an; der Kunde verbindet sich über einen Link (Einladung als Entwurf in der Antwort, optional im Kundenportal). Verbindungsberichte ergeben einen Zeitvorschlag, gebucht wird erst nach Bestätigung. Token unter „Verwaltung“ → „TeamViewer“ – siehe [docs/TEAMVIEWER.md](docs/TEAMVIEWER.md) |
| MCP-Zugang für KI-Assistenten | Grok, Claude oder ChatGPT lesen Tickets, Kunden und Wissen über das Model Context Protocol (`/api/mcp`, Token aus „Verwaltung“ → „MCP-Zugang“); optional interne Notizen und Tickets anlegen. Nie: E-Mails senden, Status ändern, Zeit buchen. Kunden mit „KI-Verarbeitung ausgeschaltet“ bleiben unsichtbar – siehe [docs/MCP.md](docs/MCP.md) |
| Microsoft Teams | Neue Tickets aus E-Mail und Kundenportal erscheinen als Nachricht in einem Teams-Kanal (Adaptive Card mit Link); Einrichtung unter „Verwaltung“ → „Teams“ – siehe [docs/TEAMS.md](docs/TEAMS.md) |
| Lexware Office | Kunden (Firmen) und ihre Ansprechpartner werden stündlich – oder mit „Jetzt abgleichen“ – aus Lexware Office übernommen: Name, Kundennummer, Rechnungsanschrift, Telefon, E-Mail-Domains für die Zuordnung eingehender E-Mails (ohne Freemail-Anbieter, nie einem anderen Kunden weggenommen) und Ansprechpartner mit E-Mail-Adresse. Nur lesend; im ServiceDesk wird nichts gelöscht, in Lexware archivierte Kunden werden deaktiviert. Den API-Schlüssel hinterlegen Administratoren unter „Verwaltung“ → „Lexware Office“ (verschlüsselt gespeichert, nie wieder angezeigt) – siehe [docs/LEXWARE.md](docs/LEXWARE.md) |
| KI (Phase 3) | Standardmäßig aus. **KI-Gateway**: Sprachmodell wahlweise Claude über Amazon Bedrock (EU-Inferenzprofil, Frankfurt) oder die Anthropic API (USA) oder ein GPT-Modell über Azure OpenAI (EU-Datenzone), Embeddings über Azure OpenAI (EU); Zugangsdaten verschlüsselt, Verbindungstest, Preise je Modell, Monatsbudget, Kostenübersicht, Protokoll jedes Aufrufs ohne Inhalte. **Ticket-Analyse** für neue Tickets und auf Knopfdruck: Zusammenfassung, Kategorie, Priorität, Dringlichkeit, erkannte Angaben, Rückfragen, mögliche Ursachen – mit Begründung und Quellen; „Kategorie/Priorität übernehmen“ (protokolliert), „Rückfragen in Antwort übernehmen“ (nur als Entwurf), Rückmeldung. **Wissenssuche**: „Ähnliche Tickets & Wissen“ im Ticket und „Semantisch“ in der globalen Suche (Volltext + pgvector). Je Kunde abschaltbar (Datenschutz: dann gehen keine Inhalte dieses Kunden an KI-Anbieter). Die KI macht nur Vorschläge – sie sendet nichts und ändert nichts ohne einen Mitarbeiter. Einrichtung in „Verwaltung“ → „KI“ – siehe [docs/AI.md](docs/AI.md) |
| Copilot | **„Entwurf mit KI“** im Antwort-Editor (und im Panel „KI-Analyse“): Ton (sachlich, freundlich, kurz), Sprache (automatisch wie die letzte Kundennachricht, Deutsch, Englisch) und optionale Anweisung; Grundlage sind der öffentliche Verlauf des Tickets (nie interne Notizen), die KI-Analyse, gelöste Tickets desselben Kunden und freigegebene Wissensartikel. Der Entwurf kommt nur in den Editor (vorhandener Text erst nach Rückfrage ersetzt), darunter „Grundlage: Artikel …, Ticket #…“ mit Links, offene Punkte und 👍/👎 – gesendet wird erst, wenn der Mitarbeiter sendet. **„Umschreiben“** markierten Text: kürzer, freundlicher, formeller, ins Englische. Gleiche Sperren wie die Analyse (aus, Budget, Kunde ausgeschlossen), Ratenbegrenzung, eigene Zwecke in der Kostenübersicht – siehe [docs/AI.md](docs/AI.md), Abschnitt 3.3 |
| Sprachen | Kundenkommunikation auf **Deutsch oder Englisch**: Sprache am Ansprechpartner bzw. Standardsprache des Kunden; Antwortvorlagen, Signatur, Eingangsbestätigung, Zufriedenheitsumfrage und Erinnerungen von Regeln mit optionaler englischer Fassung (sonst deutsch); Betreff-Präfixe `AW:`/`RE:` und `WG:`/`FW:`, Hinweise und Antwortzeit-Versprechen in der Sprache der E-Mail; Hinweis im Editor, wenn die Kundennachricht vermutlich englisch ist. **Kundenportal** komplett auf Deutsch und Englisch (Umschalter, sonst Sprache des Ansprechpartners). Die Oberfläche der Mitarbeiter bleibt deutsch – siehe [docs/MAIL.md](docs/MAIL.md), Abschnitt 6.10, und [docs/PORTAL.md](docs/PORTAL.md) |
| Regeln und Makros | **Regeln** (Verwaltung → „Regeln“): Auslöser „Ticket erstellt“ (alle Kanäle), „Ticket aktualisiert“, „Kundennachricht eingegangen“ und „Zeit seit … überschritten“ (z. B. „Wartet auf Kunde“ seit 3 Werktagen, unbeantwortet seit …, SLA-Frist in …, Wiedervorlage fällig); Bedingungen (alle / mindestens eine) zu Kunde, VIP, Kontaktadresse und Domain, Betreff- und Textbegriffen, Kanal, Status, Priorität, Kategorie, Tags, Bearbeiter, Vertrag, Geschäftszeit; Aktionen Priorität, Kategorie, Tags, Bearbeiter (Person, reihum, gleichmäßig nach offenen Tickets), Status (nie „Geschlossen“), interne Notiz, Benachrichtigung – und als einzige Wirkung nach außen eine **ausdrücklich freizugebende** Erinnerung per E-Mail an den Ansprechpartner. Sortieren per Ziehen, Testen gegen ein Ticket ohne Wirkung, Protokoll je Regel; alles „durch Regel „…““ im Verlauf und im Audit-Log; Schutz vor Schleifen. Drei Vorschläge sind angelegt und ausgeschaltet. **Makros**: persönlich oder geteilt, im Ticket über „Makro“, Taste `M` oder `Strg+K`, auch für mehrere Tickets; Felder sofort (mit „Rückgängig“), Texte nur als Entwurf im Editor – siehe [docs/AUTOMATIONEN.md](docs/AUTOMATIONEN.md) |
| Wissen | Wissensartikel (Entwurf, freigegeben, veraltet; allgemein oder je Kunde) mit Suche; „Wissensartikel-Entwurf mit KI“ aus einem gelösten Ticket (nur als Entwurf) |
| Kundenportal | Unter eigenem Hostnamen (z. B. `support.xperteer.com`) im xperteer-Design, hell und dunkel, für Smartphone und PC: Anmeldung nur mit Microsoft-Geschäftskonten freigeschalteter Ansprechpartner (beliebiger Mandant, an das Konto gebunden), eigene bzw. alle Tickets der Firma, öffentlicher Verlauf mit Anhängen, Ticket eröffnen (mit Dringlichkeit und Anhängen), antworten, „Problem gelöst“, freigegebene Wissensartikel. Nie sichtbar: interne Notizen, Weiterleitungen, KI, Zeiten, interne Felder. Freischalten am Ansprechpartner – siehe [docs/PORTAL.md](docs/PORTAL.md) |
| Kunden | Kunden, Ansprechpartner, Systemlandschaft, Supportverträge mit Sätzen, Kontingenten und Rundungsregeln; Kundenlogo in Ticketansicht, Ticketliste und Kundenseite – automatisch von der Website der Kunden-Domain geholt (nie über Dienste Dritter) oder hochgeladen |
| SLA | Richtlinien mit Geschäftszeiten, Reaktions- und Lösungsfristen je Priorität, Pause bei „Wartet auf Kunde“, „Wartet auf Dritte“ und „Zurückgestellt“; **Feiertage** (Verwaltung → SLA → Feiertage): gesetzliche Feiertage bundesweit und je Bundesland – im Code berechnet, auch die von Ostern abhängigen – plus eigene freie Tage (ganztägig, einmalig oder jährlich); an Feiertagen ruht die Uhr, Änderungen berechnen die Fristen offener Tickets neu |
| Benachrichtigungen und Zusammenarbeit | **Mein Profil → Benachrichtigungen:** je Anlass (Zuweisung, Kundenantwort, Erwähnung, SLA, neues Ticket, Regel, Weiterleitung …) In-App, **Web Push** (installierte App auf dem Smartphone – iPhone ab iOS 16.4 nur vom Home-Bildschirm – und Browser am PC) und **E-Mail** (aus dem Support-Postfach, getrennt vom Versand an Kunden); Ruhezeit mit Ausnahme für Dringendes, Geräteliste, Testbenachrichtigung; Zustellung im Worker mit Prüfung des Zugriffs beim Senden, Inhalt nur Anlass, Ticketnummer und Betreff. **@Erwähnungen** in internen Notizen (Auswahl der Mitarbeiter mit Zugriff, Chips im Verlauf, Benachrichtigung). **Anwesenheit:** „Alex sieht sich das Ticket an“ / „… schreibt eine Antwort …“ (kurzlebig in Redis, keine Arbeitszeit) und Rückfrage vor dem Senden, wenn ein Kollege inzwischen geantwortet hat. **Später senden:** Antwort „morgen 8:00“, „Montag 8:00“ oder zu einem gewählten Zeitpunkt – bis dahin für den Kunden unsichtbar, pausiert bei Antwort des Kunden – siehe [docs/BENACHRICHTIGUNGEN.md](docs/BENACHRICHTIGUNGEN.md) |
| Auswertung | **Auswertung** (Navigation, für Administratoren und Agenten im eigenen Kundenumfang): Zeitraum 7/30/90 Tage, Monat, Quartal, Jahr oder frei; Filter Kunde, Bearbeiter, Kategorie, Kanal; neue/gelöste/offene Tickets mit Vergleich zum Vorzeitraum, Verlauf und offener Bestand, Erstreaktions- und Lösungszeit (Median, P90) in Geschäftszeit, SLA-Quote, Wiederöffnungsquote, Zufriedenheit, gebuchte Zeit (abrechenbar/nicht) je Kunde und Leistungsart, Top-Kunden, Tickets je Kategorie und Kanal, Eingang nach Wochentag × Stunde, KI-Nutzen, Kontingente; Drill-down in die Ticketliste, CSV-Export jeder Tabelle (protokolliert) – alles in SQL. **Zufriedenheitsumfrage** nach dem Lösen (Standard aus): E-Mail mit 😊/😐/☹️, öffentliche Seite mit signiertem Link (ein Klick speichert nichts), 7 Tage änderbar, Benachrichtigung bei „Unzufrieden“, auch im Kundenportal. **Kontingent-Warnung** bei 80 % und 100 % je Periode. **Antwortzeit-Versprechen** in Eingangsbestätigung und Portal – siehe [docs/AUSWERTUNG.md](docs/AUSWERTUNG.md) |
| Zeiterfassung | Start/Stopp-Timer, manuelle Buchungen, Leistungsarten, individuelle Sätze, Kontingentverbrauch, Freigabe, CSV-Export mit Prüfsumme |
| Workspace | Schmale Navigation, Ticket-Tabs, dreispaltige Ticketansicht, Editor, globale Suche (Strg+K), Tastaturkürzel, Kontextmenüs, Hell/Dunkel, responsiv; Ticketliste wahlweise als Tabelle oder zweizeilig (Schalter „Tabelle \| Zweizeilig“: Kundenlogo groß links über beide Zeilen, Nummer, Betreff, Status, Priorität und Frist in Zeile 1, Kunde, Ansprechpartner, Bearbeiter, Kategorie, Tags, letzte Aktivität und „Neue Nachricht“ in Zeile 2 – mit Auswahl, Massenaktionen, Kontextmenü, Tastatur und Sortierauswahl; die Wahl merkt sich der Browser je Benutzer, ohne eigene Wahl zeigen schmale Bildschirme zweizeilig) |
| Sicherheit | Entra-ID-Anmeldung, Rollen, Kundentrennung, Audit-Log, CSP, sichere Dateiverarbeitung |
| Hintergrund | Worker für Zufriedenheitsumfragen, Kennzahlen der Auswertung, Kontingent-Warnungen, Benachrichtigungen per Web Push und E-Mail, geplante Antworten, Neuberechnung der SLA-Fristen nach Feiertagsänderungen, Regeln (Ereignisse und zeitbasiert), E-Mail-Abruf und -Versand, Kundenabgleich mit Lexware Office, Abgleich der TeamViewer-Servicefälle, KI-Analysen und KI-Suchindex, Wiedervorlagen, Fälligkeiten, SLA-Überwachung, automatisches Schließen, Leeren des Papierkorbs, Logosuche, Aufräumen |

Noch **nicht** enthalten (spätere Phasen): agentische Funktionen mit Freigabe (Phase 4; der Copilot mit Antwortentwürfen ist umgesetzt), Reporting und SAP-Business-One-Schnittstelle (Phase 5). Die Oberfläche enthält dafür bewusst keine Platzhalter-Schaltflächen.

Web Push ist ausgeschaltet, solange kein VAPID-Schlüsselpaar gesetzt ist (`WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`; die Host-Installation erzeugt und behält es selbst, bei Docker Compose `npx web-push generate-vapid-keys`).

Die E-Mail-Anbindung ist ausgeschaltet, solange kein Postfach eingestellt ist (`MAIL_MAILBOX`); die Anwendung verhält sich dann wie in Phase 1, und öffentliche Antworten werden nur im Ticket dokumentiert. Per E-Mail versendet wird ausschließlich, was ein Mitarbeiter als öffentliche Antwort schreibt und ausdrücklich zum Versand wählt, sowie Weiterleitungen, die er ausdrücklich an Dritte sendet. Automatisch gehen an Kunden nur die Eingangsbestätigung (standardmäßig aus) und Erinnerungen von Regeln, deren E-Mail-Versand ein Administrator für genau diese Regel ausdrücklich freigegeben hat (nur an den Ansprechpartner, höchstens einmal je Zeitraum, nie nach einer Antwort des Kunden – [docs/AUTOMATIONEN.md](docs/AUTOMATIONEN.md)).

## Technik

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 · shadcn/ui-Muster auf Radix · PostgreSQL 16 mit pgvector · Prisma 7 · Redis + BullMQ · Microsoft Entra ID (OpenID Connect) · Microsoft Graph (E-Mail) · Claude (Amazon Bedrock oder Anthropic API) · Azure OpenAI (Embeddings) · Vitest · Playwright · Docker Compose

Modularer Monolith: `Oberfläche → REST-API (/api/v1) → Services je Modul → Prisma → PostgreSQL`. Hintergrundarbeit läuft über eine transaktionale Outbox und einen eigenen Worker-Prozess.

## Schnellstart (lokale Entwicklung)

Voraussetzungen: Node.js 22, Docker.

```bash
cp .env.example .env                                  # Vorgaben passen für die lokale Entwicklung
docker compose -f docker-compose.dev.yml up -d        # PostgreSQL (pgvector) und Redis
npm install
npm run db:deploy                                     # Migrationen anwenden
npm run db:seed:demo                                  # Basis-Stammdaten + fiktive Demo-Daten (mit 90 Tagen Verlauf für die Auswertung)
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

## KI-Funktionen

1. `SETTINGS_ENCRYPTION_KEY` muss gesetzt sein (wie für Lexware Office).
2. Sprachmodell wählen: **Amazon Bedrock (EU)** – AWS-Konto, Modellzugriff in `eu-central-1` freischalten, IAM-Benutzer nur mit `bedrock:InvokeModel` auf das EU-Inferenzprofil (`eu.anthropic.…`), Zugriffsschlüssel – oder **Anthropic API (USA)** – API-Schlüssel aus der Anthropic Console.
3. Für die Wissenssuche eine **Azure-OpenAI-Ressource in einer EU-Region** mit einer Bereitstellung von `text-embedding-3-small` (Typ „Standard“) anlegen.
4. Unter „Verwaltung“ → „KI“ eintragen, jeweils „Verbindung testen“, Preise und ggf. Budget hinterlegen, „KI einschalten“. Kunden, deren Daten nicht an KI-Anbieter gehen dürfen, auf der Kundenseite ausschließen.

Schritt für Schritt mit IAM-Richtlinie, Datenflüssen, Kosten und DSGVO-Hinweisen (Auftragsverarbeitung, Drittlandtransfer): [docs/AI.md](docs/AI.md). Die Anbindung ist gegen Nachbildungen der Anbieter getestet, nicht gegen die echten Dienste (siehe „Stand der Prüfung“).

## Kundenportal

1. Namen wählen (z. B. `support.xperteer.com`) und beim DNS-Anbieter `CNAME` auf die Adresse des Hosts setzen.
2. `SD_PORTAL_HOSTNAME=support.xperteer.com infra/azure/servicedesk-vm.sh deploy` – legt die App-Registrierung „xperteer Support-Portal“ (Geschäftskonten beliebiger Mandanten) an und richtet Webserver und Zertifikat ein. Auf einem eigenen Host: `PORTAL_HOSTNAME` und `PORTAL_ENTRA_CLIENT_ID/SECRET` in der Konfiguration von `install.sh`.
3. Im ServiceDesk am Ansprechpartner „Zugang zum Kundenportal“ (und ggf. „Sieht alle Tickets der Firma“) setzen.

Zustimmung in den Mandanten der Kunden, Sicherheit und Datenschutz: [docs/PORTAL.md](docs/PORTAL.md). Lokal ist das Portal unter `http://localhost:3000/portal` erreichbar (Entwicklungs-Anmeldung z. B. mit `s.weber@mueller-maschinenbau.example` aus den Demo-Daten). Gegen das echte Entra ID ist die Anmeldung noch nicht geprüft (siehe „Stand der Prüfung“).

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
npm run test:integration     # Services, API-Routen, Worker gegen echte PostgreSQL- (mit pgvector) und Redis-Instanz; E-Mail gegen eine Nachbildung von Microsoft Graph, Lexware gegen eine Nachbildung der Lexware-API, KI gegen Nachbildungen von Bedrock, Anthropic API und Azure OpenAI
npm run build && npm run test:e2e    # Playwright gegen den Produktions-Build, mit dem echten Worker und einer Nachbildung von Microsoft Graph
npm run check                # Typprüfung + Lint + Unit- und Integrationstests
npm run test:infra           # Trockenlauf der Azure-Skripte gegen eine nachgebildete Azure CLI; Schlüssel für Web Push in infra/host/install.sh
```

Die Integrations- und E2E-Tests verwenden eigene Datenbanken (`servicedesk_test`, `servicedesk_e2e`), die `docker-compose.dev.yml` automatisch anlegt. Sie leeren diese Datenbanken und verweigern den Lauf, wenn der Datenbankname nicht auf `_test` bzw. `_e2e` endet. Für E2E einmalig `npx playwright install chromium` ausführen. Die E2E-Tests starten neben der Anwendung den Worker und brauchen dafür Redis (`E2E_REDIS_URL`, Standard `redis://localhost:6379/15` – eine eigene Redis-Datenbank, damit ein laufender Entwicklungs-Worker nicht mitarbeitet); belegt werden die Ports 3200, 3201, 3210, 3211, 3212 (Nachbau von Lexware Office), 3213 (Nachbau der KI-Anbieter) und 3214 (Nachbau der TeamViewer-API); `E2E_PORT` verschiebt sie gemeinsam.

## Projektstruktur

```
prisma/
  schema.prisma              Datenmodell
  migrations/                SQL-Migrationen (inkl. Trigger und Constraints)
  seed.ts / seed-demo.ts     Basis-Stammdaten / Demo-Daten (seed-demo-history.ts: Verlauf für die Auswertung)
src/
  app/                       Next.js: Seiten und REST-API (/api/v1, /api/auth); Kundenportal unter portal/ und api/portal/
  components/                Oberfläche (workspace, tickets, mail, customers, time, admin, ui)
  lib/                       Querschnitt: Konfiguration, DB, API-Wrapper, Fehler, Formate
  modules/                   Fachlogik je Modul (Services, Schemata)
    auth/ audit/ events/ tickets/ organizations/ contracts/ catalog/
    attachments/ time/ search/ notifications/ users/ mail/ lexware/
    ai/ knowledge/ portal/ automation/ presence/
  worker/                    Hintergrundjobs (BullMQ)
  proxy.ts                   Content-Security-Policy und Login-Umleitung
tests/
  integration/               Vitest gegen echte Datenbank
  support/                   Nachbildungen von Microsoft Graph, der Lexware-API, der TeamViewer-API, der KI-Anbieter und eines Web-Push-Dienstes für die Tests
  e2e/                       Playwright (support/: Hilfsprozess mit Graph-Nachbildung und Worker)
infra/host/                  Installation auf einem Host ohne Docker (Ubuntu 24.04): Skript, Dienste, Sicherung
infra/azure/                 Bereitstellung in Azure (Azure CLI) mit Trockenlauf-Tests
public/sw.js                 Service Worker nur für Web Push (kein Zwischenspeicher)
docs/                        Architektur, Betrieb (Docker, Host, Azure), E-Mail-Anbindung, Lexware Office, KI, Regeln und Makros, Benachrichtigungen, Auswertung, API
```

## Tastaturkürzel

`Strg+K` oder `/` Suche · `N` neues Ticket · `G T` / `G K` / `G W` / `G Z` / `G A` Tickets, Kunden, Wissen, Zeiterfassung, Auswertung · `[` `]` Ticket-Tab wechseln · `Alt+W` Tab schließen · `J` `K` `Enter` `X` in der Liste · `R` Antwort · `I` interne Notiz · `A` mir zuweisen · `T` Timer · `M` Makro · `Strg+Enter` senden · `?` Übersicht

## Stand der Prüfung

Automatisiert geprüft mit Unit-, Integrations- und End-to-End-Tests gegen PostgreSQL 16, Redis 7 und Chromium (`npm run check`, `npm run test:e2e`): alle fachlichen Abläufe der Phase 1 einschließlich Kundentrennung, Trennung öffentlich/intern, Zeiterfassung, Export und Worker – für Phase 2 Abruf, Zuordnung, Versand, Wiederaufnahme nach Abbrüchen und die Sperre für interne Notizen gegen eine Nachbildung von Microsoft Graph – und für Phase 3 Analyse, Übernahme, Prompt-Injection, Budget, Hauptschalter, KI-Regel je Kunde (null Aufrufe), Kundentrennung in Kontext und Suche, Suchindex und Kosten gegen Nachbildungen der KI-Anbieter – ebenso der Copilot (Entwurf mit Quellen, Sperren, Zod-Prüfung, Umschreiben) und die Sprachfassungen im Versand und im Kundenportal. Zusätzlich wurde der Code der Phase 1 von zwei unabhängigen Prüfläufen (Sicherheit, Qualität) durchgesehen; die Befunde sind behoben und durch `tests/integration/hardening.test.ts` abgesichert.

Nicht ausgeführt werden konnten in der Entwicklungsumgebung, in der dieses Repository entstand (was davon inzwischen im Echtbetrieb bestätigt ist, steht jeweils dabei):

- **`docker compose up` und der Image-Build** – Docker Hub war dort gesperrt, es ließen sich keine Basis-Images laden. Die Schritte des Dockerfiles sind auf Dateiebene nachgestellt (Installation nur aus den Paketdateien, Build ohne `.env`, Start von Web-App, Stammdaten und Worker allein aus den ins Image kopierten Dateien); der eigentliche Image-Build und die Compose-Dateien sind ungetestet.
- **Bereitstellung in Azure** – Azure war dort nicht erreichbar. *Inzwischen bestätigt:* Die Host-Variante betreibt seit Oktober 2026 die Produktivumgebung – Anlegen, Aktualisieren, Statusabfrage, nächtliche Sicherung, Paketarchiv für Node.js und öffentliches TLS-Zertifikat liefen gegen das echte Abonnement (siehe [docs/AZURE-VM.md](docs/AZURE-VM.md) und [docs/HOST.md](docs/HOST.md)). Die Container-Apps-Variante ist weiterhin nur gegen die Dokumentation der Azure CLI und im Trockenlauf geprüft.
- **Anmeldung gegen einen echten Entra-ID-Mandanten** – es lagen keine Zugangsdaten vor. Getestet sind Zuordnung und Berechtigung der Benutzer, Sitzungen und der Entwicklungsadapter. Das gilt ebenso für das **Kundenportal** (Anmeldung mehrerer Mandanten, Zustimmungsdialoge der Kunden): geprüft mit nachgebildeten Tokens, dem Entwicklungsadapter und auf eigenem Host `portal.localhost` ([docs/PORTAL.md](docs/PORTAL.md), Abschnitt 9).
- **E-Mail gegen ein echtes Postfach** – Microsoft Graph und die Microsoft-Anmeldung waren dort nicht erreichbar. Die Anbindung ist gegen eine Nachbildung von Graph getestet; die Befehle zum Erteilen der Berechtigung in Exchange Online sind ausschließlich gegen die Dokumentation von Microsoft geprüft. Die Einstellungen in den Installations- und Bereitstellungsskripten sind auf einem echten Ubuntu 24.04 und in den Trockenläufen geprüft. Was beim ersten Einrichten zu beobachten ist, steht in [docs/MAIL.md](docs/MAIL.md). *Inzwischen bestätigt:* Berechtigung und Abruf funktionieren mit dem echten Support-Postfach; der Versand über Microsoft Graph ist im Echtbetrieb noch nicht bestätigt.
- **Lexware Office** – die Public API war dort nicht erreichbar (kein Internetzugang). Der Abgleich ist gegen eine Nachbildung nach der Dokumentation auf developers.lexware.io getestet (Seiten, Ratenbegrenzung, 401, archivierte Kontakte); ein Lauf gegen ein echtes Lexware-Konto steht aus.
- **KI-Anbieter** – Amazon Bedrock, die Anthropic API und Azure OpenAI waren dort nicht erreichbar, Zugangsdaten lagen nicht vor. Die Anbindung ist über die echten SDKs gegen Nachbildungen der drei Dienste getestet (Anfrageformat, Signatur-Kopfzeile, Fehler, Wiederholungen); nie gegen die echten Dienste. Nicht geprüft sind damit auch die IAM-Richtlinie, die Verfügbarkeit der Modelle in den genannten Regionen und die Qualität der Analysen mit einem echten Modell ([docs/AI.md](docs/AI.md), Abschnitt 9). pgvector ist lokal mit Version 0.6.0 (Ubuntu 24.04) getestet, auf dem Produktionshost noch nicht.
- **Web Push und E-Mail an Mitarbeiter** – die Push-Dienste der Browser (Google, Apple, Mozilla, Microsoft) waren dort nicht erreichbar. Geprüft sind Verschlüsselung, VAPID-Signatur, abgemeldete Geräte und Zustellregeln gegen eine Nachbildung eines Push-Dienstes (die Nachricht wird im Test entschlüsselt) und der E-Mail-Versand mit `sendMail` gegen die Graph-Nachbildung; nicht geprüft sind echte Geräte (insbesondere iPhone mit App auf dem Home-Bildschirm) und Exchange Online ([docs/BENACHRICHTIGUNGEN.md](docs/BENACHRICHTIGUNGEN.md), Abschnitt 6).
- **`prisma migrate deploy` über die Prisma-CLI** – der Download der Prisma-Engine war dort gesperrt. Die Migrationen wurden mit der offiziellen WebAssembly-Variante derselben Engine erzeugt, angewendet und auf Abweichungen zum Schema geprüft (keine). *Inzwischen bestätigt:* Auf dem Host wendet die Prisma-CLI die Migrationen bei jedem Update an.

Diese Punkte sollten beim ersten Aufsetzen bewusst geprüft werden.
