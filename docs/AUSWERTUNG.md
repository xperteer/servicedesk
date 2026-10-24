# Auswertung, Zufriedenheitsumfrage, Kontingent-Warnung und Antwortzeit-Versprechen

Vier zusammenhängende Funktionen, die messbar machen, wie der Support arbeitet – und es den Kunden zeigen:

1. **Auswertung** – Kennzahlen, Verläufe und Tabellen unter „Auswertung“ (Abschnitt 1).
2. **Zufriedenheitsumfrage (CSAT)** nach dem Lösen eines Tickets – per E-Mail und im Kundenportal (Abschnitt 2).
3. **Kontingent-Warnung** bei 80 % und 100 % des Supportkontingents eines Vertrags (Abschnitt 3).
4. **Antwortzeit-Versprechen** in der Eingangsbestätigung und im Kundenportal (Abschnitt 4).

Endpunkte: [API.md](API.md), Abschnitt „Auswertung und Zufriedenheitsumfrage“; Einordnung in die Architektur: [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 17. Migration: `20261024090000_auswertung`.

## 1. Auswertung

**„Auswertung“** in der Seitenleiste (Kürzel `G` `A`; auf dem Smartphone unter „Mehr“; Adresse `/reports`). Sichtbar für Administratoren und Agenten (Berechtigung `report.read`) – **immer nur mit den Kunden, auf die der Benutzer Zugriff hat**. Die Einschränkung steht in jeder SQL-Abfrage selbst; ein Filter auf fremde Kunden ergibt leere Zahlen, nie fremde Daten.

### 1.1 Zeitraum und Filter

- **Zeitraum:** 7, 30 oder 90 Tage (jeweils einschließlich heute), laufender Monat, laufendes Quartal, laufendes Jahr oder frei (von–bis, höchstens drei Jahre). Alle Grenzen sind Kalendertage in Berliner Zeit – sommerzeitfest.
- **Filter:** Kunde, Bearbeiter (einschließlich „Ohne Bearbeiter“), Kategorie (einschließlich „Ohne Kategorie“), Kanal. Mehrfachauswahl; alles steht in der Adresse und lässt sich als Link weitergeben.
- **Verlauf:** bis 92 Tage je Tag, bis gut ein Jahr je Woche (ab Montag), darüber je Monat.
- **Vergleich:** Die Kennzahlen zeigen die Veränderung zum gleich langen Zeitraum direkt davor (Pfeil und Text, Farbe nur zusätzlich).

### 1.2 Kennzahlen und ihre Definition

| Kennzahl | Definition |
|---|---|
| Neue Tickets | angelegt im Zeitraum |
| Gelöst | Lösungszeitpunkt im Zeitraum (geschlossene Tickets eingeschlossen; bei wieder geöffneten zählt die letzte Lösung) |
| Offen (jetzt) | Tickets in den Status Neu, Offen, Wartet auf Kunde, Wartet auf Dritte, Zurückgestellt – unabhängig vom Zeitraum |
| Erstreaktion (Median, P90) | Geschäftsminuten von der Anlage bis zur ersten öffentlichen Antwort; Tickets mit erster Antwort im Zeitraum |
| Lösungszeit (Median, P90) | Geschäftsminuten von der Anlage bis zur Lösung **ohne** pausierte Zeit (Wartet auf Kunde/Dritte, Zurückgestellt) – wie die Lösungsfrist der SLA; gelöste Tickets im Zeitraum |
| SLA eingehalten – Erstreaktion | unter den im Zeitraum angelegten Tickets mit Reaktionsfrist: Antwort bis zur Frist ÷ (eingehalten + verletzt); verletzt ist auch eine überschrittene Frist ohne Antwort; offene Fristen zählen nicht |
| SLA eingehalten – Lösung | unter den im Zeitraum gelösten Tickets mit Lösungsfrist: gelöst bis zur (um Pausen verlängerten) Frist |
| Wiederöffnungsquote | Anteil der im Zeitraum gelösten Tickets, die mindestens einmal aus „Gelöst“ wieder geöffnet wurden |
| Zufriedenheit (CSAT) | Anteil „Zufrieden“ an allen Bewertungen im Zeitraum; dazu Anzahl und Rücklauf (beantwortete unter den im Zeitraum gesendeten Umfragen) |
| Gebuchte Zeit | Minuten der Zeitbuchungen mit Leistungsdatum im Zeitraum, abrechenbar (abzurechnende Minuten) und nicht abrechenbar |

**Geschäftszeit:** Erstreaktions- und Lösungszeit werden mit derselben Logik wie die SLA-Fristen berechnet (`tickets/sla.ts`: Geschäftszeiten und Zeitzone der Richtlinie des Tickets, sonst der Standard-Richtlinie; Feiertage). Ohne jede Richtlinie zählen Kalenderminuten. Der Worker speichert die Werte am Ticket (Job `reports.metrics`, alle 5 Minuten; nach einer Antwort bzw. Lösung also mit kurzer Verzögerung) – so bildet die Datenbank Median und P90 mit `percentile_cont`. Eine spätere Änderung der Richtlinie rechnet bereits gespeicherte Werte nicht um.

**Ausgenommen** sind überall Tickets im Papierkorb und zusammengeführte Quelltickets (ihre Nachrichten und Zeiten liegen im Zielticket).

### 1.3 Diagramme und Tabellen

| Bereich | Inhalt | Drill-down (Klick) | CSV |
|---|---|---|---|
| Kennzahlen | wie oben | Neue, Gelöst, Offen, Lösungszeit, Wiederöffnungen → Ticketliste mit passendem Filter | – |
| Eingang und Lösungen | neue und gelöste Tickets je Intervall | – | `series` |
| Offener Bestand | Tickets, die am Ende des Intervalls noch nicht gelöst waren (aus dem heutigen Stand rekonstruiert: ein wieder geöffnetes Ticket gilt seit seiner Anlage als offen) | – | (in `series`) |
| Eingang nach Wochentag und Uhrzeit | Anlage neuer Tickets, 7 × 24 Felder (Berliner Zeit) | – | – |
| Zufriedenheit | Verteilung, letzte Kommentare | Ticket | `surveys` |
| Tickets je Kategorie / je Kanal | neu im Zeitraum, mit Median der Lösungs- bzw. Erstreaktionszeit | Ticketliste mit Kategorie bzw. Kanal | `categories`, `channels` |
| Kontingente | laufende Periode je Vertrag (Abschnitt 3) | Kundenseite | `quotas` |
| Top-Kunden | nach Tickets oder Aufwand | Ticketliste des Kunden | `customers` |
| Aufwand je Leistungsart | abrechenbar / nicht abrechenbar, aufklappbar je Kunde | – | `effort` |
| Bearbeiter | Tickets nach aktuellem Bearbeiter; Zeit nach Mitarbeiter der Buchung | Ticketliste des Bearbeiters | `assignees` |
| KI-Nutzen | nur wenn es im Zeitraum Analysen gibt: analysiert, übernommen, Rückmeldungen 👍/👎 und der Vergleich der Erstreaktions- und Lösungszeit von Tickets mit und ohne übernommene Analyse | – | – |

Der Filter „Bearbeiter“ wirkt bei Tickets auf den aktuellen Bearbeiter, beim Aufwand auf den Mitarbeiter, der gebucht hat. Beträge in Euro zeigt die Auswertung bewusst nicht (Stundensätze sind Sache der Administratoren); die Abrechnung bleibt in der Zeiterfassung.

Die Ticketliste versteht dafür zusätzlich die Filter `channel`, `createdFrom`/`createdTo`, `solvedFrom`/`solvedTo` und `reopened=1`; gesetzte Zeiträume erscheinen dort als entfernbare Chips.

### 1.4 CSV-Export

Jede Tabelle lässt sich mit denselben Filtern als CSV-Datei herunterladen („CSV“ an der Karte; `GET /api/v1/reports/export?table=…`): Semikolon, Dezimalkomma, Stunden mit zwei Nachkommastellen, UTF-8 mit BOM für Excel, Formel-Injektion entschärft wie beim Abrechnungsexport. **Jeder Export steht im Audit-Log** (`report.export` mit Tabelle, Zeitraum, Filtern und Zeilenzahl – ohne Inhalte).

### 1.5 Leistung

Alle Werte entstehen in wenigen SQL-Abfragen über indizierte Spalten (`Ticket(organizationId, createdAt)`, `Ticket(solvedAt)`, `Ticket(firstRespondedAt)`, `TimeEntry(organizationId, workDate)`, `SatisfactionSurvey(respondedAt)`); der Verlauf verbindet die Intervalle mit den Tickets, die im Intervall angelegt, gelöst oder offen waren. Für einige zehntausend Tickets genügt das ohne Zwischenspeicher; die Seite lädt die Werte bei jedem Aufruf neu (im Browser eine Minute zwischengespeichert).

## 2. Zufriedenheitsumfrage

### 2.1 Einschalten

**„Verwaltung“ → „E-Mail“ → „Zufriedenheitsumfrage“** (nur Administratoren, Berechtigung `survey.manage`). Standard: **aus**. Einstellbar sind der Einleitungstext (Editor mit Vorschau; Platzhalter `{{ticket.number}}`, `{{ticket.subject}}`, `{{contact.name}}`; unbekannte Platzhalter werden abgelehnt) und der Abstand je Ansprechpartner (Standard 14 Tage). Einzelne Kunden lassen sich ausnehmen: Kundenseite → „Bearbeiten“ → **„Keine Zufriedenheitsumfragen“** (die Verwaltung listet die ausgenommenen Kunden).

### 2.2 Wann eine Umfrage geht

Sobald ein Ticket den Status **„Gelöst“** erhält – durch einen Mitarbeiter, eine Regel oder den Kunden im Portal –, prüft der Worker (Ereignis `ticket.status_changed`) mit dem aktuellen Stand des Tickets:

| Bedingung | sonst |
|---|---|
| Umfrage eingeschaltet, E-Mail-Anbindung eingerichtet und nicht pausiert | keine E-Mail |
| Ticket noch „Gelöst“, nicht im Papierkorb, nicht zusammengeführt | keine |
| Kanal nicht „Überwachung“ (falls vorhanden) | keine |
| Es gab einen Austausch mit dem Kunden (Kundennachricht oder öffentliche Antwort) – sonst gilt das Ticket als rein intern | keine |
| aktiver Ansprechpartner mit E-Mail-Adresse; Kunde aktiv und nicht ausgenommen | keine |
| zu diesem Ticket noch keine Umfrage (auch nicht nach erneutem Lösen) | keine |
| der Ansprechpartner hat in den letzten *X* Tagen (Einstellung) keine Umfrage per E-Mail erhalten | keine |

Die E-Mail geht über den gewohnten Versand ([MAIL.md](MAIL.md), Abschnitt 6.9): als Antwort im Verlauf des Tickets, Betreff „Wie zufrieden waren Sie? – <Betreff> [SD-…]“, mit Signatur (im Namen des Bearbeiters), Kopfzeile `X-Auto-Response-Suppress: All` und dem Hinweis „Diese E-Mail wurde automatisch gesendet“. Im Ticket steht sie als **„Zufriedenheitsumfrage gesendet“** (öffentliche Nachricht des Systems, zählt nicht als Antwort, nicht im Suchindex); im Kundenportal erscheint sie nicht als Nachricht.

**Englisch:** Für Ansprechpartner mit der Sprache Englisch (bzw. Kunden mit Standardsprache Englisch) geht die englische Fassung des Einleitungstextes hinaus – mit „How satisfied were you? – …“, „Satisfied / Neutral / Dissatisfied“ und „This email was sent automatically …“; die öffentliche Seite erscheint dann ebenfalls englisch. Ohne englische Fassung bleibt die ganze Umfrage deutsch ([MAIL.md](MAIL.md), Abschnitt 6.10).

### 2.3 Der Link und die Seite

Die E-Mail enthält drei Links: 😊 Zufrieden, 😐 Neutral, ☹️ Unzufrieden. Sie führen auf die öffentliche Seite **`/umfrage/<Token>`** des Kundenportals (eigener Host bzw. `<APP_URL>/portal/umfrage/…`), die ohne Anmeldung erreichbar ist.

- **Ein Klick speichert nichts.** E-Mail-Programme und Virenscanner rufen Links oft vorab auf; die Seite (GET) zeigt deshalb nur die gewählte Bewertung vorbelegt, dazu ein freiwilliges Kommentarfeld. Gespeichert wird erst mit **„Bewertung senden“** (POST).
- **Gültigkeit:** 30 Tage ab Versand. Nach der ersten Bewertung lässt sie sich noch **7 Tage** ändern (höchstens bis zum Ablauf); danach zeigt die Seite die gespeicherte Bewertung.
- **Token:** `<Umfrage-ID>.<Ablauf>.<Signatur>` – HMAC-SHA256 über Version, ID und Ablauf mit einem zufälligen 32-Byte-Schlüssel (`SurveySettings.tokenSecret`, beim ersten Zugriff erzeugt). Das Token wird nirgends gespeichert: Gespeichert (Nachricht im Verlauf, `MailMessage.bodyHtml`) ist ein Platzhalter; erst der Versand setzt das Token ein. Mitarbeiter sehen in „Original anzeigen“ also keinen gültigen Link und können nicht im Namen des Kunden bewerten. Ein veränderter oder fremder Link ergibt „Dieser Link ist nicht gültig“.
- **Schutz:** Ursprungsprüfung für POST, höchstens 30 Bewertungen je IP-Adresse in 10 Minuten, `Referrer-Policy: no-referrer`, keine Indexierung.
- **Gestaltung:** xperteer-Kopfband, Smartphone zuerst, große Schaltflächen, hell und dunkel.

### 2.4 Im Kundenportal

Wählt der Kunde **„Problem gelöst“**, legt das Portal die Umfrage direkt an (ohne E-Mail, ohne Abstand je Ansprechpartner – er ist gerade selbst auf der Seite) und zeigt sie oben auf der Ticketseite. Auch eine per E-Mail gesendete Umfrage erscheint dort, solange sie offen ist – immer nur für den Ansprechpartner, an den sie ging.

### 2.5 Im Arbeitsbereich

- Ticketansicht: Bewertung als Kennzeichen in der Kopfzeile, rechts unter **„Zufriedenheit“** mit Kommentar und Zeitpunkt (nur intern), im Verlauf „Bewertung des Kunden: …“.
- Bei **„Unzufrieden“** erhält der Bearbeiter (sonst die Administratoren) die Benachrichtigung **„Kunde ist unzufrieden“** (`SURVEY_UNSATISFIED`; Vorgabe In-App und Push, einstellbar unter „Mein Profil“ → „Benachrichtigungen“) – je Umfrage höchstens einmal, auch wenn die Bewertung hin und her geändert wird.
- Auswertung: Kennzahl CSAT, Karte „Zufriedenheit“, Spalte CSAT je Bearbeiter, CSV `surveys`.

### 2.6 Datenschutz – was gespeichert wird

| Gespeichert (`SatisfactionSurvey`) | Nicht gespeichert |
|---|---|
| Ticket, Kunde, Ansprechpartner, Weg (E-Mail/Portal), Versand- und Ablaufzeitpunkt | das Token bzw. der Link |
| Bewertung (zufrieden/neutral/unzufrieden), freiwilliger Kommentar (reiner Text, höchstens 2000 Zeichen) | IP-Adresse und Browser des Kunden (die IP steht nur im Audit-Eintrag, wie bei jeder schreibenden Anfrage) |
| erste und letzte Bewertung (Zeitpunkte) | Öffnungen der E-Mail oder Aufrufe der Seite (kein Zählpixel, kein Tracking) |

Das Audit-Log hält Versand (`survey.send`: Empfängeradresse) und Bewertung (`survey.respond`: Bewertung, vorherige Bewertung, Weg, ob ein Kommentar vorliegt) fest – **nicht** den Text des Kommentars. Die Umfrage ist freiwillig; der Hinweis steht in der E-Mail und auf der Seite. Wird das Ticket endgültig gelöscht oder der Ansprechpartner entfernt, entfällt die Umfrage mit (Fremdschlüssel mit `ON DELETE CASCADE`). Kunden ohne Umfragen: „Keine Zufriedenheitsumfragen“ am Kunden.

## 3. Kontingente

Verträge mit enthaltenen Minuten je Periode (Monat, Quartal, Jahr oder gesamte Laufzeit) zeigen ihren Verbrauch in der **laufenden Periode** – auf der Kundenseite, in der Ticketansicht (rechte Spalte, „Supportvertrag“) und in der Auswertung (Karte „Kontingente“): verbraucht, verbleibend bzw. darüber, Markierung bei 80 %, Zustand als Text („fast verbraucht“, „aufgebraucht“).

**Gezählt** werden wie im Abrechnungsexport alle abrechenbaren Buchungen des Vertrags mit Leistungsdatum in der Periode, in abzurechnenden Minuten (nach Rundung) – **auch noch nicht freigegebene Entwürfe**. Nicht abrechenbare Buchungen zählen nicht. Perioden sind Kalendertage in Berliner Zeit (`time/quota.ts`).

**Warnung:** Der Job `quota.alerts` (alle 15 Minuten) prüft alle laufenden Verträge mit Kontingent und hält erreichte Schwellen in `QuotaAlert` fest – je Vertrag, Periode und Schwelle (80 %, 100 %) genau einmal (eindeutiger Index). Für neu erreichte Schwellen erhalten die aktiven Administratoren und die Bearbeiter offener Tickets dieses Vertrags (mit Zugriff auf den Kunden) die Benachrichtigung **„Kontingent zu 80 % verbraucht“** bzw. **„Kontingent aufgebraucht“** (`QUOTA_WARNING`, Link zur Kundenseite). Werden beide Schwellen im selben Lauf erreicht, geht nur „aufgebraucht“. In der neuen Periode beginnt alles von vorn. Audit: `contract.quota_alert`.

## 4. Antwortzeit-Versprechen

**Eingangsbestätigung** ([MAIL.md](MAIL.md), Abschnitt 6.6): zusätzliche Platzhalter

| Platzhalter | Beispiel |
|---|---|
| `{{sla.firstResponse}}` | „4 Stunden“, „30 Minuten“, „1 Arbeitstag“ – die Reaktionsfrist der SLA-Richtlinie des Tickets für seine Priorität, in Geschäftszeit |
| `{{sla.businessHours}}` | „Mo–Fr 8:00–17:00 Uhr“, „rund um die Uhr“ |
| `{{#sla}} … {{/sla}}` | Abschnitt, der bei Tickets ohne SLA (bzw. ohne Frist für die Priorität) entfällt – samt Absatz |

Der Vorschlagstext enthält: „{{#sla}}Wir antworten in der Regel innerhalb von {{sla.firstResponse}} (Geschäftszeiten: {{sla.businessHours}}).{{/sla}}“. Bereits gespeicherte Texte bleiben unverändert.

**Kundenportal:** Solange ein offenes Ticket noch keine Antwort des Supports hat, zeigt die Ticketseite „Wir melden uns voraussichtlich bis <Datum, Uhrzeit>“ – das ist die Reaktionsfrist des Tickets (Geschäftszeiten und Feiertage berücksichtigt) – und darunter „In der Regel antworten wir innerhalb von …“.

## 5. Demo-Daten

`npm run db:seed:demo` legt zusätzlich einen Verlauf der letzten 90 Tage an (`prisma/seed-demo-history.ts`): rund 150 Tickets über die normalen Dienste (Antworten, Rückfragen, Lösungen, einige Wiederöffnungen, Schließen nach 14 Tagen), Zeitbuchungen und Bewertungen – wiederholbar mit festem Startwert. Abschalten mit `SEED_DEMO_HISTORY=0`. Nur Demo-Daten, nie Teil einer Migration.

## 6. Betrieb

| Job | Intervall | Wirkung |
|---|---|---|
| `reports.metrics` | 5 min | fehlende Geschäftsminuten (Erstreaktion, Lösung) nachtragen – auch für den Bestand nach dem Update |
| `quota.alerts` | 15 min | Kontingent-Warnungen (Abschnitt 3) |
| `outbox.dispatch` | 5 s | zusätzlich: Umfrage vormerken bei `ticket.status_changed` → „Gelöst“ |

Nach dem Update füllt `reports.metrics` die Geschäftsminuten aller bisherigen Tickets in Schritten von 500 nach; die Migration trägt die Wiederöffnungen aus dem Audit-Log nach.
