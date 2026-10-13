# Architektur

Stand: Phase 1 (Helpdesk-Kern). Dieses Dokument beschreibt, wie die Anwendung aufgebaut ist, welche Regeln wo durchgesetzt werden und an welchen Stellen die Phasen 2–5 andocken.

## 1. Überblick

Modularer Monolith in einem Repository, zwei Prozesse aus demselben Code:

```
Browser ──► Next.js (Web)                         Worker (BullMQ)
              │  Seiten (React)                      │  wiederkehrende Jobs
              │  REST-API /api/v1 ──┐                │
              ▼                     ▼                ▼
        ┌──────────────────────────────────────────────────┐
        │ Services je Modul (src/modules/*)                │
        │ Berechtigung · Kundentrennung · Audit · Outbox   │
        └──────────────────────────────────────────────────┘
              │ Prisma                         │ Dateien
              ▼                                ▼
        PostgreSQL 16                    Dateiablage (Volume)
              ▲
              └── Redis: nur Job-Planung des Workers
```

Ein einziger Weg führt zu den Daten: **Oberfläche → REST-API → Service → Prisma**. Die Oberfläche greift nie direkt auf die Datenbank zu (per ESLint-Regel abgesichert). Dadurch gelten Berechtigungen, Kundentrennung, Audit und Ereignisse für jeden Aufrufer gleich – heute API und Worker, später E-Mail-Eingang und KI-Werkzeuge.

### Aufrufkontext

Jede Service-Funktion erhält als erstes Argument einen `Ctx` (`src/lib/context.ts`): wer handelt (Benutzer, Worker, System), mit welcher Rolle und welchem **Kundenumfang** (`all` oder eine Liste zulässiger Kunden). Services prüfen ausschließlich diesen Kontext. Ein KI-Agent wird in Phase 4 mit einem eigenen, eingeschränkten Kontext dieselben Services aufrufen.

## 2. Module

| Modul | Aufgabe | Wichtige Dateien |
|---|---|---|
| `auth` | Entra-ID-Anmeldung (OIDC, PKCE), Sitzungen, Rollen, Kundentrennung | `entra.ts`, `session.ts`, `permissions.ts` |
| `tickets` | Tickets, Nachrichten, Statusregeln, SLA, Zusammenführen, Verknüpfen, Ansichten, Filter | `service.ts`, `sla.ts`, `filters.ts`, `views.ts`, `schemas.ts` |
| `organizations` | Kunden und Ansprechpartner | `service.ts`, `schemas.ts` |
| `contracts` | Supportverträge und Sätze | `service.ts` |
| `catalog` | Kategorien, Leistungsarten, SLA-Richtlinien, Stammdaten für Formulare | `service.ts` |
| `time` | Timer, Zeitbuchungen, Rundung, Sätze, Kontingente, Freigabe, CSV-Export | `service.ts`, `rounding.ts`, `quota.ts`, `csv.ts` |
| `attachments` | Upload, Typ-Erkennung, Auslieferung, Dateiablage | `service.ts`, `storage.ts` |
| `search` | Suchindex und Volltextsuche | `service.ts` |
| `audit` | Unveränderliches Änderungsprotokoll | `audit.ts` |
| `events` | Transaktionale Outbox (fachliche Ereignisse) | `outbox.ts` |
| `notifications` | Benachrichtigungen in der Anwendung | `service.ts` |
| `users` | Benutzerverwaltung, Audit-Abfrage | `service.ts` |
| `worker` | Hintergrundjobs | `jobs.ts`, `main.ts` |

Eingabeschemata (Zod) liegen je Modul in `schemas.ts` und werden von API, Services und Oberfläche gemeinsam verwendet.

## 3. Datenmodell

```mermaid
erDiagram
  Organization ||--o{ Contact : hat
  Organization ||--o{ SupportContract : hat
  Organization ||--o{ Ticket : hat
  SupportContract }o--o| SlaPolicy : nutzt
  SupportContract ||--o{ ContractRate : "Sätze je Leistungsart"
  SlaPolicy ||--o{ SlaTarget : "Fristen je Priorität"
  Ticket }o--o| Contact : Ansprechpartner
  Ticket }o--o| SupportContract : Vertrag
  Ticket }o--o| User : Bearbeiter
  Ticket }o--o| Category : Kategorie
  Ticket ||--o{ Comment : Verlauf
  Ticket ||--o{ Attachment : Anhänge
  Ticket ||--o{ TimeEntry : Zeiten
  Ticket ||--o{ Timer : Timer
  Ticket ||--o{ TicketLink : Verknüpfungen
  Ticket }o--o{ Tag : Tags
  Comment ||--o{ Attachment : hat
  TimeEntry }o--|| ServiceType : Leistungsart
  TimeEntry }o--o| ExportBatch : "exportiert in"
  User ||--o{ Session : Sitzungen
  User ||--o{ UserOrganizationAccess : Kundenzugriff
```

Querschnittstabellen: `AuditLog`, `OutboxEvent`, `Notification`, `SearchDocument`, `TicketView`.

Geldbeträge werden in Cent, Zeiten in Minuten gespeichert. Zeitbuchungen halten den zum Buchungszeitpunkt gültigen Stundensatz als Momentaufnahme fest, damit spätere Vertragsänderungen bereits gebuchte Leistungen nicht verändern.

### Regeln und wo sie durchgesetzt werden

Fachliche Kernregeln sind doppelt abgesichert: in der Service-Schicht (mit verständlicher Fehlermeldung) **und** in der Datenbank (als letzte Instanz, auch gegen Programmierfehler und direkte Schreibzugriffe).

| Regel | Service | Datenbank |
|---|---|---|
| Ein Ticket verweist nur auf Ansprechpartner und Verträge desselben Kunden | Prüfung beim Anlegen und Ändern | Zusammengesetzte Fremdschlüssel `(contactId, organizationId)` und `(contractId, organizationId)` |
| Nachrichten, Anhänge und Zeitbuchungen gehören zum Kunden ihres Tickets | `organizationId` wird vom Ticket übernommen | Zusammengesetzter Fremdschlüssel `(ticketId, organizationId)` |
| Ein Ticket wechselt nie den Kunden | keine Funktion dafür | Trigger `Ticket_guard` |
| Die Sichtbarkeit einer Nachricht (öffentlich/intern) ist unveränderlich | keine Funktion dafür | Trigger `Comment_guard` |
| Nachrichten von Kontakten sind immer öffentlich | Zuordnung im Service | CHECK-Constraint |
| Exportierte Zeitbuchungen sind gesperrt (kein Ändern, kein Löschen) | Statusprüfung | Trigger `TimeEntry_guard` |
| Ein Exportstapel ändert sich nach dem Befüllen nicht mehr | keine Funktion dafür | Trigger `ExportBatch_guard` |
| Audit-Einträge werden nie geändert oder gelöscht | nur Einfügen | Trigger `AuditLog_immutable` |
| Höchstens ein laufender Timer je Benutzer | laufender Timer wird pausiert | Partieller Unique-Index |
| Höchstens ein Standardvertrag je Kunde, eine Standard-SLA-Richtlinie | Umschalten im Service | Partielle Unique-Indizes |

Trigger, CHECK-Constraints und partielle Indizes stehen in der Migration `20261012170100_integrity_and_search`, weil sie sich im Prisma-Schema nicht ausdrücken lassen.

### Ticketstatus

Status: Neu, Offen, Wartet auf Kunde, Zurückgestellt, Gelöst, Geschlossen. Zwischen den Status darf frei gewechselt werden – mit drei festen Regeln:

- Kein Weg zurück nach „Neu“.
- „Geschlossen“ ist endgültig: keine Änderungen und keine öffentlichen Antworten mehr; interne Notizen und Zeitbuchungen bleiben möglich. Für neue Anliegen gibt es Folgetickets mit Verknüpfung. Die Oberfläche fragt vor dem Schließen nach.
- Ein gelöstes Ticket lässt sich wieder öffnen, solange es nicht geschlossen ist.

Automatik: Zuweisung oder öffentliche Antwort macht aus „Neu“ „Offen“. Wer antwortet oder ein nicht zugewiesenes Ticket löst, übernimmt es. Eine Kundennachricht öffnet wartende, zurückgestellte und gelöste Tickets wieder. Lösen oder Schließen entfernt eine offene Wiedervorlage. Gelöste Tickets schließt der Worker nach `AUTO_CLOSE_SOLVED_AFTER_DAYS` Tagen.

### SLA

Eine Richtlinie definiert Geschäftszeiten (Zeitzone, Wochentage, Beginn/Ende) und je Priorität eine Reaktions- und eine Lösungsfrist in Geschäftsminuten. Maßgeblich ist die Richtlinie des Supportvertrags, sonst die Standard-Richtlinie. Die Berechnung (`tickets/sla.ts`) ist zeitzonen- und sommerzeitfest; ein Ende um 24:00 Uhr (durchgehende Geschäftszeit) ist zulässig.

- **Pause:** In den Status „Wartet auf Kunde“ und „Zurückgestellt“ ruht die Lösungsfrist; die pausierte Geschäftszeit wird beim Fortsetzen aufaddiert. Die Frist für die erste Reaktion ruht nicht.
- **Neuberechnung:** Prioritäts- oder Vertragswechsel berechnen die Fristen neu (ab Anlagezeitpunkt, zuzüglich pausierter Zeit).
- **Zustände:** eingehalten, läuft, gefährdet, verletzt, pausiert. „Gefährdet“ heißt: weniger als 60 Minuten bis zur Reaktionsfrist bzw. weniger als 4 Stunden bis zur Lösungsfrist (Echtzeit). Gefährdete und verletzte Fristen meldet der Worker dem Bearbeiter je einmal.
- **Fälligkeit** (`dueAt`) ist ein davon unabhängiges, manuell gesetztes Datum; der Worker meldet es beim Erreichen.

### Zeiterfassung und Abrechnung

- Zeit entsteht nur durch einen ausdrücklich gestarteten Timer oder eine manuelle Buchung. Ein geöffnetes Ticket erzeugt keine Arbeitszeit.
- Beim Stoppen eines Timers bestätigt oder korrigiert der Mitarbeiter Dauer und Tätigkeit.
- Stundensatz in dieser Reihenfolge: Vertragssatz der Leistungsart → Standardsatz des Vertrags → Standardsatz der Leistungsart → Standardsatz des Kunden. Eine abrechenbare Buchung ohne ermittelbaren Satz wird abgelehnt (kein stiller Betrag 0). Der Satz wird beim Buchen festgehalten und bleibt beim späteren Bearbeiten der Buchung erhalten.
- Abrechenbare Minuten nach Rundungsregel des Vertrags (Takt, Aufrunden oder kaufmännisch, Mindestdauer).
- Verträge gelten nur innerhalb ihrer Laufzeit: Einem Ticket lässt sich nur ein aktiver Vertrag zuordnen, dessen Laufzeit den heutigen Tag einschließt (`contracts/validity.ts`).
- Ablauf: Entwurf → Freigegeben → Exportiert. Eigene Buchungen gibt jeder selbst frei, fremde nur Administratoren; eine Freigabe nimmt zurück, wer sie erteilt hat, oder ein Administrator.
- Der Export beansprucht die freigegebenen Buchungen zuerst atomar (zwei gleichzeitige Exporte können dieselbe Buchung nicht doppelt enthalten), erzeugt dann einen nummerierten Stapel mit gespeicherter CSV-Datei und SHA-256-Prüfsumme; exportierte Buchungen und der Stapel sind danach gesperrt.
- **Kontingent im Export:** Je Buchung weist die CSV-Datei aus, wie viele Minuten das Kontingent des Vertrags deckt und welcher Betrag darüber hinausgeht. Regel: Innerhalb einer Kontingentperiode verbrauchen alle abrechenbaren Buchungen des Vertrags das Kontingent in zeitlicher Reihenfolge (Leistungsdatum, dann Erfassungszeit) – auch noch nicht freigegebene. Buchungen ohne Vertrag oder ohne Kontingent gelten vollständig als „über Kontingent“. Diese Regel ist eine fachliche Annahme und sollte vor der ersten echten Abrechnung bestätigt werden.
- Der Abrechnungsstatus des Tickets wird aus seinen Buchungen abgeleitet.

### Rechte der Rolle „Agent“ bei kaufmännischen Daten

Agenten bearbeiten Tickets, Kunden, Ansprechpartner und eigene Zeiten. Administratoren vorbehalten sind: Supportverträge und alle Stundensätze (auch der Standard-Stundensatz am Kunden), Freigabe fremder Zeitbuchungen, Abrechnungsexport, Stammdaten, Benutzer, geteilte Ansichten und das Audit-Log. Benutzer mit eingeschränktem Kundenzugriff können außerdem keine Kunden anlegen und weder Kundennummer noch E-Mail-Domains ändern, weil diese Angaben kundenübergreifend wirken.

## 4. Sicherheit

| Thema | Umsetzung |
|---|---|
| Anmeldung | Microsoft Entra ID, Authorization Code Flow mit PKCE, State und Nonce; nur der konfigurierte Mandant. Keine offene Registrierung. |
| Sitzungen | Zufälliges Token im `HttpOnly`-Cookie (`SameSite=Lax`, `Secure` bei HTTPS); in der Datenbank liegt nur der SHA-256-Hash. Gleitende Laufzeit bei Aktivität (`SESSION_TTL_HOURS`), zusätzlich eine absolute Höchstdauer ab Anmeldung (`SESSION_MAX_HOURS`), sofortiger Entzug bei Deaktivierung des Benutzers. |
| Entwicklungs-Anmeldung | Eigener, gekennzeichneter Adapter. Nur unter `npm run dev` oder – für die automatischen Tests – in einem Build mit `APP_ENV=test` und einer `APP_URL` auf `localhost`. In jeder anderen Konfiguration beendet sich der Server beim Start mit einer Fehlermeldung (`src/instrumentation.ts`). Die Route antwortet mit 404, wenn der Adapter nicht aktiv ist. |
| Rücksprungziel nach der Anmeldung | Nur Pfade innerhalb der Anwendung; geprüft durch URL-Auflösung gegen den eigenen Ursprung (keine offenen Weiterleitungen). |
| Rollen | Administrator und Agent; Berechtigungen zentral in `auth/permissions.ts`, geprüft im API-Wrapper und erneut im Service. |
| Kundentrennung | Jede Abfrage wird über den Kundenumfang des Kontexts eingeschränkt; fremde Daten verhalten sich wie „nicht vorhanden“ (404 statt 403). Zusätzlich Fremdschlüssel und Trigger in der Datenbank. |
| Öffentlich/intern | Sichtbarkeit je Nachricht, in der Datenbank unveränderlich; in der Oberfläche farblich getrennt. Der spätere E-Mail-Versand liest ausschließlich `visibility = PUBLIC`. |
| Cross-Site-Anfragen | `SameSite`-Cookies plus Ursprungsprüfung für alle schreibenden API-Aufrufe (in Produktion ausschließlich der Ursprung aus `APP_URL`). |
| Anfragegröße | JSON-Anfragen sind auf 2 MB begrenzt, Uploads auf `MAX_UPLOAD_MB`; die Grenze wird beim Lesen des Datenstroms durchgesetzt, nicht erst danach. |
| XSS | HTML aus dem Editor wird serverseitig auf eine kleine Positivliste reduziert. Zusätzlich Content-Security-Policy mit Nonce (`src/proxy.ts`): eingebettete Skripte ohne Nonce führt der Browser nicht aus. |
| Uploads | Größenlimit, Typ-Erkennung aus dem Inhalt (nicht aus Dateiname oder Browserangabe), bereinigte Dateinamen, zufällige Speicherschlüssel, Schutz gegen Pfadausbruch. Auslieferung standardmäßig als Download mit `nosniff` und eigener CSP; nur Rasterbilder dürfen eingebettet angezeigt werden. |
| CSV-Export | Zellen, die mit `= + - @` beginnen, werden entschärft (Formel-Injektion). |
| Audit | Schreibende Vorgänge an Tickets, Nachrichten, Kunden, Verträgen, Zeiten, Stammdaten und Benutzern sowie Anmeldungen (auch abgelehnte), Uploads, Downloads von Exporten und Exporte werden mit Akteur, Zeit, IP und Änderungen protokolliert; Einträge lassen sich in der Datenbank weder ändern noch löschen. Die IP stammt aus dem letzten Eintrag von `X-Forwarded-For`, also vom eigenen Reverse Proxy – sie ist nur so verlässlich wie dessen Konfiguration. |
| Geheimnisse | Ausschließlich über Umgebungsvariablen; nichts im Code, nichts in der Datenbank. Logs schwärzen Token, Cookies und Kennwörter. |

Noch nicht umgesetzt und für den Produktivbetrieb mit sensiblen Kundendaten zu entscheiden: Virenscan für Uploads (die Speicherschnittstelle ist dafür vorbereitet), konfigurierbare Aufbewahrungs- und Löschfristen (derzeit feste Aufräumfristen im Worker), Verschlüsselung der Dateiablage auf Anwendungsebene (derzeit Aufgabe des Hosts bzw. Volumes), Ratenbegrenzung der Anmeldung (bei Entra ID durch Microsoft, für die API sinnvoll am Reverse Proxy).

## 5. Ereignisse und Hintergrundjobs

Fachliche Ereignisse (`ticket.created`, `ticket.updated`, `ticket.assigned`, `ticket.status_changed`, `ticket.merged`, `comment.created`, `time_entry.created`) werden **in derselben Transaktion** wie die Änderung in die Tabelle `OutboxEvent` geschrieben. Der Worker verarbeitet sie in Reihenfolge, beansprucht jedes Ereignis atomar und wiederholt fehlgeschlagene bis zu achtmal.

| Job | Intervall | Wirkung |
|---|---|---|
| `outbox.dispatch` | 5 s | Ereignisse an Handler verteilen (Phase 1: Benachrichtigung bei Zuweisung) |
| `followups.process` | 1 min | Fällige Wiedervorlagen melden, wartende Tickets wieder öffnen |
| `due-dates.process` | 1 min | Erreichte Fälligkeitstermine einmalig melden |
| `sla.scan` | 5 min | Gefährdete und verletzte Fristen einmalig melden |
| `tickets.auto-close` | 1 h | Gelöste Tickets nach Frist schließen |
| `housekeeping` | 1 h | Verwaiste Uploads, abgelaufene Sitzungen, alte Outbox-Einträge und gelesene Benachrichtigungen entfernen |

Alle Jobs sind idempotent und als einfache Funktionen testbar (`src/worker/jobs.ts`). Die Web-Anwendung benötigt Redis nicht; fällt der Worker aus, bleiben Ereignisse in der Outbox liegen und werden nachgeholt. Redis enthält nur die Zeitpläne: Gehen sie verloren (Neustart ohne Persistenz), legt der Worker sie bei seiner minütlichen Prüfung neu an (`src/worker/schedulers.ts`).

## 6. Suche

Tabelle `SearchDocument`: ein Eintrag je Ticket und je Nachricht mit Kunde, Ticket, Sichtbarkeit, Titel und Inhalt. Ein Trigger pflegt den Volltextvektor (deutsche Wortstämme plus unveränderte Token, damit Fehlercodes und englische Begriffe gefunden werden). Abfragen kombinieren Volltext, Präfixsuche, Betreff und Ticketnummer und sind immer auf den Kundenumfang des Aufrufers beschränkt.

## 7. Entscheidungen

| Entscheidung | Begründung |
|---|---|
| REST-API statt Server Actions | Eine klar umrissene, testbare Schnittstelle, die später auch E-Mail-Eingang, KI-Werkzeuge und Integrationen nutzen. |
| Eigene Sitzungsverwaltung statt Auth-Bibliothek | Serverseitig widerrufbare Sitzungen, volle Kontrolle über Audit und Benutzerzuordnung; OIDC selbst über die zertifizierte Bibliothek `openid-client`. |
| Outbox statt direktem Einreihen in die Queue | Kein Ereignis geht verloren, wenn Redis nicht erreichbar ist; Änderung und Ereignis sind atomar. |
| Regeln zusätzlich in der Datenbank | Kundentrennung und Trennung öffentlich/intern sind zu wichtig, um nur von Anwendungscode abzuhängen – erst recht, wenn später ein KI-Agent schreibt. |
| Ticketnummern als Sequenz ab 1000 | Kurz, sprechbar am Telefon, lückenlos nachvollziehbar. |
| Ein Suchindex für alle Quellen | Volltext und (ab Phase 3) Vektoren in einer Tabelle mit einheitlichem Berechtigungsfilter. Das Datenbank-Image enthält pgvector bereits; die Erweiterung wird erst mit der Phase-3-Migration aktiviert (`CREATE EXTENSION vector`), damit Phase 1 keine ungenutzten Datenbankobjekte anlegt. |
| Lokale Dateiablage hinter Schnittstelle | Für zwei Benutzer ausreichend; Azure Blob Storage lässt sich ohne Änderung der Services ergänzen. |

## 8. Andockpunkte für die Phasen 2–5

Phase 1 nutzt die folgenden Bausteine bereits produktiv; die späteren Phasen erweitern sie, statt sie zu ersetzen.

### Phase 2 – Microsoft 365

- Neues Modul `mail` mit einem Graph-Adapter (Shared Mailbox, Delta-Abfragen, Change Notifications).
- Eingang: neue Tabellen `Mailbox`, `MailMessage` (Graph-ID, Internet-Message-ID, Conversation-ID, References – eindeutig indiziert für idempotente Synchronisation) und `MailSyncState` (Delta-Token). Eine eingehende Nachricht ruft `createTicket` bzw. `addComment` (Art „Kundennachricht“) auf; die Kundenzuordnung nutzt `Contact.email` und `Organization.domains` (beides in Phase 1 vorhanden).
- Ausgang: Handler für `comment.created` mit `visibility = PUBLIC` in der Outbox. Interne Notizen können technisch nicht versendet werden, weil der Handler sie nie erhält und die Sichtbarkeit unveränderlich ist.
- Oberfläche: Der Hinweis „E-Mail-Versand noch nicht angebunden“ im Editor entfällt; CC-Empfänger, Signaturen und Antwortvorlagen kommen hinzu.

### Phase 3 – KI-Kern

- Modul `ai` als **AI-Gateway**: Provider-Abstraktion (Anthropic Claude bevorzugt), Modellwahl, Token- und Kostenzählung je Aufruf (`AiCall`), Datenschutzregeln je Kunde (z. B. „keine externe KI-Verarbeitung“ als Feld an `Organization`), Monatskosten im Administrationsbereich.
- Intake-Pipeline als Handler für `ticket.created`: schema-validierte Ausgabe (Zod) in einer Tabelle `TicketAnalysis` (Kategorie, Priorität, Dringlichkeit, extrahierte Fakten, fehlende Informationen, Diagnose, Vorschlag, jeweils mit Begründung und Quellen). Übernahme in das Ticket über `updateTicket` – damit protokolliert und rückverfolgbar.
- Knowledge Engine: `SearchDocument` erhält eine Spalte `embedding vector(n)` mit HNSW-Index sowie weitere Quelltypen (Wissensartikel, Dokumente, PDF, Logdateien). Hybride Suche = Volltext-Rang + Vektor-Rang, weiterhin mit Kunden- und Sichtbarkeitsfilter. Neue Tabellen `KnowledgeArticle` (Entwurf → Freigegeben, Status „veraltet/widersprüchlich/unbestätigt“) und `KnowledgeSource`.
- Copilot in der rechten Spalte der Ticketansicht (dort ist der Platz vorgesehen); Antwortentwürfe landen als Entwurf im vorhandenen Editor.
- Prompt-Injection-Schutz: Inhalte aus E-Mails und Anhängen werden dem Modell ausschließlich als gekennzeichnete Daten übergeben, nie als Anweisung; Werkzeugaufrufe laufen über die Tool-Registry mit eigenem Kontext.

### Phase 4 – Agentische Funktionen

- **Tool-Registry**: Jedes Werkzeug ist ein dünner Wrapper um eine vorhandene Service-Funktion mit Zod-Schema, benötigter Berechtigung und Risikoklasse. Der Agent erhält einen eigenen `Ctx` (`actorType = AGENT_AI`) mit dem Kundenumfang des auslösenden Tickets.
- **Freigabepflicht**: Werkzeuge der Klasse „wirksam nach außen oder kaufmännisch“ (E-Mail senden, Zeit buchen, Ticket schließen, Export, Änderungen an Kundensystemen) erzeugen nur einen Vorschlag (`AgentProposal`), den ein Mensch freigibt. Die Regeln aus Abschnitt 3 gelten auch für den Agenten, weil sie in Service und Datenbank liegen.
- Proaktiver ServiceDesk: weitere Worker-Jobs (Häufungen je Kunde, wiederkehrende Fehler, fehlende Zeitbuchungen) schreiben Empfehlungen; die Auswertung über mehrere Tickets nutzt Suchindex und Audit-Log.
- Zeitbuchungsvorschläge: Grundlage sind die in Phase 1 protokollierten Aktivitäten (Audit-Log, Nachrichten, Timer) – nicht die Verweildauer auf einer Seite.

### Phase 5 – Business Integration

- Reporting auf `TimeEntry`, `ExportBatch`, `SupportContract` (Aufwände je Kunde, Kontingente, Produktivität je Leistungsart).
- SAP Business One: Schnittstelle `BillingExporter` mit zwei Implementierungen – CSV (vorhanden) und Service Layer. `Organization.customerNumber` (CardCode) und `ServiceType.code` (Artikelnummer) sind dafür bereits vorgesehen.

### Messbarer KI-Nutzen (Abschnitt 20 der Anforderung)

Phase 1 erhebt die **Vergleichsbasis des manuellen Arbeitens**: Bearbeitungszeit je Ticket (Zeitbuchungen), Zeit bis zur ersten Antwort und bis zur Lösung, Anzahl der Statuswechsel und Nachrichten (Audit-Log). Die KI-Phasen ergänzen je Vorschlag Annahme, Überarbeitung und Bewertung (`AiFeedback`) sowie Kosten je Aufruf. Das Dashboard vergleicht dann Tickets mit und ohne KI-Unterstützung auf denselben Kennzahlen.
