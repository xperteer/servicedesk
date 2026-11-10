# Aufgaben (Checkliste) im Ticket

Jedes Ticket kann eine interne Checkliste haben: die Arbeitsschritte, die der Bearbeiter abhakt. Die KI schlägt sie auf
Wunsch vor, übernommen wird nur, was der Mitarbeiter anhakt. Aufgaben sind **intern** und erscheinen nie im
Kundenportal oder in E-Mails.

## Im Ticket

Der Abschnitt „Aufgaben“ steht in der linken Spalte über „Lösung“. Wie „Lösung“, „Wiedervorlage“ und „Verknüpfte
Tickets“ lässt er sich über den Pfeil an der Überschrift einklappen. Der Browser merkt sich den Zustand; eingeklappt
steht das Wichtigste in einer Zeile, z. B. „2/5“ und die nächste offene Aufgabe.

| Bereich | Was er zeigt bzw. kann |
|---|---|
| Kopfzeile | Fortschritt „erledigt/gesamt“ mit Balken; grün, wenn alles erledigt ist |
| Offene Aufgaben | oben; abhaken per Klick, Reihenfolge per Ziehen am Griff |
| Erledigte Aufgaben | eingeklappt; „N erledigte anzeigen“ blendet sie ein, mit „erledigt von …“ |
| „Aufgabe hinzufügen …“ | Text eingeben, Enter |
| „…“ an der Aufgabe | „Bearbeiten, zuweisen, Fälligkeit“: Text, zugewiesener Mitarbeiter, Fälligkeitsdatum; „Löschen“. Überfällige Aufgaben sind markiert. |

- **Geschlossene Tickets und Papierkorb:** Die Aufgaben sind nur lesbar.
- **Begrenzung:** höchstens 50 Aufgaben je Ticket, je Aufgabe 200 Zeichen.
- **Verlauf:** „hat 3 Aufgaben hinzugefügt (KI-Vorschlag): …“ und „hat „…“ erledigt“. Alle Änderungen stehen im
  Audit-Log.
- **Live:** Kollegen im selben Ticket sehen Änderungen innerhalb von etwa 10 Sekunden. Der Stand der Aufgaben gehört zum
  Live-Stempel des Tickets.
- **Ticketliste:** Das Abzeichen „☑ 2/5“ zeigt erledigte von allen Aufgaben, in Grün, wenn alle erledigt sind.
- **Lösen mit offenen Aufgaben:** „Gelöst“, „Senden als Gelöst“ und das Schließen eines ungelösten Tickets fragen
  „N Aufgaben sind noch offen – trotzdem lösen?“. Es ist ein Hinweis, keine Sperre. Regeln und das Kundenportal fragen
  nicht.

## Vorschlag mit KI

„Vorschlag mit KI“ im Abschnitt Aufgaben erstellt 3 bis 10 konkrete, abhakbare Schritte in sinnvoller Reihenfolge.

- **Datengrundlage:**
  - Nachrichten und interne Notizen des Tickets
  - ähnliche gelöste Tickets **desselben Kunden** mit ihrer Lösung und freigegebene Wissensartikel, wie bei KI-Analyse
    und Copilot
  - die schon vorhandenen Aufgaben, damit nichts doppelt vorgeschlagen wird
- **Auswahlfenster:** Alle Schritte sind vorausgewählt, jeder mit kurzer Begründung und Links auf die Quellen (#1042,
  Wissensartikel). Texte lassen sich ändern, Schritte abwählen. „N Aufgaben übernehmen“ legt sie an, die Begründung
  wird als Hinweis gespeichert.
- **Voraussetzungen und Schutz:**
  - Die KI-Verarbeitung ist für den Kunden erlaubt.
  - Der Aufruf wird unter Zweck „Aufgabenvorschlag“ protokolliert.
  - Ticketinhalte gehen nur als Daten in einem Block mit zufälliger Kennung an das Modell (`src/modules/ai/prompt.ts`).
  - Keine Kennwörter in den Schritten.

## Schnittstelle

| Methode | Pfad | Recht | Zweck |
|---|---|---|---|
| GET | `/api/v1/tickets/{id}/tasks` | `ticket.read` | Aufgaben mit `open`/`total` |
| POST | `/api/v1/tickets/{id}/tasks` | `ticket.write` | `tasks: [{ title, note?, source?, assigneeId?, dueAt? }]` (1–20) |
| PUT | `/api/v1/tickets/{id}/tasks/order` | `ticket.write` | `ids` in neuer Reihenfolge |
| POST | `/api/v1/tickets/{id}/tasks/suggestions` | `ticket.write` | Vorschlag mit KI (legt nichts an) |
| PATCH / DELETE | `/api/v1/tasks/{taskId}` | `ticket.write` | `title`, `done`, `assigneeId`, `dueAt` |

Der Bearbeiter, dem eine Aufgabe zugewiesen wird, muss Zugriff auf den Kunden haben, wie beim Ticket.

## Noch nicht enthalten (Schritt 2)

- Checklisten-Vorlagen mit Regel- und Makro-Aktion „Checkliste hinzufügen“
- „Meine Aufgaben“ auf der Startseite und Benachrichtigung bei Zuweisung
- Vorschlag schon bei der KI-Analyse neuer Tickets
- Filter „mit offenen Aufgaben“ in der Ticketliste
