# Regeln und Makros

Zwei Werkzeuge gegen wiederkehrende Handgriffe:

- **Regeln** (Verwaltung → „Regeln“, nur Administratoren) laufen von selbst: *wann* (Auslöser), *wenn* (Bedingungen), *dann* (Aktionen). Beispiel: „Neue Tickets mit ‚System steht‘ im Betreff → Priorität Dringend“.
- **Makros** wendet ein Mitarbeiter von Hand an – im Ticket über die Schaltfläche „Makro“, die Taste `M` oder die Befehlspalette (`Strg+K`), für mehrere Tickets in der Ticketliste. Beispiel: „Rückfrage Screenshot“ setzt „Wartet auf Kunde“ und fügt den Text der Rückfrage als **Entwurf** in den Editor ein.

Beides folgt dem Grundsatz der Anwendung ([ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 8, Phase 4): Automatik bucht keine Zeiten, schließt keine Tickets endgültig und ändert nichts außerhalb des ServiceDesk. Die einzige Ausnahme mit Wirkung nach außen – die Erinnerung per E-Mail an den Kunden – ist eng begrenzt und muss je Regel ausdrücklich freigegeben werden (Abschnitt 4).

## 1. Regeln

### Auslöser

| Auslöser | Wann | Hinweise |
|---|---|---|
| Ticket erstellt | Ein Ticket entsteht – im Arbeitsbereich, aus dem E-Mail-Eingang, im Kundenportal oder über die API | Der Text der Anfrage ist der „Nachrichtentext“. Bei einer von einem Mitarbeiter weitergeleiteten E-Mail ([MAIL.md](MAIL.md), Abschnitt 6.11) ist es der Text des ursprünglichen Absenders, „E-Mail des Ansprechpartners“ dessen Adresse |
| Ticket aktualisiert | Felder ändern sich (Mitarbeiter, E-Mail-Eingang, Kundenportal) | Optional nur bei bestimmten Feldern (Status, Priorität, Bearbeiter, Kategorie, Tags, Ansprechpartner, Vertrag, Fälligkeit, Wiedervorlage, Betreff) |
| Kundennachricht eingegangen | Per E-Mail, aus dem Kundenportal oder von Hand erfasst | „Nachrichtentext“ ist diese Nachricht. Ein neues Ticket aus einer E-Mail löst „Ticket erstellt“ aus, nicht diesen Auslöser |
| Zeit seit … überschritten | Geprüft vom Worker alle 5 Minuten (Job `rules.time`) | Siehe unten |

Zeitbasierte Auslöser:

| Art | Bezugspunkt | Beispiel |
|---|---|---|
| Status seit … | letzter Statuswechsel (`Ticket.statusChangedAt`) | „Wartet auf Kunde“ seit 3 Werktagen |
| Kunde wartet auf Antwort seit … | letzte Kundennachricht, solange danach keine öffentliche Antwort kam | seit 4 Stunden unbeantwortet |
| Ohne Antwort des Kunden seit … | letzte öffentliche Antwort des Teams, solange der Kunde danach nicht schrieb | seit 2 Tagen keine Rückmeldung |
| Keine Änderung seit … | letzte Änderung am Ticket | seit 14 Tagen unverändert |
| SLA-Frist läuft ab in … | nächste offene Reaktions- bzw. (nicht pausierte) Lösungsfrist | in 60 Minuten |
| Wiedervorlage fällig | Zeitpunkt der Wiedervorlage | – |

Einheiten: Minuten, Stunden, Tage (Kalendertage) und **Werktage** – die Arbeitstage der SLA-Richtlinie des Tickets (sonst der Standard-Richtlinie, sonst Mo–Fr) in ihrer Zeitzone; das Ergebnis hat die Uhrzeit des Bezugspunkts (Freitag 15:00 + 3 Werktage = Mittwoch 15:00).

**Je Regel, Ticket und Zeitraum höchstens einmal:** Der Zeitraum ist der Bezugspunkt. Ein Ticket, das seit Montag „Wartet auf Kunde“ steht, löst die Regel einmal aus – egal wie oft der Worker prüft. Wird es geöffnet und später wieder auf „Wartet auf Kunde“ gesetzt, beginnt ein neuer Zeitraum.

### Bedingungen

Zwei Gruppen: **alle** (UND) und **mindestens eine** (ODER). Leere Gruppen schränken nicht ein.

| Bedingung | Vergleiche |
|---|---|
| Kunde | ist einer von / keiner von |
| VIP-Kunde | ja / nein (Kennzeichen am Kunden: Schalter „Als VIP kennzeichnen“ auf der Kundenseite oder im Kundendialog) |
| E-Mail des Ansprechpartners | Domain ist eine von (auch Subdomains) / Adresse ist eine von / fehlt |
| Betreff, Nachrichtentext | enthält eines von / keines von – Wortliste, ohne Rücksicht auf Groß- und Kleinschreibung („System steht“, „Produktionsstillstand“) |
| Kanal, Status, Priorität, Kategorie | ist einer von / keiner von (Kategorie auch „ohne Kategorie“) |
| Tags | enthält einen von / alle / keinen von |
| Bearbeiter | ist leer / gesetzt / einer von / keiner von |
| Supportvertrag | vorhanden / fehlt / mit SLA-Richtlinie … (der „Typ“ des Vertrags) |
| Geschäftszeit | innerhalb / außerhalb (Geschäftszeiten der SLA-Richtlinie des Tickets) |

### Aktionen

| Aktion | Umsetzung |
|---|---|
| Priorität, Kategorie, Tags hinzufügen/entfernen, Status, Bearbeiter | ein Änderungssatz über `systemUpdateTicket` – ein Audit-Eintrag `ticket.update`, Statusregeln und SLA-Neuberechnung wie bei jeder Änderung |
| Bearbeiter zuweisen | Person, **reihum** (Round-Robin; die Regel merkt sich den zuletzt Zugewiesenen) oder **gleichmäßig nach offenen Tickets** (wer die wenigsten aktiven Tickets hat; bei Gleichstand reihum). Nur aktive Mitarbeiter mit Zugriff auf den Kunden, optional auf eine Auswahl beschränkt |
| Status setzen | Offen, Wartet auf Kunde, Wartet auf Dritte, Zurückgestellt; **nie „Neu“, nie „Geschlossen“**. „Gelöst“ nur bei „Status ‚Wartet auf Kunde‘ seit …“ und nur mit der Freigabe „Ich erlaube dieser Regel, Tickets auf ‚Gelöst‘ zu setzen“ (sonst übersprungen) |
| Interne Notiz | Nachricht des Systems mit dem Namen der Regel; Platzhalter `{{ticket.number}}`, `{{ticket.subject}}`, `{{contact.name}}`, `{{agent.name}}` |
| Mitarbeiter benachrichtigen | In-App-Benachrichtigung (Art „Benachrichtigung durch Regel“) an den Bearbeiter – ohne Bearbeiter an die Administratoren – oder an bestimmte Mitarbeiter mit Zugriff auf den Kunden |
| E-Mail an Kunden (Vorlage) | Abschnitt 4 |

Nicht möglich – bewusst: Zeit buchen, endgültig schließen, Tickets löschen, zusammenführen, weiterleiten, Systeme außerhalb des ServiceDesk ansprechen.

### Reihenfolge und Wirkung

Regeln laufen in der Reihenfolge der Liste (Ziehen und Ablegen; auf Touch-Geräten Pfeile). Jede Regel sieht das Ticket so, wie die vorige es hinterlassen hat. Alle Aktionen einer Regel stehen in **einer** Transaktion zusammen mit dem Protokolleintrag: Scheitert eine Aktion, wird nichts übernommen und die Ausführung als „Fehler“ protokolliert.

Was eine Regel tut, ist sichtbar:

- im **Verlauf** des Tickets: „Regel „…“ hat geändert: Priorität: Normal → Dringend“ (auch ohne „Änderungen anzeigen“), Notizen und Erinnerungen als Nachrichten mit dem Namen der Regel;
- im **Audit-Log**: Handelnder „System“, Details „… ; durch Regel „…““ (`metadata.source = "rule"`, `ruleId`, `ruleName`);
- im **Ausführungsprotokoll** der Regel („Letzte Ausführungen“): Ergebnis je Aktion – ausgeführt, keine Änderung nötig oder übersprungen mit Grund.

## 2. Schutz vor Schleifen und Massenwirkung

| Schutz | Umsetzung |
|---|---|
| Regeln lösen keine Regeln aus (höchstens eine Stufe) | Änderungen einer Regel erzeugen Ereignisse mit `causedByRuleId`; der Outbox-Handler übergeht sie |
| Jede Ausführung genau einmal | Eindeutiger Schlüssel je Regel und Ereignis (Outbox-ID) bzw. Zeitraum (Bezugspunkt) – Unique-Index `AutomationRuleExecution.dedupeKey`, zuerst in der Transaktion belegt; ein erneut verarbeitetes Ereignis oder ein zweiter Worker führt nichts doppelt aus |
| Obergrenze je Ticket | höchstens 20 ausgeführte Regeln je Ticket und Stunde; darüber „übersprungen: Obergrenze erreicht“ |
| Zeitjob nie doppelt | Datenbanksperre `rules.time` (`withAdvisoryLock`); je Regel und Lauf höchstens 300 Tickets |
| Nur gültige Regeln | Bedingungen und Aktionen werden beim Speichern **und** vor jeder Ausführung mit Zod geprüft; ungültige Regeln erscheinen markiert und laufen nicht |
| Nur „lebende“ Tickets | nie für Tickets im Papierkorb, zusammengeführte oder geschlossene Tickets |
| Neue Regeln sind aus | Anlegen ohne „Regel ist eingeschaltet“ und jedes Duplikat: ausgeschaltet, Duplikate ohne Freigaben |

## 3. Testen

„Testen“ im Regel-Editor prüft die (auch noch nicht gespeicherte) Regel gegen ein vorhandenes Ticket: jede Bedingung mit ✓/✗, bei zeitbasierten Regeln Bezugspunkt, Fälligkeit und „in diesem Zeitraum bereits ausgeführt“, und je Aktion, was geschähe („würde ausgeführt“, „keine Änderung nötig“, „würde übersprungen: …“). Der Test ändert nichts und erscheint nicht im Protokoll.

## 4. Erinnerung per E-Mail an den Kunden

Der Wunsch: „Steht ein Ticket 3 Werktage auf ‚Wartet auf Kunde‘, erinnere den Kunden.“ Weil das eine E-Mail ist, die kein Mitarbeiter vorher sieht, gilt:

1. **Ausdrückliche Freigabe je Regel.** Die Aktion zeigt einen roten Warnhinweis; erst mit „Ich erlaube dieser Regel, E-Mails an Kunden zu senden“ wird gesendet. Ohne Freigabe wird die Aktion übersprungen (sichtbar im Protokoll und im Test). In der Liste trägt die Regel das Kennzeichen „sendet E-Mails an Kunden“ bzw. „E-Mail nicht freigegeben“. Jede Änderung der Freigabe steht im Audit-Log.
2. **Nur zeitbasiert.** Ereignis-Regeln können keine E-Mails an Kunden senden (Prüfung beim Speichern).
3. **Nur an den Ansprechpartner** des Tickets (aktiv, mit Adresse) – nie an CC-Empfänger oder andere Adressen, nie an das Support-Postfach.
4. **Höchstens einmal je Ticket, Regel und Zeitraum** – zusätzlich zum Einmal-Schlüssel wird geprüft, ob diese Regel seit dem Bezugspunkt schon eine Erinnerung geschrieben hat.
5. **Nie nach einer Antwort des Kunden:** übersprungen, wenn der Kunde zuletzt geschrieben hat (seine Nachricht ist noch unbeantwortet) oder seit dem Bezugspunkt geschrieben hat.
6. **Nie für Tickets im Papierkorb**, zusammengeführte oder geschlossene Tickets; nie ohne eingerichtete oder bei pausierter E-Mail-Anbindung.
7. **Derselbe Versandweg** wie Antworten der Mitarbeiter (MAIL.md): Vormerken in der Transaktion, Versand im Worker, Betreff mit Ticketkennung, Signatur des Postfachs (`{{agent.name}}` = Bearbeiter, ohne Bearbeiter der Anzeigename des Postfachs), Hinweis auf das Kundenportal, `X-Auto-Response-Suppress: All`.
8. **Sichtbar:** im Verlauf als öffentliche Nachricht „Automatisch gesendet (Regel „…“)“ mit dem Stand des Versands („Gesendet“, „Erneut senden“), im Kundenportal wie andere öffentliche Nachrichten, im Audit-Log als `mail.rule_reminder`. Die Erinnerung zählt nicht als Antwort: Erste Reaktion, letzte Antwort, Status und Bearbeiter bleiben unverändert.

Text: eine Antwortvorlage (Verwaltung → E-Mail → Antwortvorlagen) mit den Platzhaltern `{{ticket.number}}` (z. B. „SD-1042“), `{{ticket.subject}}`, `{{contact.name}}`, `{{agent.name}}`. Ist der Ansprechpartner (bzw. sein Kunde) auf Englisch gestellt und hat die Vorlage eine englische Fassung, geht diese hinaus – mit `RE:` im Betreff und englischer Signatur; sonst die deutsche Fassung samt `AW:` ([MAIL.md](MAIL.md), Abschnitt 6.10). Das Protokoll der Regel nennt „englisch“.

## 5. Vorschläge

Die Migration `20261023090000_automationen` legt – nur wenn es noch keine Regeln gibt – drei **ausgeschaltete** Regeln an:

| Regel | Auslöser | Aktionen |
|---|---|---|
| Dringend bei Systemstillstand | Ticket erstellt, Betreff enthält „System steht“, „Systemstillstand“ oder „Produktionsstillstand“ | Priorität Dringend, Tag `stillstand` |
| Neue Tickets gleichmäßig verteilen | Ticket erstellt, Bearbeiter leer | Zuweisen: gleichmäßig nach offenen Tickets |
| Erinnerung nach 3 Werktagen „Wartet auf Kunde“ | Status „Wartet auf Kunde“ seit 3 Werktagen | E-Mail an Kunden mit der Vorlage „Erinnerung: Rückmeldung ausstehend“ (ebenfalls neu angelegt), Tag `erinnert` – **E-Mail nicht freigegeben** |

## 6. Makros

| Aktion | Wirkung |
|---|---|
| Text | als **Entwurf** in den Editor – öffentliche Antwort oder interne Notiz, aus einer Antwortvorlage oder eigenem Text, mit den Platzhaltern von oben (`{{agent.name}}` = wer das Makro anwendet). Gesendet wird nichts: abschicken muss der Mitarbeiter selbst |
| Status, Priorität, Kategorie, Tags hinzufügen/entfernen, Bearbeiter (mir, Person, entfernen) | sofort gespeichert – **ein** Audit-Eintrag `ticket.update` mit „mit Makro „…““ (nur Text: `macro.apply`) |

- **Persönlich oder geteilt:** Persönliche Makros sieht und pflegt nur ihr Besitzer („Makros verwalten“ in der Auswahl); geteilte pflegen Administratoren (auch unter Verwaltung → „Makros“). „Geschlossen“ setzt ein Makro nie – dafür gibt es die Rückfrage in der Ticketansicht.
- **Rückgängig:** Der Hinweis nach dem Anwenden bietet „Rückgängig“ – setzt die geänderten Felder auf den vorigen Stand (eine gewöhnliche, protokollierte Änderung). „Neu“ lässt sich nicht wiederherstellen; der Hinweis sagt das dann.
- **Massenanwendung** in der Ticketliste (Auswahl → „Makro“): nur Feldänderungen, je Ticket einzeln; geschlossene Tickets werden mit Grund übersprungen. Texte gehören in den Editor eines einzelnen Tickets.
- **Schneller Zugriff:** Schaltfläche „Makro“ im Kopf des Tickets und in der Werkzeugleiste des Editors, Taste `M`, Befehlspalette („Makros für #…“), auf dem Smartphone auch im Menü des eingeklappten Editors.

## 7. Datenmodell

| Tabelle | Inhalt |
|---|---|
| `AutomationRule` | Name, Beschreibung, `isActive`, `position`, `trigger`, `triggerConfig`, `conditions`, `actions` (JSON, Zod-geprüft), Freigaben `allowCustomerEmail` und `allowAutoSolve`, `roundRobinLastUserId`, `lastRunAt` |
| `AutomationRuleExecution` | je Ausführung: Regel, Ticket (Nummer), Auslöser, Status (`APPLIED`, `SKIPPED`, `FAILED`), Ergebnis je Aktion, Fehler; `dedupeKey` eindeutig; CHECK `AutomationRuleExecution_error_when_failed` |
| `Macro` | Name, Beschreibung, `ownerId` (null = geteilt), `actions` (JSON), `isActive`, `position` |
| Erweiterungen | `Organization.isVip`; `Ticket.statusChangedAt` (für bestehende Tickets aus dem Audit-Log nachgetragen); `Comment.ruleId`/`ruleName` (CHECK `Comment_rule_is_system`: nur Nachrichten des Systems); Benachrichtigungsart `RULE_NOTIFICATION` |

Code: `src/modules/automation` – `schemas.ts` (Eingaben), `evaluate.ts` (Bedingungen und Zeit, rein), `plan.ts` (Planung der Feldänderungen, Reihum, Platzhalter, rein), `engine.ts` (Ausführung, Ereignisse, Zeitjob, Testen), `service.ts` (Verwaltung), `macros.ts`, `labels.ts` (Texte für Oberfläche und Protokoll); `src/modules/mail/rule-mail.ts` (Erinnerung). Tests: `src/modules/automation/automation.test.ts`, `tests/integration/automation.test.ts`, `tests/e2e/automation.spec.ts`.

## Erinnern und automatisch schließen

Unter **Verwaltung → Regeln → „Vorlage: Erinnern und schließen“** entstehen zwei zeitbasierte Regeln mit einstellbaren Fristen: nach X Tagen „Wartet auf Kunde“ eine Erinnerung per E-Mail (Antwortvorlage) und der Tag `erinnert`; nach weiteren Y Tagen ohne Rückmeldung **„Geschlossen“** (oder „Gelöst“) mit interner Notiz. Antwortet der Kunde, wechselt das Ticket auf „Offen“ und die Wartezeit beginnt beim nächsten „Wartet auf Kunde“ von vorn. Die Regeln entstehen ausgeschaltet, außer „sofort einschalten“ ist gewählt.

„Geschlossen“ setzt eine Regel nur mit Freigabe an der Regel und nur bei „Zeit seit … überschritten“ mit Status „Wartet auf Kunde“ oder „Gelöst“. Gelöste Tickets schließt der ServiceDesk zusätzlich nach der Frist unter **Verwaltung → Regeln → Gelöste Tickets schließen** (0 = nie; ohne Einstellung gilt `AUTO_CLOSE_SOLVED_AFTER_DAYS`).

