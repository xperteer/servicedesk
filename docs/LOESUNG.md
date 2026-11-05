# Lösung, Lösungsmeldung und Zeitpunkt der Umfrage

Wie ein Ticket gelöst wurde, steht in zwei Feldern am Ticket. Beim Lösen kann der Kunde automatisch eine
Lösungsmeldung erhalten. Die Zufriedenheitsumfrage lässt sich verzögern, damit Meldung und Umfrage nicht gleichzeitig
eintreffen.

## Lösung am Ticket

- **Lösungsart**: eine Auswahl, gepflegt unter Verwaltung → „Lösungsarten“. Die Migration legt einen Vorschlag an:
  - Bedienung/Schulung
  - Konfiguration angepasst
  - Fehler behoben
  - SAP-Hinweis/Patch
  - Workaround
  - Datenkorrektur
  - Kein Fehler
  - Durch Kunden erledigt
  - Duplikat

  Abgeschaltete Lösungsarten bleiben an bestehenden Tickets stehen, sind aber nicht neu wählbar.
- **Lösung**: Klartext, höchstens 5000 Zeichen.
- Beide Felder stehen in der linken Spalte des Tickets unter „Lösung“ und werden beim Verlassen des Feldes gespeichert.
  Jede Änderung wird im Audit-Log protokolliert.
- Die Lösung ist intern. Der Kunde sieht sie nur, wenn die Lösungsmeldung sie mitsendet (siehe unten).

### Pflicht beim Lösen

Unter Verwaltung → „Lösungsarten“ legen Sie fest, was beim Lösen ausgefüllt sein muss:

| Einstellung | Bedeutung |
|---|---|
| Keine Pflicht | Vorgabe |
| Lösungsart muss gewählt sein | ohne Lösungsart kein Lösen |
| Lösungsart und Beschreibung müssen ausgefüllt sein | beide Felder nötig |

- Die Pflicht gilt für Mitarbeiter, auch über den MCP-Zugang. Sie greift beim Status „Gelöst“ und beim direkten
  Schließen eines noch nicht gelösten Tickets.
- Fehlt etwas, öffnet „Gelöst“ in der linken Spalte oder „Senden als Gelöst“ das Fenster „Lösung erfassen“. Erst danach
  werden Status bzw. Antwort gespeichert.
- Massenaktionen und Makros lehnt der Server mit einer Meldung ab (Fehlercode `resolution_required`).
- **Ausgenommen** sind:
  - Regeln
  - das automatische Schließen
  - der Worker
  - „Problem gelöst“ im Kundenportal

### Vorschlag mit KI

„Vorschlag mit KI“ am Feld bzw. im Fenster fasst Ursache und Lösung aus dem Verlauf in 1–4 Sätzen zusammen und schlägt
eine Lösungsart vor.

- **Datengrundlage:** Nachrichten an und vom Kunden sowie interne Notizen der Mitarbeiter, ohne Systemnotizen. Wie
  überall gelten die Inhalte als Daten in einem Block mit zufälliger Kennung (siehe `src/modules/ai/prompt.ts`).
- **Voraussetzung:** Die KI-Verarbeitung ist für den Kunden erlaubt.
- **Protokoll:** Der Aufruf erscheint unter Zweck „Lösungsvorschlag“.
- **Übernahme:** Der Vorschlag wird ins Feld übernommen und kann geändert werden. Nichts wird automatisch gelöst.

### Wo die Lösung weiterhilft

- **Ähnliche Tickets** in der rechten Spalte zeigen statt des Anfangs der Anfrage die Lösung des früheren Tickets.
- **KI-Analyse neuer Tickets**: Bei gelösten Tickets desselben Kunden dient die erfasste Lösung als Kontext, statt der
  letzten Antwort des Supports.
- **Wissensartikel-Entwurf mit KI**: Der Lösungsteil stützt sich auf die erfasste Lösung.
- **Startseite**: Mit dem Recht für Auswertungen zeigt der Bereich „Lösungsarten“ die gelösten Tickets der letzten
  30 Tage nach Lösungsart und den Anteil mit Lösungsart.

## Lösungsmeldung

Die Einstellung liegt unter Verwaltung → E-Mail → „Lösungsmeldung“ (Recht `survey.manage`) und ist anfangs
ausgeschaltet.

- **Wann:** Sobald ein Ticket „Gelöst“ wird, durch einen Mitarbeiter oder eine Regel, merkt der Worker auf das Ereignis
  `ticket.status_changed` hin eine E-Mail an den Ansprechpartner vor.
- **Im Ticket:** Die Meldung steht als öffentliche Nachricht des Systems im Verlauf.
- **Versand:** Die E-Mail geht über den gewohnten Versand mit Signatur, im Namen des Bearbeiters. Sie trägt
  `X-Auto-Response-Suppress`, wie alle Nachrichten des Systems.
- **Betreff:** „Gelöst: \<Betreff\> [Ticketkennung]“. Eine Antwort darauf landet im Ticket und öffnet es wieder.
- **Text:** in Deutsch und optional in Englisch, mit diesen Platzhaltern:
  - `{{ticket.number}}`
  - `{{ticket.subject}}`
  - `{{contact.name}}`
  - `{{ticket.resolution}}`
- **Lösung mitsenden:** Ist „Lösung mitsenden“ an, wird `{{ticket.resolution}}` zu „**Lösung:** …“. Ist die Option aus
  oder keine Lösung erfasst, entfällt der Absatz ganz.

Die Lösungsmeldung **entfällt**:

| Grund | Erläuterung |
|---|---|
| Kunde hat selbst gelöst | „Problem gelöst“ im Kundenportal |
| Eigene Antwort gerade eben | Der Bearbeiter hat in den letzten 10 Minuten selbst öffentlich geantwortet, z. B. „Senden als Gelöst“. Der Kunde ist dann schon informiert. |
| Rein internes Ticket | kein Austausch mit dem Kunden |
| Monitoring | Tickets aus dem Monitoring |
| Kein Empfänger | kein aktiver Ansprechpartner mit E-Mail-Adresse, Kunde inaktiv |
| Kein Versand möglich | Ticket im Papierkorb oder zusammengeführt |
| Schon gesendet | Für dasselbe Lösen ging bereits eine Meldung hinaus, etwa weil das Ereignis erneut verarbeitet wurde. |

## Zeitpunkt der Zufriedenheitsumfrage

Bei der Lösungsmeldung stellen Sie ein, wie viele Stunden nach dem Lösen die Umfrage per E-Mail hinausgeht
(`SurveySettings.delayHours`, 0–336). Empfohlen sind 24 Stunden.

- **0 Stunden:** Die Umfrage geht wie bisher sofort hinaus.
- **Mehr als 0 Stunden:** Das Lösen setzt `Ticket.surveyDueAt`. Der Job `survey.due` (alle 5 Minuten) merkt fällige
  Umfragen vor.
  - Ist das Ticket dann wieder offen, entfällt die Umfrage.
  - Ein inzwischen automatisch geschlossenes Ticket erhält sie trotzdem.
  - Ein erneutes Lösen setzt eine neue Fälligkeit.
- **Weiterhin gilt:** höchstens eine Umfrage je Ticket und der Abstand je Ansprechpartner (docs/AUSWERTUNG.md).
- **Kundenportal:** Die Umfrage im Kundenportal („Problem gelöst“) erscheint unverändert sofort.
