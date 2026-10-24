# Fernwartung mit TeamViewer

Aus dem Ticket heraus eine Fernwartung starten: Der ServiceDesk legt über die Web API von TeamViewer einen **Servicefall** an. Der Kunde verbindet sich über einen Link – ohne ID und Kennwort durchzugeben –, der Mitarbeiter öffnet die Sitzung mit „Verbinden“. Danach steht die Dauer als **Zeitvorschlag** am Ticket.

## Einrichten

Voraussetzungen: TeamViewer-Lizenz mit Service-Warteschlange und API (z. B. **TeamViewer Business**: bis zu 10 neue Servicefälle je Stunde, 7.200 API-Abfragen am Tag), `SETTINGS_ENCRYPTION_KEY` auf dem Server, Auftragsverarbeitungsvertrag mit TeamViewer.

1. In der TeamViewer Management Console (web.teamviewer.com): Name oben rechts → „Profil bearbeiten“ → „Apps“ → „Skript-Token erstellen“.
   Rechte: **Sitzungsverwaltung** (anlegen, anzeigen, bearbeiten), **Benutzerverwaltung** (anzeigen), falls angeboten **Verbindungsberichte** (anzeigen).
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

## Datenschutz

An TeamViewer gehen ausschließlich: Ticketnummer und Betreff (Beschreibung des Servicefalls), Name und E-Mail-Adresse des Ansprechpartners, die TeamViewer-Benutzer-ID des Mitarbeiters. Keine Nachrichten, Notizen oder Anhänge. Antworten von TeamViewer werden geprüft (Zod), Links müssen `https` sein.

## Schnittstellen

| Methode | Pfad | Recht | Zweck |
| --- | --- | --- | --- |
| GET / PATCH | `/api/v1/admin/teamviewer` | `teamviewer.manage` | Zustand; Token setzen/entfernen, Ein/Aus, Gruppe |
| POST | `/api/v1/admin/teamviewer/test` | `teamviewer.manage` | Verbindungstest |
| GET / POST | `/api/v1/tickets/{id}/remote-sessions` | `ticket.read` / `ticket.write` | Servicefälle des Tickets; neuen anlegen (`showInPortal`) |
| PATCH | `/api/v1/tickets/{id}/remote-sessions/{sessionId}` | `ticket.write` | `close: true`, `showInPortal` |

Verwendete TeamViewer-Endpunkte: `GET /api/v1/ping`, `GET /api/v1/users?email=`, `POST/GET/PUT /api/v1/sessions[/{code}]`, `GET /api/v1/reports/connections?session_code=`.

## Stand der Prüfung

Getestet gegen einen Nachbau der Web API (`tests/support/fake-teamviewer.ts`; Integrations- und E2E-Tests), **noch nicht gegen das echte TeamViewer**. Beim ersten echten Test prüfen: Servicefall entsteht in der Gruppe, Kunden-Link startet QuickSupport, Verbindungsberichte liefern die Dauer.
