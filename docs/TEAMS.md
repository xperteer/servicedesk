# Microsoft Teams: neue Tickets im Kanal

Neue Tickets aus **E-Mail** und **Kundenportal** erscheinen als Nachricht in einem Teams-Kanal. So sieht das Team sie, ohne dass jemand die Anwendung offen hat. Tickets aus Telefon, manueller Anlage oder API lösen **keine** Teams-Meldung aus.

## Einrichtung

Verwaltung → **Teams** (nur Administratoren, Recht `teams.manage`):

1. In Teams im gewünschten Kanal über „…“ den Eintrag **Workflows** öffnen.
2. Die Vorlage „Mit einem Webhook-Aufruf in einen Kanal posten“ (englisch: „Post to a channel when a webhook request is received“) wählen und den Kanal bestätigen.
3. Die angezeigte Adresse kopieren und im ServiceDesk unter **Adresse des Teams-Kanals** einfügen. Die Adresse wird verschlüsselt gespeichert und danach nie wieder angezeigt.
4. **Testnachricht senden** – die Nachricht muss im Kanal erscheinen.
5. **Einschalten.**

Die Adresse ist ein Geheimnis: Wer sie hat, kann in den Kanal schreiben. Bei Verlust im Teams-Workflow eine neue Adresse erzeugen und im ServiceDesk ersetzen. Die alte Adresse danach im Workflow deaktivieren bzw. löschen.

## Was gemeldet wird

Eine Adaptive Card mit:

- Titel „Neues Ticket #1042“
- Kunde, Ansprechpartner („Von“), Betreff (höchstens 160 Zeichen), Priorität, Eingang (E-Mail bzw. Kundenportal)
- Schaltfläche „Ticket öffnen“ (Link zum Ticket im Arbeitsbereich)

**Nicht** enthalten sind Nachrichtentexte, Anhänge oder interne Notizen – wie bei Push und E-Mail (docs/BENACHRICHTIGUNGEN.md). Der **Betreff** geht an Microsoft Teams; wer das nicht möchte, sollte Tickets mit vertraulichen Betreffen nicht über E-Mail-Kanäle mit Teams-Meldung laufen lassen.

## Zustellung und Fehler

- Die Meldung läuft über die Outbox (Ereignis `ticket.created`) im Worker. Die Anlage des Tickets wartet nie auf Teams.
- Ist Teams nicht erreichbar oder lehnt die Adresse ab, bleibt das Ticket trotzdem angelegt. Der Fehler steht unter „Letzte Meldung“ in der Verwaltung, in verständlicher Form (z. B. „Die Adresse ist in Teams nicht (mehr) vorhanden“). Eine verpasste Meldung wird nicht nachgeholt; das Ticket ist in der Anwendung und in der Glocke trotzdem da.
- Die Adresse erscheint nie in Fehlermeldungen oder im Protokoll. Umleitungen werden nicht gefolgt; die Zeit für eine Antwort ist auf 10 Sekunden begrenzt.
- Zulässige Adressen: nur `https`, ohne Zugangsdaten, ohne Port-Angabe außer 443, und nur Hosts `*.logic.azure.com`, `*.webhook.office.com`, `outlook.office.com`, `outlook.office365.com`. Andere Ziele lehnt der Server ab.

## Datenschutz

Teams gehört zu Microsoft 365. Ob die Tenant-Region EU ist, prüft der Betreiber im eigenen Microsoft-365-Mandanten. Der Betreff ist für den Kanal sichtbar; wer Teams nutzt, sollte den Kanal auf das Support-Team beschränken. Im Verzeichnis der Verarbeitungstätigkeiten die Teams-Meldung als Teil der Ticketbearbeitung aufnehmen.

## Technik

- Modul `src/modules/teams/`: `webhook.ts` (Prüfung der Adresse), `card.ts` (Inhalt), `service.ts` (Verwaltung, Verbindungstest, Versand), `schemas.ts`.
- Tabelle `TeamsSettings` (Migration `20261105090000_teams`); Adresse verschlüsselt mit `SETTINGS_ENCRYPTION_KEY` (Zweck `teams.webhook`).
- Routen: `GET/PATCH /api/v1/admin/teams`, `POST /api/v1/admin/teams/test`.
- Audit: `teams.settings_update`, `teams.test`. Einzelne Meldungen werden nicht protokolliert (Zeitpunkt der letzten Meldung steht in den Einstellungen).
- Tests: `src/modules/teams/teams.test.ts` (Adressprüfung, Karten, Versand mit gemockter Datenbank).
