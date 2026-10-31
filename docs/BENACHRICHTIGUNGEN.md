# Benachrichtigungen, Erwähnungen, Anwesenheit, Feiertage und „Später senden“

Fünf Funktionen für die Zusammenarbeit im Team:

1. **Benachrichtigungen außerhalb der Anwendung** – Web Push auf Smartphone (installierte App) und PC (Browser) sowie E-Mail an Mitarbeiter, mit persönlichen Einstellungen und Ruhezeit (Abschnitt 1).
2. **@Erwähnungen** in internen Notizen (Abschnitt 2).
3. **Anwesenheit und Kollisionserkennung** – „Alex sieht sich das Ticket an“, „Alex schreibt eine Antwort …“ und die Rückfrage vor einer doppelten Antwort (Abschnitt 3).
4. **Feiertage in der SLA-Berechnung** (Abschnitt 4).
5. **Später senden** – öffentliche Antworten zu einem gewählten Zeitpunkt (Abschnitt 5).

Endpunkte: [API.md](API.md), Abschnitt „Benachrichtigungen, Anwesenheit und Später senden“; Einordnung in die Architektur: [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 16. Migration: `20261023200000_benachrichtigungen`.

## 1. Benachrichtigungen außerhalb der Anwendung

### 1.1 Anlässe und Vorgaben

Jede Benachrichtigung entsteht wie bisher in der Anwendung (Glocke oben rechts). Die Anzahl ungelesener Benachrichtigungen steht zusätzlich im Titel des Browser-Tabs, z. B. „(3) xperteer ServiceDesk“; die Glocke aktualisiert sich alle 30 Sekunden. Zusätzlich kann jeder Mitarbeiter je Anlass wählen, ob sie als **Push-Nachricht** auf seine Geräte und/oder als **E-Mail** an seine Adresse geht – unter **„Mein Profil“ → „Benachrichtigungen“** (Benutzermenü unten links am Arbeitsplatz, auf dem Smartphone unter „Mehr“; Adresse `/profile`).

| Anlass (Art) | Empfänger | Vorgabe |
|---|---|---|
| Mir wurde ein Ticket zugewiesen (`TICKET_ASSIGNED`) | der neue Bearbeiter (nicht, wer sich selbst zuweist) | In-App, Push |
| Erwähnung in einer internen Notiz (`MENTION`) | der Erwähnte (Abschnitt 2) | In-App, Push |
| Kunde hat auf mein Ticket geantwortet (`CUSTOMER_REPLY`) | Bearbeiter; ohne Bearbeiter alle mit Zugriff auf den Kunden | In-App, Push |
| Neues Ticket per E-Mail bzw. im Kundenportal (`TICKET_CREATED_BY_EMAIL`, `TICKET_CREATED_BY_PORTAL`) | alle mit Zugriff auf den Kunden – das Ticket hat noch keinen Bearbeiter | In-App, Push (Vorgabe, ausschaltbar) |
| Kunde hat ein Ticket als gelöst markiert, Antwort auf eine Weiterleitung | Bearbeiter bzw. alle mit Zugriff | In-App |
| SLA-Frist läuft bald ab / überschritten (`SLA_AT_RISK`, `SLA_BREACHED`) | Bearbeiter, sonst Administratoren | In-App, Push |
| Wiedervorlage fällig, Fälligkeit erreicht | Bearbeiter, sonst Administratoren | In-App |
| Geplante Antwort pausiert bzw. nicht gesendet (Abschnitt 5) | Verfasser | In-App, Push |
| E-Mail ohne Kundenzuordnung, E-Mail nicht zugestellt | wie bisher ([MAIL.md](MAIL.md)) | In-App |
| Benachrichtigung durch eine Regel | wie in der Regel eingestellt ([AUTOMATIONEN.md](AUTOMATIONEN.md)) | In-App |
| Kunde ist unzufrieden (`SURVEY_UNSATISFIED`) – Bewertung „Unzufrieden“ in der Zufriedenheitsumfrage | Bearbeiter, sonst Administratoren; je Umfrage einmal ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 2) | In-App, Push |
| Supportkontingent fast verbraucht bzw. aufgebraucht (`QUOTA_WARNING`) | Administratoren und Bearbeiter offener Tickets des Vertrags; je Periode und Schwelle einmal; Ziel ist die Kundenseite ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 3) | In-App |

E-Mails gibt es nur, wenn man sie selbst einschaltet. Die Vorgabe für Push gilt, solange man die Einstellungen nicht selbst gespeichert hat: Wer sie schon einmal gespeichert hat, behält seine Auswahl und muss „Neues Ticket …“ bei Push selbst ankreuzen. Wer „In-App“ abwählt, sieht die Meldung nicht mehr in der Glocke (sie wird trotzdem als erledigt festgehalten, damit z. B. die SLA-Überwachung nicht jede Minute neu meldet). Die Vorgaben stehen in `src/modules/notifications/preferences.ts`; gespeichert wird nur, was der Mitarbeiter selbst einstellt (`UserNotificationSettings`).

### 1.2 Ruhezeit und Dringendes

Unter „Ruhezeit“ lässt sich ein täglicher Zeitraum (z. B. 20:00–07:00, auch über Mitternacht) und/oder das ganze Wochenende einstellen. In der Ruhezeit gehen **keine Push-Nachrichten und keine E-Mails** hinaus; die Glocke zeigt weiterhin alles. Benachrichtigungen aus der Ruhezeit werden **nicht nachgeholt** (keine Sammel-E-Mail am Morgen) – wer morgens die Anwendung öffnet, findet sie in der Glocke.

„Dringendes trotzdem zustellen“ (Vorgabe: an) lässt Benachrichtigungen zu Tickets mit Priorität „Dringend“ und überschrittene SLA-Fristen auch in der Ruhezeit durch. Maßgeblich ist die Zeitzone des Benutzers (Vorgabe Europe/Berlin).

### 1.3 Zustellung

```
Ereignis (Zuweisung, Kundenantwort, Erwähnung …)
  └─ in derselben Transaktion: Notification (inApp, pushStatus/emailStatus = PENDING, deliverAfter = jetzt)

Job notifications.deliver (Worker, alle 10 s)
  je fällige Benachrichtigung (atomar übernommen):
    älter als 24 h ───────────────────────────────► SKIPPED „Zu alt für eine Zustellung“
    Benutzer deaktiviert, Ticket im Papierkorb oder
    gelöscht, kein Zugriff mehr auf den Kunden ────► SKIPPED (Grund in deliveryNote)
    Ruhezeit (und nicht dringend) ─────────────────► SKIPPED „Ruhezeit“
    Push:   an jedes registrierte Gerät ───────────► SENT, sobald eines angenommen hat
            404/410 vom Push-Dienst ───────────────► Gerät wird entfernt (Audit push.unsubscribe)
            10 Fehlversuche in Folge ──────────────► Gerät wird entfernt
    E-Mail: sendMail aus dem Support-Postfach ─────► SENT
            vorübergehender Fehler ────────────────► neuer Versuch nach 5 min, höchstens 1 h lang
            Anbindung pausiert oder nicht eingerichtet ► SKIPPED
```

Zustellung läuft ausschließlich im Worker – eine Anfrage im Browser oder der E-Mail-Eingang warten nie auf einen Push-Dienst oder auf Microsoft Graph. Ob der Empfänger das Ticket (noch) sehen darf, wird **beim Zustellen** geprüft, mit denselben Regeln wie die Glocke: Wer seinen Zugriff auf einen Kunden verliert, bekommt auch bereits vorgemerkte Nachrichten zu dessen Tickets nicht mehr.

### 1.4 Inhalt: bewusst knapp

Push-Nachrichten und E-Mails enthalten **nur den Anlass, die Ticketnummer mit Betreff und einen Link** – nie den Text einer Kundennachricht oder Notiz, nie Anhänge. Beispiel:

> **Ihnen wurde ein Ticket zugewiesen**
> #1042 Lieferscheindruck verschoben

Begründung: Push-Nachrichten erscheinen auf dem Sperrbildschirm und laufen über die Push-Dienste von Google, Apple, Mozilla bzw. Microsoft (der Inhalt ist dabei Ende-zu-Ende verschlüsselt, RFC 8291, die Dienste sehen nur Zeitpunkt, Größe und Gerät). Der Betreff ist nötig, damit die Nachricht nützlich ist; wer auch ihn nicht auf dem Sperrbildschirm sehen will, stellt die Anzeige von Inhalten auf dem Sperrbildschirm im Betriebssystem ab oder nutzt nur die Glocke. Für E-Mail gilt dasselbe Maß – die E-Mail bleibt im Postfach des Mitarbeiters liegen. Nicht zugeordnete E-Mails erscheinen nur als „E-Mail-Eingang: E-Mail ohne Kundenzuordnung“ (ohne Absender und Betreff).

### 1.5 Web Push einrichten

**Server:** Web Push braucht ein VAPID-Schlüsselpaar (der Server weist sich damit bei den Push-Diensten aus):

| Variable | Bedeutung |
|---|---|
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | Schlüsselpaar (P-256, Base64url). Beide leer: Web Push ist ausgeschaltet – die Spalte „Push“ in den Einstellungen ist dann gesperrt, alles andere funktioniert unverändert |
| `WEB_PUSH_SUBJECT` | Kontakt für die Betreiber der Push-Dienste: `mailto:…` oder `https://…`. Leer: `mailto:<MAIL_MAILBOX>`, ohne Postfach `mailto:servicedesk@<Host>` |

- **Host-Installation** (`infra/host/install.sh`, auch Azure-VM): erzeugt das Paar beim ersten Einrichten selbst und **behält es** bei jedem weiteren Lauf – mit `--config` wie mit `--keep-config`. Hosts, die vor dieser Version eingerichtet wurden, erhalten es beim nächsten Update automatisch ([HOST.md](HOST.md)). Optional `WEB_PUSH_SUBJECT` in der Konfigurationsdatei.
- **Docker Compose:** einmal `npx web-push generate-vapid-keys` ausführen und beide Werte in `.env` eintragen.
- Das Paar **nicht wechseln**: Alle Geräte müssten Push danach neu aktivieren (der Browser lehnt Nachrichten mit fremdem Schlüssel ab).
- Container-Apps-Variante ([AZURE.md](AZURE.md)): erzeugt kein Paar; ohne manuelles Setzen bleibt Web Push dort aus.

**Geräte:** Unter „Mein Profil“ → „Benachrichtigungen“ → „Auf diesem Gerät aktivieren“. Der Browser fragt nach der Erlaubnis; danach steht das Gerät in der Liste („Chrome auf Windows“, „Safari auf iPhone“ …) und lässt sich dort wieder entfernen. Jeder Browser und jede installierte App meldet sich einzeln an. Beim Abmelden aus dem ServiceDesk wird das Gerät abgemeldet (gemeinsam genutzte Rechner). Meldet sich auf demselben Browser ein anderer Benutzer für Push an, gehört das Gerät danach nur noch ihm. „Testbenachrichtigung senden“ schickt eine Nachricht an alle eigenen Geräte und – falls verfügbar – per E-Mail, unabhängig von Einstellungen und Ruhezeit.

**iPhone und iPad:** Web Push funktioniert dort **nur für die App auf dem Home-Bildschirm** (ab iOS bzw. iPadOS 16.4): in Safari „Teilen“ → „Zum Home-Bildschirm“, die App von dort öffnen und dann „Auf diesem Gerät aktivieren“. In Safari selbst (ohne Installation) bietet iOS keine Push-Nachrichten an; die Seite weist darauf hin. Android (Chrome, Edge, Firefox) und Browser am PC (Chrome, Edge, Firefox, Safari ab macOS 13) funktionieren auch ohne Installation.

**Service Worker:** `public/sw.js` dient **nur** Web Push: Er zeigt Nachrichten an und öffnet beim Antippen das Ticket (nur Adressen der Anwendung). Er hat keinen `fetch`-Handler und speichert nichts zwischen – Seiten und Daten kommen immer frisch vom Server. Er wird erst registriert, wenn jemand Push aktiviert; erneuert der Push-Dienst ein Abonnement, meldet er es selbst neu an. Die Content-Security-Policy erlaubt Worker und Manifest nur vom eigenen Ursprung (`worker-src 'self'`, `manifest-src 'self'`).

**Sicherheit:** Die Adresse eines Abonnements bestimmt der Browser – also letztlich der angemeldete Benutzer. Damit niemand den Server dazu bringen kann, beliebige Adressen aufzurufen (Server-Side Request Forgery), nimmt die Anwendung in Produktion nur `https`-Adressen der bekannten Push-Dienste an (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`); gesendet wird ohne Weiterleitungen und mit 10 s Zeitlimit. Außerhalb der Produktion ist zusätzlich `localhost` erlaubt (Nachbildung eines Push-Dienstes in den Tests).

### 1.6 E-Mail an Mitarbeiter

E-Mail-Benachrichtigungen gehen aus dem Support-Postfach (`MAIL_MAILBOX`) an die Adresse des Mitarbeiters – **getrennt vom Versand an Kunden**:

| | Antwort an Kunden ([MAIL.md](MAIL.md)) | Benachrichtigung an Mitarbeiter |
|---|---|---|
| Graph-Aufruf | Entwurf anlegen, füllen, senden (wiederaufsetzbar) | `POST /users/{postfach}/sendMail` in einem Schritt |
| Im Ticket | Nachricht mit `MailMessage` und Versandstand | nichts |
| Betreff | „AW: … [SD-1042]“ | „ServiceDesk: <Anlass> – #1042 <Betreff>“ (ohne Ticketkennung – Antworten darauf werden nie einem Ticket zugeordnet) |
| Signatur, Portal-Hinweis | ja | nein |
| „Gesendete Elemente“ | ja | nein (`saveToSentItems: false`) |
| Kopfzeilen | `x-servicedesk-message` | `x-servicedesk-message`, `x-auto-response-suppress: All` |

**Berechtigung:** Es genügt die vorhandene Rolle `Application Mail.Send`, beschränkt auf das Support-Postfach ([MAIL.md](MAIL.md), Abschnitt 3): Die Beschränkung betrifft das *Absender*postfach, der Empfänger ist frei – auch interne Adressen. Eine weitere Berechtigung ist nicht nötig. Ist die Anbindung pausiert (Verwaltung → E-Mail), gehen auch keine Benachrichtigungen hinaus. Antwortet ein Mitarbeiter versehentlich auf eine Benachrichtigung, landet die Antwort im Support-Postfach und dort – mangels Ticketkennung und bekanntem Absender – unter „Nicht zugeordnet“.

## 2. @Erwähnungen

In einer **internen Notiz** öffnet „@“ (oder die Schaltfläche „@“ in der Werkzeugleiste) eine Auswahl der Mitarbeiter, die das Ticket sehen dürfen (aktiv, Administrator oder Zugriff auf den Kunden). Pfeiltasten und Enter bzw. Tab übernehmen, Escape schließt; getippte Buchstaben filtern nach Vor-, Nachname oder E-Mail-Adresse.

- Gespeichert wird eine Erwähnung als `<span data-type="mention" data-id="<Benutzer-ID>" data-label="<Name>">@Name</span>`; im Verlauf erscheint sie als hervorgehobener Chip.
- Beim Speichern der Notiz erhalten die Erwähnten eine Benachrichtigung `MENTION` („Alex Demo hat Sie in einer Notiz erwähnt“, mit dem Anfang der Notiz) – **nur, wer das Ticket sehen darf**; Erwähnte ohne Zugriff, Deaktivierte und man selbst nicht. Der Audit-Eintrag der Notiz zählt die Benachrichtigten (`metadata.mentioned`).
- **Öffentliche Antworten, Kundennachrichten, Weiterleitungen, E-Mails und das Kundenportal kennen keine Erwähnungen:** Dort ist „@“ ein gewöhnliches Zeichen, und die Bereinigung (`sanitizeRichText`) entfernt Erwähnungen – es bleibt der Text „@Name“. Nur interne Notizen von Mitarbeitern werden mit `mentions: true` bereinigt; dabei bleiben vom `span` ausschließlich `data-type="mention"`, eine gültige Kennung und die Bezeichnung (als Attribut maskiert). Klassen, Stile und Ereignisattribute fallen wie überall weg.

## 3. Anwesenheit und Kollisionserkennung

In der Ticketansicht zeigt eine Zeile über dem Editor, wer das Ticket außerdem geöffnet hat und wer gerade schreibt: „Alex sieht sich das Ticket an“, „Alex schreibt eine Antwort …“ bzw. „… eine interne Notiz …“.

- **Technik:** Die Seite sendet alle 15 s einen Herzschlag (`POST /tickets/:id/presence`, sofort auch bei Beginn und Ende des Schreibens) und fragt alle 10 s ab (`GET`). „Schreibt“ gilt, bis 15 s lang nichts mehr getippt wurde. Beim Verlassen meldet sich die Seite ab; ohne Herzschlag gilt man nach 40 s als gegangen. Verborgene Tabs senden keinen Herzschlag. Gewählt wurde **Abfragen statt Server-Sent Events**: Es funktioniert unverändert hinter Caddy und jedem anderen Proxy, hält keine Verbindungen offen und genügt für eine Anzeige im Sekundenbereich.
- **Speicher:** nur Redis, kurzlebig (`sd:presence:<Ticket>`, sortierte Menge mit Ablaufzeitpunkt und Name/Schreibstatus je Benutzer; Ablauf nach 80 s). Nichts davon steht in der Datenbank oder im Audit-Log. Die Web-Anwendung braucht Redis weiterhin nicht zwingend: Ist es nicht erreichbar, liefert die Schnittstelle `available: false` und die Zeile bleibt leer.
- **Keine Arbeitszeit:** Anwesenheit ist reine Information. Ein geöffnetes Ticket erzeugt weiterhin keine Zeitbuchung und keinen Timer ([ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 3, Zeiterfassung).
- **Rückfrage vor doppelter Antwort:** Der Editor merkt sich, seit wann an einer Antwort geschrieben wird. Hat seither ein anderer Mitarbeiter öffentlich geantwortet, lehnt der Server das Senden mit 409 `reply_collision` ab – „Neue Antwort von Alex Demo seit Sie begonnen haben – trotzdem senden?“. Der Verlauf lädt neu; „Trotzdem senden“ sendet mit `confirmCollision`, „Abbrechen“ lässt den Entwurf stehen. Geprüft wird auf dem Server (nicht nur in der Anzeige), interne Notizen und eigene Antworten zählen nicht.

## 4. Feiertage in der SLA

Unter **Verwaltung → SLA → Feiertage** (Administratoren):

- **Gesetzliche Feiertage** (Vorgabe: an) – bundesweit: Neujahr, Karfreitag, Ostermontag, Tag der Arbeit, Christi Himmelfahrt, Pfingstmontag, Tag der Deutschen Einheit, 1. und 2. Weihnachtstag. Mit gewähltem **Bundesland** zusätzlich dessen Feiertage:

| Feiertag | Bundesländer |
|---|---|
| Heilige Drei Könige (6.1.) | BW, BY, ST |
| Internationaler Frauentag (8.3.) | BE (ab 2019), MV (ab 2023) |
| Ostersonntag, Pfingstsonntag | BB |
| Fronleichnam (Ostern + 60) | BW, BY, HE, NW, RP, SL |
| Mariä Himmelfahrt (15.8.) | SL |
| Weltkindertag (20.9.) | TH (ab 2019) |
| Reformationstag (31.10.) | BB, MV, SN, ST, TH; HB, HH, NI, SH ab 2018 |
| Allerheiligen (1.11.) | BW, BY, NW, RP, SL |
| Buß- und Bettag (Mittwoch vor dem 23.11.) | SN |

  Berechnet wird alles im Code (`src/modules/tickets/holidays.ts`: Ostersonntag nach Meeus/Jones/Butcher, davon abhängige Tage), ohne externen Dienst. Nicht abgebildet sind Feiertage nur in Teilen eines Landes (Fronleichnam in Teilen Sachsens und Thüringens, Mariä Himmelfahrt in Teilen Bayerns, Augsburger Friedensfest) und einmalige Feiertage – dafür gibt es eigene Tage.
- **Eigene freie Tage** – immer ganztägig, einmalig oder „jedes Jahr“ (z. B. Heiligabend und Silvester, Betriebsurlaub). Halbe Tage gibt es bewusst nicht.
- Die Liste rechts zeigt die Feiertage eines Jahres so, wie die SLA-Berechnung sie verwendet.

**Wirkung:** An einem Feiertag ruht die SLA-Uhr ganztägig – bei Reaktions- und Lösungsfristen und bei der Pause („Wartet auf Kunde“ über Weihnachten zählt nur die Werktage). Maßgeblich ist der Kalendertag in der Zeitzone der Richtlinie. Jede SLA-Richtlinie hat die Einstellung „Feiertage berücksichtigen“; für durchgehende Richtlinien (7 Tage, 00:00–24:00) schaltet die Migration sie aus. Regeln verwenden dieselben Feiertage für „Werktage“ und die Bedingung „Geschäftszeit“.

**Neuberechnung:** Jede Änderung (Bundesland, gesetzliche Feiertage an/aus, eigener Tag, „Feiertage berücksichtigen“ an einer Richtlinie) merkt eine Neuberechnung vor; der Job `sla.recompute` (1 min) berechnet danach die Fristen aller offenen Tickets neu – ab Anlage zuzüglich pausierter Geschäftszeit, wie bei einem Prioritätswechsel. Bereits erfolgte erste Reaktionen bleiben unberührt; ein Audit-Eintrag `sla.recompute` nennt die Zahl geänderter Tickets. Die Migration schaltet die bundesweiten Feiertage ein und merkt diese Neuberechnung einmal vor.

## 5. Später senden

Im Antwort-Editor öffnet der Pfeil neben „Antwort senden“ unter **„Später senden“**: „Morgen, 8:00“, „Montag, 8:00“ und „Zeitpunkt wählen …“ (Datum und Uhrzeit; Ortszeit des Browsers, höchstens 90 Tage im Voraus). Nur für öffentliche Antworten.

```
Planen ─► ScheduledReply (SCHEDULED) – keine Nachricht im Ticket, für den Kunden unsichtbar, keine erste Reaktion
           im Verlauf: „Geplant für Di., 28.10., 08:00“ mit „Jetzt senden“, „Bearbeiten“, „Abbrechen“

Kundennachricht geht ein (E-Mail, Portal, von Hand) ─► PAUSED „Kunde hat geantwortet – geplante Antwort pausiert“
                                                        + Benachrichtigung an den Verfasser – kein automatischer Versand mehr

Job replies.scheduled (30 s), Zeitpunkt erreicht
  Kunde hat nach dem Planen geschrieben ─────────────► PAUSED (zweite Sicherung)
  Ticket im Papierkorb ──────────────────────────────► PAUSED
  Ticket geschlossen/zusammengeführt, Verfasser
  deaktiviert oder ohne Zugriff, Versand abgelehnt ──► FAILED + Benachrichtigung
  sonst: Antwort anlegen wie „Antwort senden“ ───────► SENT (Nachricht, E-Mail, Status, SLA, Audit)
```

- **Gesendet** wird über denselben Kern wie jede Antwort, mit dem Verfasser als Handelndem: Status (aus „Neu“ wird „Offen“, ggf. der gewählte Status), Bearbeiter, E-Mail-Versand mit Signatur, Suchindex und Audit (`comment.create` mit `metadata.scheduledReplyId`). **Die erste Reaktion (SLA) zählt zum tatsächlichen Sendezeitpunkt** – eine um 22 Uhr geschriebene und für 8 Uhr geplante Antwort hält eine Frist um 7 Uhr nicht ein.
- **Jetzt senden** (nur der Verfasser): sofort – auch eine pausierte Antwort, nach Rückfrage.
- **Bearbeiten** (nur der Verfasser): Die geplante Antwort wird abgebrochen; Text, Empfänger und Anhänge stehen wieder im Editor. Von dort neu planen oder direkt senden.
- **Abbrechen**: Verfasser oder Administrator.
- **Anhänge** einer geplanten Antwort bleiben bis zum Senden erhalten (das stündliche Aufräumen nicht zugeordneter Uploads überspringt sie, nach „Bearbeiten“ noch 24 Stunden).
- Beim Zusammenführen wandern geplante Antworten mit ins Zielticket. Die Kollisionsrückfrage (Abschnitt 3) gilt für geplante Antworten nicht.
- Audit: `scheduled_reply.create`, `.cancel`, `.send_now`, `.paused`, `.failed`.

## 6. Grenzen und offene Punkte

- **Push-Dienste** sind gegen eine Nachbildung getestet (Verschlüsselung nach RFC 8291 wird im Test tatsächlich entschlüsselt, VAPID-Kopfzeile, 404/410), nicht gegen FCM, Apple, Mozilla oder Microsoft. Vor dem Einsatz einmal mit einem echten Smartphone (installierte App) und einem PC-Browser „Testbenachrichtigung senden“ prüfen.
- **E-Mail an Mitarbeiter** ist gegen die Graph-Nachbildung getestet (`sendMail`), nicht gegen Exchange Online.
- Keine Sammel-E-Mail (Digest); Benachrichtigungen aus der Ruhezeit werden nicht nachgeholt.
- Anwesenheit braucht Redis in der Web-Anwendung (Docker Compose und Host-Installation stellen es bereit); fehlt es, entfällt nur die Anzeige.
- Feiertage nur in Teilen eines Bundeslands und halbe Tage sind nicht abgebildet.
