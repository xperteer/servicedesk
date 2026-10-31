# REST-API

Basis: `/api/v1`. Authentifizierung über das Sitzungscookie der Anmeldung. Für externe KI-Assistenten gibt es den MCP-Zugang mit Token: [MCP.md](MCP.md). Alle Antworten sind JSON; Fehler haben die Form

```json
{ "error": { "code": "validation", "message": "Die Eingabe ist ungültig.", "details": [{ "path": "subject", "message": "…" }] } }
```

Codes (Kundenportal: eigene Schnittstelle, siehe [Kundenportal](#kundenportal)): `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `validation` (400), `too_large` (413), `internal` (500); seit Phase 2 zusätzlich `mail_disabled` (409) und `mail_unavailable` (502), siehe [E-Mail (Phase 2)](#e-mail-phase-2); seit Phase 3 `ai_blocked` (409) und `ai_provider_error` (502), siehe [KI (Phase 3)](#ki-phase-3); dazu `reply_collision` (409) und `push_disabled` (409), siehe [Benachrichtigungen, Anwesenheit und Später senden](#benachrichtigungen-anwesenheit-und-später-senden). Daten fremder Kunden liefern grundsätzlich 404. Schreibende Aufrufe aus dem Browser müssen vom eigenen Ursprung stammen. JSON-Anfragen sind auf 2 MB begrenzt. Eingaben werden mit den Zod-Schemata der Module validiert (`src/modules/*/schemas.ts`) – dort steht die verbindliche Definition aller Felder.

`:id` eines Tickets im Pfad darf die interne ID oder die Ticketnummer sein. In Anfragekörpern steht die interne ID (`ticketIds`, `targetTicketId`, `followUpOfTicketId`, `ticketId` bei Anhängen); nur die Zeiterfassung (`ticketId` bei Buchungen, Timern und im Filter) nimmt wahlweise auch die Ticketnummer.

## Tickets

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /tickets?filter=<json>&viewId=&sort=&dir=&page=&pageSize=` | Liste mit Filter oder gespeicherter Ansicht. Filterfelder u. a. `q`, `status`, `priority`, `assigneeId`, `organizationId`, `categoryId`, `tags`, `billingStatus`, `sla` , `followUp` (`due`, `scheduled`), `due` (`overdue`, `upcoming`), `trash` (`true`: nur der Papierkorb; sonst sind gelöschte Tickets ausgeblendet). Sortierung zusätzlich nach `deletedAt`. Jeder Eintrag trägt `unansweredCustomerMessage` (`true`: der Kunde hat nach der letzten öffentlichen Antwort geschrieben; nie bei geschlossenen oder gelöschten Tickets) | `ticket.read` |
| `POST /tickets` | Ticket anlegen (liefert `id`, `number`, `firstCommentId`). Anhänge werden anschließend mit `ticketId` und `commentId = firstCommentId` hochgeladen. `followUpOfTicketId` legt ein Folgeticket mit Verknüpfung an | `ticket.write` |
| `GET /tickets/:id` | Ticket mit Kunde, Vertrag, SLA, Verknüpfungen, Zeitsummen; seit Phase 2 mit `ccEmails` | `ticket.read` |
| `PATCH /tickets/:id` | Eigenschaften ändern (Status, Priorität, Bearbeiter, Tags, Fälligkeit, Wiedervorlage, `ccEmails` …). Status: `NEW`, `OPEN`, `PENDING` („Wartet auf Kunde“), `WAITING_THIRD_PARTY` („Wartet auf Dritte“), `ON_HOLD`, `SOLVED`, `CLOSED`. Geschlossene Tickets: 409 | `ticket.write` |
| `GET /tickets/:id/timeline` | Nachrichten und Änderungsprotokoll; seit Phase 2 trägt jede Nachricht das Feld `mail`; dazu `scheduled[]` – geplante, noch nicht gesendete Antworten (siehe [Benachrichtigungen, Anwesenheit und Später senden](#benachrichtigungen-anwesenheit-und-später-senden)) | `ticket.read` |
| `POST /tickets/:id/comments` | Nachricht: `PUBLIC_REPLY`, `INTERNAL_NOTE` oder `CUSTOMER_MESSAGE`, optional `setStatus` und `attachmentIds` (eigene, zuvor hochgeladene Dateien desselben Tickets); öffentliche Antworten optional mit `email` (Versand per E-Mail) und `composeStartedAt` (Kollisionserkennung, 409 `reply_collision` – erneut mit `confirmCollision: true`); interne Notizen mit @Erwähnungen. Antwort 201: `{ id, visibility, mailMessageId }` | `ticket.write` |
| `GET /tickets/:id/mail` | Angaben für den Antwort-Editor (Empfänger, CC, Signatur, Betreff) – siehe E-Mail (Phase 2) | `ticket.read` |
| `GET /tickets/:id/forward`, `POST /tickets/:id/forward` | Weiterleitung an Dritte: Angaben für den Editor bzw. weiterleiten – siehe [Weiterleitung an Dritte](#weiterleitung-an-dritte) | `ticket.read` / `ticket.write` |
| `POST /tickets/:id/merge` | In `targetTicketId` zusammenführen | `ticket.write` |
| `POST /tickets/:id/links`, `DELETE /tickets/:id/links/:linkId` | Verknüpfung anlegen, entfernen | `ticket.write` |
| `POST /tickets/bulk` | Massenänderung für bis zu 200 Tickets | `ticket.write` |
| `POST /tickets/:id/macro`, `POST /tickets/bulk-macro` | Makro anwenden (einzeln bzw. für bis zu 200 Tickets) – siehe [Regeln und Makros](#regeln-und-makros) | `ticket.write` |
| `DELETE /tickets/:id` | In den Papierkorb verschieben. Antwort `{ id, number, deletedAt, purgeAt }`. 409, wenn das Ticket Zeitbuchungen oder Timer hat, gerade eine E-Mail gesendet wird oder es schon im Papierkorb liegt | `ticket.delete` |
| `POST /tickets/:id/restore` | Aus dem Papierkorb wiederherstellen. Antwort `{ id, number }`; 409, wenn es nicht im Papierkorb liegt | `ticket.delete` |
| `POST /tickets/:id/purge` | Aus dem Papierkorb sofort endgültig löschen. Antwort `{ id, number }`; 409, wenn es nicht im Papierkorb liegt | `ticket.purge` (Administratoren) |
| `POST /tickets/bulk-delete`, `/tickets/bulk-restore`, `/tickets/bulk-purge` | Dasselbe für `{ ticketIds: string[] }` (1–200 interne IDs). Antwort `{ done: number, skipped: { id, reason }[] }` – nicht mögliche Tickets werden mit Grund übersprungen | `ticket.delete` bzw. `ticket.purge` |
| `GET/POST /views`, `PATCH/DELETE /views/:id` | Gespeicherte Ansichten | `ticket.read` (gemeinsame: `view.manageShared`) |
| `GET /search?q=&semantic=1` | Globale Suche: Tickets, Kunden, Ansprechpartner, Wissensartikel; `semantic=1` ergänzt die Vektorsuche (siehe [KI](#ki-phase-3)) | angemeldet |
| `GET /tickets/:id/analysis`, `POST /tickets/:id/analysis` | KI-Analyse lesen bzw. anstoßen – siehe [KI (Phase 3)](#ki-phase-3) | `ticket.read` / `ticket.write` |
| `GET /tickets/:id/similar` | Ähnliche Tickets und freigegebene Wissensartikel | `ticket.read` |

### Papierkorb

Tickets im Papierkorb erscheinen nur mit `filter.trash = true`. `GET /tickets/:id` und `GET /tickets/:id/timeline` liefern sie weiterhin (Kunde des Tickets vorausgesetzt) – lesend, mit `deletedAt`, `deletedBy: { id, name } | null` und `purgeAt` (Zeitpunkt der endgültigen Löschung; bei nicht gelöschten Tickets jeweils `null`); dieselben drei Felder tragen die Einträge von `GET /tickets`. Jeder schreibende Aufruf zu einem Ticket im Papierkorb antwortet mit 409 `conflict` („Ticket #… liegt im Papierkorb. Stellen Sie es wieder her, um es zu bearbeiten.“). Endgültig gelöschte Tickets liefern 404. Die Aufbewahrungsfrist steht in `GET /meta` unter `trashRetentionDays`; die Rechte `ticket.delete` und `ticket.purge` unter `me.permissions`. Im Verlauf erscheinen zusätzlich die Aktionen `ticket.delete` und `ticket.restore`. Regeln und Begründungen: [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 11.

## Kunden und Verträge

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET/POST /organizations`, `GET/PATCH /organizations/:id` | Kunden. `defaultHourlyRateCents` ändert nur, wer `contract.write` hat; Anlegen sowie `customerNumber` und `domains` nur mit Zugriff auf alle Kunden. `defaultLanguage: "DE" \| "EN"` – Standardsprache der Kundenkommunikation; `GET` liefert sie und je Ansprechpartner `language` | `customer.read` / `customer.write` |
| `GET /organizations/:id/options` | Aktive Ansprechpartner und aktuell gültige Verträge für Auswahlfelder | `customer.read` |
| `POST /organizations/:id/contacts`, `PATCH /contacts/:id` | Ansprechpartner. Seit Phase 2 bestimmt `email`, welchem Kunden eingehende E-Mails zugeordnet werden: Benutzer mit eingeschränktem Kundenumfang können keine Adresse hinterlegen, die bereits Ansprechpartner oder Domain eines anderen Kunden ist (403). `language: "DE" \| "EN" \| null` – Sprache für E-Mails und Kundenportal (`null` = Standardsprache des Kunden) | `customer.write` |
| `POST /organizations/:id/contracts`, `PUT /contracts/:id` | Supportverträge (vollständiger Ersatz inkl. Sätze) | `contract.write` |
| `GET /organizations/:id/logo` | Logo des Kunden (Bilddatei aus der eigenen Ablage) | `customer.read` |
| `POST /organizations/:id/logo` | Logo hochladen (`multipart/form-data`, Feld `file`) | `customer.write` |
| `DELETE /organizations/:id/logo` | Logo entfernen und automatische Suche abschalten | `customer.write` |
| `POST /organizations/:id/logo/search` | Logo sofort auf der Website der Kunden-Domain suchen | `customer.write` |
| `PUT /organizations/:id/ai-policy` | KI-Verarbeitung für den Kunden erlauben oder ausschalten (`{ aiProcessing: "ALLOWED" \| "DISABLED" }`); `GET /organizations/:id` liefert `aiProcessing`, `aiProcessingChangedAt` und `canManageAi` | `ai.manage` (Administratoren) |

### Kundenlogos

Lesemodelle mit Kunde tragen die Adresse des Logos: `GET /organizations` je Eintrag `logoUrl`, `GET /tickets` und `GET /tickets/:id` in `organization.logoUrl` (`string` oder `null` ohne Logo). Die Adresse lautet `/api/v1/organizations/:id/logo?v=<Prüfsumme>` und ändert sich mit jeder neuen Datei. `GET /organizations/:id` liefert zusätzlich:

```ts
logo: {
  url: string | null;
  source: "FETCHED" | "UPLOADED" | null;   // gefunden bzw. hochgeladen
  sourceUrl: string | null;                // gefunden: Adresse der Datei
  domain: string | null;                   // gefunden: Domain, auf der gesucht wurde
  format: "PNG" | "JPEG" | "GIF" | "WebP" | "ICO" | null;
  sizeBytes: number | null;
  updatedAt: string | null;
  autoFetch: boolean;                      // false nach „Logo entfernen“ – keine automatische Suche
  pending: boolean;                        // Suche angefordert (neue Domain), folgt mit dem nächsten Lauf des Workers
  checkedAt: string | null;                // letzter Suchversuch
  error: string | null;                    // Grund des letzten erfolglosen Versuchs, z. B. "kunde.de ist nicht auflösbar."
  searchDomains: string[];                 // Domains, auf denen gesucht wird (ohne Freemail-Anbieter)
  searchEnabled: boolean;                  // false bei LOGO_FETCH_ENABLED=false
}
```

- **`GET …/logo`** liefert die Datei mit dem aus dem Inhalt ermittelten Typ (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/x-icon`), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `ETag` und – mit passendem `v` – `Cache-Control: private, max-age=604800, immutable`. Ohne Logo oder bei fremdem Kunden: 404.
- **`POST …/logo`**: PNG, JPEG, GIF, WebP oder ICO, mindestens 16 × 16 Pixel, höchstens 256 KB; maßgeblich ist der Inhalt, nicht Dateiname oder Typangabe. SVG und andere Formate: 400 `validation`; zu groß: 413 `too_large`. Antwort: das `logo`-Objekt. Ein hochgeladenes Logo wird nie automatisch ersetzt.
- **`DELETE …/logo`**: Antwort das `logo`-Objekt mit `autoFetch: false`.
- **`POST …/logo/search`** – ohne Körper; sucht sofort (höchstens drei Domains, je 5 s) und schaltet die automatische Suche wieder ein. Antwort immer 200: `{ found: boolean, reason: string | null, logo }` – ohne Fund nennt `reason` den Grund, ein vorhandenes Logo bleibt. Mit `LOGO_FETCH_ENABLED=false`: 409 `conflict`.

Wie gesucht wird und welche Schutzmaßnahmen gelten, beschreibt [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 10.

## Anhänge

| Methode und Pfad | Zweck |
|---|---|
| `POST /attachments` | `multipart/form-data` mit `file`, `ticketId`, optional `commentId` (nur eigene Nachrichten) |
| `GET /attachments/:id[?inline=1]` | Download; `inline` nur für PNG, JPEG, GIF, WebP |
| `DELETE /attachments/:id` | Eigenen, noch nicht zugeordneten Upload entfernen |

## E-Mail (Phase 2)

Der ServiceDesk ruft das Support-Postfach über Microsoft Graph ab (Hintergrundjob `mail.sync`) und sendet öffentliche Antworten darüber (Job `mail.send`). Ohne die Umgebungsvariable `MAIL_MAILBOX` ist die Anbindung ausgeschaltet: Alle Routen dieses Abschnitts bleiben erreichbar, `GET /mail/status` liefert `enabled: false`, und ein Versandwunsch wird mit `mail_disabled` abgelehnt. Ein Administrator kann die Anbindung zusätzlich pausieren (`isActive: false` in den Postfach-Einstellungen).

Gemeinsame Typen und Regeln:

```ts
type MailAddress = { address: string; name: string | null };   // address immer in Kleinbuchstaben
type MailDirection = "INBOUND" | "OUTBOUND";
type MailStatus =
  | "PROCESSED" | "UNASSIGNED" | "IGNORED"   // nur Eingang: zugeordnet · wartet auf manuelle Zuordnung · aussortiert
  | "QUEUED" | "SENDING" | "SENT"            // nur Ausgang: vorgemerkt · Entwurf liegt im Postfach · an Exchange übergeben
  | "FAILED";                                 // Eingang: Verarbeitung fehlgeschlagen · Ausgang: Versand oder Zustellung fehlgeschlagen
```

- Zeitpunkte sind ISO-8601-Zeichenketten in UTC oder `null`.
- `bodyHtml` ist stets bereinigtes HTML (nur Textformatierung, keine entfernten Inhalte). Eingebettete Bilder aus E-Mails verweisen auf Anhänge des Systems: `<img src="/api/v1/attachments/<id>?inline=1" alt="…">`; nicht übernommene Bilder erscheinen als Text `[Bild: <Alternativtext>]`.
- „Zuordnen“ (Liste nicht zugeordneter E-Mails, Zuordnen, Aussortieren, erneut Verarbeiten) darf nur, wer **alle Kunden** sehen darf und `ticket.write` hat (Administratoren und Agenten ohne Kundenbeschränkung). `GET /mail/status` liefert dazu `canTriage`. Für andere Benutzer antworten diese Routen mit 403; einzelne nicht zugeordnete E-Mails mit 404.
- E-Mails, die zu einem Ticket gehören, sieht, wer den Kunden des Tickets sehen darf – sonst 404.
- Seitenweise Listen: `limit` (1–100, Standard 50) und `cursor`; die Antwort enthält `nextCursor` (`string` oder `null` = keine weitere Seite). Für die nächste Seite `cursor=<nextCursor>` senden.

Zusätzliche Fehlercodes:

| Code | HTTP | Bedeutung |
|---|---|---|
| `mail_disabled` | 409 | Die E-Mail-Anbindung ist nicht eingerichtet (`MAIL_MAILBOX` fehlt) oder vom Administrator pausiert. `message` nennt den Grund |
| `mail_unavailable` | 502 | Microsoft Graph ist nicht erreichbar oder verweigert den Zugriff (nur bei Zuordnen und erneut Verarbeiten, die das Postfach lesen). `message` ist eine deutsche, für Administratoren verständliche Beschreibung; der Vorgang kann wiederholt werden |

### Übersicht der Routen

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /mail/status` | Zustand der Anbindung und Zähler | angemeldet |
| `GET /tickets/:id/mail` | Angaben für den Antwort-Editor | `ticket.read`, Kunde des Tickets |
| `POST /tickets/:id/comments` mit `email` | Öffentliche Antwort zusätzlich per E-Mail senden | `ticket.write`, Kunde des Tickets |
| `PATCH /tickets/:id` mit `ccEmails` | Standard-CC-Empfänger des Tickets pflegen | `ticket.write`, Kunde des Tickets |
| `GET /mail/messages/:id` | Einzelne E-Mail mit vollständigem Inhalt („Original anzeigen“) | `ticket.read`; mit Ticket: Kunde des Tickets, ohne Ticket: Zuordnen |
| `GET /mail/inbox` | Eingegangene E-Mails ohne Ticket (Zuordnungsliste) | `ticket.read` + Zuordnen |
| `POST /mail/messages/:id/assign` | E-Mail einem Ticket oder Kunden zuordnen | `ticket.write` + Zuordnen |
| `POST /mail/messages/:id/ignore` | E-Mail aussortieren | `ticket.write` + Zuordnen |
| `POST /mail/messages/:id/reprocess` | Fehlgeschlagene oder aussortierte E-Mail erneut verarbeiten | `ticket.write` + Zuordnen |
| `GET /mail/outbox` | Ausgehende E-Mails im eigenen Kundenumfang | `ticket.read` |
| `POST /mail/messages/:id/retry` | Fehlgeschlagene ausgehende E-Mail erneut senden | `ticket.write`, Kunde des Tickets |
| `GET /tickets/:id/forward` | Angaben für den Weiterleitungs-Editor | `ticket.read`, Kunde des Tickets |
| `POST /tickets/:id/forward` | Ticket an Dritte weiterleiten | `ticket.write`, Kunde des Tickets |
| `GET /forward-targets` | Aktive Weiterleitungsziele | `ticket.read` |
| `GET/POST /admin/forward-targets`, `PATCH/DELETE /admin/forward-targets/:id` | Weiterleitungsziele verwalten | `mail.manage` (Administratoren) |
| `GET /reply-templates` | Aktive Antwortvorlagen | angemeldet |
| `GET/POST /admin/reply-templates`, `PATCH/DELETE /admin/reply-templates/:id` | Antwortvorlagen verwalten | `catalog.manage` (Administratoren) |
| `GET/PATCH /admin/mail/settings` | Postfach-Einstellungen (Signatur, Anzeigename, Pause) | `mail.manage` (Administratoren) |
| `POST /mail/test` | Verbindungstest gegen Microsoft Graph | `mail.manage` (Administratoren) |

Die eigenen Berechtigungen stehen wie bisher in `GET /meta` unter `me.permissions` (neu: `mail.manage`).

### Zustand: `GET /mail/status`

```ts
{
  enabled: boolean;              // false: MAIL_MAILBOX nicht gesetzt
  canTriage: boolean;            // darf der Benutzer nicht zugeordnete E-Mails bearbeiten?
  mailbox: null | {              // null genau dann, wenn enabled = false
    address: string;
    displayName: string | null;
    isActive: boolean;           // false: vom Administrator pausiert – kein Abruf, kein Versand
    lastSyncAt: string | null;   // letzte vollständige Synchronisation
    lastSyncError: string | null;   // deutsche Fehlermeldung des letzten Laufs; null nach einem erfolgreichen Lauf
    lastSyncErrorAt: string | null;
    syncFromAt: string | null;   // ältere Nachrichten des Postfachs werden nie importiert; null, bis der Worker das Postfach eingerichtet hat
  };
  counts: {
    unassigned: number;          // Eingang, Status UNASSIGNED – 0 für Benutzer ohne Zuordnungsrecht
    failedInbound: number;       // Eingang, Status FAILED – 0 für Benutzer ohne Zuordnungsrecht
    failedOutbound: number;      // Ausgang, Status FAILED – im eigenen Kundenumfang
    queuedOutbound: number;      // Ausgang, Status QUEUED oder SENDING – im eigenen Kundenumfang
  };
}
```

### Antworten per E-Mail

**`GET /tickets/:id/mail`** – vor dem Öffnen des Antwort-Editors abrufen:

```ts
{
  enabled: boolean;              // kann jetzt per E-Mail gesendet werden? (eingerichtet und nicht pausiert)
  mailbox: string | null;        // Absenderadresse (Support-Postfach); null, wenn nicht eingerichtet
  defaultTo: MailAddress[];      // Vorschlag für „An“: Ansprechpartner des Tickets, sonst Absender der jüngsten Kunden-E-Mail (0 oder 1 Eintrag)
  ccEmails: string[];            // Vorschlag für „CC“: Ticket.ccEmails ohne Postfach und ohne defaultTo
  suggestions: MailAddress[];    // Auswahl für die Eingabefelder: aktive Ansprechpartner des Kunden, danach Adressen aus dem E-Mail-Verlauf
  signaturePreviewHtml: string;  // Signatur mit den Angaben des angemeldeten Benutzers ("" = keine Signatur) – in der Sprache von language.current
  subjectPreview: string;        // Betreff, den die E-Mail an defaultTo tragen wird, z. B. "AW: Druckproblem [SD-1042]" bzw. "RE: …"
  language: {                    // Sprache der E-Mail (MAIL.md, Abschnitt 6.10)
    current: "DE" | "EN";        // für defaultTo
    fallback: "DE" | "EN";       // für Empfänger, die kein Ansprechpartner des Kunden sind: Sprache des Ansprechpartners des Tickets
    source: "contact" | "organization" | "default";
    byAddress: Record<string, "DE" | "EN">;   // Sprache je Adresse der aktiven Ansprechpartner des Kunden
    previews: Record<"DE" | "EN", { subject: string; signatureHtml: string }>;
    detected: "DE" | "EN" | null;  // vermutete Sprache der jüngsten Kundennachricht (Hinweis), null = unklar
    contactId: string | null;      // Ansprechpartner des Tickets
  };
  limits: { to: number; cc: number; attachmentsMb: number };   // derzeit 10, 20 und MAIL_MAX_ATTACHMENTS_MB (Standard 20)
}
```

Beim Senden bestimmt der Server die Sprache selbst (erster Empfänger unter „An“, der Ansprechpartner des Kunden ist, sonst der Ansprechpartner des Tickets) – Präfix `AW:`/`RE:`, Signatur und Portal-Hinweis folgen ihr. `GET /tickets/:id/forward` liefert zusätzlich `language` (Sprache des Kunden des Tickets; Präfix `WG:`/`FW:`).

**`POST /tickets/:id/comments`** – der Anfragekörper kennt zusätzlich:

```ts
email?: {
  send: boolean;       // false: wie ohne `email`
  to?: string[];       // 1–10 Adressen, Pflicht bei send = true
  cc?: string[];       // 0–20 Adressen
}
```

- Nur mit `kind: "PUBLIC_REPLY"`. `send: true` bei `INTERNAL_NOTE` oder `CUSTOMER_MESSAGE`: 400 `validation` („Interne Notizen können nicht per E-Mail versendet werden.“) – es wird nichts gespeichert. Die Datenbank verhindert den Versand interner Notizen zusätzlich selbst.
- Adressen werden geprüft, klein geschrieben und dedupliziert; eine Adresse aus `to` entfällt in `cc`. Ungültige Adresse, leeres `to`, mehr als 10/20 Einträge oder das Support-Postfach selbst als Empfänger: 400 `validation`.
- Die Anhänge der Antwort (`attachmentIds`) werden mitgesendet. Sind sie zusammen größer als `limits.attachmentsMb`: 400 `validation` – die Uploads bleiben für einen neuen Versuch erhalten.
- Anbindung nicht eingerichtet oder pausiert: 409 `mail_disabled`.
- Erfolg: 201 `{ id: string, visibility: "PUBLIC", mailMessageId: string }` (`mailMessageId: null` ohne Versand). Die E-Mail ist damit zum Versand vorgemerkt (`QUEUED`) – Empfänger, Betreff und Inhalt (Antworttext, eingebettete Bilder durch ihren Alternativtext ersetzt, darunter die Signatur) stehen fest. Der Versand folgt innerhalb weniger Sekunden im Hintergrund; den Fortschritt zeigt `mail.status` im Verlauf. `Ticket.ccEmails` wird auf die verwendete CC-Liste gesetzt.

**`PATCH /tickets/:id`** nimmt `ccEmails: string[]` an (höchstens 20 gültige Adressen; werden klein geschrieben und dedupliziert, ungültige: 400). `GET /tickets/:id` liefert `ccEmails: string[]`. Eingehende E-Mails ergänzen die Liste um ihre weiteren Empfänger (An/CC ohne Postfach und Absender), sofern der Absender zum Kunden des Tickets gehört.

### Verlauf: Feld `mail` je Nachricht

`GET /tickets/:id/timeline` liefert in `comments[]` zusätzlich `mail` (`null`, wenn zur Nachricht keine E-Mail gehört):

```ts
// eingegangene E-Mail (Kundennachricht; bei einem Unzustellbarkeitsbericht eine interne Systemnotiz;
// bei der Antwort eines Weiterleitungsempfängers eine interne Nachricht mit forward: true)
{ direction: "INBOUND"; messageId: string; subject: string; from: MailAddress; to: MailAddress[]; cc: MailAddress[]; receivedAt: string | null; forward: boolean;
  // von einem Mitarbeiter weitergeleitete E-Mail eines Kunden (MAIL.md, Abschnitt 6.11): from ist dann der ursprüngliche Absender
  forwardedBy: null | { staffName: string; staffEmail: string; originalFrom: MailAddress | null; originalSentAt: string | null; originalSubject: string | null } }

// per E-Mail gesendete öffentliche Antwort bzw. automatische Eingangsbestätigung
{
  direction: "OUTBOUND"; messageId: string; subject: string;
  status: "QUEUED" | "SENDING" | "SENT" | "FAILED";
  acknowledgement: boolean;       // true: Eingangsbestätigung (Nachricht des Systems), keine Antwort eines Mitarbeiters
  forward: boolean;               // true: Weiterleitung an Dritte (interne Nachricht), keine Antwort an den Kunden
  statusReason: string | null;    // z. B. "Versuch 2 von 5 fehlgeschlagen: …", "Versand fehlgeschlagen: …", "Unzustellbar: …"
  to: MailAddress[]; cc: MailAddress[];
  sentAt: string | null;
  attempts: number;               // bisherige Fehlversuche (höchstens 5)
  lastError: string | null;
  nextAttemptAt: string | null;   // bei QUEUED/SENDING: nächster automatischer Versuch; bei FAILED null; bei SENT ohne Bedeutung
}
```

Jede Nachricht trägt außerdem `forward`: `null` – oder bei Weiterleitungen `{ kind: "FORWARD", label }` („Weitergeleitet an …“) bzw. bei Antworten darauf `{ kind: "FORWARD_REPLY", label }` („Antwort von … (Weiterleitung)“); `label` ist der Name des Weiterleitungsziels, sonst die Adresse(n). Beide sind `visibility: "INTERNAL"`; Antworten Dritter haben `authorType: "THIRD_PARTY"` und `authorName` = `label`.

`messageId` ist die Kennung für `GET /mail/messages/:id` („Original anzeigen“) und – bei `status: "FAILED"` – für `POST /mail/messages/:id/retry`. Bei Kundennachrichten ohne bekannten Ansprechpartner ist `authorName` der Name bzw. die Adresse aus der E-Mail. In `events[]` erscheinen zusätzlich die Aktionen `mail.assign`, `mail.retry` und `mail.delivery_failed`.

### Einzelne E-Mail: `GET /mail/messages/:id`

```ts
{
  id: string; direction: MailDirection; status: MailStatus; statusReason: string | null;
  acknowledgement: boolean;        // Eingangsbestätigung
  forward: boolean;                // Weiterleitung an Dritte bzw. Antwort darauf
  subject: string;
  from: MailAddress;               // Ausgang: das Support-Postfach
  to: MailAddress[]; cc: MailAddress[];
  replyTo: string | null;          // Reply-To-Adresse des Absenders
  receivedAt: string | null; sentAt: string | null;
  bodyHtml: string;                // vollständige bereinigte E-Mail (Eingang, mit zitiertem Verlauf) bzw. genau der gesendete Inhalt (Ausgang)
  hasAttachments: boolean;
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number }[];   // Anhänge der zugehörigen Ticketnachricht (bei Weiterleitungen: die mitgesendeten Anhänge des Tickets); leer ohne Ticket
  headers: Record<string, string>; // Auswahl der Kopfzeilen in Kleinbuchstaben, z. B. "message-id", "auto-submitted", "return-path"
  internetMessageId: string | null;
  attempts: number; lastError: string | null; nextAttemptAt: string | null;
  ticket: null | { id: string; number: number; subject: string; status: TicketStatus; organization: { id: string; name: string } };
  commentId: string | null;
  forwardOrigin: null | {          // Eingang: erkannte Weiterleitung eines Mitarbeiters (MAIL.md, Abschnitt 6.11)
    staffName: string; staffEmail: string;
    from: MailAddress | null;      // ursprünglicher Absender (null: keine gültige Adresse im Kopf, dann steht er in fromText)
    fromText: string; sentAt: string | null; subject: string | null;
    verified: boolean;             // Absender (Mitarbeiter) von Exchange bestätigt
    verification: string;          // Ergebnis der Absenderprüfung in Worten
    assignable: boolean;           // true: Vorschläge und Zuordnung gelten dem ursprünglichen Absender
  };
  suggestions: null | {            // nur für eingegangene E-Mails ohne Ticket (bei assignable: für den ursprünglichen Absender)
    senderDomain: string;
    senderDomainIsPublic: boolean; // Freemail-Domain: kann keinem Kunden als Domain hinterlegt werden
    organizations: { id: string; name: string; isActive: boolean; match: "contact" | "domain"; contact: { id: string; name: string; isActive: boolean } | null }[];
  };
}
```

Fehler: 404 `not_found` (unbekannt oder außerhalb des eigenen Umfangs).

### Zuordnung nicht zugeordneter E-Mails

**`GET /mail/inbox?status=UNASSIGNED|IGNORED|FAILED&limit=&cursor=`** (`status` Standard `UNASSIGNED`; neueste zuerst):

```ts
{
  items: {
    id: string; from: MailAddress; subject: string; receivedAt: string | null;
    preview: string;               // erste 200 Zeichen des Textes
    hasAttachments: boolean;       // Anhänge liegen bis zur Zuordnung nur im Postfach
    status: "UNASSIGNED" | "IGNORED" | "FAILED";
    statusReason: string | null;   // z. B. "Der Absender ist keinem Kunden zugeordnet.", "Automatisch erzeugte Nachricht (Auto-Submitted: auto-replied)"
    attempts: number;              // nur bei FAILED von Belang: bisherige Verarbeitungsversuche (höchstens 5)
    nextAttemptAt: string | null;  // nächster automatischer Versuch; null = keiner mehr
    originalFrom: MailAddress | null; // von einem Mitarbeiter weitergeleitet (Absender bestätigt): der ursprüngliche Absender
  }[];
  nextCursor: string | null;
}
```

Fehler: 403 `forbidden` (kein Zuordnungsrecht), 400 `validation` (unbekannter `status`).

**`POST /mail/messages/:id/assign`** – genau eine der beiden Formen (weitere Felder: 400):

```ts
{ ticketId: string }                 // interne ID oder Ticketnummer: E-Mail wird Kundennachricht dieses Tickets
// oder
{
  organizationId: string;            // neues Ticket für diesen Kunden (Kanal E-Mail, Betreff aus der E-Mail)
  contactId?: string;                // vorhandener Ansprechpartner des Kunden als Verfasser …
  newContact?: { lastName: string; firstName?: string | null; phone?: string | null; mobile?: string | null; position?: string | null };   // … oder neuer Ansprechpartner mit der Absenderadresse (nicht beides; verlangt `customer.write`)
  addDomain?: boolean;               // Domain des Absenders beim Kunden hinterlegen (verlangt `customer.write`)
}
```

Ohne `contactId` und `newContact` wird ein aktiver Ansprechpartner des Kunden mit der Absenderadresse verwendet, falls es ihn gibt; sonst bleibt das Ticket ohne Ansprechpartner. Bei einer Weiterleitung eines Mitarbeiters mit `forwardOrigin.assignable` ist „Absender“ in allen Fällen der ursprüngliche Absender (Adresse, Domain, neuer Ansprechpartner); seine Nachricht wird Kundennachricht, der Text des Mitarbeiters interne Notiz (MAIL.md, Abschnitt 6.11). Die Anhänge werden bei der Zuordnung aus dem Postfach geholt; existiert die E-Mail dort nicht mehr, entsteht das Ticket aus dem gespeicherten Text mit einem sichtbaren Hinweis.

Antwort 200:

```ts
{ mailMessageId: string; ticketId: string; ticketNumber: number; commentId: string; createdTicket: boolean; alreadyAssigned: boolean }
```

Der Aufruf ist wiederholbar: Eine bereits zugeordnete E-Mail liefert mit demselben Ziel ihr Ticket (`alreadyAssigned: true`, `createdTicket: false`). Fehler:

| Status / Code | Anlass |
|---|---|
| 400 `validation` | Ansprechpartner gehört nicht zum Kunden; Kunde deaktiviert; `addDomain` mit Freemail-Domain; E-Mail ohne gültigen Absender; fehlerhafter Anfragekörper |
| 403 `forbidden` | kein Zuordnungsrecht; `newContact` oder `addDomain` ohne `customer.write` |
| 404 `not_found` | E-Mail, Ticket oder Kunde unbekannt |
| 409 `conflict` | E-Mail ist nicht (mehr) im Status `UNASSIGNED` oder bereits einem anderen Ziel zugeordnet; Ticket geschlossen oder zusammengeführt; Domain bereits bei einem anderen Kunden hinterlegt |
| 502 `mail_unavailable` | Postfach vorübergehend nicht lesbar – nichts wurde geändert |

**`POST /mail/messages/:id/ignore`** – Körper `{}` oder `{ "reason": "…" }` (höchstens 200 Zeichen). Antwort `{ id: string, status: "IGNORED" }`; wiederholbar. Nur für `UNASSIGNED` (sonst 409). Im Postfach bleibt die E-Mail unverändert.

**`POST /mail/messages/:id/reprocess`** – ohne Körper; für eingegangene E-Mails ohne Ticket im Status `FAILED` oder `IGNORED` (sonst 409; mit Ticket 404). Aussortierte E-Mails werden dabei wie gewöhnliche behandelt (die Prüfung auf automatische Nachrichten entfällt). Antwort:

```ts
{ id: string; status: MailStatus; statusReason: string | null; outcome: "ticket" | "reply" | "forward_reply" | "unassigned" | "ignored" | "bounce"; ticketId: string | null; ticketNumber: number | null }
```

Fehler wie oben, zusätzlich 409, wenn die E-Mail im Postfach nicht mehr existiert und nie vollständig gespeichert wurde.

### Ausgang

**`GET /mail/outbox?status=FAILED|QUEUED|SENDING|SENT&limit=&cursor=`** (`status` Standard `FAILED`; neueste zuerst; nur Tickets im eigenen Kundenumfang):

```ts
{
  items: {
    id: string; status: "FAILED" | "QUEUED" | "SENDING" | "SENT"; statusReason: string | null;
    subject: string; to: MailAddress[]; cc: MailAddress[];
    attempts: number; lastError: string | null; nextAttemptAt: string | null;
    sentAt: string | null; createdAt: string;
    commentId: string | null;
    acknowledgement: boolean;   // Eingangsbestätigung
    forward: boolean;           // Weiterleitung an Dritte
    ticket: { id: string; number: number; subject: string; status: TicketStatus; organization: { id: string; name: string } } | null;
  }[];
  nextCursor: string | null;
}
```

**`POST /mail/messages/:id/retry`** – ohne Körper; stellt eine ausgehende E-Mail im Status `FAILED` mit unveränderten Empfängern und unverändertem Inhalt erneut in den Versand. Antwort `{ id: string, status: "QUEUED" }`. Fehler: 404 (unbekannt, keine ausgehende E-Mail oder fremder Kunde), 409 `conflict` (nicht im Status `FAILED`), 409 `mail_disabled`.

Ablauf des Versands, soweit für die Anzeige von Belang: `QUEUED` → `SENDING` → `SENT`. Vorübergehende Fehler werden nach 1, 5, 15 und 60 Minuten erneut versucht (`attempts`, `nextAttemptAt`, `statusReason`); nach dem fünften Fehlversuch, bei dauerhaften Fehlern (ungültiger Empfänger, fehlende Berechtigung) sofort, wird die E-Mail `FAILED`. Geht zu einer gesendeten E-Mail ein Unzustellbarkeitsbericht ein, wechselt sie ebenfalls auf `FAILED` (`statusReason` beginnt mit „Unzustellbar:“), und im Ticket entsteht eine interne Systemnotiz.

### Weiterleitung an Dritte

Ein Ticket lässt sich an Dritte weiterleiten, etwa an den Support eines Herstellers. Im Ticket entsteht eine **interne** Nachricht (`forward.kind = "FORWARD"`), die E-Mail geht ausschließlich an die angegebenen Empfänger. Sie ist keine Antwort an den Kunden: `firstRespondedAt`, `lastAgentReplyAt`, SLA-Fristen und Bearbeiter bleiben unverändert. Verhalten im Einzelnen: [MAIL.md](MAIL.md), Abschnitt 6.7.

**`GET /tickets/:id/forward`**:

```ts
{
  enabled: boolean;                // jetzt weiterleitbar? (Anbindung eingerichtet und nicht pausiert)
  mailbox: string | null;          // Absenderadresse
  subjectPreview: string;          // "WG: <Ticketbetreff> [SD-1042]"
  signaturePreviewHtml: string;
  targets: { id: string; name: string; address: string; description: string | null }[];   // aktive Weiterleitungsziele
  suggestions: MailAddress[];      // Ziele und Empfänger früherer Weiterleitungen dieses Tickets – nie Adressen des Kunden
  quotable: { id: string; authorName: string; fromCustomer: boolean; createdAt: string; preview: string }[];   // Kundennachrichten und öffentliche Antworten
  defaultQuoteIds: string[];       // Vorauswahl: erste Nachricht des Kunden
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string; fromCustomer: boolean; internal: boolean }[];
  customer: { addresses: string[]; domains: string[] };   // als Empfänger ausgeschlossen
  closed: boolean;                 // geschlossene Tickets lassen sich nicht weiterleiten
  limits: { to: number; cc: number; attachmentsMb: number };
}
```

**`POST /tickets/:id/forward`**:

```ts
{
  to: string[];                    // 1–10 Adressen
  cc?: string[];                   // 0–20 Adressen
  bodyHtml?: string;               // eigener Text (freiwillig)
  quoteCommentIds?: string[];      // zitierte Nachrichten (nur Kundennachrichten und öffentliche Antworten dieses Tickets)
  attachmentIds?: string[];        // mitgesendete Anhänge (nur Anhänge dieses Tickets, die zu einer Nachricht gehören)
  setWaitingThirdParty?: boolean;  // Status auf „Wartet auf Dritte“ (WAITING_THIRD_PARTY) setzen
}
```

Antwort 201 `{ id: string, visibility: "INTERNAL", mailMessageId: string }`; die E-Mail ist vorgemerkt (`QUEUED`) und wird sofort im Hintergrund gesendet. Fehler: 400 `validation` (kein Empfänger, ungültige Adresse, Support-Postfach, **Adresse oder Domain des Kunden**, fremde bzw. interne Nachricht als Zitat, fremder Anhang, Anhänge zu groß), 404 (Ticket außerhalb des Kundenumfangs), 409 `conflict` (Ticket geschlossen oder im Papierkorb), 409 `mail_disabled`. Im Audit-Log: `ticket.forward` mit Empfängern, Betreff und Anzahl der Zitate und Anhänge (ohne Text).

Antworten der Empfänger ordnet der E-Mail-Eingang dem Ticket als interne Nachricht zu (`authorType: "THIRD_PARTY"`, `forward.kind = "FORWARD_REPLY"`); ein Ticket in `WAITING_THIRD_PARTY` wird dabei `OPEN`.

**Weiterleitungsziele:**

| Methode und Pfad | Anfrage | Antwort |
|---|---|---|
| `GET /forward-targets` | – | `{ id, name, address, description }[]` – nur aktive, sortiert nach `sortOrder`, dann Name |
| `GET /admin/forward-targets` | – | `{ id, name, address, description, isActive, sortOrder, createdAt, updatedAt, createdBy: { id, name } \| null }[]` |
| `POST /admin/forward-targets` | `{ name: string (2–120), address: string (E-Mail-Adresse), description?: string \| null (höchstens 300), isActive?: boolean, sortOrder?: number (0–10.000) }` | 201 `{ id }` |
| `PATCH /admin/forward-targets/:id` | beliebige Teilmenge derselben Felder | `{ id }` |
| `DELETE /admin/forward-targets/:id` | – | 204 |

Adressen werden klein geschrieben; ungültige Adresse oder das Support-Postfach: 400. Doppelter Name: 409. Unbekanntes Ziel: 404. Im Audit-Log: `forward_target.create`, `.update`, `.delete`.

### Antwortvorlagen

| Methode und Pfad | Anfrage | Antwort |
|---|---|---|
| `GET /reply-templates` | – | `{ id: string, name: string, bodyHtml: string, bodyHtmlEn: string \| null }[]` – nur aktive, sortiert nach `sortOrder`, dann Name |
| `GET /admin/reply-templates` | – | `{ id, name, bodyHtml, bodyHtmlEn, isActive: boolean, sortOrder: number, createdAt, updatedAt, createdBy: { id, name } \| null }[]` |
| `POST /admin/reply-templates` | `{ name: string (2–120), bodyHtml: string (1–100.000), bodyHtmlEn?: string \| null, isActive?: boolean, sortOrder?: number (0–10.000) }` – `bodyHtmlEn`: englische Fassung (leer = keine) | 201 `{ id }` |
| `PATCH /admin/reply-templates/:id` | beliebige Teilmenge derselben Felder | `{ id }` |
| `DELETE /admin/reply-templates/:id` | – | 204 |

`bodyHtml` wird wie Nachrichten bereinigt; eine leere Vorlage: 400. Doppelter Name: 409 `conflict`. Unbekannte Vorlage: 404.

### Postfach-Einstellungen und Verbindungstest

**`GET /admin/mail/settings`** und **`PATCH /admin/mail/settings`** liefern:

```ts
{
  enabled: boolean;                 // false: MAIL_MAILBOX nicht gesetzt (dann sind alle übrigen Felder null bzw. Vorgaben)
  address: string | null;           // nur lesbar (Umgebungsvariable MAIL_MAILBOX)
  displayName: string | null;       // Bezeichnung des Postfachs im ServiceDesk (den Absendernamen der E-Mails bestimmt Exchange)
  isActive: boolean;                // false = pausiert: kein Abruf, kein Versand; vorgemerkte E-Mails bleiben liegen
  signatureHtml: string | null;     // bereinigtes HTML mit Platzhaltern
  signaturePreviewHtml: string;     // Vorschau mit den Angaben des angemeldeten Benutzers
  placeholders: string[];           // ["{{agent.name}}", "{{agent.email}}"]
  syncFromAt: string | null;        // nur lesbar
  acknowledgement: {                // automatische Eingangsbestätigung für neue Tickets aus E-Mails
    enabled: boolean;               // Standard: false
    bodyHtml: string | null;        // gespeicherter Text (null = noch keiner)
    defaultBodyHtml: string;        // Vorschlag für den ersten Text
    placeholders: string[];         // ["{{ticket.number}}", "{{ticket.subject}}", "{{contact.name}}"]
    intervalMinutes: number;        // höchstens eine Bestätigung je Empfängeradresse in diesem Zeitraum (60)
    staffForwards: boolean;         // auch für Tickets aus Weiterleitungen von Mitarbeitern (an den ursprünglichen Absender); Standard: false
    example: { values: Record<string, string>; subject: string }; // Beispielwerte (Platzhalter ohne Klammern → Wert) und Betreff für die Vorschau
  };
}
```

`PATCH` nimmt eine beliebige Teilmenge von `{ displayName: string | null (höchstens 120), signatureHtml: string | null (höchstens 20.000), signatureHtmlEn: string | null, isActive: boolean, acknowledgementEnabled: boolean, acknowledgementHtml: string | null (höchstens 20.000), acknowledgementHtmlEn: string | null, acknowledgeStaffForwards: boolean }` – `…En` sind die optionalen englischen Fassungen (die Antwort enthält sie als `signatureHtmlEn`, `acknowledgement.bodyHtmlEn`, `acknowledgement.defaultBodyHtmlEn` und `acknowledgement.exampleEn`). Signatur und Bestätigungstext werden bereinigt (Bilder in der Signatur entfallen); leer oder `null` entfernt sie. Unbekannte Platzhalter im Bestätigungstext: 400 `validation`. Einschalten ohne gespeicherten oder mitgesendeten Text sowie Entfernen des Textes bei eingeschalteter Bestätigung: 400 `validation`. Ohne eingerichtete Anbindung: 409 `mail_disabled`.

Die Eingangsbestätigung erscheint im Verlauf (`GET /tickets/:id/timeline`) als Nachricht mit `authorType: "SYSTEM"`, `visibility: "PUBLIC"` und einem `mail`-Objekt der Richtung `OUTBOUND` mit `acknowledgement: true`. Dasselbe Feld `acknowledgement` tragen die Einträge von `GET /mail/outbox` und `GET /mail/messages/:id`; bei allen anderen E-Mails ist es `false`.

**`POST /mail/test`** – ohne Körper; führt echte Aufrufe gegen Microsoft Graph aus, sendet aber nichts (ein Testentwurf wird angelegt und sofort wieder gelöscht). Antwort immer 200:

```ts
{
  ok: boolean;                      // false, sobald ein Schritt fehlgeschlagen ist
  steps: { step: "Konfiguration" | "Anmeldung" | "Postfach" | "Lesen" | "Schreiben" | "Senden"; ok: boolean | null; message: string }[];
}
```

Die Schritte erscheinen in dieser Reihenfolge; nach einem Fehlschlag von „Konfiguration“, „Anmeldung“ oder „Postfach“ endet die Liste. `ok: null` bedeutet „nicht prüfbar“ (betrifft „Senden“, wenn die Sendeberechtigung nur in Exchange Online vergeben ist und deshalb nicht im Zugriffstoken steht). `message` ist ein deutscher, anzeigefertiger Satz.

### Benachrichtigungen

`GET /notifications` liefert je Eintrag zusätzlich `mailMessageId: string | null`. Neue Werte für `type`:

| `type` | Anlass und Empfänger | Ziel in der Oberfläche |
|---|---|---|
| `TICKET_CREATED_BY_EMAIL` | Neues Ticket aus einer E-Mail – alle aktiven Benutzer mit Zugriff auf den Kunden | Ticket (`ticketNumber`) |
| `CUSTOMER_REPLY` | Kundenantwort per E-Mail – Bearbeiter des Tickets; ohne Bearbeiter alle aktiven Benutzer mit Zugriff auf den Kunden | Ticket (`ticketNumber`) |
| `MAIL_UNASSIGNED` | E-Mail ohne Kundenzuordnung (`title` „E-Mail ohne Kundenzuordnung“) oder endgültig nicht verarbeitbare E-Mail (`title` „E-Mail konnte nicht verarbeitet werden“) – alle aktiven Benutzer mit Zuordnungsrecht | E-Mail in der Zuordnungsliste (`mailMessageId`, `ticketNumber` ist `null`); in der Oberfläche `/mail?message=<mailMessageId>` |
| `MAIL_DELIVERY_FAILED` | Versand endgültig fehlgeschlagen (Verfasser der Antwort) oder Unzustellbarkeitsbericht (Verfasser und Bearbeiter) | Ticket (`ticketNumber`) |
| `FORWARD_REPLY` | Antwort eines Weiterleitungsempfängers per E-Mail – Bearbeiter des Tickets; ohne Bearbeiter alle aktiven Benutzer mit Zugriff auf den Kunden | Ticket (`ticketNumber`) |

Wer eine E-Mail selbst zuordnet, erhält dafür keine Benachrichtigung; mit der Zuordnung oder dem Aussortieren gelten die offenen `MAIL_UNASSIGNED`-Meldungen zu dieser E-Mail als gelesen. Deutsche Bezeichnungen und die Zielermittlung stehen in `src/lib/labels.ts` (`NOTIFICATION_TYPE_LABEL`, `MAIL_STATUS_LABEL`, `MAIL_DIRECTION_LABEL`, `notificationTarget`).

## Zeiterfassung

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /time-entries?filter=<json>` | Buchungen mit Summen | `time.read` |
| `POST /time-entries`, `PATCH/DELETE /time-entries/:id` | Buchung anlegen, ändern, löschen (nur Entwürfe; fremde Buchungen nur mit `time.approveAny`). Abrechenbar ohne ermittelbaren Stundensatz: 400 | `time.write` |
| `POST /time-entries/approval` | `{ ids, approve }` – freigeben oder Freigabe zurücknehmen. Zurücknehmen kann, wer freigegeben hat, oder ein Administrator | `time.write` (fremde: `time.approveAny`) |
| `GET /timers`, `POST /timers` | Eigene Timer; Timer für `ticketId` starten oder fortsetzen | `time.read` / `time.write` |
| `POST /timers/:id/pause`, `POST /timers/:id/stop`, `DELETE /timers/:id` | Pausieren; stoppen und buchen; verwerfen | `time.write` |
| `GET/POST /exports`, `GET /exports/:id` | Abrechnungsexporte auflisten, erstellen (`from`, `to`, `organizationId` optional), CSV laden (Prüfsumme im Header `x-content-sha256`; jeder Abruf wird protokolliert) | `time.export` |

## Verwaltung (nur Administratoren)

`GET/POST /admin/users`, `PATCH /admin/users/:id` · `GET/POST /admin/categories`, `PATCH /admin/categories/:id` · `GET/POST /admin/service-types`, `PATCH /admin/service-types/:id` · `GET/POST /admin/sla-policies`, `PUT/DELETE /admin/sla-policies/:id` · Feiertage: `/admin/holidays…` ([unten](#benachrichtigungen-anwesenheit-und-später-senden)) · `GET /admin/audit` · Lexware Office (unten) · KI: `/admin/ai…` ([KI (Phase 3)](#ki-phase-3))

### Lexware Office

Kundenabgleich Lexware Office → ServiceDesk (Regeln und Einrichtung: [LEXWARE.md](LEXWARE.md)). Alle Routen verlangen die Berechtigung `lexware.manage` (nur Administratoren); Agenten erhalten 403.

| Methode und Pfad | Zweck |
|---|---|
| `GET /admin/lexware` | Einstellungen und Zustand des letzten Laufs |
| `PATCH /admin/lexware` | API-Schlüssel hinterlegen, ersetzen oder entfernen; Abgleich ein- oder ausschalten |
| `POST /admin/lexware/test` | Verbindungstest mit dem gespeicherten Schlüssel (nur lesende Aufrufe an Lexware) |
| `POST /admin/lexware/sync` | „Jetzt abgleichen“: Kunden sofort übernehmen; antwortet nach dem Ende des Laufs |

**`GET /admin/lexware`** (ebenso die Antwort von `PATCH`) – der API-Schlüssel selbst wird nie ausgeliefert, auch nicht verschlüsselt:

```ts
{
  encryptionConfigured: boolean;    // false: SETTINGS_ENCRYPTION_KEY fehlt – kein Schlüssel speicherbar
  enabled: boolean;                 // false: weder stündlicher noch manueller Abgleich (Verbindungstest bleibt möglich)
  apiKey: { stored: boolean; last4: string | null; updatedAt: string | null };
  intervalMinutes: number;          // 60 – Takt des Jobs lexware.sync im Worker
  running: boolean;                 // ein Lauf hat begonnen und ist noch nicht beendet
  lastRun: null | {
    startedAt: string; finishedAt: string | null;
    trigger: "manual" | "schedule";
    error: string | null;           // deutsche Meldung, wenn der Lauf abgebrochen ist (z. B. „API-Schlüssel ungültig …“)
    counts: null | {
      fetched: number;              // Kontakte mit Kundenrolle (alle Seiten)
      created: number; updated: number; unchanged: number; skipped: number; errors: number;
      archived: number;             // verknüpfte Kunden, die wegen Archivierung in Lexware deaktiviert wurden
      contactsCreated: number; contactsUpdated: number; contactsSkipped: number;
      domainsAdded: number;
      conflicts: number;            // Domains, Ansprechpartner oder Kundennummern, die bereits einem anderen Kunden gehören
    };
    issues: { lexwareId: string | null; name: string | null; message: string }[];   // höchstens 100 Hinweise
    moreIssues: number;
    pages: number;
  };
  lastSuccessAt: string | null;     // Ende des letzten Laufs ohne Abbruch
}
```

**`PATCH /admin/lexware`** nimmt `{ apiKey?: string | null, enabled?: boolean }`. `apiKey` (10–500 druckbare ASCII-Zeichen ohne Leerzeichen) wird mit AES-256-GCM verschlüsselt gespeichert und ersetzt einen vorhandenen; der erste Schlüssel schaltet den Abgleich ein, wenn `enabled` fehlt. `apiKey: null` entfernt den Schlüssel und schaltet den Abgleich aus. Einschalten ohne Schlüssel: 400 `validation`. Ohne `SETTINGS_ENCRYPTION_KEY`: 409 `settings_key_missing`. Protokolliert wird nur, *dass* der Schlüssel gesetzt, ersetzt oder entfernt wurde (`lexware.settings_update`).

**`POST /admin/lexware/test`** liefert `{ ok, steps: { step, ok: boolean | null, message }[] }` mit den Schritten „API-Schlüssel“ (hinterlegt und entschlüsselbar), „Anmeldung“ (`GET /v1/profile`, nennt den Firmennamen in Lexware) und „Kontakte lesen“ (erste Seite von `GET /v1/contacts?customer=true`, nennt die Anzahl). Ein ungültiger Schlüssel ist kein HTTP-Fehler, sondern ein fehlgeschlagener Schritt. Protokoll: `lexware.test`.

**`POST /admin/lexware/sync`** liefert `{ result: { ok, trigger, counts, issues, moreIssues, pages, error }, settings }` (`settings` wie `GET`). Ein abgebrochener Lauf (Schlüssel ungültig, Lexware nicht erreichbar) ist ebenfalls 200 mit `ok: false` und `error`. 409 `conflict`, wenn kein Schlüssel hinterlegt, der Abgleich ausgeschaltet ist oder bereits ein Lauf aktiv ist (z. B. der stündliche im Worker). Protokoll: `lexware.sync` mit den Zählern; neu angelegte und geänderte Kunden und Ansprechpartner zusätzlich als `organization.create/update` bzw. `contact.create/update` mit `metadata.source = "lexware"`.

`GET /organizations/:id` enthält zusätzlich `lexware: null | { customerNumber, syncedAt, archived }` – gesetzt, wenn der Kunde mit Lexware verknüpft ist.

## KI (Phase 3)

Ticket-Analyse, Wissensartikel, hybride Suche und Verwaltung der KI-Anbieter. Einrichtung, Datenflüsse und Regeln: [AI.md](AI.md). Fehler:

- `409 ai_blocked` – ein KI-Aufruf ist derzeit nicht zulässig; `details.reason`: `disabled` (Hauptschalter aus), `customer_policy` (KI-Verarbeitung des Kunden ausgeschaltet), `llm_not_configured`, `embeddings_not_configured`, `budget` (Monatsbudget erreicht), `encryption` (`SETTINGS_ENCRYPTION_KEY` fehlt). Die Meldung ist für Benutzer formuliert.
- `502 ai_provider_error` – der Anbieter hat abgelehnt oder ist nicht erreichbar (nach Wiederholungen), mit deutscher Meldung.

### Ticket-Analyse

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /tickets/:id/analysis` | Neueste Analyse und Zulässigkeit | `ticket.read` |
| `POST /tickets/:id/analysis` | „Analyse ausführen“: legt die nächste Version an (`{ id, version, status: "PENDING" }`); der Worker führt sie aus. 409 `ai_blocked` (mit Grund) oder `conflict` (läuft bereits) | `ticket.write` |
| `POST /tickets/:id/analysis/:analysisId/apply` | `{ field: "category" \| "priority" \| "questions" }` – Kategorie bzw. Priorität über die normale Ticketänderung übernehmen (Audit-Eintrag `ticket.update` mit `metadata.source = "ai_suggestion"`, `analysisId`, `analysisVersion`); `questions` ändert nichts am Ticket und vermerkt nur die Übernahme. Antwort `{ changed: string[] }` | `ticket.write` |
| `PUT /tickets/:id/analysis/:analysisId/feedback` | `{ rating: "UP" \| "DOWN", comment?: string }` – je Benutzer eine Rückmeldung | `ticket.read` |
| `POST /tickets/:id/knowledge-draft` | Wissensartikel-Entwurf mit KI aus dem Ticket; antwortet nach dem Aufruf mit `{ id, number }` des neuen Entwurfs | `knowledge.write` |

### Copilot

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /tickets/:id/copilot` | `{ availability, canUse, autoLanguage }` – ob „Entwurf mit KI“ jetzt möglich ist (sonst `availability.code`/`message` wie bei der Analyse), ob der Benutzer ihn nutzen darf (Schreibrecht, Ticket offen, nicht im Papierkorb) und welche Sprache „automatisch“ wählt. Ruft keinen KI-Anbieter auf | `ticket.read` |
| `POST /tickets/:id/copilot/draft` | `{ tone?: "FACTUAL" \| "FRIENDLY" \| "SHORT", language?: "AUTO" \| "DE" \| "EN", instruction?: string (≤ 500) }` → `{ id, draftHtml, usedSources: { type: "ticket" \| "article", id, number, title }[], confidence, openQuestions: string[], language, tone }`. Speichert nur `AiDraft` (ohne Text), sendet nichts | `ticket.write` |
| `POST /tickets/:id/copilot/rewrite` | `{ text: string (1–8000), mode: "SHORTER" \| "FRIENDLIER" \| "FORMAL" \| "ENGLISH" }` → `{ text }` (reiner Text) | `ticket.write` |
| `PUT /tickets/:id/copilot/drafts/:draftId/feedback` | `{ rating: "UP" \| "DOWN", comment?: string }` – je Benutzer eine Rückmeldung (`AiFeedback.draftId`) | `ticket.read` |

Fehler: `409 ai_blocked` (wie oben, **ohne** Aufruf des Anbieters), `409 conflict` (geschlossenes Ticket), `400 validation` (kein öffentlicher Verlauf, ungültige Eingabe), `429 rate_limited` (20 Entwürfe bzw. 40 Umformulierungen je Benutzer in 10 Minuten; je Benutzer eine Anfrage zur Zeit), `502 ai_provider_error` (Anbieter, Zeitlimit oder eine Antwort, die nicht dem Schema entspricht). Kosten unter den Zwecken `COPILOT_DRAFT` und `COPILOT_REWRITE`.

**`GET /tickets/:id/analysis`**:

```ts
{
  ticket: { id; number; categoryId: string | null; priority; deleted: boolean };
  availability: { ok: true } | { ok: false; code: "disabled" | "customer_policy" | "llm_not_configured" | "budget" | …; message: string };
  autoAnalysis: boolean;            // KI an und neue Tickets werden automatisch analysiert
  canRequest: boolean;              // ticket.write und nicht im Papierkorb
  versions: number;
  analysis: null | {
    id; version; status: "PENDING" | "SUCCEEDED" | "FAILED"; trigger: "AUTO" | "MANUAL";
    requestedBy: string | null; provider: "BEDROCK" | "ANTHROPIC" | null; model: string | null;
    createdAt; startedAt: string | null; finishedAt: string | null; error: string | null;
    result: null | {
      summary: string;
      category: { id: string | null; name: string | null; color: string | null; reasoning: string };
      priority: { value: "LOW" | "NORMAL" | "HIGH" | "URGENT"; reasoning: string };
      urgency: { level: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; reasoning: string };
      facts: { kind: "DEVICE" | "USER" | "ERROR_MESSAGE" | "SOFTWARE" | "SYSTEM" | "OTHER"; value: string }[];
      missingInformation: { question: string; reasoning: string }[];
      possibleCauses: { hypothesis: string; reasoning: string; sourceRefs: string[] }[];   // z. B. "T1042", "A3"
      confidence: number;          // 0–1
    };
    sources: { ref: string; kind: "ticket" | "article"; id: string; number: number; title: string }[];
    appliedFields: string[];
    myFeedback: { rating: "UP" | "DOWN"; comment: string | null } | null;
  };
}
```

Eine Analyse im Zustand `PENDING`, die nach 15 Minuten nicht fertig ist (bzw. eine Stunde nicht übernommen wurde), wird als `FAILED` geliefert.

### Ähnliche Tickets und Suche

**`GET /tickets/:id/similar`** liefert `{ items, semantic }` – bis zu 5 Einträge `{ kind: "ticket", id, number, subject, status, organizationName, sameCustomer, snippet, semantic }` bzw. `{ kind: "article", id, number, title, organizationName, snippet, semantic }`; `semantic: false`, wenn das Ticket (noch) kein Embedding hat (dann nur Volltext). Nur Tickets und Artikel im Kundenumfang des Benutzers; Artikel nur freigegebene. Ruft nie einen KI-Anbieter auf.

**`GET /search?q=&semantic=1`** enthält zusätzlich `articles: { id, number, title, status, organizationName, snippet, semantic }[]` und `semantic: { requested, used, reason }`. Mit `semantic=1` (und mindestens 3 Zeichen) wird die Suchanfrage an Azure OpenAI übermittelt und die Vektorsuche mit dem Volltext zusammengeführt; ist das nicht zulässig oder schlägt es fehl, antwortet die Suche mit Volltext und nennt in `reason` den Grund. Tickets tragen `semantic: true`, wenn sie nur über die inhaltliche Ähnlichkeit gefunden wurden.

### Wissensartikel

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /knowledge?q=&status=&organizationId=&page=` | Liste (50 je Seite; `organizationId=global` für allgemeine Artikel); `canCreateGlobal` | `ticket.read` |
| `POST /knowledge` | `{ title, bodyHtml, status?: "DRAFT" \| "RELEASED" \| "OUTDATED", organizationId?: string \| null, tags?: string[] }` → `{ id, number }` | `knowledge.write` |
| `GET /knowledge/:id`, `PATCH /knowledge/:id`, `DELETE /knowledge/:id` | `:id` = interne ID oder Artikelnummer | `ticket.read` / `knowledge.write` |

Kundenbezogene Artikel sehen nur Benutzer mit Zugriff auf den Kunden (sonst 404). Allgemeine Artikel (`organizationId: null`) anlegen, ändern oder löschen dürfen nur Benutzer mit Zugriff auf alle Kunden (sonst 403). `bodyHtml` wird serverseitig bereinigt. Audit: `knowledge.create`, `knowledge.update`, `knowledge.delete`.

### Verwaltung → KI

Alle Routen verlangen `ai.manage` (nur Administratoren).

| Methode und Pfad | Zweck |
|---|---|
| `GET /admin/ai` | Einstellungen, Zustand, Budget, Index, Preise |
| `PATCH /admin/ai` | Schalter, Anbieter, Modelle, Zugangsdaten, Azure-Angaben, Währung, Budget |
| `POST /admin/ai/test` | `{ target: "llm" \| "embeddings" }` – Verbindungstest mit kleinstem echten Aufruf |
| `PUT /admin/ai/prices` | `{ prices: { provider, model, inputPer1M, outputPer1M }[] }` – vollständige Liste (Zehntausendstel der Währung je 1 Mio. Token) |
| `GET /admin/ai/costs?month=JJJJ-MM` | Kostenübersicht |
| `POST /admin/ai/reindex` | Suchindex neu aufbauen (alle Tickets und Artikel vormerken) → `{ marked, index }` |

**`PATCH /admin/ai`** nimmt (alle Felder optional): `enabled`, `autoAnalysis`, `llmProvider: "BEDROCK" | "ANTHROPIC" | "AZURE_OPENAI" | null`, `bedrockRegion`, `bedrockModelId`, `bedrockAccessKeyId`, `bedrockSecretAccessKey`, `anthropicModelId`, `anthropicApiKey`, `embeddingEndpoint` (nur `https://<ressource>.openai.azure.com` bzw. `.cognitiveservices.azure.com`, ohne Zugangsdaten, Pfad und Parameter; `/openai` bzw. `/openai/v1` am Ende wird gekürzt – gilt für Embeddings und Chat), `embeddingDeployment`, `azureChatDeployment` (Chat-Deployment für `llmProvider: "AZURE_OPENAI"`, verschieden vom Embedding-Deployment), `embeddingApiVersion` (`JJJJ-MM-TT`), `embeddingApiKey`, `currency: "EUR" | "USD"`, `monthlyBudgetCents: number | null`. Zugangsdaten: fehlt das Feld, bleibt der gespeicherte Wert; `null` entfernt ihn. Einschalten ohne eingerichtetes Sprachmodell oder Azure OpenAI: 400. Ein neues Embedding-Deployment setzt den Suchindex zurück. Audit: `ai.settings_update` (Zugangsdaten nur als „set/replaced/removed“).

**`GET /admin/ai`** – Zugangsdaten werden nie ausgeliefert:

```ts
{
  encryptionConfigured: boolean; enabled: boolean; autoAnalysis: boolean;
  llmProvider: "BEDROCK" | "ANTHROPIC" | null; llmConfigured: boolean;
  bedrock: { region: string; modelId: string | null; accessKeyId: { stored; last4; updatedAt }; secretAccessKey: { stored } };
  anthropic: { modelId: string | null; apiKey: { stored; last4; updatedAt } };
  embeddings: { configured; endpoint; deployment; apiVersion; apiKey: { stored; last4; updatedAt }; dimensions: 1536; chatDeployment };
  currency: "EUR" | "USD";
  budget: { limitCents: number | null; spentMicros: number; reached: boolean; month: string };
  index: { documents: number; embedded: number; pending: number; excluded: number };
  prices: { provider; model; configured: boolean; inputPer1M: number | null; outputPer1M: number | null }[];
}
```

**`POST /admin/ai/test`** liefert `{ ok, steps: { step, ok, message }[] }` („Einrichtung“, „Aufruf“) – geht auch bei ausgeschaltetem Hauptschalter und erreichtem Budget (feste Testzeichenkette, keine Kundendaten); protokolliert als `AiCall` mit Zweck `CONNECTION_TEST` und Audit `ai.test`.

**`GET /admin/ai/costs`** liefert `{ month, currency, budget, totals, byPurpose[], byModel[], topCustomers[], months[] }`; `totals` und jede Zeile haben `calls`, `errors`, `inputTokens`, `outputTokens`, `costMicros` (Millionstel der Währung, nur Aufrufe mit Preis in der eingestellten Währung) und `unpricedCalls`; `months` sind die letzten 12 Monate mit `calls` und `costMicros`.

`GET /meta` enthält `ai: { enabled, llm, semanticSearch }` (ohne Kundenbezug geprüft) – für die Oberfläche.

## Regeln und Makros

Fachliche Beschreibung, Schutzmechanismen und Beispiele: [AUTOMATIONEN.md](AUTOMATIONEN.md). Die verbindlichen Schemata stehen in `src/modules/automation/schemas.ts` (`ruleSchema`, `conditionSchema`, `ruleActionSchema`, `timeTriggerSchema`, `macroSchema`, `macroActionsSchema`).

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /admin/rules` | Regeln in Ausführungsreihenfolge, je mit `invalid` (Grund, falls die gespeicherte Regel nicht mehr gültig ist – sie wird dann nicht ausgeführt) und `recent: { applied, skipped, failed }` (letzte 7 Tage) | `automation.manage` |
| `POST /admin/rules` | Regel anlegen: `{ name, description?, isActive?, trigger, triggerConfig?, conditions?, actions, allowCustomerEmail?, allowAutoSolve? }` – neue Regeln ohne `isActive` sind ausgeschaltet. 201 `{ id }` | `automation.manage` |
| `PATCH /admin/rules/:id` | Teiländerung (z. B. nur `{ isActive }`); geprüft wird die vollständige Regel nach der Änderung | `automation.manage` |
| `DELETE /admin/rules/:id` | Löschen (das Ausführungsprotokoll entfällt; Nachrichten der Regel bleiben mit ihrem Namen im Verlauf) | `automation.manage` |
| `POST /admin/rules/:id/duplicate` | Kopie direkt hinter dem Original – ausgeschaltet und ohne Freigaben. 201 `{ id }` | `automation.manage` |
| `POST /admin/rules/reorder` | `{ ids }` – alle Regeln genau einmal in der neuen Reihenfolge (sonst 400) | `automation.manage` |
| `POST /admin/rules/test` | „Testen“ ohne Wirkung: `{ ticket: "<Nummer oder ID>", ruleId?, rule: { trigger, actions, … } }` → `{ ticket, eligible, conditions: [{ group, index, matched }], conditionsMatched, time: { anchor, dueAt, due, alreadyExecuted } \| null, wouldRun, steps: [{ type, outcome: "apply" \| "noop" \| "skip", detail }], notes }` | `automation.manage` |
| `GET /admin/rules/:id/executions` | Die 50 jüngsten Ausführungen: `{ id, at, status: APPLIED \| SKIPPED \| FAILED, trigger, ticketNumber, ticketSubject, summary[], error }` | `automation.manage` |
| `GET /admin/rules/options` | Auswahllisten des Editors: Kunden, Kategorien, Mitarbeiter, SLA-Richtlinien, Antwortvorlagen | `automation.manage` |
| `GET /macros[?all=1]` | Eigene und geteilte Makros (`shared`, `canEdit`, `actions`); ohne `all` nur aktive | `ticket.write` |
| `POST /macros`, `PATCH/DELETE /macros/:id` | Makro anlegen/ändern/löschen: `{ name, description?, shared?, isActive?, actions }`. Geteilte (`shared: true`) nur mit `automation.manage`; fremde persönliche Makros: 404 | `ticket.write` |
| `POST /tickets/:id/macro` | Makro anwenden: `{ macroId }` → `{ ticketId, ticketNumber, macro, changed[], summary[], undo, undoComplete, draft: { kind: "PUBLIC_REPLY" \| "INTERNAL_NOTE", html } \| null }`. Feldänderungen in **einem** Audit-Eintrag (`ticket.update` mit `metadata.source = "macro"`, nur Text: `macro.apply`); der Text wird **nicht** gespeichert oder gesendet. `undo` ist der Änderungssatz für `PATCH /tickets/:id` („Rückgängig“; „Neu“ lässt sich nicht wiederherstellen → `undoComplete: false`). Geschlossene Tickets: 409 | `ticket.write` |
| `POST /tickets/bulk-macro` | `{ macroId, ticketIds }` (1–200) – nur Feldänderungen, je Ticket einzeln. Antwort `{ updated, skipped: { id, reason }[], textSkipped }` | `ticket.write` |

**Bedingungen** (`conditions: { all: [], any: [] }` – alle aus `all` und mindestens eine aus `any`, falls vorhanden): `organization` (`in`/`not_in`), `contactEmail` (`equals_any`, `domain_any`, `missing`), `subject` und `text` (`contains_any`/`contains_none`, Wortliste ohne Rücksicht auf Groß- und Kleinschreibung; `text` = auslösende Kundennachricht bzw. Anfrage), `channel`, `status`, `priority`, `category` (inkl. `none`), `tags` (`has_any`, `has_all`, `has_none`), `assignee` (`set`, `empty`, `in`, `not_in`), `contract` (`exists`, `none`, `sla_in` mit SLA-Richtlinien), `businessHours` und `vip` (`is` mit `value: true|false`).

**Aktionen** (`actions`, 1–20): `SET_PRIORITY`, `SET_CATEGORY`, `ADD_TAGS`, `REMOVE_TAGS`, `ASSIGN` (`mode: USER | ROUND_ROBIN | LEAST_OPEN | UNASSIGN`, `pool` = Mitarbeiter-IDs, leer = alle mit Zugriff), `SET_STATUS` (`OPEN`, `PENDING`, `WAITING_THIRD_PARTY`, `ON_HOLD`, `SOLVED` – nie `NEW` oder `CLOSED`; `SOLVED` nur bei `TIME_ELAPSED` mit `STATUS_SINCE`/`PENDING` und `allowAutoSolve`), `ADD_NOTE` (`bodyHtml`), `NOTIFY` (`recipients: ASSIGNEE | USERS`, `userIds`, `message`), `EMAIL_CUSTOMER` (`templateId`; nur bei `TIME_ELAPSED`, gesendet nur mit `allowCustomerEmail`).

**Zeitbasierte Auslöser** (`trigger: "TIME_ELAPSED"`, `triggerConfig.time`): `STATUS_SINCE` (`status`, `amount`, `unit`), `CUSTOMER_WAITING`, `NO_CUSTOMER_REPLY`, `NO_ACTIVITY` (je `amount`, `unit`: `MINUTES`, `HOURS`, `DAYS`, `BUSINESS_DAYS`), `SLA_DUE_IN` (`amount`, `unit`: `MINUTES`/`HOURS`), `FOLLOW_UP_DUE`. Bei `TICKET_UPDATED` schränkt `triggerConfig.fields` auf Felder ein (`status`, `priority`, `assigneeId`, `categoryId`, `tags`, `contactId`, `contractId`, `dueAt`, `followUpAt`, `subject`).

Im Verlauf (`GET /tickets/:id/timeline`) tragen Nachrichten einer Regel `rule: { id, name }` (`id` ist `null`, wenn die Regel gelöscht wurde); Änderungen einer Regel haben `metadata.source = "rule"` mit `ruleId` und `ruleName` und als `actorName` „Regel „…““; zusätzlich die Aktionen `rule.notify` und `macro.apply`. `GET /organizations/:id` und `GET /tickets/:id` (unter `organization`) liefern `isVip`; `PATCH /organizations/:id` nimmt `isVip`. Benachrichtigungsart `RULE_NOTIFICATION`.

## Kundenportal

Eigene Schnittstelle unter `/api/portal` – nur auf dem Host des Portals (`PORTAL_HOSTNAME`; ohne ihn neben `/api/v1`), auf jedem anderen Host 404; umgekehrt antwortet `/api/v1` auf dem Portal-Host nie. Authentifizierung über das Cookie der Portal-Sitzung (`__Host-sd_portal` bzw. `sd_portal` ohne HTTPS); das Cookie der Mitarbeiter gilt hier nicht und umgekehrt. Schreibende Anfragen brauchen den `Origin`-Header des Portals (sonst 403). Fehlerformat wie oben, zusätzlich `rate_limited` (429). Tickets heißen hier nach ihrer Nummer; fremde Tickets, Anhänge und Artikel liefern 404. Einzelheiten: [PORTAL.md](PORTAL.md).

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/portal/auth/login?returnTo=` | Anmeldung bei Microsoft starten (Weiterleitung; Authority `organizations`, PKCE) |
| `GET /api/portal/auth/callback` | Rücksprung von Microsoft: Zuordnung, Bindung, Sitzung; Fehler als `…/anmelden?error=no_access \| personal_account \| consent_required \| flow_expired \| provider_error \| rate_limited \| not_configured` |
| `POST /api/portal/auth/logout` | Abmelden |
| `POST /api/portal/auth/dev-login` | Nur Entwicklung und Tests (`AUTH_DEV_LOGIN`): `{ email, objectId?, tenantId? }` – dieselbe Zuordnung ohne Microsoft; sonst 404 |
| `GET /api/portal/me` | `{ name, email, organizationName, seesAllCompanyTickets }` |
| `GET /api/portal/tickets?status=open\|done\|all&q=&page=` | Liste: `items[]` mit `number`, `subject`, `status` (`received`, `in_progress`, `waiting_for_you`, `solved`, `closed`), `createdAt`, `lastActivityAt`, `openedBy` (nur mit „alle Tickets der Firma“), `openedByYou`, dazu `total`, `page`, `pageSize` (25), `counts` (`open`, `waitingForYou`, `done`). Suche über Betreff oder Nummer |
| `POST /api/portal/tickets` | Neues Ticket, `multipart/form-data`: `subject` (3–200), `description` (Klartext, bis 20.000 Zeichen), `priority` (optional `LOW`…`URGENT` – Dringlichkeit laut Kunde), `files` (bis 10, zusammen ≤ `MAX_UPLOAD_MB`). 201 `{ number }` |
| `GET /api/portal/tickets/:number` | Ticket mit `messages[]` (`from`: `customer`/`support`, `authorName`, `own`, `bodyHtml`, `createdAt`, `attachments[]`), `canReply`, `canMarkSolved`, `requestedPriority`, `openedByYou`, `expectedResponse` (Texte in der Sprache des Portals: Cookie `sd_portal_lang`, sonst Sprache des Ansprechpartners), `survey` (siehe [Auswertung und Zufriedenheitsumfrage](#auswertung-und-zufriedenheitsumfrage)); zusammengeführt: `{ mergedInto: <Nummer> }` |
| `POST /api/portal/tickets/:number/replies` | Antwort, `multipart/form-data`: `message`, `files`. Öffnet gelöste und wartende Tickets wieder; geschlossen: 409 |
| `POST /api/portal/tickets/:number/solve` | „Problem gelöst“ → Status „Gelöst“; bereits erledigt: 409 |
| `GET /api/portal/attachments/:id[?inline=1]` | Anhang einer sichtbaren Nachricht (Download; Rasterbilder mit `inline=1` eingebettet) |
| `GET /api/portal/knowledge?q=` | Freigegebene Wissensartikel (allgemein und der eigenen Firma): `items[]` mit `number`, `title`, `excerpt`, `tags`, `forYourCompany`, `updatedAt` |
| `GET /api/portal/knowledge/:number` | Ein Artikel (`bodyHtml` ohne Bilder) |

Im Arbeitsbereich zusätzlich: `PATCH /contacts/:id` und `POST /organizations/:id/contacts` nehmen `portalAccess` und `portalSeesAllCompanyTickets` (Zugang setzt eine E-Mail-Adresse voraus; eine geänderte Adresse hebt die Bindung an das Microsoft-Konto auf, entzogener Zugang beendet Portal-Sitzungen); `GET /organizations/:id` liefert je Ansprechpartner `portalAccess`, `portalSeesAllCompanyTickets`, `portalLinked`, `portalLastLoginAt`; `GET /tickets/:id` liefert `requestedPriority`; Kanal `PORTAL`; Benachrichtigungsarten `TICKET_CREATED_BY_PORTAL` und `TICKET_SOLVED_BY_CUSTOMER`; Audit-Einträge mit `actorType: "CONTACT"` nennen als Handelnden „<Name> (Kundenportal)“.

## Benachrichtigungen, Anwesenheit und Später senden

Fachliche Beschreibung: [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md). Schemata: `src/modules/notifications/preferences.ts` (`notificationSettingsSchema`), `src/modules/presence/service.ts` (`presenceSchema`), `src/modules/tickets/schemas.ts` (`scheduleReplySchema`, `createCommentSchema`), `src/modules/tickets/holiday-schemas.ts`.

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /me/notification-settings` | Eigene Einstellungen: `channels` (je Art `{ inApp, push, email }`, mit Vorgaben aufgefüllt), `quietHoursEnabled`, `quietStartMinutes`, `quietEndMinutes`, `quietWeekends`, `urgentBypassesQuiet`, `timezone`; dazu `preferences[]` (einstellbare Arten mit `label`, `hint`, `group`), `push: { available, publicKey }`, `email: { available, address }`, `devices[]` (`id`, `label`, `createdAt`, `lastSuccessAt`, `failures`) | angemeldet |
| `PUT /me/notification-settings` | Speichern (vollständig; `channels` nur für einstellbare Arten, Minuten 0–1439, gültige Zeitzone). Antwort wie `GET`; Audit `notification.settings_update` | angemeldet |
| `POST /me/push-subscriptions` | Dieses Gerät für Web Push registrieren: das Abonnement aus `pushManager.subscribe` (`{ endpoint, keys: { p256dh, auth } }`). In Produktion nur `https` zu bekannten Push-Diensten (sonst 400); ohne VAPID-Schlüssel 409 `push_disabled`; höchstens 20 Geräte. 201 `{ id, label }`; dieselbe Adresse wechselt zum aufrufenden Benutzer | angemeldet |
| `DELETE /me/push-subscriptions/:id` | Eigenes Gerät entfernen (fremde: 404) | angemeldet |
| `POST /me/notifications/test` | Testbenachrichtigung an alle Kanäle, zugestellt vom Worker. 202 `{ devices, email }` | angemeldet |
| `GET /tickets/:id/mentionable` | Mitarbeiter, die in einer internen Notiz erwähnt werden können (aktiv, Zugriff auf den Kunden): `[{ id, name, email, me }]` | `ticket.read` |
| `GET /tickets/:id/presence` | Wer das Ticket außerdem geöffnet hat: `{ available, others: [{ userId, name, typing: "reply" \| "note" \| null, since }] }` – ohne Redis `available: false` | `ticket.read` |
| `POST /tickets/:id/presence` | Herzschlag `{ typing }` (alle 15 s und bei Beginn/Ende des Schreibens); Antwort wie `GET` | `ticket.read` |
| `DELETE /tickets/:id/presence` | Ticket verlassen | `ticket.read` |
| `POST /tickets/:id/scheduled-replies` | „Später senden“: `{ bodyHtml, attachmentIds?, email?: { send, to, cc }, setStatus?, sendAt }` – `sendAt` mindestens 1 Minute, höchstens 90 Tage in der Zukunft; `setStatus` nie `NEW`/`CLOSED`. 201 `{ id, sendAt }`; geschlossene Tickets 409 | `ticket.write` |
| `POST /tickets/:id/scheduled-replies/:replyId/send` | Jetzt senden (nur der Verfasser, auch pausiert oder fehlgeschlagen). 201 `{ id, visibility, mailMessageId }` | `ticket.write` |
| `DELETE /tickets/:id/scheduled-replies/:replyId[?edit=1]` | Abbrechen (Verfasser oder Administrator); mit `edit=1` „Bearbeiten“ (nur der Verfasser): liefert `{ bodyHtml, email, setStatus, attachments[] }` für den Editor | `ticket.write` |
| `GET /admin/holidays?year=` | Feiertagskalender: `statutoryEnabled`, `state`, `states[]`, `holidays[]` des Jahres (`date`, `name`, `source`: `federal`/`state`/`custom`), `custom[]`, Stand der Neuberechnung | `catalog.manage` |
| `PUT /admin/holidays` | `{ statutoryEnabled, state }` (`state`: Kürzel wie `NW` oder `null`) – merkt die Neuberechnung offener Tickets vor | `catalog.manage` |
| `POST /admin/holidays/custom`, `DELETE /admin/holidays/custom/:id` | Eigener freier Tag `{ date: "JJJJ-MM-TT", name, recurring }` anlegen bzw. entfernen | `catalog.manage` |

`GET /tickets/:id/timeline` → `scheduled[]`: `{ id, status: SCHEDULED | SENDING | PAUSED | FAILED, statusReason, sendAt, plannedAt, author: { id, name }, mine, bodyHtml, email: { to, cc } | null, setStatus, attachments[] }`. SLA-Richtlinien (`/admin/sla-policies`) nehmen zusätzlich `observeHolidays` (Vorgabe `true`).

Neue Benachrichtigungsarten: `MENTION`, `SCHEDULED_REPLY_PAUSED`, `SCHEDULED_REPLY_FAILED`, `TEST`. `GET /notifications` liefert nur Benachrichtigungen, die der Benutzer in der Anwendung sehen will (`inApp`).

## Auswertung und Zufriedenheitsumfrage

Fachliche Beschreibung und Definitionen der Kennzahlen: [AUSWERTUNG.md](AUSWERTUNG.md). Schemata: `src/modules/reports/schemas.ts` (`reportQuerySchema`), `src/modules/survey/schemas.ts` (`surveyResponseSchema`, `surveySettingsSchema`).

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /reports?period=&from=&to=&organizationId=&assignee=&categoryId=&channel=` | Auswertung im Kundenumfang des Benutzers. `period`: `7d`, `30d` (Vorgabe), `90d`, `month`, `quarter`, `year`, `custom` (dann `from`/`to` als `JJJJ-MM-TT`, höchstens drei Jahre; sonst 400). Listen wiederholt oder kommagetrennt; `assignee`/`categoryId` kennen `none`. Antwort: `period` (`from`, `to`, `fromDay`, `toDay`, `days`, `bucket`, `label`, `previousFrom`, `previousTo`), `kpis` (`created`, `solved`, `openNow`, `reopened`, `reopenRate`, `firstResponse`/`resolution` mit `median`, `p90`, `count` in Geschäftsminuten, `sla.firstResponse`/`sla.resolution` mit `met`, `breached`, `rate`, `csat` mit `sent`, `responded`, `satisfied`, `neutral`, `unsatisfied`, `satisfiedShare`, `responseRate`, `effort` mit `totalMinutes`, `billableMinutes`, `nonBillableMinutes`), `previous` (Vergleichswerte), `series[]` (`key`, `label`, `created`, `solved`, `backlog`), `heatmap` (7 × 24, Montag zuerst), `categories[]`, `channels[]`, `assignees[]`, `customers[]`, `effortByCustomer[]`, `effortByServiceType[]`, `surveys[]` (bis 200 Bewertungen mit Kommentar), `ai` (`null` ohne Analysen), `quotas[]` | `report.read` (Administratoren und Agenten) |
| `GET /reports/export?table=…&<Filter wie oben>` | CSV-Datei einer Tabelle: `series`, `customers`, `effort`, `categories`, `channels`, `assignees`, `surveys`, `quotas`. Audit `report.export` | `report.read` |
| `GET /admin/survey` | Einstellungen der Zufriedenheitsumfrage: `enabled`, `intervalDays`, `bodyHtml`, `defaultBodyHtml`, `placeholders`, `mailEnabled`, `validDays` (30), `changeDays` (7), `excludedOrganizations[]`, `example` (`values`, `subject`, `footerHtml`), dazu `bodyHtmlEn`, `defaultBodyHtmlEn` und `exampleEn` (englische Fassung) | `survey.manage` (Administratoren) |
| `PATCH /admin/survey` | `{ enabled?, intervalDays? (1–365), bodyHtml?, bodyHtmlEn? }` (`bodyHtmlEn`: englische Fassung, leer = keine) – Einschalten ohne Text übernimmt den Vorschlag; unbekannte Platzhalter 400. Audit `survey.settings_update` | `survey.manage` |

**Öffentliche Umfrage** (ohne Anmeldung, unter `/api/portal` – also nur auf dem Host des Portals bzw. ohne eigenen Host neben `/api/v1`):

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/portal/umfrage/:token` | Zustand der Umfrage **ohne jede Änderung**: `{ state: "open" \| "changeable" \| "final" \| "expired", changeableUntil, expiresAt, rating, feedback, respondedAt, ticket: { reference, subject } }` bzw. `{ state: "invalid" }` |
| `POST /api/portal/umfrage/:token` | `{ rating: "SATISFIED" \| "NEUTRAL" \| "UNSATISFIED", feedback? }` speichern bzw. ändern (7 Tage). Antwort wie `GET`. Ungültiges Token 404, abgelaufen oder Änderungsfrist vorbei 409, fremder Ursprung 403, mehr als 30 je IP und 10 Minuten 429 |
| `GET /api/portal/tickets/:number/survey` | Portal-Sitzung: `{ survey }` – die Umfrage zum Ticket, sofern sie an den angemeldeten Ansprechpartner ging (sonst `null`) |
| `POST /api/portal/tickets/:number/survey` | Portal-Sitzung: Bewertung speichern bzw. ändern (wie oben); sonst 404 |

Im Arbeitsbereich zusätzlich: `GET /tickets/:id` liefert `survey` (`channel`, `sentAt`, `expiresAt`, `rating`, `feedback`, `respondedAt`, `changed` – nur intern) und `reopenCount`; der Verlauf kennt die Aktion `survey.respond`; Nachrichten mit `mail.survey: true` sind die Umfrage-E-Mail; `GET /mail/outbox` und `GET /mail/messages/:id` tragen `survey`. `GET /tickets` versteht im Filter zusätzlich `channel[]`, `solvedFrom`, `solvedTo` und `reopened` (Drill-down der Auswertung). `GET/PATCH /organizations/:id` kennen `surveyOptOut`. `GET /api/portal/tickets/:number` liefert `survey` und `expectedResponse` (`{ dueAt, firstResponse, businessHours }` solange keine Antwort des Supports vorliegt, sonst `null`); die Nachricht der Umfrage-E-Mail fehlt dort in `messages`. Benachrichtigungsarten `SURVEY_UNSATISFIED` und `QUOTA_WARNING`; Benachrichtigungen ohne Ticket zu einem Kunden tragen in `GET /notifications` `organizationId` (Ziel: Kundenseite).

## Sonstiges

`GET /meta` (Stammdaten und eigene Berechtigungen) · `GET/POST /notifications` · `GET /api/health` (ohne Anmeldung)

Anmeldung: `GET /api/auth/login`, `GET /api/auth/callback`, `POST /api/auth/logout`; nur mit aktivem Entwicklungsadapter zusätzlich `GET/POST /api/auth/dev-login`.
