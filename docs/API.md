# REST-API

Basis: `/api/v1`. Authentifizierung über das Sitzungscookie der Anmeldung. Alle Antworten sind JSON; Fehler haben die Form

```json
{ "error": { "code": "validation", "message": "Die Eingabe ist ungültig.", "details": [{ "path": "subject", "message": "…" }] } }
```

Codes: `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `validation` (400), `too_large` (413), `internal` (500). Daten fremder Kunden liefern grundsätzlich 404. Schreibende Aufrufe aus dem Browser müssen vom eigenen Ursprung stammen. JSON-Anfragen sind auf 2 MB begrenzt. Eingaben werden mit den Zod-Schemata der Module validiert (`src/modules/*/schemas.ts`) – dort steht die verbindliche Definition aller Felder.

`:id` eines Tickets im Pfad darf die interne ID oder die Ticketnummer sein. In Anfragekörpern steht die interne ID (`ticketIds`, `targetTicketId`, `followUpOfTicketId`, `ticketId` bei Anhängen); nur die Zeiterfassung (`ticketId` bei Buchungen, Timern und im Filter) nimmt wahlweise auch die Ticketnummer.

## Tickets

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET /tickets?filter=<json>&viewId=&sort=&dir=&page=&pageSize=` | Liste mit Filter oder gespeicherter Ansicht. Filterfelder u. a. `q`, `status`, `priority`, `assigneeId`, `organizationId`, `categoryId`, `tags`, `billingStatus`, `sla` , `followUp` (`due`, `scheduled`), `due` (`overdue`, `upcoming`) | `ticket.read` |
| `POST /tickets` | Ticket anlegen (liefert `id`, `number`, `firstCommentId`). Anhänge werden anschließend mit `ticketId` und `commentId = firstCommentId` hochgeladen. `followUpOfTicketId` legt ein Folgeticket mit Verknüpfung an | `ticket.write` |
| `GET /tickets/:id` | Ticket mit Kunde, Vertrag, SLA, Verknüpfungen, Zeitsummen | `ticket.read` |
| `PATCH /tickets/:id` | Eigenschaften ändern (Status, Priorität, Bearbeiter, Tags, Fälligkeit, Wiedervorlage …). Geschlossene Tickets: 409 | `ticket.write` |
| `GET /tickets/:id/timeline` | Nachrichten und Änderungsprotokoll | `ticket.read` |
| `POST /tickets/:id/comments` | Nachricht: `PUBLIC_REPLY`, `INTERNAL_NOTE` oder `CUSTOMER_MESSAGE`, optional `setStatus` und `attachmentIds` (eigene, zuvor hochgeladene Dateien desselben Tickets) | `ticket.write` |
| `POST /tickets/:id/merge` | In `targetTicketId` zusammenführen | `ticket.write` |
| `POST /tickets/:id/links`, `DELETE /tickets/:id/links/:linkId` | Verknüpfung anlegen, entfernen | `ticket.write` |
| `POST /tickets/bulk` | Massenänderung für bis zu 200 Tickets | `ticket.write` |
| `GET/POST /views`, `PATCH/DELETE /views/:id` | Gespeicherte Ansichten | `ticket.read` (gemeinsame: `view.manageShared`) |
| `GET /search?q=` | Globale Suche: Tickets, Kunden, Ansprechpartner | angemeldet |

## Kunden und Verträge

| Methode und Pfad | Zweck | Berechtigung |
|---|---|---|
| `GET/POST /organizations`, `GET/PATCH /organizations/:id` | Kunden. `defaultHourlyRateCents` ändert nur, wer `contract.write` hat; Anlegen sowie `customerNumber` und `domains` nur mit Zugriff auf alle Kunden | `customer.read` / `customer.write` |
| `GET /organizations/:id/options` | Aktive Ansprechpartner und aktuell gültige Verträge für Auswahlfelder | `customer.read` |
| `POST /organizations/:id/contacts`, `PATCH /contacts/:id` | Ansprechpartner | `customer.write` |
| `POST /organizations/:id/contracts`, `PUT /contracts/:id` | Supportverträge (vollständiger Ersatz inkl. Sätze) | `contract.write` |

## Anhänge

| Methode und Pfad | Zweck |
|---|---|
| `POST /attachments` | `multipart/form-data` mit `file`, `ticketId`, optional `commentId` (nur eigene Nachrichten) |
| `GET /attachments/:id[?inline=1]` | Download; `inline` nur für PNG, JPEG, GIF, WebP |
| `DELETE /attachments/:id` | Eigenen, noch nicht zugeordneten Upload entfernen |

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

`GET/POST /admin/users`, `PATCH /admin/users/:id` · `GET/POST /admin/categories`, `PATCH /admin/categories/:id` · `GET/POST /admin/service-types`, `PATCH /admin/service-types/:id` · `GET/POST /admin/sla-policies`, `PUT/DELETE /admin/sla-policies/:id` · `GET /admin/audit`

## Sonstiges

`GET /meta` (Stammdaten und eigene Berechtigungen) · `GET/POST /notifications` · `GET /api/health` (ohne Anmeldung)

Anmeldung: `GET /api/auth/login`, `GET /api/auth/callback`, `POST /api/auth/logout`; nur mit aktivem Entwicklungsadapter zusätzlich `GET/POST /api/auth/dev-login`.
