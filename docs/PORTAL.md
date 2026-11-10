# Kundenportal

Im Kundenportal eröffnen Ansprechpartner der Kunden Tickets, lesen die öffentlichen Antworten des Supports, antworten, melden „Problem gelöst“ und schlagen in freigegebenen Wissensartikeln nach. Es läuft in derselben Anwendung wie der Arbeitsbereich, aber **unter einem eigenen Hostnamen** (z. B. `support.xperteer.com`), mit eigenem, schlichtem Layout im xperteer-Design, eigener Anmeldung und eigenen Sitzungen.

Angemeldet wird ausschließlich mit **Microsoft-Geschäftskonten** (Microsoft 365 / Entra ID, beliebiger Mandant). Zugang hat nur, wen xperteer freischaltet: Die E-Mail-Adresse des Kontos muss zu einem Ansprechpartner mit „Zugang zum Kundenportal“ gehören.

Inhalt: 1. Einrichtung · 2. Ansprechpartner freischalten · 3. Was Kunden sehen und tun können · 4. Zustimmung in den Mandanten der Kunden · 5. Sicherheit · 6. Datenschutz · 7. Entwicklung und Tests · 8. Fehlerbehebung · 9. Stand der Prüfung

## 1. Einrichtung

### 1.1 Name und DNS-Eintrag

Wählen Sie einen eigenen Namen, z. B. `support.xperteer.com`, und legen Sie beim DNS-Anbieter der Domain einen Eintrag an, der auf den Host zeigt:

```
support.xperteer.com.   CNAME   <Azure-Adresse des Hosts, z. B. servicedesk-1a2b3c4d.germanywestcentral.cloudapp.azure.com>.
```

(oder `A <öffentliche IP-Adresse>`). Die Azure-Adresse nennt `infra/azure/servicedesk-vm.sh status`; `deploy` nennt am Ende den vollständigen Eintrag. Das TLS-Zertifikat holt der Host selbst (Let's Encrypt über Caddy), sobald der Name auf ihn zeigt – vorher meldet `deploy` „antwortet noch nicht“.

### 1.2 Bereitstellen (Azure, Cloud Shell)

```bash
SD_PORTAL_HOSTNAME=support.xperteer.com infra/azure/servicedesk-vm.sh deploy
```

(oder dauerhaft `SD_PORTAL_HOSTNAME=support.xperteer.com` in `infra/azure/settings.env`). `deploy`

- legt die App-Registrierung **„xperteer Support-Portal“** an bzw. gleicht sie ab: Kontotyp „Konten in einem beliebigen Organisationsverzeichnis“ (`AzureADMultipleOrgs` – keine privaten Microsoft-Konten), Umleitungs-URI `https://<PORTAL_HOSTNAME>/api/portal/auth/callback`, als Berechtigungen nur `openid`, `profile` und `email`;
- vermerkt sie an der Ressourcengruppe (`servicedeskPortalAppId`) – erkannt wird sie nie am Namen –, erzeugt beim ersten Mal einen Clientschlüssel (1 Jahr gültig; `SD_ROTATE_SECRETS=1` erneuert ihn) und übergibt Hostname, Anwendungs-ID und Schlüssel an den Host;
- richtet auf dem Host einen zweiten Eintrag im Webserver ein (eigenes Zertifikat) und nennt den nötigen DNS-Eintrag.

Achtung: `SD_ALLOWED_SOURCES` beschränkt Port 443 des Hosts – das Portal wäre dann für Kunden nicht erreichbar.

`update` lässt alles unverändert. Ein `deploy` **ohne** `SD_PORTAL_HOSTNAME` schaltet das Portal wieder aus (die App-Registrierung bleibt bestehen); `destroy` entfernt auch sie. Eine von Hand angelegte Registrierung verwenden: `SD_PORTAL_ENTRA_CLIENT_ID` und `SD_PORTAL_ENTRA_CLIENT_SECRET`.

### 1.3 Eigener Host ohne Azure-Skript

In der Konfiguration von `infra/host/install.sh` ([HOST.md](HOST.md)):

```
PORTAL_HOSTNAME=support.xperteer.com
PORTAL_ENTRA_CLIENT_ID=<Anwendungs-ID der App-Registrierung „xperteer Support-Portal“>
PORTAL_ENTRA_CLIENT_SECRET=<Clientschlüssel>   # nur beim ersten Mal; danach behält der Host den gespeicherten
```

App-Registrierung von Hand (Entra Admin Center → App-Registrierungen → Neue Registrierung): Name „xperteer Support-Portal“, unterstützte Kontotypen „Konten in einem beliebigen Organisationsverzeichnis (beliebiger Microsoft Entra ID-Mandant – mehrinstanzenfähig)“, Umleitungs-URI (Web) `https://support.xperteer.com/api/portal/auth/callback`, unter „API-Berechtigungen“ nur Microsoft Graph → delegiert → `openid`, `profile`, `email` (`User.Read` kann entfernt werden), dann einen geheimen Clientschlüssel erzeugen. Unter „Branding“ empfiehlt sich das xperteer-Logo und – für eine vertrauenswürdige Anzeige bei den Kunden – eine verifizierte Herausgeberdomain (Publisher Verification).

### 1.4 Umgebungsvariablen der Anwendung

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORTAL_HOSTNAME` | – | Eigener Host des Portals (ohne `https://`). Muss sich vom Host der Anwendung (`APP_URL`) unterscheiden. Leer: Das Portal ist nur unter `<APP_URL>/portal` erreichbar (zum Entwickeln und Testen) |
| `PORTAL_ENTRA_CLIENT_ID`, `PORTAL_ENTRA_CLIENT_SECRET` | – | App-Registrierung „xperteer Support-Portal“; nur gemeinsam. In Produktion Pflicht, sobald `PORTAL_HOSTNAME` gesetzt ist |
| `PORTAL_SESSION_TTL_HOURS` | `4` | Abmeldung nach so vielen Stunden ohne Aktivität |
| `PORTAL_SESSION_MAX_HOURS` | `24` | spätestens dann ist eine erneute Anmeldung nötig |

## 2. Ansprechpartner freischalten

Im Arbeitsbereich auf der Kundenseite → Ansprechpartner bearbeiten:

- **Zugang zum Kundenportal** – Anmeldung mit dem Microsoft-Geschäftskonto zur hinterlegten E-Mail-Adresse **oder per E-Mail** (Link und Code, siehe unten; ohne Adresse nicht möglich);
- **Sieht alle Tickets der Firma** – sonst nur die eigenen.

Die Kundenseite zeigt im Abschnitt „Kundenportal“, wer Zugang hat und wann er sich zuletzt angemeldet hat. Jede Änderung steht im Audit-Log. Entzogener Zugang, Deaktivierung des Ansprechpartners oder des Kunden wirken sofort – auch auf laufende Sitzungen.

**Bindung an das Microsoft-Konto:** Bei der ersten Anmeldung speichert der ServiceDesk Mandant (`tid`) und Objekt-ID (`oid`) des Kontos. Danach wird der Ansprechpartner nur noch mit genau diesem Konto angemeldet – auch wenn die E-Mail-Adresse später einem anderen Konto gegeben oder in einem anderen Mandanten angelegt wird (z. B. nach dem Ausscheiden eines Mitarbeiters beim Kunden), genügt sie allein nicht. Ändert ein Mitarbeiter die E-Mail-Adresse des Ansprechpartners, wird die Bindung aufgehoben (der Dialog weist darauf hin) und die nächste Anmeldung bindet neu. Wurde das Konto beim Kunden ersetzt (neues Konto, gleiche Adresse): Adresse kurz ändern und zurücksetzen – oder den Ansprechpartner neu anlegen.

Gibt es dieselbe Adresse bei mehreren Kunden mit Portalzugang, wird die Anmeldung abgelehnt (nicht eindeutig); im Audit-Log steht der Grund.

### Anmeldung per E-Mail (ohne Microsoft-Konto)

Für Kunden ohne Microsoft 365 oder mit privatem Konto: Auf der Anmeldeseite die E-Mail-Adresse eingeben → **„Anmeldelink per E-Mail senden“**. Der ServiceDesk sendet aus dem Support-Postfach eine E-Mail (Deutsch oder Englisch) mit einem **Link** und einem **sechsstelligen Code**:

- **Gültig 15 Minuten, einmal verwendbar.** Gespeichert sind nur Hashes (`PortalLoginCode`); nach einem Tag gelöscht.
- **Link:** öffnet „Anmeldung bestätigen“ – erst der Klick auf „Jetzt anmelden“ meldet an. So verbrauchen Sicherheitsfilter, die Links in E-Mails vorab aufrufen (z. B. Microsoft Defender), ihn nicht.
- **Code:** auf der Anmeldeseite eingeben – praktisch, wenn die E-Mail auf einem anderen Gerät gelesen wird. Nach 5 falschen Codes gilt der Code dieser E-Mail nicht mehr, nach 10 falschen Codes in 24 Stunden keiner mehr für diesen Ansprechpartner (im Audit-Log als `code_locked`). **Der Link bleibt in beiden Fällen gültig** – sonst könnte jeder, der eine Adresse kennt, ihren Inhaber durch Raten aussperren.
- **Einladungen** (7 Tage gültig) enthalten nur den Link und haben keinen Code.
- **Keine Auskunft über Adressen:** Die Seite antwortet immer „Falls die Adresse freigeschaltet ist, haben wir Ihnen eine E-Mail gesendet“ – sofort und für jede Adresse gleich schnell; geprüft und gesendet wird erst danach im Hintergrund (auch ein Versandfehler ist von außen nicht zu erkennen, er steht im Log). Gesendet wird nur an Ansprechpartner mit Portalzugang (aktiv, aktiver Kunde, Adresse eindeutig); Ablehnungen stehen im Audit-Log.
- **Grenzen:** 3 E-Mails je Adresse in 15 Minuten, dazu die Grenze je IP-Adresse (30 Versuche in 10 Minuten).
- Entzogener Zugang, Deaktivierung oder eine geänderte Adresse machen offene Links und Codes sofort ungültig.
- Voraussetzung: E-Mail-Anbindung (Support-Postfach, docs/MAIL.md). Ohne sie erscheint die Möglichkeit nicht.

**Unterschied zur Microsoft-Anmeldung:** Hier zählt der Zugriff auf das Postfach – die Bindung an ein bestimmtes Microsoft-Konto entfällt. Bekommt beim Kunden später jemand anderes dieselbe Adresse, kann er sich anmelden. Darum bei Personalwechseln beim Kunden den Zugang entziehen bzw. die Adresse anpassen.

## 3. Was Kunden sehen und tun können

| Sichtbar | Nie sichtbar |
|---|---|
| Eigene Tickets – mit „Sieht alle Tickets der Firma“ alle Tickets der eigenen Firma; außerdem Tickets, in die ein eigenes Ticket zusammengeführt wurde | Tickets anderer Kunden, Tickets im Papierkorb |
| Nummer, Betreff, Status in Kundensprache (Eingegangen, In Bearbeitung, Wartet auf Ihre Rückmeldung, Gelöst, Abgeschlossen), Eröffnung, letzte Aktivität, eigene Dringlichkeit | interner Status (z. B. „Wartet auf Dritte“, „Zurückgestellt“ – beides erscheint als „In Bearbeitung“), Bearbeiter, Priorität, Kategorie, Tags, Vertrag, SLA und Fristen, Abrechnung |
| Öffentliche Nachrichten: Kundennachrichten, öffentliche Antworten (mit dem Namen des Mitarbeiters), Eingangsbestätigung – und deren Anhänge | interne Notizen, Weiterleitungen an Dritte und deren Antworten, KI-Analysen, Zeitbuchungen, Anhänge interner Nachrichten |
| Freigegebene Wissensartikel – allgemeine und die der eigenen Firma, mit Suche | Entwürfe, veraltete Artikel, Artikel anderer Kunden |

**Ticket eröffnen:** Betreff, Beschreibung (Klartext), Dringlichkeit aus Kundensicht („Kann warten“ … „Betrieb steht still“) und bis zu 10 Anhänge (zusammen höchstens `MAX_UPLOAD_MB`; Typ-Erkennung und Ablage wie bei allen Uploads). Das Ticket entsteht mit Kanal „Kundenportal“, dem Ansprechpartner als Kunde und Priorität „Normal“; die Dringlichkeit laut Kunde steht in der Ticketansicht unter „Wunsch des Kunden“ – die Priorität legt das Team fest. SLA, KI-Analyse, Suchindex und Benachrichtigungen („Neues Ticket im Kundenportal“ für alle mit Zugriff auf den Kunden) wie bei einer E-Mail.

**Antworten:** wird eine Kundennachricht – wie per E-Mail: Wartende, zurückgestellte und gelöste Tickets werden wieder „Offen“, der Bearbeiter erhält „Neue Kundenantwort“. Geschlossene Tickets nehmen keine Antwort an („bitte neues Ticket eröffnen“).

**Problem gelöst:** setzt den Status „Gelöst“. Im Verlauf steht „<Name> (Kundenportal)“ als Handelnder; der Bearbeiter erhält „Vom Kunden als gelöst markiert“. Das automatische Schließen nach `AUTO_CLOSE_SOLVED_AFTER_DAYS` gilt wie sonst.

**Erwartete Antwortzeit:** Solange ein offenes Ticket noch keine Antwort des Supports hat, zeigt die Ticketseite „Wir melden uns voraussichtlich bis <Datum, Uhrzeit>“ (die Reaktionsfrist der SLA – mit Geschäftszeiten und Feiertagen) und „In der Regel antworten wir innerhalb von … (Mo–Fr 8:00–17:00 Uhr)“. Ohne SLA entfällt der Hinweis ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 4).

**Zufriedenheitsumfrage:** Ist sie eingeschaltet, erscheint nach „Problem gelöst“ oben auf der Ticketseite die kurze Umfrage (😊/😐/☹️, freiwilliger Kommentar, 7 Tage änderbar) – ohne zusätzliche E-Mail. Eine per E-Mail gesendete Umfrage zeigt das Portal dort ebenfalls, solange sie offen ist; ihre E-Mail selbst erscheint nicht als Nachricht. Der Link aus der E-Mail führt auf die öffentliche Seite `https://<PORTAL_HOSTNAME>/umfrage/<Token>` – ohne Anmeldung, nur mit dem signierten Token ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 2).

**E-Mails:** Öffentliche Antworten gehen weiterhin per E-Mail hinaus, wie der Mitarbeiter es wählt. Ist das Portal eingerichtet (`PORTAL_HOSTNAME`) und hat ein Empfänger im Feld „An“ Zugang und sieht das Ticket, steht unter der Signatur ein Hinweis mit dem Link zum Ticket im Portal (`https://<PORTAL_HOSTNAME>/tickets/<Nummer>`) – in der Sprache der E-Mail. Die Vorschau im Editor zeigt diesen Hinweis nicht.

### Sprache: Deutsch und Englisch

Das Portal gibt es auf **Deutsch und Englisch** – alle Texte: Anmeldung (samt Fehlermeldungen), Ticketliste, Ticket, Neues Ticket, Wissen, Zufriedenheitsumfrage (auch die öffentliche Seite `/umfrage/<Token>`), Status („Waiting for your reply“ …), Dringlichkeit, Datums- und Größenformate („24 Oct 2026, 14:30“, „1.5 MB“) und das Antwortzeit-Versprechen („We usually respond within 4 hours (Mon–Fri 8:00–17:00)“). Die Oberfläche der Mitarbeiter bleibt deutsch.

- **Welche Sprache:** die Wahl im Portal (Umschalter **„DE | EN“** im Kopfband, auf der Anmeldeseite und auf der Umfrageseite), sonst die **Sprache des Ansprechpartners** (am Ansprechpartner „Sprache“, ohne eigene Angabe die Standardsprache des Kunden – [MAIL.md](MAIL.md), Abschnitt 6.10), vor der Anmeldung die Sprache des Browsers (`Accept-Language`); die öffentliche Umfrageseite folgt dem Ansprechpartner, an den die Umfrage ging.
- **Die Wahl** speichert das Cookie `sd_portal_lang` (`de` oder `en`, ein Jahr, `SameSite=Lax`, ohne weitere Daten). Sie ändert nur die Anzeige im Portal – nicht die Sprache der E-Mails, die ein Mitarbeiter am Ansprechpartner einstellt.
- **Umsetzung:** ein Wörterbuch (`src/lib/i18n/portal.ts`, Deutsch als Vorlage, Englisch mit Typprüfung auf jeden Schlüssel), kein Framework; Seitentitel ebenso. Inhalte bleiben, wie sie geschrieben wurden (Nachrichten, Wissensartikel). Meldungen, die der Server bei abgelehnten Eingaben liefert (z. B. zu große Dateien), sind weiterhin deutsch.

## 4. Zustimmung in den Mandanten der Kunden

Die App-Registrierung gehört dem Mandanten von xperteer; bei der ersten Anmeldung eines Kunden entsteht in dessen Mandanten eine „Unternehmensanwendung“. Dafür ist eine **Zustimmung** nötig:

- Erbeten werden nur `openid`, `profile` und `email` – also: anmelden und Name sowie E-Mail-Adresse lesen. Keine Microsoft-Graph-API, kein Zugriff auf Postfächer, Dateien oder andere Benutzer. Der Kunde sieht beim ersten Login „xperteer Support-Portal möchte: Sie anmelden und Ihr Profil lesen; Ihre E-Mail-Adresse anzeigen“.
- Erlaubt der Mandant des Kunden Benutzern die Zustimmung zu solchen Berechtigungen (Standard in vielen Mandanten, ggf. nur für „verifizierte Herausgeber“), stimmt jeder Benutzer selbst zu.
- Verlangt der Mandant eine **Administratorzustimmung**, sieht der Kunde „Administratorgenehmigung erforderlich“; das Portal meldet „Ihr Unternehmen muss der Anmeldung einmalig zustimmen“. Der IT-Administrator des Kunden kann einmalig für alle zustimmen:
  `https://login.microsoftonline.com/organizations/adminconsent?client_id=<Anwendungs-ID>&redirect_uri=https://<PORTAL_HOSTNAME>/api/portal/auth/callback`
  (Anwendungs-ID: nennt `deploy`). Die Rückkehr ins Portal meldet danach „Die Anmeldung ist abgelaufen“ – das ist bei dieser Zustimmung ohne Anmeldevorgang erwartet; die Benutzer melden sich anschließend normal an.
- Der Kunde kann die Anwendung jederzeit in seinem Entra Admin Center unter „Unternehmensanwendungen“ entfernen oder Benutzern zuweisen.

Empfehlung: Herausgeberüberprüfung (Publisher Verification) der Registrierung im Entra Admin Center – dann zeigt Microsoft „xperteer GmbH“ als verifizierten Herausgeber, und Mandanten mit der Einstellung „nur verifizierte Herausgeber“ lassen die Benutzerzustimmung zu.

## 5. Sicherheit

| Thema | Umsetzung |
|---|---|
| Trennung nach Host | `src/proxy.ts` mit `src/lib/portal-host.ts`: Auf `PORTAL_HOSTNAME` wird jede Seite auf die Seiten unter `/portal` umgeschrieben – Seiten des Arbeitsbereichs gibt es dort nicht. Auf dem Host des Arbeitsbereichs liefert `/portal` 404. API-Routen prüfen den Host selbst (der Proxy läuft für die API nicht, weil er Anfragekörper sonst im Speicher puffern würde): `/api/portal/*` nur auf dem Portal-Host, alle übrigen dort nie (404). Zusätzlich prüfen die Layouts den Host. `/api/health` antwortet auf beiden. Maßgeblich ist der Host-Header – im Betrieb setzt ihn Caddy, die Anwendung lauscht nur auf 127.0.0.1 |
| Anmeldung | OpenID Connect, Authorization Code Flow mit PKCE, State und Nonce (`src/modules/portal/entra.ts`); Authority `organizations` (keine privaten Konten), zusätzlich Ablehnung des Mandanten der Verbraucherkonten. Aussteller mehrerer Mandanten: `openid-client` ersetzt `{tenantid}` des Discovery-Dokuments durch `tid` aus dem signierten Token und vergleicht `iss` exakt; `validatePortalClaims` prüft `iss = https://login.microsoftonline.com/<tid>/v2.0` noch einmal. E-Mail-Adresse: `preferred_username` (UPN, Domain vom Mandanten bestätigt), ersatzweise `email`; Gastkonten-Namen (`#EXT#`) zählen nicht. Danach Zuordnung und Bindung (Abschnitt 2) |
| Ratenbegrenzung | Anmeldung (Start, Rücksprung, Entwicklungs-Anmeldung): 30 Versuche je IP-Adresse in 10 Minuten (im Arbeitsspeicher des Webprozesses); Bewertungen über den Umfrage-Link ebenso 30 je IP in 10 Minuten. **Angemeldet, je Ansprechpartner** (`src/modules/portal/rate-limits.ts`): 600 Abfragen in 5 Minuten, 60 schreibende Anfragen in 10 Minuten, 10 neue Tickets je Stunde und 40 je Tag, 30 Antworten je Stunde – darüber 429. Ein übernommenes Konto kann das Team so nicht mit Tickets und Uploads fluten |
| Uploads | Das Portal nimmt keine Programme, Skripte, Verknüpfungen, Installationspakete und Datenträgerabbilder an (`blockedUploadReason`): nach der letzten Endung (.exe, .bat, .ps1, .vbs, .js, .lnk, .jar, .msi, .iso …) und nach dem aus dem Inhalt erkannten Typ – eine umbenannte .exe wird erkannt. Einen Virenscanner ersetzt das nicht |
| Öffentliche Umfrageseite | `/umfrage/<Token>` und `/api/portal/umfrage/<Token>` sind die einzigen Seiten bzw. Routen ohne Sitzung (neben der Anmeldung). Zugang nur mit dem HMAC-signierten Token (nicht gespeichert, 30 Tage gültig); GET ändert nichts, POST mit Ursprungsprüfung; `Referrer-Policy: no-referrer`, keine Indexierung |
| Sprache | Cookie `sd_portal_lang` nur mit `de`/`en`; jeder andere Wert wird ignoriert. Kein Einfluss auf Rechte oder Inhalte |
| Sitzungen | Eigene Tabelle `PortalSession`, eigenes Cookie `__Host-sd_portal` (HttpOnly, Secure, SameSite=Lax, nur dieser Host, Pfad `/`); im Speicher nur der SHA-256-Hash. Leerlauf `PORTAL_SESSION_TTL_HOURS`, Höchstdauer `PORTAL_SESSION_MAX_HOURS`. Höchstens 5 gleichzeitige Sitzungen je Ansprechpartner – die älteste endet. Sitzungen der Mitarbeiter und des Portals werden nie gegenseitig angenommen |
| Rechte | Handelnder ist der Ansprechpartner (`actorType = CONTACT`) mit dem Kundenumfang seiner Firma – ohne jede Berechtigung des Arbeitsbereichs (`can()` liefert immer false). Seine wenigen Aktionen sind eigene Service-Funktionen (`createTicketForContact`, `addContactReply`, `markSolvedByContact`), die die Sichtbarkeit erneut erzwingen |
| Kundentrennung | Alle Abfragen filtern im SQL nach Firma und – ohne „alle Tickets“ – Ansprechpartner (`contactTicketWhere`), Nachrichten nach `visibility = PUBLIC`, ohne Weiterleitungen; fremde Tickets, Anhänge und Artikel: 404 |
| CSRF | Schreibende Anfragen brauchen den `Origin`-Header des Portals (fehlt er: 403); Cookies `SameSite=Lax` |
| Eingaben | Zod-Schemata (`src/modules/portal/schemas.ts`), Klartext wird sicher in HTML umgewandelt und zusätzlich mit `sanitizeRichText` bereinigt; Uploads mit Größenbegrenzung beim Lesen, Typ aus dem Inhalt, bereinigten Namen |
| Anhänge | Auslieferung nur an sichtbare Nachrichten sichtbarer Tickets; Download mit `nosniff`, eigener CSP und `Cross-Origin-Resource-Policy`; eingebettete Bilder in Nachrichten zeigen auf die Route des Portals, alle anderen werden zum Alternativtext |
| CSP | Strenger als im Arbeitsbereich: Skripte nur mit Nonce, Bilder nur vom eigenen Server (kein `data:`/`blob:`), `base-uri 'none'`, `frame-ancestors 'none'` |
| Weitere Kopfzeilen | Alle Seiten des Portals: `Referrer-Policy: no-referrer` (Adressen können Token tragen), `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`; überall `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: DENY`, `nosniff`, HSTS. Der Anmeldelink entfernt sein Token nach dem Laden aus Adresszeile und Verlauf. Fehlerantworten der API sind `no-store` |
| Audit | Anmeldung, Abmeldung, abgelehnte Anmeldung (mit Grund), erste Bindung an ein Konto, Tickets, Nachrichten, Uploads und Statusänderungen – mit dem Ansprechpartner als Handelndem (`AuditLog.actorContactId`); in der Datenbank erzwungen (CHECK `AuditLog_contact_actor`) |

## 6. Datenschutz

- Gespeichert werden zusätzlich: Mandant und Objekt-ID des Microsoft-Kontos, Zeitpunkt der Verknüpfung und der letzten Anmeldung, Sitzungen (IP-Adresse, Browserkennung, 24 Stunden), Audit-Einträge. Name und E-Mail-Adresse aus dem Token werden nur zur Zuordnung verwendet, nicht gespeichert.
- Von Microsoft werden nur Anmeldung, Name und E-Mail-Adresse erbeten; das Portal ruft keine Microsoft-Graph-API auf.
- Kunden sehen ausschließlich öffentliche Inhalte ihrer Tickets – was ein Mitarbeiter als öffentliche Antwort schreibt, kann der Kunde im Portal lesen (wie per E-Mail).
- Zufriedenheitsumfrage: gespeichert werden nur Bewertung, freiwilliger Kommentar und Zeitpunkte – kein Tracking von Öffnungen oder Aufrufen ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 2.6). Kunden lassen sich ausnehmen („Keine Zufriedenheitsumfragen“).
- Mit „Sieht alle Tickets der Firma“ sieht ein Ansprechpartner auch die Anfragen seiner Kollegen – nur bewusst und nach Absprache mit dem Kunden setzen.
- Hinweise für die Datenschutzinformation: Zweck (Supportanfragen), Rechtsgrundlage (Vertrag), Empfänger (Microsoft als Anmeldedienst der Kunden), Speicherdauer wie die übrigen Ticketdaten.

## 7. Entwicklung und Tests

Ohne `PORTAL_HOSTNAME` ist das Portal unter `http://localhost:3000/portal` erreichbar. Mit `AUTH_DEV_LOGIN=true` bietet die Anmeldeseite eine **Entwicklungs-Anmeldung** mit einer E-Mail-Adresse (`POST /api/portal/auth/dev-login`): Sie durchläuft dieselbe Zuordnung wie die echte Anmeldung (Freischaltung, Bindung, Ablehnungen) – nur ohne Microsoft. Sie ist an dieselben Bedingungen gebunden wie die Entwicklungs-Anmeldung der Mitarbeiter; in einem Produktions-Build zusätzlich nur, wenn `PORTAL_HOSTNAME` auf `localhost` bzw. `*.localhost` zeigt. Die Demo-Daten schalten Sabine Weber (`s.weber@mueller-maschinenbau.example`, alle Tickets der Firma) frei.

Eigenen Host lokal ausprobieren: `PORTAL_HOSTNAME=portal.localhost` – Chromium und Firefox lösen `*.localhost` selbst zur eigenen Maschine auf, also z. B. `http://portal.localhost:3000`.

Tests: `src/modules/portal/portal.test.ts` (Host-Trennung, Aussteller mehrerer Mandanten, Rücksprungziele, Sichtbarkeit, Ratenbegrenzung, Konfiguration), `src/lib/language.test.ts` (Wahl der Sprache, vollständiges englisches Wörterbuch, Formate), `tests/integration/portal.test.ts` (Zuordnung und Bindung, Rücksprung mit nachgebildetem Token, getrennte Sitzungen und Hosts, CSRF, Kundentrennung, keine internen Inhalte, Anlegen mit Anhang, Wiedereröffnen, „Problem gelöst“, Wissen, Hinweis in E-Mails), `tests/integration/languages.test.ts` (Sprache der Sitzung, Wahl im Portal, Antwortzeit auf Englisch), `tests/e2e/portal.spec.ts` und `tests/e2e/sprachen.spec.ts` (auf `portal.localhost`, Umschalter).

## 8. Fehlerbehebung

| Meldung / Beobachtung | Ursache und Abhilfe |
|---|---|
| „Kein Zugang – bitte wenden Sie sich an xperteer“ | Grund im Audit-Log („Anmeldung im Kundenportal abgelehnt“): kein Ansprechpartner mit dieser Adresse, nicht freigeschaltet, deaktiviert, Adresse bei mehreren Kunden freigeschaltet oder mit einem anderen Microsoft-Konto verknüpft (Abschnitt 2) |
| „Bitte melden Sie sich mit Ihrem Geschäftskonto an“ | privates Microsoft-Konto (outlook.com …) – nicht unterstützt |
| „Ihr Unternehmen muss der Anmeldung einmalig zustimmen“ | Administratorzustimmung im Mandanten des Kunden nötig (Abschnitt 4) |
| Microsoft meldet AADSTS50011 (Umleitungs-URI) | Die Registrierung kennt die Adresse nicht – `deploy` erneut ausführen oder die URI von Hand eintragen |
| `https://<PORTAL_HOSTNAME>` hat kein gültiges Zertifikat | DNS-Eintrag fehlt oder zeigt noch nicht auf den Host; `logs caddy` zeigt die Versuche |
| Portal liefert 404 auf jeder Seite | Host stimmt nicht mit `PORTAL_HOSTNAME` überein (Schreibweise), oder der Aufruf geht an den Host des Arbeitsbereichs |

## 9. Stand der Prüfung

Getestet mit Unit-, Integrations- und End-to-End-Tests (eigener Host `portal.localhost`, Entwicklungs-Anmeldung) und im Trockenlauf der Azure-Skripte. **Nicht** gegen das echte Microsoft Entra ID geprüft (kein Zugang zu Mandanten in der Entwicklungsumgebung): der Ablauf mit echten Tokens mehrerer Mandanten, die Zustimmungsdialoge, die Meldungen bei fehlender Administratorzustimmung und das Anlegen der Registrierung mit `--required-resource-accesses` über die Azure CLI. Beim ersten Einrichten bewusst prüfen: Anmeldung mit einem Konto aus dem eigenen und einem fremden Mandanten, abgelehnte Anmeldung mit privatem Konto, Zertifikat für den Portal-Host.
