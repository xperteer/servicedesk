# MCP-Zugang für externe KI-Assistenten

Über das **Model Context Protocol (MCP)** können KI-Assistenten wie Grok (xAI), Claude oder ChatGPT Tickets, Kunden und Wissensartikel des ServiceDesk lesen und – je nach Freigabe – interne Notizen und Tickets anlegen.

- Adresse: `https://<APP_URL>/api/mcp`, z. B. `https://servicedesk.xperteer.com/api/mcp`
- Transport: „Streamable HTTP“, zustandslos. Jede Anfrage ist ein `POST` mit einer JSON-RPC-Nachricht oder einem Bündel; die Antwort ist JSON. Es gibt keine Sitzungen und keinen Ereignisstrom (`GET` → 405).
- Anmeldung: `Authorization: Bearer sdm1.…` (Token aus der Verwaltung). OAuth wird nicht angeboten.
- Protokollversionen: `2025-06-18`, `2025-03-26`, `2024-11-05`.

## 1. Token anlegen

Verwaltung → **MCP-Zugang** (nur Administratoren, Recht `apitoken.manage`):

1. Name (z. B. „Grok“), **Rechte** und **Gültigkeit** wählen (30 Tage, 90 Tage, 1 Jahr, unbegrenzt), „Token anlegen“.
2. Das Token wird **nur einmal** angezeigt. Direkt beim Assistenten eintragen, nicht in Chats, Tickets oder E-Mails weitergeben. Gespeichert wird nur der SHA-256-Hash.
3. Widerrufen wirkt sofort. Ein verlorenes Token widerrufen und ein neues anlegen.

| Rechte | Werkzeuge |
|---|---|
| **Nur lesen** | `tickets_suchen`, `ticket_lesen`, `kunden_suchen`, `kunde_lesen`, `wissen_suchen`, `wissensartikel_lesen` |
| **Lesen, interne Notizen und Tickets anlegen** | zusätzlich `interne_notiz_anlegen`, `ticket_anlegen` |

## 2. Was ein Token darf – und was nie

- Das Token handelt **im Namen des Administrators, der es angelegt hat**: dessen Rolle und Kundenumfang zum Zeitpunkt jeder Anfrage. Ist der Benutzer deaktiviert, wird das Token abgelehnt.
- **Kunden mit „KI-Verarbeitung ausgeschaltet“** (Kundenseite) sind für jedes Token unsichtbar: keine Tickets, keine Stammdaten, kein Anlegen. Ein externer Assistent gilt als KI-Anbieter.
- Ausgeliefert werden nur **öffentliche Nachrichten** (Kunde und Support). Nie ausgeliefert: interne Notizen, Weiterleitungen an Dritte und deren Antworten, Notizen und Technik-Notizen zu Kunden, Stundensätze, Zugangsdaten und Keeper-Links, Anhänge (nur Dateinamen).
- **Nie möglich:** E-Mails oder öffentliche Antworten senden, Status ändern, Tickets schließen, Zeit buchen, Rechnungen, Kundendaten ändern, löschen.
- `interne_notiz_anlegen` schreibt eine interne Notiz mit dem Vermerk „Über den MCP-Zugang „<Name>““ – geeignet für Zusammenfassungen oder einen Antwortentwurf, den ein Mitarbeiter prüft und selbst sendet. `ticket_anlegen` legt ein Ticket mit Kanal „API“ an, ohne E-Mail an den Kunden.
- Texte werden als Klartext übernommen und in sicheres HTML umgewandelt.

## 3. Protokoll, Grenzen, Audit

- **Audit-Log:** jedes Anlegen und Widerrufen, jeder lesende Werkzeugaufruf („Abfrage über den MCP-Zugang“, mit Werkzeug und Suchangaben, ohne Ergebnisse) und jede Änderung (Notiz, Ticket) – jeweils mit `viaApiToken` in den Metadaten.
- **Ratenbegrenzung:** 120 Anfragen je Token und Minute (429). Anfragen höchstens 256 KB, Antworten eines Werkzeugs höchstens 60 000 Zeichen; je Ticket die jüngsten 30 Nachrichten, je Nachricht höchstens 3 000 Zeichen.
- **Herkunft:** Sendet ein Client einen `Origin`-Header, muss er der eigene sein (Schutz vor Aufrufen aus fremden Webseiten). Auf dem Host des Kundenportals gibt es den Zugang nicht.
- Höchstens 50 aktive Tokens.

## 4. Datenschutz

Was ein Assistent liest, geht an dessen Anbieter. **Grok (xAI) verarbeitet in den USA** – damit verlassen Ticketinhalte, Namen und E-Mail-Adressen von Ansprechpartnern die EU. Vor der Nutzung: Auftragsverarbeitungsvertrag (AVV) mit dem Anbieter, Eintrag im Verarbeitungsverzeichnis, Kunden, die das nicht wünschen, auf „KI-Verarbeitung ausgeschaltet“ stellen. Möglichst „Nur lesen“ und eine begrenzte Gültigkeit wählen.

## 5. Einrichtung im Assistenten

**Grok über die xAI-API** (Responses API, Werkzeug vom Typ `mcp`):

```python
tools=[{
    "type": "mcp",
    "server_url": "https://servicedesk.xperteer.com/api/mcp",
    "server_label": "servicedesk",
    "authorization": "<Token>",   # wird als Authorization-Header gesendet; ggf. mit „Bearer “ davor
}]
```

**Grok Build (Kommandozeile):**

```bash
grok mcp add --transport http servicedesk https://servicedesk.xperteer.com/api/mcp \
  --header "Authorization: Bearer ${SERVICEDESK_MCP_TOKEN}"
```

**Prüfen von Hand:**

```bash
curl -s https://servicedesk.xperteer.com/api/mcp -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## 6. Technik

- Route `src/app/api/mcp/route.ts`, Protokoll `src/modules/mcp/server.ts`, Werkzeuge `src/modules/mcp/tools.ts` (Eingaben mit Zod geprüft, JSON-Schema daraus erzeugt), Tokens `src/modules/mcp/tokens.ts` (Format `sdm1.<ID>.<32 Byte base64url>`, Vergleich in konstanter Zeit).
- Verwaltung: `GET/POST /api/v1/admin/api-tokens`, `DELETE /api/v1/admin/api-tokens/:id`.
- Tests: `tests/integration/mcp.test.ts` (Protokoll, Anmeldung, Sichtbarkeit, Kundentrennung, KI-Regel, Schreiben, Grenzen), `tests/e2e/mcp.spec.ts` (Verwaltung, Aufruf, Widerruf).
- Nicht gegen echte Clients (Grok, Claude, ChatGPT) erprobt; das Verhalten folgt der MCP-Spezifikation für zustandslose Server.
