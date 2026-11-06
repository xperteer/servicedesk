# Fernwartung mit TeamViewer

Aus dem Ticket heraus eine Fernwartung starten: Der ServiceDesk legt über die Web API von TeamViewer einen **Servicefall** an. Der Kunde verbindet sich über einen Link – ohne ID und Kennwort durchzugeben –, der Mitarbeiter öffnet die Sitzung mit „Verbinden“. Danach steht die Dauer als **Zeitvorschlag** am Ticket.

## Einrichten

Voraussetzungen: TeamViewer-Lizenz mit Service-Warteschlange und API (z. B. **TeamViewer Business**: bis zu 10 neue Servicefälle je Stunde, 7.200 API-Abfragen am Tag), `SETTINGS_ENCRYPTION_KEY` auf dem Server, Auftragsverarbeitungsvertrag mit TeamViewer.

1. In der TeamViewer Management Console (web.teamviewer.com): Name oben rechts → „Profil bearbeiten“ → „Apps“ → „Skript-Token erstellen“.
   Rechte: **Sitzungsverwaltung** (anlegen, anzeigen, bearbeiten), **Benutzerverwaltung** (anzeigen), falls angeboten **Verbindungsberichte** (anzeigen); für Direktverbindungen zusätzlich **Computer & Kontakte** (anzeigen).
2. Im ServiceDesk unter „Verwaltung“ → „TeamViewer“ das Token einfügen, „Token speichern“, „Verbindung testen“.
   Das Token wird verschlüsselt gespeichert (AES-256-GCM, wie der Lexware-Schlüssel) und nie wieder ausgeliefert; im Audit-Log steht nur, *dass* es geändert wurde.
3. Optional: Gruppe ändern (Standard „ServiceDesk“). In ihr erscheinen die Servicefälle; TeamViewer legt sie bei Bedarf an.

Der Verbindungstest liest nur (Token, eigener TeamViewer-Benutzer, Verbindungsberichte) und legt keinen Servicefall an.

## Ablauf am Ticket

- **Fernwartung starten** (Recht `ticket.write`, Ticket nicht geschlossen): legt den Servicefall an. Optionen: Einladung als Entwurf in die Antwort einfügen (Standard ein), Link im Kundenportal anzeigen (Standard ein).
- **Zuweisung:** an den TeamViewer-Benutzer mit derselben E-Mail-Adresse wie der Mitarbeiter (einmal ermittelt; ohne Treffer erst nach einem Tag erneut gesucht). Ohne Treffer bleibt der Servicefall unzugewiesen in der Gruppe.
- **Einladung:** deutscher oder englischer Text je nach Sprache des Ansprechpartners. Er steht nur als Entwurf im Editor – gesendet wird erst, wenn der Mitarbeiter „Antwort senden“ wählt. Der ServiceDesk verschickt den Link nie selbst.
- **Kundenportal:** Solange der Servicefall offen und freigegeben ist, zeigt das Ticket im Portal „Fernwartung bereit“ mit dem Link. Ausblenden über „Im Kundenportal anzeigen“.
- **Beenden:** schließt den Servicefall in TeamViewer; der Kunden-Link funktioniert danach nicht mehr.
- **Verlauf:** „Fernwartung angelegt“, „Kunde verbunden“, „Verbindung beendet nach …“, „Fernwartung beendet“.

## Abgleich und Zeitvorschlag

Der Worker (Job `teamviewer.sync`, jede Minute; je Servicefall höchstens alle 2 Minuten, bis zu 25 je Lauf) fragt Zustand und Verbindungsberichte offener Servicefälle ab – geschlossene noch 24 Stunden lang, weil Berichte verzögert erscheinen; nach 14 Tagen nicht mehr.

- **Mit Verbindungsberichten:** Dauer = Summe der Verbindungen (aufgerundet). Vorschlag „aus dem Verbindungsbericht“.
- **Ohne Verbindungsberichte** (Lizenz oder Recht fehlt; erkannt am 403): Dauer = Anlegen bis Beenden im ServiceDesk.
- **Zeit übernehmen** öffnet das Buchungsformular mit Dauer, Datum und Tätigkeit „Fernwartung (TeamViewer s12-345-678) zu #1042“. Gebucht wird erst mit „Zeit buchen“ – nie automatisch. Nennt eine Buchung des Tickets den Sitzungscode, steht dort „Gebucht“.

## Direktverbindungen (ohne Servicefall)

Verbindet sich ein Mitarbeiter direkt, also über die TeamViewer-ID oder die Computerliste mit einem Kundenserver, steht
die Verbindung trotzdem im Verbindungsbericht von TeamViewer. Der ServiceDesk liest diese Berichte ein, damit keine
Fernwartung unberechnet bleibt. Einstellung: Verwaltung → TeamViewer → „Direktverbindungen“. Voreingestellt ist sie an,
sobald TeamViewer eingeschaltet ist und Verbindungsberichte abrufbar sind.

### Abruf

- **Job:** `teamviewer.direct` läuft alle 10 Minuten.
- **Zeitraum:** Gelesen werden die Berichte seit dem letzten Lauf, mit 2 Tagen Überlappung, weil Berichte verzögert
  erscheinen. Beim ersten Lauf sind es die letzten 30 Tage.
- **Umfang:** seitenweise über `next_offset`, höchstens 10 Seiten je Lauf. Den Rest holt der nächste Lauf.
- **Erfasst** werden nur beendete Verbindungen zwischen der Mindestdauer (voreingestellt 2 Minuten) und 12 Stunden.
- **Nicht erfasst** werden Verbindungen zu Servicefällen des ServiceDesk, die stehen schon am Ticket.

### Zuordnung

**Kunde**, in dieser Reihenfolge:
1. **Gerät früher zugeordnet:** Ein Mitarbeiter hat das Gerät schon einmal einem Kunden zugeordnet.
2. **TeamViewer-ID vom Monitoring-Agenten:** Die ID kommt aus der Computerliste (`GET /devices`, Geräte-ID →
   TeamViewer-ID) oder aus einem Gerätenamen, der nur aus der ID besteht.
3. **TeamViewer-Gruppe mit dem Namen des Kunden:** Rechtsformen zählen nicht, und der Treffer muss eindeutig sein.

**Mitarbeiter:** über die E-Mail-Adresse des TeamViewer-Kontos, also `User.teamViewerUserId`. Höchstens 10 neue Suchen
je Lauf.

**Ticket-Vorschlag:** ein offenes oder höchstens einen Tag vor der Verbindung gelöstes Ticket des Kunden. Bevorzugt wird
ein Ticket, das dem Mitarbeiter zugewiesen ist und um die Zeit der Verbindung bearbeitet wurde. Passen mehrere gleich
gut, gibt es keinen Vorschlag.

### Buchen

- **Zeiterfassung → „Fernwartungen“:** zeigt eigene oder alle Verbindungen ohne Buchung, gebuchte und ignorierte. Dort
  lässt sich ein Kunde zuordnen; das Gerät wird für künftige Verbindungen gemerkt. „Ignorieren“ ist für interne,
  private oder schon anders gebuchte Verbindungen gedacht.
- **Am Ticket, unter „Fernwartung“:** listet die offenen Direktverbindungen zum Kunden. Die zum Ticket vorgeschlagenen
  stehen oben.
  - „Zeit übernehmen“ füllt das Buchungsformular mit Dauer, Datum und der Tätigkeit „Fernwartung (TeamViewer, SRV01) zu
    #1042“.
  - Erst „Zeit buchen“ markiert die Verbindung als gebucht (`remoteConnectionId` an `POST /api/v1/time-entries`).
  - Wird die Buchung gelöscht, ist die Verbindung wieder offen.
- **Nie automatisch:** Gebucht wird nur durch den Mitarbeiter.

**Sichtbarkeit:** Verbindungen zu den eigenen Kunden sind sichtbar. Noch keinem Kunden zugeordnete Verbindungen sehen
nur Mitarbeiter ohne Kundenbeschränkung, wie bei nicht zugeordneten E-Mails.

**Gespeichert** werden aus dem Bericht nur:
- Beginn, Ende, Dauer
- Gerät bzw. Gerätename
- Gruppe
- TeamViewer-Benutzer
- der Kommentar nach der Sitzung, falls TeamViewer ihn liefert

## Datenschutz

An TeamViewer gehen ausschließlich: Ticketnummer und Betreff (Beschreibung des Servicefalls), Name und E-Mail-Adresse des Ansprechpartners, die TeamViewer-Benutzer-ID des Mitarbeiters. Keine Nachrichten, Notizen oder Anhänge. Antworten von TeamViewer werden geprüft (Zod), Links müssen `https` sein.

## Schnittstellen

| Methode | Pfad | Recht | Zweck |
| --- | --- | --- | --- |
| GET / PATCH | `/api/v1/admin/teamviewer` | `teamviewer.manage` | Zustand; Token setzen/entfernen, Ein/Aus, Gruppe |
| POST | `/api/v1/admin/teamviewer/test` | `teamviewer.manage` | Verbindungstest |
| GET / POST | `/api/v1/tickets/{id}/remote-sessions` | `ticket.read` / `ticket.write` | Servicefälle des Tickets; neuen anlegen (`showInPortal`) |
| PATCH | `/api/v1/tickets/{id}/remote-sessions/{sessionId}` | `ticket.write` | `close: true`, `showInPortal` |
| GET | `/api/v1/tickets/{id}/remote-connections` | `ticket.read` (+ `time.write`) | offene Direktverbindungen zum Kunden des Tickets |
| GET | `/api/v1/remote-connections?status=OPEN\|BOOKED\|IGNORED&mine=1\|0` | `time.write` | Fernwartungen ohne Buchung (Zeiterfassung) |
| PATCH | `/api/v1/remote-connections/{id}` | `time.write` | `organizationId` (merkt sich das Gerät), `status: IGNORED\|OPEN` |

Verwendete TeamViewer-Endpunkte:
- `GET /api/v1/ping`
- `GET /api/v1/users?email=`
- `POST/GET/PUT /api/v1/sessions[/{code}]`
- `GET /api/v1/reports/connections?session_code=`
- `GET /api/v1/reports/connections?from_date=&to_date=[&offset_id=]`
- `GET /api/v1/devices`

Die Felder der Verbindungsberichte sind aus der API-Dokumentation und Beiträgen der TeamViewer-Community übernommen. Mal
fehlen Gerätename und Notiz, die Geräte-ID kommt teils ohne „d“. Darum ist jedes Feld optional, und IDs werden ohne
Präfix verglichen.

## Stand der Prüfung

Getestet gegen einen Nachbau der Web API (`tests/support/fake-teamviewer.ts`; Integrations- und E2E-Tests), **noch nicht gegen das echte TeamViewer**. Beim ersten echten Test prüfen: Servicefall entsteht in der Gruppe, Kunden-Link startet QuickSupport, Verbindungsberichte liefern die Dauer.

Direktverbindungen sind mit Unit-Tests abgedeckt: Zuordnung, Ticket-Vorschlag, Seitenabruf der Berichte und
Computerliste mit nachgebildetem `fetch`. Beim ersten echten Test prüfen:
- Erscheint eine Direktverbindung unter Zeiterfassung → „Fernwartungen“?
- Passt die Zuordnung über die TeamViewer-ID des Agenten?
- Liefert TeamViewer Gerätename und Kommentar?
