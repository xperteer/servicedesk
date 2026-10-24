# Architektur

Stand: Phase 3 (Helpdesk-Kern, E-Mail-Anbindung über Microsoft Graph, KI-Kern). Dieses Dokument beschreibt, wie die Anwendung aufgebaut ist, welche Regeln wo durchgesetzt werden und an welchen Stellen die Phasen 4–5 andocken. Die E-Mail-Anbindung hat einen eigenen Abschnitt (9); ihre Einrichtung und ihr Betrieb stehen in [MAIL.md](MAIL.md). Die KI-Funktionen beschreibt Abschnitt 13, Einrichtung und Datenschutz [AI.md](AI.md); das Kundenportal Abschnitt 14, Einrichtung und Betrieb [PORTAL.md](PORTAL.md); Regeln und Makros Abschnitt 15, ausführlich [AUTOMATIONEN.md](AUTOMATIONEN.md); Benachrichtigungen per Web Push und E-Mail, @Erwähnungen, Anwesenheit, Feiertage und „Später senden“ Abschnitt 16, ausführlich [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md); Auswertung, Zufriedenheitsumfrage, Kontingent-Warnung und Antwortzeit-Versprechen Abschnitt 17, ausführlich [AUSWERTUNG.md](AUSWERTUNG.md).

## 1. Überblick

Modularer Monolith in einem Repository, zwei Prozesse aus demselben Code:

```
Browser ──► Next.js (Web)                         Worker (BullMQ) ◄──► Microsoft Graph
              │  Seiten (React)                      │  wiederkehrende Jobs    (Support-Postfach,
              │  REST-API /api/v1 ──┐                │  E-Mail-Abruf, -Versand  nur wenn eingerichtet)
              │                     │                │  KI-Analysen, Index ◄──► KI-Anbieter über das
              │                     │                │                          KI-Gateway (nur wenn eingeschaltet)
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

Ein einziger Weg führt zu den Daten: **Oberfläche → REST-API → Service → Prisma**. Die Oberfläche greift nie direkt auf die Datenbank zu (per ESLint-Regel abgesichert). Dadurch gelten Berechtigungen, Kundentrennung, Audit und Ereignisse für jeden Aufrufer gleich – heute API, Worker und E-Mail-Eingang, später KI-Werkzeuge.

### Aufrufkontext

Jede Service-Funktion erhält als erstes Argument einen `Ctx` (`src/lib/context.ts`): wer handelt (Benutzer, Worker, System), mit welcher Rolle und welchem **Kundenumfang** (`all` oder eine Liste zulässiger Kunden). Services prüfen ausschließlich diesen Kontext. Ein KI-Agent wird in Phase 4 mit einem eigenen, eingeschränkten Kontext dieselben Services aufrufen.

## 2. Module

| Modul | Aufgabe | Wichtige Dateien |
|---|---|---|
| `auth` | Entra-ID-Anmeldung (OIDC, PKCE), Sitzungen, Rollen, Kundentrennung | `entra.ts`, `session.ts`, `permissions.ts` |
| `tickets` | Tickets, Nachrichten, Statusregeln, SLA mit Feiertagen, Zusammenführen, Verknüpfen, Ansichten, Filter, Papierkorb (Abschnitt 11), @Erwähnungen und „Später senden“ (Abschnitt 16) | `service.ts`, `sla.ts`, `holidays.ts`, `holiday-service.ts`, `mentions.ts`, `scheduled.ts`, `filters.ts`, `views.ts`, `schemas.ts`, `trash.ts` |
| `organizations` | Kunden und Ansprechpartner | `service.ts`, `schemas.ts` |
| `logos` | Kundenlogos: Suche auf der Website der Kunden-Domain (SSRF-geschützt), Prüfung am Inhalt, Ablage, Hochladen, Entfernen (Abschnitt 10) | `net.ts`, `image.ts`, `fetch.ts`, `service.ts` |
| `contracts` | Supportverträge und Sätze | `service.ts` |
| `catalog` | Kategorien, Leistungsarten, SLA-Richtlinien, Stammdaten für Formulare | `service.ts` |
| `time` | Timer, Zeitbuchungen, Rundung, Sätze, Kontingente und Kontingent-Warnung, Freigabe, CSV-Export | `service.ts`, `rounding.ts`, `quota.ts`, `quota-alerts.ts`, `csv.ts` |
| `attachments` | Upload, Typ-Erkennung, Auslieferung, Dateiablage | `service.ts`, `storage.ts` |
| `search` | Suchindex, Volltextsuche, hybride Suche mit Embeddings, ähnliche Tickets | `service.ts`, `hybrid.ts`, `similar.ts` |
| `audit` | Unveränderliches Änderungsprotokoll | `audit.ts` |
| `events` | Transaktionale Outbox (fachliche Ereignisse) | `outbox.ts` |
| `notifications` | Benachrichtigungen in der Anwendung, persönliche Einstellungen, Zustellung per Web Push und E-Mail an Mitarbeiter (Abschnitt 16) | `service.ts`, `preferences.ts`, `deliver.ts`, `push.ts`, `staff-mail.ts` |
| `presence` | Anwesenheit im Ticket (kurzlebig in Redis, Abschnitt 16) | `service.ts` |
| `users` | Benutzerverwaltung, Audit-Abfrage | `service.ts` |
| `mail` | E-Mail-Anbindung: Adapter für Microsoft Graph, Eingang, Versand, Weiterleitung an Dritte, manuelle Zuordnung, Postfach-Einstellungen, Antwortvorlagen (Abschnitt 9) | `graph.ts`, `inbound.ts`, `outbound.ts`, `compose.ts`, `forward.ts`, `triage.ts`, `admin.ts` |
| `lexware` | Kundenabgleich Lexware Office → ServiceDesk: Adapter für die Public API (nur lesend), Abbildung, Abgleich, Einstellungen mit verschlüsseltem API-Schlüssel (Abschnitt 12) | `client.ts`, `mapping.ts`, `sync.ts`, `admin.ts` |
| `ai` | KI-Gateway: Anbieter (Bedrock, Anthropic, Azure OpenAI), Zulässigkeit, Protokoll und Kosten, Prompts, Datensparsamkeit, Ticket-Analyse, Embeddings, Verwaltung (Abschnitt 13) | `gateway.ts`, `providers.ts`, `policy.ts`, `prompt.ts`, `analysis.ts`, `indexing.ts`, `admin.ts` |
| `knowledge` | Wissensartikel und KI-Entwurf aus einem Ticket (Abschnitt 13) | `service.ts`, `draft.ts` |
| `automation` | Regeln (Auslöser, Bedingungen, Aktionen; Ereignisse und Zeitjob), Ausführungsprotokoll, Testen, Makros (Abschnitt 15) | `schemas.ts`, `evaluate.ts`, `plan.ts`, `engine.ts`, `service.ts`, `macros.ts` |
| `portal` | Kundenportal: Anmeldung mit Geschäftskonten (mehrere Mandanten), Zuordnung zu Ansprechpartnern, eigene Sitzungen, Sichtbarkeit, Tickets und Wissen aus Kundensicht (Abschnitt 14) | `entra.ts`, `login.ts`, `session.ts`, `api.ts`, `service.ts` |
| `reports` | Auswertung: Zeiträume, Kennzahlen in SQL im Kundenumfang, Geschäftsminuten je Ticket, CSV-Export (Abschnitt 17) | `period.ts`, `service.ts`, `metrics.ts`, `csv.ts` |
| `survey` | Zufriedenheitsumfrage: Regeln, signierte Links, Text, Vormerken, Antworten (Abschnitt 17) | `policy.ts`, `token.ts`, `template.ts`, `service.ts`, `view.ts` |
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

Querschnittstabellen: `AuditLog`, `OutboxEvent`, `Notification`, `SearchDocument`, `TicketView`, `LexwareSettings` (Abschnitt 12), die Tabellen der KI `AiSettings`, `AiModelPrice`, `AiCall`, `TicketAnalysis`, `AiFeedback` und `KnowledgeArticle` (Abschnitt 13), `AutomationRule`, `AutomationRuleExecution` und `Macro` (Abschnitt 15), `UserNotificationSettings`, `PushSubscription`, `HolidaySettings`, `CustomHoliday` und `ScheduledReply` (Abschnitt 16), `SatisfactionSurvey`, `SurveySettings` und `QuotaAlert` (Abschnitt 17). Die Tabellen der E-Mail-Anbindung (`Mailbox`, `MailMessage`, `MailSyncState`, `ReplyTemplate`) zeigt Abschnitt 9.

Geldbeträge werden in Cent, Zeiten in Minuten gespeichert. Zeitbuchungen halten den zum Buchungszeitpunkt gültigen Stundensatz als Momentaufnahme fest, damit spätere Vertragsänderungen bereits gebuchte Leistungen nicht verändern.

### Regeln und wo sie durchgesetzt werden

Fachliche Kernregeln sind doppelt abgesichert: in der Service-Schicht (mit verständlicher Fehlermeldung) **und** in der Datenbank (als letzte Instanz, auch gegen Programmierfehler und direkte Schreibzugriffe).

| Regel | Service | Datenbank |
|---|---|---|
| Ein Ticket verweist nur auf Ansprechpartner und Verträge desselben Kunden | Prüfung beim Anlegen und Ändern | Zusammengesetzte Fremdschlüssel `(contactId, organizationId)` und `(contractId, organizationId)` |
| Nachrichten, Anhänge und Zeitbuchungen gehören zum Kunden ihres Tickets | `organizationId` wird vom Ticket übernommen | Zusammengesetzter Fremdschlüssel `(ticketId, organizationId)` |
| Ein Ticket wechselt nie den Kunden | keine Funktion dafür | Trigger `Ticket_guard` |
| Die Sichtbarkeit einer Nachricht (öffentlich/intern) und ihre Art (Weiterleitung) sind unveränderlich | keine Funktion dafür | Trigger `Comment_guard`; CHECK `Comment_forward_is_internal`, `Comment_forward_author` |
| Interne Notizen werden nie per E-Mail versendet; Weiterleitungen an Dritte gehen nie an den Kunden | Prüfung beim Vormerken und erneut vor dem Senden | Trigger `MailMessage_guard` (Abschnitt 9) |
| Nachrichten von Kontakten sind immer öffentlich | Zuordnung im Service | CHECK-Constraint |
| Exportierte Zeitbuchungen sind gesperrt (kein Ändern, kein Löschen) | Statusprüfung | Trigger `TimeEntry_guard` |
| Ein Exportstapel ändert sich nach dem Befüllen nicht mehr | keine Funktion dafür | Trigger `ExportBatch_guard` |
| Audit-Einträge werden nie geändert oder gelöscht | nur Einfügen | Trigger `AuditLog_immutable` |
| Handelt ein Ansprechpartner (Kundenportal), nennt der Audit-Eintrag genau ihn – und keinen Benutzer | `audit()` aus dem Kontext | CHECK `AuditLog_contact_actor` |
| Höchstens ein laufender Timer je Benutzer | laufender Timer wird pausiert | Partieller Unique-Index |
| Tickets im Papierkorb sind schreibgeschützt und überall ausgeblendet | `assertNotInTrash` bei jedem schreibenden Zugriff, `deletedAt: null` in allen Abfragen (Abschnitt 11) | CHECK `Ticket_deleted_by_requires_deleted_at` |
| Von E-Mails endgültig gelöschter Tickets bleiben nur Kennungen | Endgültiges Löschen (`trash.ts`) | CHECK `MailMessage_purged_has_no_ticket` |
| Höchstens ein Standardvertrag je Kunde, eine Standard-SLA-Richtlinie | Umschalten im Service | Partielle Unique-Indizes |
| Für Kunden mit ausgeschalteter KI-Verarbeitung gibt es keine Embeddings; Umschalten entfernt sie sofort | Gateway und Job `ai.embeddings` (Abschnitt 13) | Trigger `SearchDocument_embedding_guard`, `Organization_ai_policy` |
| Regeln lösen keine Regeln aus; jede Ausführung genau einmal | `causedByRuleId` an den Ereignissen einer Regel, Einmal-Schlüssel je Ereignis bzw. Zeitraum, Obergrenze je Ticket (Abschnitt 15) | Unique-Index `AutomationRuleExecution_dedupeKey_key` |
| Nachrichten einer Regel stammen immer vom System | `addRuleComment` | CHECK `Comment_rule_is_system` |
| Eine geplante Antwort ist bis zum Senden keine Nachricht; gesendet hat sie einen Zeitpunkt, nie „Neu“/„Geschlossen“ als Folgestatus | `scheduled.ts` (eigene Tabelle, Senden über den Nachrichtenkern) | CHECK `ScheduledReply_sent_at`, `ScheduledReply_set_status`, `ScheduledReply_email_recipients` |

Trigger, CHECK-Constraints und partielle Indizes stehen in der Migration `20261012170100_integrity_and_search`, die der E-Mail-Anbindung in `20261013160000_mail`, die des Papierkorbs in `20261015120000_ticket_trash`, die der KI in `20261017090000_ai_core`, die der Weiterleitung an Dritte in `20261018090000_forward`, die des Kundenportals in `20261019090000_customer_portal`, die der Regeln in `20261023090000_automationen`, die der Benachrichtigungen und Feiertage in `20261023200000_benachrichtigungen`, die der Auswertung und Zufriedenheitsumfrage in `20261024090000_auswertung` – weil sie sich im Prisma-Schema nicht ausdrücken lassen.

### Ticketstatus

Status: Neu, Offen, Wartet auf Kunde, Wartet auf Dritte, Zurückgestellt, Gelöst, Geschlossen. Zwischen den Status darf frei gewechselt werden – mit drei festen Regeln:

- Kein Weg zurück nach „Neu“.
- „Geschlossen“ ist endgültig: keine Änderungen und keine öffentlichen Antworten mehr; interne Notizen und Zeitbuchungen bleiben möglich. Für neue Anliegen gibt es Folgetickets mit Verknüpfung. Die Oberfläche fragt vor dem Schließen nach.
- Ein gelöstes Ticket lässt sich wieder öffnen, solange es nicht geschlossen ist.

Jeder Statuswechsel setzt `statusChangedAt` (Bezugspunkt zeitbasierter Regeln, Abschnitt 15). Automatik: Zuweisung oder öffentliche Antwort macht aus „Neu“ „Offen“. Wer antwortet oder ein nicht zugewiesenes Ticket löst, übernimmt es. Eine Kundennachricht – von Hand erfasst oder per E-Mail eingegangen – öffnet wartende, zurückgestellte und gelöste Tickets wieder. Die Antwort eines Dritten auf eine Weiterleitung öffnet nur Tickets im Status „Wartet auf Dritte“ wieder (MAIL.md, Abschnitt 6.7). Lösen oder Schließen entfernt eine offene Wiedervorlage. Gelöste Tickets schließt der Worker nach `AUTO_CLOSE_SOLVED_AFTER_DAYS` Tagen.

### SLA

Eine Richtlinie definiert Geschäftszeiten (Zeitzone, Wochentage, Beginn/Ende) und je Priorität eine Reaktions- und eine Lösungsfrist in Geschäftsminuten. Maßgeblich ist die Richtlinie des Supportvertrags, sonst die Standard-Richtlinie. Die Berechnung (`tickets/sla.ts`) ist zeitzonen- und sommerzeitfest; ein Ende um 24:00 Uhr (durchgehende Geschäftszeit) ist zulässig. **Feiertage** (gesetzlich bundesweit und je Bundesland, dazu eigene Tage; Verwaltung → SLA → Feiertage) unterbrechen die Uhr ganztägig, sofern die Richtlinie „Feiertage berücksichtigen“ hat (Abschnitt 16).

- **Pause:** In den Status „Wartet auf Kunde“, „Wartet auf Dritte“ und „Zurückgestellt“ ruht die Lösungsfrist; die pausierte Geschäftszeit wird beim Fortsetzen aufaddiert. Die Frist für die erste Reaktion ruht nicht.
- **Neuberechnung:** Prioritäts- oder Vertragswechsel berechnen die Fristen neu (ab Anlagezeitpunkt, zuzüglich pausierter Zeit); ebenso jede Änderung des Feiertagskalenders – für alle offenen Tickets im Job `sla.recompute`.
- **Zustände:** eingehalten, läuft, gefährdet, verletzt, pausiert. „Gefährdet“ heißt: weniger als 60 Minuten bis zur Reaktionsfrist bzw. weniger als 4 Stunden bis zur Lösungsfrist (Echtzeit). Gefährdete und verletzte Fristen meldet der Worker dem Bearbeiter je einmal.
- **Fälligkeit** (`dueAt`) ist ein davon unabhängiges, manuell gesetztes Datum; der Worker meldet es beim Erreichen.

### Zeiterfassung und Abrechnung

- Zeit entsteht nur durch einen ausdrücklich gestarteten Timer oder eine manuelle Buchung. Ein geöffnetes Ticket erzeugt keine Arbeitszeit – auch die Anwesenheitsanzeige („… sieht sich das Ticket an“) speichert nichts dauerhaft (Abschnitt 16).
- Beim Stoppen eines Timers bestätigt oder korrigiert der Mitarbeiter Dauer und Tätigkeit.
- Stundensatz in dieser Reihenfolge: Vertragssatz der Leistungsart → Standardsatz des Vertrags → Standardsatz der Leistungsart → Standardsatz des Kunden. Eine abrechenbare Buchung ohne ermittelbaren Satz wird abgelehnt (kein stiller Betrag 0). Der Satz wird beim Buchen festgehalten und bleibt beim späteren Bearbeiten der Buchung erhalten.
- Abrechenbare Minuten nach Rundungsregel des Vertrags (Takt, Aufrunden oder kaufmännisch, Mindestdauer).
- Verträge gelten nur innerhalb ihrer Laufzeit: Einem Ticket lässt sich nur ein aktiver Vertrag zuordnen, dessen Laufzeit den heutigen Tag einschließt (`contracts/validity.ts`).
- Ablauf: Entwurf → Freigegeben → Exportiert. Eigene Buchungen gibt jeder selbst frei, fremde nur Administratoren; eine Freigabe nimmt zurück, wer sie erteilt hat, oder ein Administrator.
- Der Export beansprucht die freigegebenen Buchungen zuerst atomar (zwei gleichzeitige Exporte können dieselbe Buchung nicht doppelt enthalten), erzeugt dann einen nummerierten Stapel mit gespeicherter CSV-Datei und SHA-256-Prüfsumme; exportierte Buchungen und der Stapel sind danach gesperrt.
- **Kontingent im Export:** Je Buchung weist die CSV-Datei aus, wie viele Minuten das Kontingent des Vertrags deckt und welcher Betrag darüber hinausgeht. Regel: Innerhalb einer Kontingentperiode verbrauchen alle abrechenbaren Buchungen des Vertrags das Kontingent in zeitlicher Reihenfolge (Leistungsdatum, dann Erfassungszeit) – auch noch nicht freigegebene. Buchungen ohne Vertrag oder ohne Kontingent gelten vollständig als „über Kontingent“. Diese Regel ist eine fachliche Annahme und sollte vor der ersten echten Abrechnung bestätigt werden.
- Der Abrechnungsstatus des Tickets wird aus seinen Buchungen abgeleitet.

### Rechte der Rolle „Agent“ bei kaufmännischen Daten

Agenten bearbeiten Tickets, Kunden, Ansprechpartner, eigene Zeiten, Wissensartikel und eigene Makros. Administratoren vorbehalten sind: Regeln und geteilte Makros (`automation.manage`), die KI-Einstellungen samt Kostenübersicht und der KI-Regel je Kunde, Supportverträge und alle Stundensätze (auch der Standard-Stundensatz am Kunden), Freigabe fremder Zeitbuchungen, Abrechnungsexport, Stammdaten, Benutzer, geteilte Ansichten, das Audit-Log und das sofortige endgültige Löschen von Tickets aus dem Papierkorb (in den Papierkorb verschieben und wiederherstellen dürfen auch Agenten). Benutzer mit eingeschränktem Kundenzugriff können außerdem keine Kunden anlegen und weder Kundennummer noch E-Mail-Domains ändern, weil diese Angaben kundenübergreifend wirken.

## 4. Sicherheit

| Thema | Umsetzung |
|---|---|
| Anmeldung | Microsoft Entra ID, Authorization Code Flow mit PKCE, State und Nonce; nur der konfigurierte Mandant. Keine offene Registrierung. Kundenportal: eigene App-Registrierung für Geschäftskonten beliebiger Mandanten, Zugang nur für freigeschaltete Ansprechpartner, Bindung an Mandant und Objekt-ID (Abschnitt 14). |
| Sitzungen | Zufälliges Token im `HttpOnly`-Cookie (`SameSite=Lax`, `Secure` bei HTTPS); in der Datenbank liegt nur der SHA-256-Hash. Gleitende Laufzeit bei Aktivität (`SESSION_TTL_HOURS`), zusätzlich eine absolute Höchstdauer ab Anmeldung (`SESSION_MAX_HOURS`), sofortiger Entzug bei Deaktivierung des Benutzers. |
| Entwicklungs-Anmeldung | Eigener, gekennzeichneter Adapter. Nur unter `npm run dev` oder – für die automatischen Tests – in einem Build mit `APP_ENV=test` und einer `APP_URL` auf `localhost`. In jeder anderen Konfiguration beendet sich der Server beim Start mit einer Fehlermeldung (`src/instrumentation.ts`). Die Route antwortet mit 404, wenn der Adapter nicht aktiv ist. |
| Rücksprungziel nach der Anmeldung | Nur Pfade innerhalb der Anwendung; geprüft durch URL-Auflösung gegen den eigenen Ursprung (keine offenen Weiterleitungen). |
| Rollen | Administrator und Agent; Berechtigungen zentral in `auth/permissions.ts`, geprüft im API-Wrapper und erneut im Service. |
| Kundentrennung | Jede Abfrage wird über den Kundenumfang des Kontexts eingeschränkt; fremde Daten verhalten sich wie „nicht vorhanden“ (404 statt 403). Zusätzlich Fremdschlüssel und Trigger in der Datenbank. |
| Öffentlich/intern | Sichtbarkeit je Nachricht, in der Datenbank unveränderlich; in der Oberfläche farblich getrennt. Per E-Mail versendet werden ausschließlich öffentliche Antworten, deren Versand ein Mitarbeiter ausdrücklich gewählt hat – abgesichert in Service, Datenbank (Trigger) und Worker (Abschnitt 9). |
| E-Mail-Inhalte | Eingehende E-Mails und ihre Anhänge gelten als nicht vertrauenswürdig: HTML wird auf die Positivliste reduziert, entfernte Inhalte werden nie geladen, Anhänge laufen durch die Upload-Verarbeitung, Kopfzeilen und Betreff entscheiden nie über Berechtigungen. Der Zugriff der App-Registrierung ist auf das eine Support-Postfach beschränkt (Einrichtung in Exchange Online, [MAIL.md](MAIL.md)). |
| Cross-Site-Anfragen | `SameSite`-Cookies plus Ursprungsprüfung für alle schreibenden API-Aufrufe (in Produktion ausschließlich der Ursprung aus `APP_URL`). |
| Anfragegröße | JSON-Anfragen sind auf 2 MB begrenzt, Uploads auf `MAX_UPLOAD_MB`; die Grenze wird beim Lesen des Datenstroms durchgesetzt, nicht erst danach. |
| XSS | HTML aus dem Editor wird serverseitig auf eine kleine Positivliste reduziert. Zusätzlich Content-Security-Policy mit Nonce (`src/proxy.ts`): eingebettete Skripte ohne Nonce führt der Browser nicht aus. |
| Uploads | Größenlimit, Typ-Erkennung aus dem Inhalt (nicht aus Dateiname oder Browserangabe), bereinigte Dateinamen, zufällige Speicherschlüssel, Schutz gegen Pfadausbruch. Auslieferung standardmäßig als Download mit `nosniff` und eigener CSP; nur Rasterbilder dürfen eingebettet angezeigt werden. |
| CSV-Export | Zellen, die mit `= + - @` beginnen, werden entschärft (Formel-Injektion). |
| Abrufe fremder Websites (Kundenlogos) | Nur `https:` auf Port 443 zu öffentlichen Domainnamen; der Server löst den Namen selbst auf, akzeptiert nur öffentliche Adressen und verbindet sich genau mit der geprüften (kein DNS-Rebinding); höchstens 3 Weiterleitungen, jede erneut geprüft; Gesamtfrist 5 s; Größen begrenzt; Bildformat aus dem Inhalt, SVG nie (Abschnitt 10). |
| KI | Nur Vorschläge, nie Aktionen; Inhalte aus Tickets und E-Mails gehen nur als gekennzeichnete JSON-Daten an das Modell (Schutz gegen Prompt-Injection), die Antwort wird mit Zod geprüft und nie ausgeführt; KI-Regel je Kunde; Kontext nur vom selben Kunden (Abschnitt 13, [AI.md](AI.md)). |
| Audit | Schreibende Vorgänge an Tickets, Nachrichten, Kunden, Verträgen, Zeiten, Stammdaten und Benutzern sowie Anmeldungen (auch abgelehnte), Uploads, Downloads von Exporten und Exporte werden mit Akteur, Zeit, IP und Änderungen protokolliert; Einträge lassen sich in der Datenbank weder ändern noch löschen. Die IP stammt aus dem letzten Eintrag von `X-Forwarded-For`, also vom eigenen Reverse Proxy – sie ist nur so verlässlich wie dessen Konfiguration. |
| Geheimnisse | Über Umgebungsvariablen; nichts im Code. Ausnahmen in der Datenbank: der API-Schlüssel für Lexware Office und die Zugangsdaten der KI-Anbieter, die ein Administrator in der Oberfläche hinterlegt – nur verschlüsselt (AES-256-GCM, Schlüssel `SETTINGS_ENCRYPTION_KEY` aus der Serverkonfiguration, `src/lib/secret-box.ts`, je Feld eigener Verwendungszweck) und nie an den Browser ausgeliefert (Abschnitte 12 und 13). Zugriffstoken für Microsoft Graph liegen nur im Arbeitsspeicher. Logs schwärzen Token, Cookies, Clientschlüssel, API-Schlüssel und Kennwörter. |

Noch nicht umgesetzt und für den Produktivbetrieb mit sensiblen Kundendaten zu entscheiden: Virenscan für Uploads (die Speicherschnittstelle ist dafür vorbereitet), konfigurierbare Aufbewahrungs- und Löschfristen (derzeit feste Aufräumfristen im Worker), Verschlüsselung der Dateiablage auf Anwendungsebene (derzeit Aufgabe des Hosts bzw. Volumes), Ratenbegrenzung der Anmeldung im Arbeitsbereich (bei Entra ID durch Microsoft, für die API sinnvoll am Reverse Proxy; die Anmeldung im Kundenportal begrenzt die Anwendung selbst, Abschnitt 14).

## 5. Ereignisse und Hintergrundjobs

Fachliche Ereignisse (`ticket.created`, `ticket.updated`, `ticket.assigned`, `ticket.status_changed`, `ticket.merged`, `comment.created`, `time_entry.created`, `mail.queued`) werden **in derselben Transaktion** wie die Änderung in die Tabelle `OutboxEvent` geschrieben. Der Worker verarbeitet sie in Reihenfolge, beansprucht jedes Ereignis atomar und wiederholt fehlgeschlagene bis zu achtmal.

| Job | Intervall | Wirkung |
|---|---|---|
| `outbox.dispatch` | 5 s | Ereignisse an Handler verteilen: Benachrichtigung bei Zuweisung; E-Mail zu einer eben gespeicherten öffentlichen Antwort sofort senden; KI-Analyse eines neuen Tickets vormerken; Zufriedenheitsumfrage bei „Gelöst“ vormerken (Abschnitt 17); Regeln zu „Ticket erstellt“, „Ticket aktualisiert“ und Kundennachrichten ausführen (nicht zu Ereignissen, die eine Regel ausgelöst hat; Abschnitt 15) |
| `notifications.deliver` | 10 s | Benachrichtigungen per Web Push und E-Mail an Mitarbeiter zustellen – mit Prüfung von Zugriff und Ruhezeit beim Senden (Abschnitt 16) |
| `replies.scheduled` | 30 s | „Später senden“: fällige geplante Antworten im Namen des Verfassers senden bzw. pausieren (Abschnitt 16) |
| `sla.recompute` | 1 min | Nach Änderungen am Feiertagskalender die SLA-Fristen offener Tickets neu berechnen |
| KI-Analysen (eigene Schleife, kein BullMQ-Job) | 3 s | Vorgemerkte Analysen übernehmen und ausführen, höchstens zwei gleichzeitig – neben der Job-Queue, damit langsame KI-Aufrufe keinen anderen Job aufhalten (Abschnitt 13) |
| `ai.embeddings` | 1 min | Vorgemerkte Tickets und Wissensartikel einbetten (Azure OpenAI); ausgeschaltet, nicht eingerichtet oder Budget erreicht: ohne Wirkung (Abschnitt 13) |
| `mail.sync` | `MAIL_SYNC_INTERVAL_SECONDS` (Standard 60 s) | Posteingang des Support-Postfachs abgleichen und E-Mails übernehmen (Abschnitt 9); ohne eingerichtetes Postfach ohne Wirkung |
| `mail.send` | 1 min | Vorgemerkte E-Mails senden, Fehlversuche wiederholen (Abschnitt 9); ohne eingerichtetes Postfach ohne Wirkung |
| `followups.process` | 1 min | Fällige Wiedervorlagen melden, wartende Tickets wieder öffnen |
| `due-dates.process` | 1 min | Erreichte Fälligkeitstermine einmalig melden |
| `sla.scan` | 5 min | Gefährdete und verletzte Fristen einmalig melden |
| `rules.time` | 5 min | Regeln „Zeit seit … überschritten“: je Regel, Ticket und Zeitraum höchstens einmal (Datenbanksperre, Abschnitt 15) |
| `tickets.auto-close` | 1 h | Gelöste Tickets nach Frist schließen |
| `tickets.purge-trash` | 1 h | Tickets, die länger als `TICKET_TRASH_RETENTION_DAYS` (Standard 30) im Papierkorb liegen, endgültig löschen (Abschnitt 11) |
| `logos.fetch` | 2 min | Kundenlogos suchen: angeforderte Suchen (neue Domain) und – höchstens alle 7 Tage – Kunden ohne Logo; je Lauf höchstens 5 Kunden und 20 s (Abschnitt 10) |
| `lexware.sync` | 1 h | Kunden und Ansprechpartner aus Lexware Office übernehmen (Abschnitt 12); ausgeschaltet oder ohne API-Schlüssel ohne Wirkung |
| `reports.metrics` | 5 min | Erstreaktions- und Lösungszeit in Geschäftsminuten am Ticket nachtragen (Abschnitt 17) |
| `quota.alerts` | 15 min | Kontingent-Warnung bei 80 % und 100 % – je Vertrag, Periode und Schwelle einmal (Abschnitt 17) |
| `housekeeping` | 1 h | Verwaiste Uploads, abgelaufene Sitzungen, alte Outbox-Einträge und gelesene Benachrichtigungen entfernen; hängen gebliebene KI-Analysen als fehlgeschlagen markieren |

Alle Jobs sind idempotent und als einfache Funktionen testbar (`src/worker/jobs.ts`). Die Web-Anwendung benötigt Redis nur für die Anwesenheitsanzeige im Ticket – ohne Redis entfällt nur diese Anzeige; fällt der Worker aus, bleiben Ereignisse in der Outbox liegen und werden nachgeholt. Redis enthält nur die Zeitpläne: Gehen sie verloren (Neustart ohne Persistenz), legt der Worker sie bei seiner minütlichen Prüfung neu an (`src/worker/schedulers.ts`); ein in den Einstellungen geändertes Intervall übernimmt er dabei.

## 6. Suche

Tabelle `SearchDocument`: ein Eintrag je Ticket, je Nachricht und (seit Phase 3) je Wissensartikel mit Kunde, Ticket, Sichtbarkeit, Titel und Inhalt. Ein Trigger pflegt den Volltextvektor (deutsche Wortstämme plus unveränderte Token, damit Fehlercodes und englische Begriffe gefunden werden). Abfragen kombinieren Volltext, Präfixsuche, Betreff und Ticketnummer und sind immer auf den Kundenumfang des Aufrufers beschränkt.

Seit Phase 3 tragen die Einträge von Tickets und Wissensartikeln zusätzlich ein **Embedding** (`vector(1536)`, pgvector, HNSW-Index für den Kosinus-Abstand). Die **hybride Suche** (`search/hybrid.ts`) führt Volltext-Rang und Vektor-Rang mit Reciprocal Rank Fusion zusammen – unter demselben Berechtigungsfilter im SQL (Tickets: nicht im Papierkorb, nicht zusammengeführt, Kunde im Kundenumfang; Artikel: allgemein oder Kunde im Kundenumfang). Einzelheiten in Abschnitt 13.

## 7. Entscheidungen

| Entscheidung | Begründung |
|---|---|
| REST-API statt Server Actions | Eine klar umrissene, testbare Schnittstelle, die später auch E-Mail-Eingang, KI-Werkzeuge und Integrationen nutzen. |
| Eigene Sitzungsverwaltung statt Auth-Bibliothek | Serverseitig widerrufbare Sitzungen, volle Kontrolle über Audit und Benutzerzuordnung; OIDC selbst über die zertifizierte Bibliothek `openid-client`. |
| Outbox statt direktem Einreihen in die Queue | Kein Ereignis geht verloren, wenn Redis nicht erreichbar ist; Änderung und Ereignis sind atomar. |
| Regeln zusätzlich in der Datenbank | Kundentrennung und Trennung öffentlich/intern sind zu wichtig, um nur von Anwendungscode abzuhängen – erst recht, wenn später ein KI-Agent schreibt. |
| Ticketnummern als Sequenz ab 1000 | Kurz, sprechbar am Telefon, lückenlos nachvollziehbar. |
| Ein Suchindex für alle Quellen | Volltext und Vektoren in einer Tabelle mit einheitlichem Berechtigungsfilter. Die Erweiterung pgvector aktiviert die Phase-3-Migration (`CREATE EXTENSION IF NOT EXISTS vector`); auf dem Host legt sie die Installation als Superuser vorab an (Abschnitt 13). |
| Lokale Dateiablage hinter Schnittstelle | Für zwei Benutzer ausreichend; Azure Blob Storage lässt sich ohne Änderung der Services ergänzen. |

## 8. Andockpunkte für die Phasen 2–5

Die Phasen 1, 2 und 3 sind umgesetzt. Die späteren Phasen erweitern die vorhandenen Bausteine, statt sie zu ersetzen.

### Phase 2 – Microsoft 365 (umgesetzt)

Die E-Mail-Anbindung ist als Modul `mail` umgesetzt und in Abschnitt 9 beschrieben. Sie nutzt die Bausteine aus Phase 1 so, wie es hier vorgesehen war: Eingehende E-Mails rufen `createTicket` bzw. den gemeinsamen Kern für Nachrichten auf (Art „Kundennachricht“), die Kundenzuordnung stützt sich auf `Contact.email` und `Organization.domains`, und Anhänge laufen durch die Upload-Verarbeitung. Gegenüber dem ursprünglichen Plan hat sich geändert:

- **Abruf statt Benachrichtigung:** Der Posteingang wird per Delta-Abfrage im Minutentakt abgeglichen. Change Notifications von Microsoft Graph werden nicht verwendet – sie setzen einen Eingang voraus, den Microsoft aus dem Internet erreichen kann, und kämen ohne ergänzenden Abgleich nicht aus.
- **Vormerken in der Transaktion der Antwort statt reiner Outbox-Handler:** Die ausgehende E-Mail wird zusammen mit der öffentlichen Antwort gespeichert (Empfänger, Betreff und Inhalt so, wie der Mitarbeiter sie bestätigt hat). Das Outbox-Ereignis `comment.created` stößt nur noch den sofortigen Versand an. Dass interne Notizen nicht versendet werden können, sichert zusätzlich ein Trigger in der Datenbank.
- **Oberfläche:** Der Antwort-Editor zeigt vor dem Senden Empfänger, CC, Betreff und Signatur und benennt die Schaltfläche nach dem, was geschieht („Antwort senden“ bzw. „Antwort dokumentieren“); Antwortvorlagen fügt das Menü „Vorlage“ ein. Im Verlauf stehen der Stand des Versands (mit „Erneut senden“) und „Original anzeigen“. Der Arbeitsbereich „E-Mail-Eingang“ (`/mail`) bündelt nicht zugeordnete, aussortierte und fehlgeschlagene E-Mails sowie den Ausgang; „Verwaltung“ → „E-Mail“ zeigt den Zustand des Postfachs mit Verbindungstest und Pause und pflegt Signatur und Antwortvorlagen. Die Oberfläche (`src/components/mail`, `src/lib/client/mail.ts`) nutzt ausschließlich die REST-API; E-Mail-Inhalte stellt sie nur in der vom Server bereinigten Form dar.

### Phase 3 – KI-Kern (umgesetzt)

Umgesetzt wie geplant als Module `ai` und `knowledge` (Abschnitt 13, [AI.md](AI.md)) – mit diesen Abweichungen bzw. Konkretisierungen:

- **Anbieter frei wählbar:** Claude über Amazon Bedrock (EU-Inferenzprofil) oder die Anthropic API oder ein GPT-Modell über Azure OpenAI (Chat-Deployment „Data Zone Standard“ EU, v1-API); Embeddings über Azure OpenAI in einer EU-Region. Preise pflegen Administratoren selbst (keine eingebaute Preisliste), dazu ein optionales Monatsbudget, das alle KI-Aufrufe anhält.
- **Analyse nicht im Outbox-Handler:** `ticket.created` merkt die Analyse nur vor; ausgeführt wird sie in einer eigenen Schleife des Workers, damit ein langsamer KI-Aufruf weder die Outbox noch den E-Mail-Versand aufhält.
- **Kontext nur vom selben Kunden:** Die Analyse erhält ähnliche gelöste Tickets ausschließlich desselben Kunden und freigegebene Wissensartikel (allgemein oder des Kunden); die Ähnlichkeitssuche in der Oberfläche darf alle Kunden im Kundenumfang des Benutzers zeigen.
- **Embedding je Ticket statt je Nachricht:** Tickets als Ganzes (Betreff und öffentliche Nachrichten, ohne interne Notizen) und Wissensartikel; Nachrichten einzeln nur im Volltext. `KnowledgeSource`, Dokumente, PDF und Logdateien folgen später.
- **Copilot** (Antwortentwürfe) ist noch nicht umgesetzt; die Rückfragen der Analyse lassen sich aber schon als Entwurf in den Editor übernehmen.

Ursprünglicher Plan:

- Modul `ai` als **AI-Gateway**: Provider-Abstraktion (Anthropic Claude bevorzugt), Modellwahl, Token- und Kostenzählung je Aufruf (`AiCall`), Datenschutzregeln je Kunde (z. B. „keine externe KI-Verarbeitung“ als Feld an `Organization`), Monatskosten im Administrationsbereich.
- Intake-Pipeline als Handler für `ticket.created`: schema-validierte Ausgabe (Zod) in einer Tabelle `TicketAnalysis` (Kategorie, Priorität, Dringlichkeit, extrahierte Fakten, fehlende Informationen, Diagnose, Vorschlag, jeweils mit Begründung und Quellen). Übernahme in das Ticket über `updateTicket` – damit protokolliert und rückverfolgbar.
- Knowledge Engine: `SearchDocument` erhält eine Spalte `embedding vector(n)` mit HNSW-Index sowie weitere Quelltypen (Wissensartikel, Dokumente, PDF, Logdateien). Hybride Suche = Volltext-Rang + Vektor-Rang, weiterhin mit Kunden- und Sichtbarkeitsfilter. Neue Tabellen `KnowledgeArticle` (Entwurf → Freigegeben, Status „veraltet/widersprüchlich/unbestätigt“) und `KnowledgeSource`.
- Copilot in der rechten Spalte der Ticketansicht (dort ist der Platz vorgesehen); Antwortentwürfe landen als Entwurf im vorhandenen Editor.
- Prompt-Injection-Schutz: Inhalte aus E-Mails und Anhängen werden dem Modell ausschließlich als gekennzeichnete Daten übergeben, nie als Anweisung; Werkzeugaufrufe laufen über die Tool-Registry mit eigenem Kontext.

### Phase 4 – Agentische Funktionen

- **Copilot (umgesetzt):** „Entwurf mit KI“ und „Umschreiben“ im Antwort-Editor (`src/modules/ai/copilot.ts`) laufen über dasselbe Gateway wie die Analyse (Sperren, Budget, Protokoll, Zwecke `COPILOT_DRAFT`/`COPILOT_REWRITE`) und nutzen deren Kontextsuche. Ergebnis ist ausschließlich Text im Editor – gesendet wird über den gewohnten Weg einer Antwort. Einzelheiten: [AI.md](AI.md), Abschnitt 3.3.
- **Sprachen (umgesetzt):** Die Kundenkommunikation kennt Deutsch und Englisch (`src/lib/language.ts`, `src/modules/mail/language.ts`); das Kundenportal hat ein eigenes Wörterbuch (`src/lib/i18n/portal.ts`). Die Oberfläche der Mitarbeiter bleibt deutsch ([MAIL.md](MAIL.md), Abschnitt 6.10).

- **Tool-Registry**: Jedes Werkzeug ist ein dünner Wrapper um eine vorhandene Service-Funktion mit Zod-Schema, benötigter Berechtigung und Risikoklasse. Der Agent erhält einen eigenen `Ctx` (`actorType = AGENT_AI`) mit dem Kundenumfang des auslösenden Tickets.
- **Freigabepflicht**: Werkzeuge der Klasse „wirksam nach außen oder kaufmännisch“ (E-Mail senden, Zeit buchen, Ticket schließen, Export, Änderungen an Kundensystemen) erzeugen nur einen Vorschlag (`AgentProposal`), den ein Mensch freigibt. Die Regeln aus Abschnitt 3 gelten auch für den Agenten, weil sie in Service und Datenbank liegen.
- Proaktiver ServiceDesk: weitere Worker-Jobs (Häufungen je Kunde, wiederkehrende Fehler, fehlende Zeitbuchungen) schreiben Empfehlungen; die Auswertung über mehrere Tickets nutzt Suchindex und Audit-Log.
- Zeitbuchungsvorschläge: Grundlage sind die in Phase 1 protokollierten Aktivitäten (Audit-Log, Nachrichten, Timer) – nicht die Verweildauer auf einer Seite.

### Phase 5 – Business Integration

- Reporting auf `TimeEntry`, `ExportBatch`, `SupportContract` (Aufwände je Kunde, Kontingente, Produktivität je Leistungsart) – **umgesetzt** als Auswertung (Abschnitt 17): Aufwand je Kunde und Leistungsart, Kontingente der laufenden Periode mit Warnung, dazu Kennzahlen zu Tickets und Zufriedenheit. Offen: Auswertung über `ExportBatch` (abgerechnete Beträge).
- SAP Business One: Schnittstelle `BillingExporter` mit zwei Implementierungen – CSV (vorhanden) und Service Layer. `Organization.customerNumber` (CardCode) und `ServiceType.code` (Artikelnummer) sind dafür bereits vorgesehen.

### Messbarer KI-Nutzen (Abschnitt 20 der Anforderung)

Phase 1 erhebt die **Vergleichsbasis des manuellen Arbeitens**: Bearbeitungszeit je Ticket (Zeitbuchungen), Zeit bis zur ersten Antwort und bis zur Lösung, Anzahl der Statuswechsel und Nachrichten (Audit-Log). Die KI-Phasen ergänzen je Vorschlag Annahme, Überarbeitung und Bewertung (`AiFeedback`) sowie Kosten je Aufruf. Die Auswertung (Abschnitt 17, Karte „KI-Nutzen“) vergleicht Tickets mit und ohne übernommene Analyse bei Erstreaktions- und Lösungszeit (Median in Geschäftszeit) und zeigt Analysen, Übernahmen und Rückmeldungen. Noch nicht: Bearbeitungszeit (Zeitbuchungen) je Gruppe und Kosten je gespartem Aufwand.

## 9. E-Mail-Anbindung (Phase 2)

Das Modul `src/modules/mail` bindet ein gemeinsames Support-Postfach in Exchange Online an. Es spricht Microsoft Graph ohne angemeldeten Benutzer an (Client-Credentials der App-Registrierung) und ist vollständig ausgeschaltet, solange `MAIL_MAILBOX` nicht gesetzt ist: Die Jobs tun dann nichts, die API meldet `enabled: false`, Graph wird nie aufgerufen. Eingang und Versand laufen im Worker; die Web-Anwendung ruft Graph nur für den Verbindungstest und bei der manuellen Bearbeitung einer E-Mail auf (zuordnen oder erneut verarbeiten: Nachricht und Anhänge holen).

| Datei | Aufgabe |
|---|---|
| `graph.ts` | Adapter für Microsoft Graph: Token (im Arbeitsspeicher, kurz vor Ablauf erneuert), jede Anfrage mit `Prefer: IdType="ImmutableId"`, begrenzte Wiederholung bei Drosselung und Ausfällen (`Retry-After`), einmalige Erneuerung des Tokens bei 401, deutsche Fehlermeldungen (`GraphError`) |
| `inbound.ts` | Abgleich des Posteingangs, Klassifikation, Übernahme in Tickets, Unzustellbarkeitsberichte |
| `headers.ts`, `subject.ts`, `addresses.ts`, `content.ts` | Erkennen automatischer Nachrichten, Ticketkennung im Betreff, Adressen und öffentliche E-Mail-Domains, Bereinigen und Begrenzen des Inhalts |
| `compose.ts` | Empfänger prüfen, Betreff und Signatur bilden, E-Mail in der Transaktion der Antwort vormerken |
| `forward.ts`, `forward-targets.ts` | Weiterleitung an Dritte: Empfänger (nie der Kunde), Zitate, Anhänge und Betreff „WG: … [SD-…]“, Vormerken; Angaben für den Editor; Weiterleitungsziele |
| `acknowledgement.ts` | Eingangsbestätigung für neue Tickets aus E-Mails: Text mit Platzhaltern, Begrenzung je Adresse, Vormerken in der Transaktion des Eingangs |
| `outbound.ts` | Versand als wiederaufsetzbare Zustandsmaschine, erneutes Senden |
| `triage.ts` | Manuelle Bearbeitung: zuordnen, aussortieren, erneut verarbeiten |
| `admin.ts`, `mailbox.ts`, `templates.ts` | Zustand, Postfach-Einstellungen (Anzeigename, Signatur, Pause), Verbindungstest, Antwortvorlagen |

### Datenmodell

```mermaid
erDiagram
  Mailbox ||--o{ MailMessage : "E-Mails"
  Mailbox ||--o{ MailSyncState : "Stand je Ordner"
  Organization ||--o{ MailMessage : Kunde
  Ticket ||--o{ MailMessage : "E-Mails des Tickets"
  Comment ||--o| MailMessage : "höchstens eine"
  MailMessage ||--o{ Notification : "ohne Zuordnung"
  User ||--o{ ReplyTemplate : "angelegt von"
```

| Tabelle | Inhalt |
|---|---|
| `Mailbox` | Das angebundene Postfach: Adresse (eindeutig, klein geschrieben), Anzeigename, `isActive` (Pause durch einen Administrator), `syncFromAt` (Stichtag: ältere E-Mails werden nie importiert; gesetzt beim ersten Anlegen), Signatur, Eingangsbestätigung (`acknowledgementEnabled`, `acknowledgementHtml`), Stand des Abrufs (`lastSyncAt`, `lastSyncError`, `lastSyncErrorAt`) |
| `MailSyncState` | Je Postfach und Ordner die Fortsetzungsadresse der Delta-Abfrage |
| `MailMessage` | Jede ein- oder ausgehende E-Mail: Richtung, Status mit Grund, Kennungen (unveränderliche Graph-ID, Message-ID, Unterhaltung, `In-Reply-To`, `References`), Absender, Empfänger, Betreff, bereinigter Inhalt (HTML und Text), Auswahl der Kopfzeilen, Zeitpunkte, Zuordnung (Kunde, Ticket, Nachricht), der Stand von Wiederholungen (`attempts`, `lastError`, `nextAttemptAt`, `sendRequestedAt`) und `isAcknowledgement` (automatische Eingangsbestätigung) |
| `ReplyTemplate` | Antwortvorlagen (Stammdaten) |
| `ForwardTarget` | Weiterleitungsziele (Name → Adresse) für Weiterleitungen an Dritte |
| Erweiterungen | `Ticket.ccEmails` (CC-Vorgabe für Antworten), `Notification.mailMessageId` und vier weitere Benachrichtigungsarten (`TICKET_CREATED_BY_EMAIL`, `CUSTOMER_REPLY`, `MAIL_UNASSIGNED`, `MAIL_DELIVERY_FAILED`); für Weiterleitungen `Comment.forward` (`FORWARD`, `FORWARD_REPLY`), `AuthorType.THIRD_PARTY`, `MailMessage.isForward` und `forwardAttachmentIds`, `NotificationType.FORWARD_REPLY`, Status `WAITING_THIRD_PARTY` |

Eine eingegangene E-Mail hängt an der Nachricht (`Comment`), die aus ihr entstand; eine ausgehende an der öffentlichen Antwort, zu der sie gehört. Der Verlauf eines Tickets bleibt damit die Liste seiner Nachrichten – die E-Mail ist deren Transportbeleg.

### Eingang

```
Job mail.sync (Datenbanksperre: nie zwei Läufe gleichzeitig)
  1. Fehlgeschlagene Übernahmen wiederholen, deren Wartezeit abgelaufen ist
  2. Delta-Abfrage des Posteingangs: Seiten sammeln
       Kandidaten = nicht gelöscht, kein Entwurf, eingegangen ab dem Stichtag – älteste zuerst
  3. Je Kandidat, in eigener Transaktion:
       bereits gespeichert (Graph-ID oder Message-ID)? ──ja──► überspringen
       Nachricht vollständig laden ──► klassifizieren ──► speichern
  4. Erst danach die Fortsetzungsadresse speichern und lastSyncAt setzen
     (bricht der Lauf vorher ab, beginnt der nächste an derselben Stelle)

Klassifikation einer Nachricht
  kein gültiger Absender ──────────────────────────────────────────────► IGNORED
  eigene Nachricht (Absender = Postfach oder eigene Kennzeichnung) ────► IGNORED
  automatische Nachricht
     ├─ Unzustellbarkeitsbericht zu einer gesendeten E-Mail ───────────► diese: FAILED, interne Notiz,
     │                                                                    Benachrichtigung; Bericht: IGNORED
     └─ sonst (Abwesenheit, Newsletter, Systemabsender …) ─────────────► IGNORED
  gehört zu einem Ticket?
     (a) In-Reply-To/References nennen eine E-Mail des Tickets          – unabhängig vom Absender
     (b) Ticketkennung im Betreff  UND  Absender gehört zum Kunden des Tickets
     (c) dieselbe Unterhaltung     UND  Absender gehört zum Kunden des Tickets
     ├─ Ticket zusammengeführt ──► weiter mit dem Zielticket
     ├─ Ticket geschlossen ──────► neues, verknüpftes Ticket ──────────► PROCESSED
     └─ sonst ───────────────────► Kundennachricht im Ticket ──────────► PROCESSED
  kein Ticket
     ├─ Absender zugeordnet (Ansprechpartner, sonst Kundendomain) ─────► neues Ticket, PROCESSED
     └─ nicht zugeordnet ──────────────────────────────────────────────► UNASSIGNED, Benachrichtigung
  Fehler bei der Verarbeitung ─────────────────────────────────────────► FAILED, neuer Versuch nach
                                                                          2, 10, 30, 120 Minuten (höchstens 5)
```

Zustände einer eingegangenen E-Mail:

```
            ┌─► PROCESSED   (in einem Ticket; Endzustand)
 (Abruf) ───┼─► UNASSIGNED ──zuordnen────────────► PROCESSED
            │        └───────aussortieren────────► IGNORED
            ├─► IGNORED ─────erneut verarbeiten──► Klassifikation ohne Prüfung auf automatische Nachrichten
            └─► FAILED ──────Wiederholung durch den Worker oder „erneut verarbeiten“ ──► Klassifikation
```

Die Übernahme ruft dieselben Services auf wie die manuelle Erfassung (`createTicket` bzw. den Kern für Nachrichten): Statusregeln, SLA, Suchindex, Audit und Ereignisse gelten unverändert. Handelnder ist der Worker-Kontext, bei manueller Zuordnung der Mitarbeiter. In ein bestehendes Ticket kommt nur der neue Teil der E-Mail (`uniqueBody`), in ein neues die ganze Nachricht; das bereinigte Original liegt in `MailMessage.bodyHtml`. Anhänge durchlaufen die Upload-Verarbeitung; nicht übernommene Anhänge (zu groß, nicht unterstützt, nicht ladbar) führen zu einem sichtbaren Hinweis in der Nachricht, nie zum Scheitern der E-Mail. Im Postfach wird nichts gelöscht oder verschoben; übernommene E-Mails werden als gelesen markiert.

### Versand

```
Öffentliche Antwort mit gewähltem Versand
  └─ eine Transaktion: Comment (PUBLIC) + MailMessage (QUEUED: Empfänger, Betreff, Text mit Signatur)
                       + Ticket.ccEmails + Outbox-Ereignis comment.created

Neues Ticket aus einer E-Mail, Eingangsbestätigung eingeschaltet (acknowledgement.ts)
  └─ in der Transaktion, die das Ticket anlegt: Comment (PUBLIC, authorType SYSTEM, nicht im Suchindex)
                       + MailMessage (QUEUED, isAcknowledgement, nur an den Absender, ohne Signatur)
                       + Outbox-Ereignis mail.queued

Weiterleitung an Dritte (forward.ts, MAIL.md Abschnitt 6.7)
  └─ eine Transaktion: Comment (INTERNAL, forward = FORWARD) + MailMessage (QUEUED, isForward, nur an die
                       bestätigten Empfänger – nie an Adressen des Kunden; Zitate und gewählte Anhänge des Tickets)
                       + Audit ticket.forward + Outbox-Ereignis mail.queued
     keine Änderung an erster Antwort, letzter Antwort, SLA-Fristen oder Bearbeiter; optional Status WAITING_THIRD_PARTY
     Versand als neuer Entwurf (eigener Verlauf), Anhänge aus forwardAttachmentIds (beim Senden erneut auf das Ticket geprüft)
     höchstens eine je Adresse in 60 Minuten (sonst interne Systemnotiz); keine Änderung an Status, SLA,
     erster Antwort oder Bearbeiter; die E-Mail trägt zusätzlich X-Auto-Response-Suppress: All

outbox.dispatch (5 s) ──► sofortiger Versand dieser einen E-Mail ─┐
Job mail.send (1 min) ──► alle fälligen E-Mails ──────────────────┴─► Zustandsmaschine (Datenbanksperre)

 QUEUED ──Entwurf im Postfach anlegen──────────────────────────────► SENDING   (Graph-ID sofort gespeichert)
            Antwortentwurf auf die jüngste E-Mail des Tickets,
            sonst neuer Entwurf
 SENDING ─Betreff, Text, Empfänger ausdrücklich setzen;
          vorhandene Anhänge entfernen, Anhänge der Antwort anfügen
          (unter 3 MB direkt, sonst Upload-Sitzung);
          Sendeanforderung festhalten; Entwurf senden ─────────────► SENT
 SENT ────Nachbereitung: Message-ID, Unterhaltung und Sendezeit nachtragen (wiederholt bis zu 24 Stunden)

 Fehler   vorübergehend ──► neuer Versuch nach 1, 5, 15, 60 Minuten; nach dem 5. Fehlversuch ──► FAILED
          endgültig (Anfrage abgelehnt, kein Zugriff, zu groß) ───────────────────────────────► FAILED
          FAILED: Benachrichtigung an den Verfasser, Eintrag im Audit-Log
 FAILED ──„erneut senden“ durch einen Mitarbeiter ─────────────────► QUEUED
 SENT ────Unzustellbarkeitsbericht geht ein ───────────────────────► FAILED („Unzustellbar: …“)

 Wiederaufnahme nach einem Abbruch (Graph-ID bekannt): zuerst den Zustand im Postfach klären
   Nachricht ist kein Entwurf mehr ──► bereits gesendet: nur festhalten, nie ein zweites Mal senden
   Entwurf ist noch vorhanden ───────► denselben Entwurf weiterverwenden
   Nachricht nicht auffindbar
     ├─ ohne Sendeanforderung ───────► neuer Entwurf
     └─ mit Sendeanforderung ────────► bis zu 15 Minuten warten, dann FAILED mit der Bitte um Prüfung
                                        (im Zweifel kein erneutes Senden)
```

Gesendet wird ein Entwurf statt eines einzelnen Sendeaufrufs, weil sich so jeder Schritt festhalten und nach einem Absturz am Zustand der Nachricht im Postfach ablesen lässt, ob bereits gesendet wurde. Die unveränderliche Kennung bleibt dabei dieselbe, wenn der Entwurf nach dem Senden in „Gesendete Elemente“ wandert.

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Interne Notizen können nicht per E-Mail versendet werden | Der Kern für Nachrichten lehnt den Versand für alles außer öffentlichen Antworten ab; das Vormerken prüft die Sichtbarkeit; der Worker prüft vor dem Senden erneut | Trigger `MailMessage_guard`: Eine ausgehende E-Mail braucht eine Nachricht mit `visibility = PUBLIC` desselben Tickets. Weil die Sichtbarkeit unveränderlich ist (`Comment_guard`), kann aus einer zulässigen Zuordnung keine unzulässige werden |
| Eine Weiterleitung an Dritte ist die einzige ausgehende E-Mail zu einer internen Nachricht – und geht nie an den Kunden | `forwardTicket` erzeugt eine eigene Nachrichtenart (`Comment.forward = FORWARD`); `queueForwardMail` lehnt Ansprechpartner- und Domain-Adressen des Kunden ab; Zitate nur aus öffentlichen Nachrichten, Anhänge nur des Tickets; der Worker sendet nur, wenn die Nachricht eine Weiterleitung ist | Trigger `MailMessage_guard`: `isForward` verlangt eine Nachricht der Art `FORWARD` desselben Tickets und lehnt beim Anlegen (und bei geänderten Empfängern) jede Adresse eines Ansprechpartners oder einer E-Mail-Domain des Kunden ab; `isForward` einer ausgehenden E-Mail und die Art einer Nachricht sind unveränderlich (`Comment_guard`) |
| Antworten auf Weiterleitungen sind keine Kundennachrichten | Zuordnung über den Antwortbezug zur Weiterleitung oder über Ticketkennung plus Absender = Empfänger einer Weiterleitung; Absender des Kunden: wie gewohnt Kundennachricht | CHECK `Comment_forward_author`: `THIRD_PARTY` schreibt nur interne `FORWARD_REPLY` |
| Die Richtung einer E-Mail ändert sich nie | keine Funktion dafür | Trigger `MailMessage_guard` |
| Eingang und Ausgang haben getrennte Statuswerte | Zustandsmaschinen | CHECK-Constraint `MailMessage_status_matches_direction` |
| Eine E-Mail gehört zum Kunden ihres Tickets | `organizationId` wird vom Ticket übernommen | Zusammengesetzte Fremdschlüssel `(ticketId, organizationId)` und `(commentId, ticketId)`; CHECK-Constraints, damit kein Teil davon fehlen kann |
| Jede E-Mail wird genau einmal übernommen | Prüfung vor der Verarbeitung, Zeilensperre bei erneuter Verarbeitung | Eindeutige Indizes `(mailboxId, graphId)` und `(mailboxId, internetMessageId)`; höchstens eine E-Mail je Nachricht |
| Nie zwei Abrufe oder Versandläufe gleichzeitig | Sitzungssperre in PostgreSQL je Job (`withAdvisoryLock`) | – |
| Kennung im Betreff oder Unterhaltung allein ordnen nicht zu | Zuordnung nur, wenn der Absender zum Kunden des Tickets gehört | – |
| CC-Empfänger werden nur von Absendern des Ticketkunden übernommen | Prüfung bei der Übernahme | – |
| Die E-Mail-Adresse eines Ansprechpartners lenkt E-Mails zu seinem Kunden – sie wirkt kundenübergreifend | Benutzer mit eingeschränktem Kundenumfang können keine Adresse hinterlegen, die bereits zu einem anderen Kunden gehört (Ansprechpartner oder Domain) | – |
| E-Mails ohne Ticket sehen und bearbeiten nur Benutzer mit vollem Kundenumfang | `canTriageMail` in Service und Benachrichtigungen | – |
| Postfach-Einstellungen und Verbindungstest nur für Administratoren | Berechtigung `mail.manage` | – |

Die Trigger und CHECK-Constraints stehen im handgeschriebenen Teil der Migration `20261013160000_mail`.

### Nicht vertrauenswürdige Inhalte

Eingehendes HTML läuft durch `sanitizeEmailHtml` (`src/lib/html.ts`): dieselbe Positivliste wie für den Editor, ohne `style`-Attribute, ohne Formulare, Rahmen und Skripte; Links nur mit vollständiger Adresse (`http`, `https`, `mailto`, `tel`). Vor der Bereinigung wird der Rohinhalt in der Länge begrenzt, eingebettete `data:`-Inhalte werden entfernt, und übermäßig tief verschachteltes HTML wird auf seinen Text reduziert – die Bereinigung bleibt so auch bei böswillig gebauten E-Mails schnell. Bilder mit fremder Adresse werden entfernt und durch ihren Alternativtext ersetzt; `cid:`-Bilder werden nur übernommen, wenn der Text sie verwendet und der gespeicherte Anhang seinem Inhalt nach ein Rasterbild ist – ausgeliefert über die angemeldete Anhang-Route. Reiner Text wird sicher in HTML umgewandelt, Steuerzeichen werden entfernt, Länge und Zahl der Anhänge sind begrenzt (Werte in [MAIL.md](MAIL.md), Abschnitt 7). Ausgehend ersetzt die Anwendung eingebettete Bilder durch ihren Alternativtext, weil interne Adressen beim Empfänger nicht funktionieren.

### Schnittstelle und Benachrichtigungen

Die Endpunkte (`/mail/status`, `/mail/test`, `/mail/inbox`, `/mail/outbox`, `/mail/messages/…`, `/tickets/:id/mail`, `/reply-templates`, `/admin/mail/settings`, `/admin/reply-templates`) beschreibt [API.md](API.md). Benachrichtigungen entstehen in der Transaktion der Übernahme: bei einem neuen Ticket für alle aktiven Benutzer mit Zugriff auf den Kunden, bei einer Antwort für den Bearbeiter (ohne ihn dieselbe Gruppe), bei einer nicht zugeordneten E-Mail für Benutzer mit vollem Kundenumfang, bei fehlgeschlagenem Versand oder Unzustellbarkeit für den Verfasser der Antwort bzw. den Bearbeiter.

### Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Abruf per Delta-Abfrage statt Change Notifications | Kein von außen erreichbarer Eingang nötig; der Stand lässt sich in der Datenbank festhalten, ein Abbruch kostet nur Zeit, keine Nachrichten. |
| Zuordnung nur über gepflegte Stammdaten | Eine E-Mail entscheidet nie selbst, zu welchem Kunden sie gehört. Unbekannte Absender landen bei einem Menschen. |
| Entwurf anlegen und senden statt direktem Senden | Wiederaufsetzbar ohne doppelte E-Mails; große Anhänge über Upload-Sitzungen; die Antwort erscheint beim Empfänger im Verlauf. |
| Berechtigung in Exchange Online statt in Entra ID | Zugriff nur auf das eine Postfach (siehe [MAIL.md](MAIL.md), Abschnitt 3). Die Bereitstellungsskripte erteilen deshalb keine Graph-Berechtigungen. |
| E-Mail hängt an der Nachricht des Tickets | Ein Verlauf für alle Kanäle; Berechtigung, Suche und Audit gelten ohne Sonderweg. |

## 10. Kundenlogos

Die Ticketansicht (rechte Spalte, neben dem Kundennamen), die Ticketliste, die Kundenliste und die Kundenseite zeigen das Logo des Kunden; ohne Logo erscheinen wie bisher Initialen. Das Logo kommt auf zwei Wegen zustande:

- **Automatisch** von der Website der Kunden-Domain – derselben Domain, über die eingehende E-Mails dem Kunden zugeordnet werden (`Organization.domains`). Freemail- und Zugangsanbieter (eine Liste: `isPublicMailDomain` in `mail/addresses.ts`) kommen nie in Frage.
- **Von Hand** auf der Kundenseite: „Logo hochladen“ (PNG, JPEG, GIF, WebP oder ICO, höchstens 256 KB), „Logo neu suchen“ und „Logo entfernen“ – für alle mit `customer.write` und Zugriff auf den Kunden. Jede dieser Aktionen und jede erfolgreiche automatische Suche steht im Audit-Log (`organization.logo_upload`, `organization.logo_fetch`, `organization.logo_remove`).

### Ablauf der Suche

```
Domain kommt hinzu (Kunde anlegen/ändern, E-Mail zuordnen mit „Domain hinterlegen“)
  └─ in derselben Transaktion: logoFetchRequestedAt = jetzt   (nur anfordern – nichts wird abgerufen)

Job logos.fetch (2 min, Datenbanksperre)          „Logo neu suchen“ (sofort, im Webprozess)
  Kandidaten: aktiv, logoAutoFetch, nicht hochgeladen, mit Domain
    und (angefordert  oder  ohne Logo und letzter Versuch > 7 Tage)
  je Kunde, höchstens 3 Domains, je Domain 5 s gesamt:
    https://<domain>/  (≤ 512 KB, Weiterleitungen ≤ 3)
      ├─ <link rel="apple-touch-icon">  (bevorzugt, meist 180 × 180)
      ├─ <link rel="icon"> mit sizes ≥ 64, dann übrige Icons (SVG und data: übergangen)
      ├─ og:image – nur annähernd quadratisch und ≤ 1024 px
      └─ /favicon.ico
    je Bild ≤ 256 KB, Format aus den ersten Bytes (PNG, JPEG, GIF, WebP, ICO), mindestens 16 px;
    das erste Bild ab 64 px gewinnt, sonst das größte
  gefunden ──► Datei in der Ablage (logos/<kunde>/<zufällig>), Spalten logo*, Audit
  nicht gefunden ──► logoCheckedAt, logoError (Grund); vorhandenes Logo bleibt –
                     außer es stammt von einer Domain, die der Kunde nicht mehr hat
```

Der E-Mail-Eingang ruft nie eine Website ab und wartet nie auf die Suche; ein Seitenaufruf löst keine aus. Ein hochgeladenes Logo ersetzt die automatische Suche nie; „Logo entfernen“ schaltet sie ab (`logoAutoFetch = false`), bis jemand „Logo neu suchen“ wählt. „Logo neu suchen“ ersetzt bei einem Fund auch ein hochgeladenes Logo und lässt ohne Fund das vorhandene stehen. `LOGO_FETCH_ENABLED=false` schaltet jede Suche ab (Hochladen bleibt).

### Schutz gegen Server-Side Request Forgery

Die Domain stammt letztlich aus nicht vertrauenswürdigen Daten (Absender eingehender E-Mails). `logos/net.ts` setzt deshalb für jede Anfrage und jede Weiterleitung durch:

| Regel | Umsetzung |
|---|---|
| Nur `https:`, Port 443, keine Zugangsdaten in der URL, keine IP-Adressen als Host, nur Namen mit Punkt | `validateFetchUrl` |
| Nur öffentliche Zieladressen | eigene Namensauflösung; abgelehnt werden u. a. 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16 (inkl. 169.254.169.254, Metadatendienst), 172.16/12, 192.168/16, Dokumentations-, Benchmark-, Multicast- und reservierte Bereiche; IPv6 nur global (2000::/3) ohne Teredo, 6to4 und Dokumentation; IPv4 in IPv6 (`::ffff:…`, NAT64) wird an der eingebetteten IPv4-Adresse gemessen (`isPublicAddress`) |
| Kein DNS-Rebinding | Der Socket erhält die Adresse ausschließlich über die eigene `lookup`-Funktion – genau die geprüfte; nach dem Verbindungsaufbau wird die Gegenstelle erneut geprüft |
| Begrenzter Aufwand | Gesamtfrist 5 s je Domain, Startseite ≤ 512 KB (nur der Anfang wird gelesen), Bild ≤ 256 KB – beides auch nach dem Entpacken (gzip, deflate, br), höchstens 6 Bilddateien |
| Kein aktiver Inhalt | Das Format bestimmen allein die ersten Bytes; SVG und alles außer PNG, JPEG, GIF, WebP, ICO wird verworfen – der `Content-Type` des fremden Servers zählt nicht |
| Gültiges Zertifikat | Standardprüfung von Node.js (`rejectUnauthorized`) |
| Auslieferung | `GET /api/v1/organizations/:id/logo` nur angemeldet und im Kundenumfang, mit festem Typ, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`; zwischengespeichert nur privat, die Adresse enthält die Prüfsumme |

Proxy-Variablen der Umgebung werden für diese Abrufe nicht verwendet, weil die Prüfung der Zieladresse sonst beim Proxy läge. Getestet ist das mit Unit-Tests (Adressbereiche, URL-Regeln, Formaterkennung, Auswahl der Icons) und gegen einen lokalen HTTPS-Server mit eingesetzter Namensauflösung (`tests/integration/logos.test.ts`) – nicht gegen echte Websites.

## 11. Papierkorb für Tickets

„Löschen“ (Ticketansicht → „Weitere Aktionen“, Kontextmenü und Massenaktion der Ticketliste) verschiebt ein Ticket in den Papierkorb: `Ticket.deletedAt` und `deletedById` werden gesetzt, sonst ändert sich nichts. Wiederherstellen setzt beides zurück. Nach `TICKET_TRASH_RETENTION_DAYS` Tagen (Standard 30) löscht der Worker das Ticket endgültig; Administratoren können das im Papierkorb sofort tun. Rechte: `ticket.delete` (Löschen und Wiederherstellen – Agenten und Administratoren), `ticket.purge` (endgültig löschen – nur Administratoren). Jeder Schritt steht im Audit-Log (`ticket.delete`, `ticket.restore`, `ticket.purge`).

### Ausgeblendet heißt: überall

Gelöschte Tickets erscheinen nur in der Ansicht „Papierkorb“ der Ticketliste (`filter.trash = true`). Ausgeblendet sind sie in allen Ticketlisten und gespeicherten Ansichten samt Zählern, in der Volltext- und der globalen Suche, bei Verknüpfungen und Zusammenführungen anderer Tickets, auf der Kundenseite (Zähler, offene Tickets), in Benachrichtigungen (sie ruhen und sind nach dem Wiederherstellen wieder da), im Ausgang und in den Zählern des E-Mail-Eingangs sowie in den Jobs des Workers (Wiedervorlagen, Fälligkeiten, SLA-Überwachung, Auto-Schließen, Benachrichtigung bei Zuweisung). Direkt geöffnet zeigt die Ticketansicht das Ticket schreibgeschützt mit dem Hinweis „Im Papierkorb – wird am … endgültig gelöscht“; jeder schreibende Aufruf (Eigenschaften, Nachrichten, Anhänge, Zeiten, Timer, Verknüpfen, Zusammenführen, E-Mail zuordnen oder erneut senden) endet mit 409 und dieser Meldung. Auch im Kundenportal sind sie unsichtbar (wie nicht vorhanden, Abschnitt 14); der Abrechnungsexport enthält nur Zeitbuchungen, und die verhindern das Löschen (unten).

### Was das Löschen verhindert

| Lage | Entscheidung | Begründung |
|---|---|---|
| Zeitbuchungen – gleich welchen Status | Löschen abgelehnt: „Zeiten vorher entfernen“ (bei exportierten: das Ticket bleibt) | Freigegebene und exportierte Buchungen sind Abrechnungsbelege, exportierte lassen sich gar nicht löschen. Auch Entwürfe sind erfasste Arbeitszeit: Sie würden beim endgültigen Löschen stillschweigend verloren gehen und stünden bis dahin ohne sichtbares Ticket in der Zeiterfassung. Wer wirklich löschen will, nimmt Freigaben zurück und löscht die Buchungen – bewusst und protokolliert |
| Timer (laufend oder pausiert) | Löschen abgelehnt, mit Namen des Mitarbeiters | Ein Timer enthält noch nicht gebuchte Arbeitszeit; erst stoppen und buchen oder verwerfen |
| E-Mail wird gerade gesendet (`QUEUED`, `SENDING`) | Löschen abgelehnt, bis der Versand abgeschlossen ist | Eine Antwort ist unterwegs; danach kann gelöscht werden |
| Zusammengeführtes Quellticket | erlaubt | Es enthält nur noch die Systemnotiz; Nachrichten und Zeiten liegen im Zielticket |
| Zielticket einer Zusammenführung, verknüpfte Tickets | erlaubt | Die Verweise der anderen Tickets werden ausgeblendet; beim endgültigen Löschen entfallen Verknüpfungen, Quelltickets verlieren den Verweis |

Beim Wiederherstellen wird die Zuweisung aufgehoben, wenn der Bearbeiter inzwischen deaktiviert ist oder keinen Zugriff mehr auf den Kunden hat.

### Endgültig löschen

In einer Transaktion (Zeile gesperrt, Zustand erneut geprüft): Anhänge, ausgehende E-Mails, Nachrichten, Suchindex, Tags, Verknüpfungen, Benachrichtigungen und das Ticket selbst werden gelöscht; Quelltickets verlieren den Verweis auf das Zielticket. Eingegangene E-Mails werden nicht gelöscht, sondern auf ihre Kennungen reduziert (`MailMessage.purgedAt`: Graph-ID, Message-ID, Absenderadresse und Eingangszeit bleiben – genau das, woran der Abruf eine bereits übernommene E-Mail erkennt; Betreff, Text, Empfänger und Kopfzeilen werden geleert). So wird die E-Mail beim nächsten Abruf oder nach einem Neubeginn der Synchronisation nicht erneut zum Ticket; die Reste erscheinen in keiner Liste und lassen sich nicht erneut verarbeiten. Erst nach dem Abschluss der Transaktion werden die Dateien der Anhänge aus der Ablage entfernt (schlägt das fehl, bleibt nur eine verwaiste Datei, nie ein Verweis ins Leere).

Das Audit-Log bleibt vollständig: `AuditLog.ticketId` ist eine einfache Spalte ohne Fremdschlüssel, und der Trigger `AuditLog_immutable` verhindert Änderungen und Löschungen ohnehin. Die Einträge zu `ticket.delete` und `ticket.purge` enthalten bewusst nur die Ticketnummer, keinen Betreff.

E-Mails zu Tickets im Papierkorb: siehe [MAIL.md](MAIL.md), Abschnitt 6.2 – eine Antwort wird behandelt, als gäbe es das Ticket nicht (bekannter Absender: neues Ticket, unbekannter: „Nicht zugeordnet“).

## 12. Kunden aus Lexware Office

Das Modul `src/modules/lexware` übernimmt Firmenkunden und ihre Ansprechpartner aus Lexware Office – nur in diese Richtung; an Lexware gehen ausschließlich `GET`-Anfragen. Einrichtung, Abgleichsregeln, Betrieb und Datenschutz stehen in [LEXWARE.md](LEXWARE.md), die Endpunkte in [API.md](API.md).

| Datei | Aufgabe |
|---|---|
| `client.ts` | Adapter für die Public API: Bearer-Schlüssel, Mindestabstand 510 ms zwischen Anfragen (Grenze 2/s), Warten bei 429 (`Retry-After` bzw. 1–16 s), begrenzte Wiederholung bei 5xx und Netzwerkfehlern, Seiten nacheinander, Zod-Prüfung, deutsche Fehlermeldungen (`LexwareError`, 401 → „API-Schlüssel ungültig“) |
| `mapping.ts` | Reine Abbildung eines Kontakts: nur Firmen, bereinigte Texte, Rechnungsanschrift, Domains ohne Freemail (`isPublicMailDomain`), Ansprechpartner mit E-Mail-Adresse |
| `sync.ts` | Abgleich unter der Sperre `lexware.sync`: Zuordnung über `lexwareId`, beim ersten Mal über Kundennummer oder eindeutigen Namen; je Kontakt eine Transaktion; Zähler und Hinweise; Zustand in `LexwareSettings`; Audit |
| `admin.ts` | Einstellungen (Schlüssel verschlüsselt speichern, ersetzen, entfernen; Ein/Aus), Verbindungstest, „Jetzt abgleichen“ |

Datenmodell: `Organization` erhält `lexwareId` (eindeutig), `lexwareCustomerNumber`, `lexwareVersion`, `lexwareSyncedAt` und `lexwareArchived`; `Contact` erhält `lexwareSyncedAt`. `LexwareSettings` ist eine Tabelle mit genau einer Zeile (CHECK `LexwareSettings_singleton`) für Ein/Aus, den verschlüsselten Schlüssel samt seinen letzten vier Zeichen und den Zustand des letzten Laufs. Migration: `20261016090000_lexware_sync`.

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Ein Lexware-Kontakt ist mit höchstens einem Kunden verknüpft | Zuordnung zuerst über `lexwareId` | Unique-Index `Organization_lexwareId_key` |
| Nie zwei Abgleiche gleichzeitig (Worker und „Jetzt abgleichen“) | Sitzungssperre `withAdvisoryLock("lexware.sync")`; der zweite Lauf: 409 bzw. übersprungen | – |
| Keine Domain, Kundennummer oder Ansprechpartner-Adresse wird einem anderen Kunden weggenommen | Prüfung vor dem Übernehmen, Hinweis im Ergebnis | Kundennummer: Unique-Index |
| Freemail-Domains werden nie Kundendomains | `extractDomains` mit `isPublicMailDomain` | – |
| Der Abgleich löscht nichts | keine Löschfunktion; Archivierung deaktiviert nur | – |
| Der API-Schlüssel verlässt den Server nie | Antworten enthalten nur `stored` und `last4`; Audit nur „hinterlegt/ersetzt/entfernt“ | nur verschlüsselt gespeichert |
| Einstellungen, Verbindungstest und Abgleich nur für Administratoren | Berechtigung `lexware.manage` | – |

„Jetzt abgleichen“ läuft im Webprozess (die Web-Anwendung braucht weiterhin kein Redis) und antwortet nach dem Ende des Laufs; der stündliche Lauf im Worker protokolliert nur, wenn er etwas geändert hat oder gescheitert ist.

## 13. KI-Kern (Phase 3)

Die KI-Funktionen sind ein Zusatz: Ohne eingeschaltete KI verhält sich die Anwendung wie in Phase 2 (das Analyse-Panel erscheint nicht; „Ähnliche Tickets & Wissen“ und Wissensartikel arbeiten mit der Volltextsuche). Einrichtung, Datenflüsse, Kosten und Datenschutz: [AI.md](AI.md); Endpunkte: [API.md](API.md), Abschnitt „KI (Phase 3)“.

| Datei | Aufgabe |
|---|---|
| `ai/providers.ts` | Adapter über die offiziellen SDKs: `@anthropic-ai/bedrock-sdk` (Bedrock, AWS-Signatur V4), `@anthropic-ai/sdk` (Anthropic API), `openai` (AzureOpenAI für Embeddings, Standard-Client gegen die v1-API für das Chat-Deployment, Abbildung in `azure-chat.ts`); erzwungener Werkzeugaufruf bzw. erzwungene Funktion; Wiederholungen mit Backoff; deutsche Fehlermeldungen |
| `ai/gateway.ts` | Einziger Weg zu einem Anbieter: Zulässigkeit prüfen, Parallelität begrenzen (2 je Prozess), jeden Aufruf in `AiCall` protokollieren (ohne Inhalte), Kosten berechnen |
| `ai/policy.ts` | Zulässigkeit: Hauptschalter → KI-Regel des Kunden → Einrichtung → Monatsbudget |
| `ai/settings.ts`, `ai/admin.ts` | Einstellungen mit verschlüsselten Zugangsdaten, Verbindungstest, Preise, Kostenübersicht, Index neu aufbauen, KI-Regel je Kunde |
| `ai/prompt.ts`, `ai/minimize.ts`, `ai/analysis-schema.ts` | Prompts mit gekennzeichneten Daten, Datensparsamkeit, Zod-Schema der Analyse |
| `ai/analysis.ts` | Ticket-Analyse: vormerken, ausführen (Schleife im Worker), anzeigen, übernehmen, Rückmeldung |
| `ai/indexing.ts` | Embeddings für den Suchindex (Job `ai.embeddings`) |
| `search/hybrid.ts`, `search/similar.ts` | Hybride Suche (RRF), ähnliche Tickets und Wissen |
| `knowledge/service.ts`, `knowledge/draft.ts` | Wissensartikel; KI-Entwurf aus einem Ticket |

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Kein Aufruf eines KI-Anbieters ohne Hauptschalter, mit erreichtem Budget oder für Inhalte eines Kunden mit ausgeschalteter KI-Verarbeitung | `assertAvailable` im Gateway vor jedem Aufruf; Worker prüft vor dem Vormerken und vor dem Ausführen | – |
| Für solche Kunden gibt es keine Embeddings | Job überspringt und entfernt sie | Trigger `SearchDocument_embedding_guard` (Schreibversuch scheitert); `Organization_ai_policy` entfernt beim Umschalten |
| Nachrichten erhalten einzeln kein Embedding | nur `TICKET` und `KNOWLEDGE_ARTICLE` | CHECK `SearchDocument_embedding_source` |
| Kontext der Analyse nur vom selben Kunden | Filter der hybriden Suche und erneut beim Laden | – |
| Ergebnisse der KI werden erst durch einen Menschen wirksam | Übernahme nur über `updateTicket` mit Audit (`source: "ai_suggestion"`); Rückfragen nur als Entwurf im Editor; Wissensentwurf nur als `DRAFT` | CHECK `TicketAnalysis_result_when_succeeded` |
| Analyse- und KI-Fehler verhindern nie Ticketanlage, E-Mail-Eingang oder Outbox | Analyse nur vorgemerkt, Fehler landen in der Analyse | – |
| Zugangsdaten verlassen den Server nie | Antworten nur `stored`/`last4`, Audit nur „hinterlegt/ersetzt/entfernt“ | nur verschlüsselt gespeichert |
| Einstellungen, Preise, Kosten und KI-Regel je Kunde nur für Administratoren | Berechtigung `ai.manage` | CHECK `AiSettings_singleton` |
| Allgemeine Wissensartikel nur von Benutzern mit vollem Kundenumfang | `knowledge/service.ts` | – |

### Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Erzwungener Werkzeugaufruf statt freiem JSON im Text | Die Anbieter liefern dann strukturiertes JSON nach dem Schema; Zod prüft es trotzdem vollständig. |
| Gleiche Messages-API für Bedrock und Anthropic; Azure OpenAI auf dasselbe Ergebnis abgebildet | Ein Codepfad für Claude, ein schmaler Adapter für Chat Completions (erzwungene Funktion statt Werkzeug); der Anbieter ist eine Einstellung, keine Codeänderung. |
| Analyse-Schleife neben BullMQ | Der Worker verarbeitet Jobs nacheinander; ein 30–90 s langer KI-Aufruf darf den E-Mail-Versand nicht aufhalten. Übernahme atomar mit `FOR UPDATE SKIP LOCKED`. |
| Embedding je Ticket, gespeichert am Ticket-Eintrag des Suchindex | Die Ähnlichkeitssuche braucht dann bei einem Seitenaufruf keinen Aufruf beim Anbieter; der Index wird inkrementell gepflegt (vorgemerkt beim Speichern, SHA-256 gegen doppelte Übermittlung). |
| Keine internen Notizen an KI-Anbieter | Datensparsamkeit; interne Notizen enthalten oft Zugangsdaten. |
| Dimension 1536 fest in der Migration | pgvector braucht eine feste Dimension für den Index; text-embedding-3-small ist günstig und für Deutsch ausreichend. Ein anderes Modell ist eine bewusste Migration. |

## 14. Kundenportal

Ansprechpartner der Kunden eröffnen und verfolgen Tickets in einem eigenen Portal unter eigenem Hostnamen (`PORTAL_HOSTNAME`). Einrichtung, Zustimmung in den Mandanten der Kunden, Datenschutz und Fehlerbehebung: [PORTAL.md](PORTAL.md); Endpunkte: [API.md](API.md), Abschnitt „Kundenportal“.

```
Browser ──► support.xperteer.com ──► Caddy ──► Next.js ──► proxy.ts: Host = PORTAL_HOSTNAME?
                                                              ├─ Seiten: Umschreiben auf /portal/… (src/app/portal)
                                                              └─ API: nur /api/portal/… (Prüfung im Wrapper), sonst 404
Browser ──► servicedesk.…        ──► Caddy ──► Next.js ──► Arbeitsbereich wie bisher; /portal und /api/portal: 404
```

| Datei | Aufgabe |
|---|---|
| `lib/portal-host.ts` | Reine Regeln der Trennung nach Host (Seiten, API, Pfade aus Sicht des Browsers) – im Proxy, in den API-Wrappern (`assertHostAllowed`) und in den Layouts |
| `portal/entra.ts` | OIDC mit Authority `organizations`, PKCE, State, Nonce; Prüfung der Claims (Aussteller je Mandant, kein Verbraucher-Mandant, Objekt-ID, E-Mail-Adresse); Rücksprungziele |
| `portal/login.ts` | Zuordnung Konto → Ansprechpartner (Freischaltung, aktiv, eindeutig), Bindung an `tid`/`oid` beim ersten Login, Audit abgelehnter Anmeldungen |
| `portal/session.ts`, `portal/api.ts` | Eigene Sitzungen (`PortalSession`, Cookie `__Host-sd_portal`), Wrapper mit Host-, Ursprungs- und Sitzungsprüfung |
| `portal/service.ts` | Sichtbarkeit und Ausgabe (nur öffentliche Inhalte, Status in Kundensprache), Anlegen, Antworten, „Problem gelöst“, Anhänge, Wissen |
| `portal/mail-link.ts` | Hinweis mit Link zum Ticket in ausgehenden Antworten an Ansprechpartner mit Zugang |
| `tickets/service.ts` | `contactTicketWhere`, `createTicketForContact`, `addContactReply`, `markSolvedByContact` – dieselben Kerne wie Arbeitsbereich und E-Mail-Eingang |

Datenmodell: `Contact` erhält `portalAccess`, `portalSeesAllCompanyTickets`, `portalEntraTenantId`, `portalEntraObjectId` (zusammen eindeutig; CHECK `Contact_portal_identity_complete`), `portalLinkedAt`, `portalLastLoginAt`; neue Tabelle `PortalSession`; `AuditLog.actorContactId` mit `ActorType.CONTACT`; `Ticket.requestedPriority` (Dringlichkeit laut Kunde); `TicketChannel.PORTAL`; Benachrichtigungsarten `TICKET_CREATED_BY_PORTAL`, `TICKET_SOLVED_BY_CUSTOMER`. Migration: `20261019090000_customer_portal`.

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Arbeitsbereich und Mitarbeiter-API sind auf dem Host des Portals nicht erreichbar, das Portal nicht auf dem Host des Arbeitsbereichs | Proxy (Seiten), API-Wrapper (`assertHostAllowed`), Layouts | – |
| Sitzungen der Mitarbeiter und des Portals sind nicht austauschbar | getrennte Cookies und Auflösung | getrennte Tabellen `Session` und `PortalSession` |
| Ein Ansprechpartner hat keine Rechte des Arbeitsbereichs | `can()` liefert für `CONTACT` immer false; eigene Service-Funktionen für seine Aktionen | – |
| Sichtbar nur eigene bzw. Tickets der eigenen Firma, nicht im Papierkorb | `contactTicketWhere` in jeder Abfrage, erneut beim Schreiben; Kundenumfang des Kontexts = seine Firma | zusammengesetzte Fremdschlüssel wie bisher |
| Nie interne Inhalte | Nachrichten nur `visibility = PUBLIC` ohne Weiterleitung; Anhänge nur solcher Nachrichten; eigene Ausgabeform ohne interne Felder | Sichtbarkeit unveränderlich (`Comment_guard`), Weiterleitungen immer intern (`Comment_forward_is_internal`) |
| Ein Microsoft-Konto gehört zu höchstens einem Ansprechpartner; die Adresse allein genügt nach der ersten Anmeldung nicht | Bindung in `login.ts`, Aufheben bei geänderter Adresse | Unique-Index `(portalEntraTenantId, portalEntraObjectId)` |

### Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Eigener Host statt Unterpfad | Getrennte Cookies (host-only, `__Host-`), getrennte CSP, kein gemeinsamer Ursprung mit dem Arbeitsbereich. Hinweis: `SD_ALLOWED_SOURCES` beschränkt Port 443 des Hosts – und damit auch das Portal; mit Portal also nicht verwenden |
| Gleiche Anwendung statt eigener App | Ein Datenmodell, dieselben Kerne für Status, SLA, Audit und Benachrichtigungen; ein Betrieb |
| Prüfung des Hosts in den API-Wrappern statt im Proxy | Der Proxy puffert Anfragekörper im Speicher (Grenze 10 MB) – große Uploads der Mitarbeiter-API würden abgeschnitten |
| Nur Microsoft-Geschäftskonten | Kunden von xperteer arbeiten mit Microsoft 365; keine Kennwörter im ServiceDesk, MFA und Sperren des Kunden gelten automatisch |
| Status in Kundensprache | Interne Abläufe (Weiterleitung an Hersteller, Zurückstellen) bleiben intern; der Kunde sieht, ob er gefragt ist |

## 15. Regeln und Makros

Regeln (Verwaltung → „Regeln“) und Makros (im Ticket und in der Liste) – Bedienung, alle Auslöser, Bedingungen und Aktionen sowie die Erinnerung per E-Mail: [AUTOMATIONEN.md](AUTOMATIONEN.md); Endpunkte: [API.md](API.md), Abschnitt „Regeln und Makros“.

```
Ereignis (Outbox) ──► outbox.dispatch ──► runEventRules (Auslöser, Reihenfolge)          Job rules.time (5 min, Sperre)
   causedByRuleId? ──► übergehen                │                                           │ Vorauswahl je Regel (SQL)
                                                ▼                                           ▼ timeTriggerState → Zeitraum
                         executeRule: Schnappschuss → Bedingungen → Einmal-Schlüssel → Obergrenze
                                                │ eine Transaktion
                                                ▼
           Protokollzeile belegen ─► planRule ─► systemUpdateTicket / addRuleComment / notify / queueRuleMail
           (Kontext SYSTEM mit der Regel: Audit „durch Regel „…““, Ereignisse mit causedByRuleId)
```

Abweichend vom Grundsatz „Automatik sendet keine E-Mails an Kunden“ (Abschnitt 8, Phase 4) gibt es genau eine eng begrenzte Ausnahme, die ein Administrator je Regel ausdrücklich freigeben muss: die Erinnerung an den Ansprechpartner bei zeitbasierten Regeln (nie an CC, nie nach einer Antwort des Kunden, höchstens einmal je Zeitraum, nie im Papierkorb; AUTOMATIONEN.md, Abschnitt 4). Regeln buchen keine Zeiten, setzen nie „Geschlossen“ („Gelöst“ nur nach Warten auf den Kunden und nur mit eigener Freigabe) und sprechen keine Systeme außerhalb des ServiceDesk an. Makros wirken nur auf Felder; ihre Texte landen als Entwurf im Editor.

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Regeln und geteilte Makros nur für Administratoren; persönliche Makros nur für ihren Besitzer | Berechtigung `automation.manage`, Besitzprüfung in `macros.ts` | – |
| Keine Ketten oder Schleifen | `causedByRuleId` an allen Ereignissen aus Änderungen einer Regel; `runEventRules` übergeht sie | – |
| Je Ereignis bzw. Zeitraum höchstens eine Ausführung, auch bei erneut verarbeiteten Ereignissen oder zwei Workern | Schlüssel zuerst in der Transaktion belegt (`createMany … skipDuplicates`); Zeitjob unter `withAdvisoryLock("rules.time")` | Unique-Index auf `dedupeKey` |
| Höchstens 20 Ausführungen je Ticket und Stunde | `executeRule` | – |
| Gespeicherte Regeln werden nie ungeprüft ausgeführt | Zod-Prüfung beim Speichern und vor jeder Ausführung (`parseRule`) | – |
| Nie „Geschlossen“; „Gelöst“ nur bei „Wartet auf Kunde seit …“ mit Freigabe; E-Mail an Kunden nur zeitbasiert mit Freigabe | Schema (`ruleIssues`) und Planung (`planFieldChanges`, `planRule`) | – |
| Erinnerung nur an den aktiven Ansprechpartner, nie nach einer Antwort des Kunden, nie im Papierkorb | `planRule` und erneut `queueRuleMail` in der Transaktion | Trigger `MailMessage_guard` (nur zu einer öffentlichen Nachricht desselben Tickets) |
| Nachrichten einer Regel stammen vom System und behalten den Namen der Regel | `addRuleComment` | CHECK `Comment_rule_is_system`; `ruleId` wird beim Löschen der Regel null, `ruleName` bleibt |
| Fehlgeschlagene Ausführungen haben einen Grund | `executeRule` | CHECK `AutomationRuleExecution_error_when_failed` |

## 16. Benachrichtigungen, Erwähnungen, Anwesenheit, Feiertage und „Später senden“

Bedienung, Vorgaben, Inhalte und Einrichtung: [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md); Endpunkte: [API.md](API.md), Abschnitt „Benachrichtigungen, Anwesenheit und Später senden“.

```
notify(tx, …) ──► Notification (inApp; pushStatus/emailStatus PENDING nach Einstellung des Empfängers; deliverAfter)
                        │ dieselbe Transaktion wie das Ereignis
                        ▼
Job notifications.deliver (10 s) ──► Zugriff? Ruhezeit? ──► Web Push (web-push, VAPID; fetch an bekannte Push-Dienste)
                                                        └─► E-Mail an Mitarbeiter (Graph sendMail aus dem Support-Postfach)

Ticketansicht ──POST/GET /tickets/:id/presence (15 s / 10 s)──► Redis sd:presence:<Ticket> (Ablauf 40 s)

Antwort „Senden um …“ ──► ScheduledReply ──Job replies.scheduled (30 s)──► addCommentInTransaction (Verfasser) ──► Nachricht, E-Mail, SLA
Kundennachricht ──────────► addCommentCore pausiert geplante Antworten (Benachrichtigung an den Verfasser)
```

| Datei | Aufgabe |
|---|---|
| `notifications/preferences.ts` | Einstellbare Arten, Vorgaben, Zod-Schema, Ruhezeit und „dringend“ – reine Funktionen |
| `notifications/service.ts` | `notify` (Kanäle nach Einstellung), Glocke, Einstellungen, Geräte, Testbenachrichtigung |
| `notifications/deliver.ts`, `push.ts`, `staff-mail.ts` | Zustellung im Worker; Web Push mit Prüfung der Adresse (nur bekannte Push-Dienste); E-Mail an Mitarbeiter |
| `tickets/mentions.ts`, `lib/html.ts` | Erwähnbare Mitarbeiter, Benachrichtigung; Bereinigung mit `mentions: true` nur für interne Notizen |
| `presence/service.ts`, `lib/redis.ts` | Herzschlag, Abfrage, Verlassen; Redis-Verbindung ohne Warteschlange (fällt Redis aus, nur „nicht verfügbar“) |
| `tickets/holidays.ts`, `holiday-service.ts` | Feiertage (Ostern, Bundesländer, eigene Tage), Kalender für `sla.ts` und die Werktage der Regeln, Verwaltung, Neuberechnung |
| `tickets/scheduled.ts`, `scheduled-pause.ts`, `scheduled-list.ts` | Planen, Abbrechen/Bearbeiten, Jetzt senden, Job; Pausieren bei Kundennachricht; Anzeige im Verlauf |
| `public/sw.js` | Service Worker nur für Push und das Öffnen des Tickets (kein Zwischenspeicher) |

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Push und E-Mail nur an Mitarbeiter, die das Ticket beim Zustellen noch sehen dürfen | `deliverOne` (aktiv, Kundenumfang, nicht im Papierkorb; E-Mails ohne Kunde nur bei vollem Umfang) | – |
| Zustellung nie im Anfrageprozess | `notify` merkt nur vor; Senden im Job | Index `Notification_deliverAfter_idx` |
| Web Push nur an Push-Dienste der Browser (kein SSRF) | `assertPushEndpoint` beim Registrieren und vor jedem Senden | CHECK `PushSubscription_endpoint_http` |
| Benachrichtigungs-E-Mails getrennt von Antworten an Kunden | `staff-mail.ts` (`sendMail`, kein `MailMessage`, kein Ticketbezug im Betreff) | – |
| Erwähnungen nur in internen Notizen, nur an Mitarbeiter mit Zugriff | `insertComment` (`mentions` nur für `INTERNAL`/`AGENT`), `notifyMentions` | – |
| Kollision: keine stillschweigende zweite Antwort | `assertNoReplyCollision` (409 `reply_collision`) | – |
| Anwesenheit ist keine Arbeitszeit und wird nicht gespeichert | `presence/service.ts` (nur Redis mit Ablauf, kein Audit) | – |
| Geplante Antwort: unsichtbar bis zum Senden, nie nach einer Kundennachricht automatisch, nie zweimal | eigene Tabelle; `pauseScheduledRepliesForCustomerMessage` in der Transaktion der Kundennachricht und erneut im Job; atomare Übernahme `SCHEDULED → SENDING` | CHECKs `ScheduledReply_*`, eindeutige `commentId` |
| Feiertagskalender genau einmal, Bundesland gültig | `holiday-service.ts` | CHECK `HolidaySettings_singleton`, `HolidaySettings_state` |

## 17. Auswertung, Zufriedenheitsumfrage, Kontingent-Warnung und Antwortzeit-Versprechen

Bedienung, Definitionen der Kennzahlen und Datenschutz: [AUSWERTUNG.md](AUSWERTUNG.md); Endpunkte: [API.md](API.md), Abschnitt „Auswertung und Zufriedenheitsumfrage“.

```
GET /reports ──► reports/service.ts ──► ~16 SQL-Abfragen (Prisma.$queryRaw, parametrisiert)
                   Kundenumfang ∩ Filter in jeder WHERE-Bedingung · percentile_cont für Median/P90
                   Ticket.firstResponseBusinessMinutes / resolutionBusinessMinutes ◄── Job reports.metrics (tickets/sla.ts)

Status → Gelöst ──► Outbox ticket.status_changed ──► queueSurveyForSolvedTicket (Zeilensperre, Bedingungen)
                     └─ SatisfactionSurvey + Comment (PUBLIC, SYSTEM) + MailMessage (isSurvey, Platzhalter statt Token)
mail.send ──► surveyMailBodyForSend: HMAC-Token einsetzen ──► Graph
Kunde ──GET /umfrage/<Token> (nur lesen)──► Seite ──POST /api/portal/umfrage/<Token>──► respondCore (Sperre, Fenster, Audit, ggf. notify)
Portal „Problem gelöst“ ──► createPortalSurvey in derselben Transaktion

Job quota.alerts ──► quotaUsages (eine Abfrage für alle Verträge) ──► QuotaAlert (eindeutig) ──► notify QUOTA_WARNING
```

### Regeln und wo sie durchgesetzt werden

| Regel | Service | Datenbank |
|---|---|---|
| Auswertung nur im Kundenumfang | `effectiveOrganizationIds` (Filter ∩ Umfang) in jeder Abfrage | – |
| Höchstens eine Umfrage je Ticket | Prüfung in der Transaktion (Zeilensperre auf das Ticket) | Unique-Index `SatisfactionSurvey_ticketId_key` |
| Eine Umfrage ist offen oder vollständig beantwortet; Kommentar nur mit Bewertung, ≤ 2000 Zeichen | `respondCore` | CHECKs `SatisfactionSurvey_response_complete`, `_feedback_length`, `_expiry_after_send` |
| Nur Umfragen per E-Mail haben eine Nachricht im Verlauf | `queueSurveyForSolvedTicket` | CHECK `SatisfactionSurvey_comment_only_email` |
| Der Aufruf eines Links ändert nichts | GET-Routen und Seite lesen nur | – |
| Kein gültiger Link in der Datenbank | Token erst beim Versand (`injectSurveyToken`) | – |
| Eine Umfrage-E-Mail ist ausgehend, weder Bestätigung noch Weiterleitung; sie gehört zu einer öffentlichen Nachricht | `insertOutboundMessage` | CHECK `MailMessage_survey_is_outbound`, Trigger `MailMessage_guard` |
| „Unzufrieden“ meldet je Umfrage und Empfänger einmal | `dedupeKey` | Unique-Index `Notification_dedupeKey_key` |
| Kontingent-Warnung je Vertrag, Periode und Schwelle einmal | `createManyAndReturn … skipDuplicates` | Unique-Index `QuotaAlert_contractId_periodStart_threshold_key`, CHECK `QuotaAlert_threshold` |
| Benachrichtigungen zu einem Kunden nur im Kundenumfang | `listNotifications`, `deliverOne` | – |
| Kennzahlen am Ticket sind keine Änderung des Tickets | Job schreibt per SQL ohne `updatedAt` | CHECK `Ticket_metrics_non_negative` |

### Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Geschäftsminuten am Ticket speichern statt in SQL berechnen | Feiertage (Ostern, Bundesländer) und Geschäftszeiten je Richtlinie stehen in TypeScript (`tickets/sla.ts`); dieselbe Logik wie die Fristen, dann Median/P90 in SQL über indizierte Spalten |
| Offener Bestand aus `createdAt`/`solvedAt` rekonstruieren | Keine Tageswerte-Tabelle nötig; Wiederöffnungen verschieben die Lösung – dokumentierte Näherung |
| Recharts nur für zwei Verlaufsdiagramme, sonst HTML | Balkenlisten, Heatmap und Kontingente sind als HTML zugänglicher und leichter; die Farben (`--chart-1`, `--chart-2`) sind für Farbfehlsicht und Kontrast in hell und dunkel geprüft |
| Signiertes Token statt gespeichertem Zufallswert | Mitarbeiter sehen in Verlauf und „Original anzeigen“ keinen gültigen Link; der Schlüssel liegt in `SurveySettings` (zufällig, verlässt den Server nie) |
| Umfrage im Worker statt in der Transaktion des Lösens | Ein Weg für alle Auslöser (Mitarbeiter, Regel, Portal, Massenaktion); das Lösen bleibt schnell und scheitert nie an der E-Mail |

