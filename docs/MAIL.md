# E-Mail-Anbindung (Microsoft 365)

Der ServiceDesk kann ein gemeinsames Support-Postfach in Exchange Online anbinden: Eingehende E-Mails werden zu Tickets oder zu Kundennachrichten bestehender Tickets, öffentliche Antworten gehen auf Wunsch per E-Mail an den Kunden. Die Anbindung arbeitet über Microsoft Graph mit einer App-Registrierung, ohne angemeldeten Benutzer. Sie ist ausgeschaltet, solange kein Postfach eingestellt ist (`MAIL_MAILBOX`) – dann verhält sich die Anwendung wie ohne diese Funktion und ruft Microsoft Graph nie auf.

Dieses Dokument richtet sich an die Person, die die Anbindung einrichtet und betreibt. Es beschreibt das Verhalten; die Bedienung in der Oberfläche steht in Abschnitt 11.

> **Stand der Prüfung:** Die Anbindung wurde noch nicht gegen einen echten Microsoft-365-Mandanten ausgeführt – in der Umgebung, in der sie entstand, waren Microsoft Graph und die Microsoft-Anmeldung nicht erreichbar. Geprüft sind:
>
> - **Das Verhalten der Anwendung** (Abruf, Zuordnung, Versand, Wiederaufnahme nach Abbrüchen, Trennung öffentlich/intern) in automatisierten Tests gegen eine Nachbildung von Microsoft Graph. Die Graph-Aufrufe und ihre Grenzen sind anhand der Dokumentation von Microsoft umgesetzt.
> - **Die Einstellungen in den Installations- und Bereitstellungsskripten**: auf einem echten Ubuntu 24.04 (Einrichten mit Postfach und eigener App-Registrierung, Aktualisieren, Zurückrollen, Ausschalten; keine Zugangsdaten in Befehlszeilen oder Protokollen) und in den Trockenläufen der Azure-Skripte (`npm run test:infra`). Der Worker meldete dort erwartungsgemäß, dass die Microsoft-Anmeldung nicht erreichbar ist; die Anwendung lief davon unberührt weiter.
> - **Die PowerShell-Befehle in Abschnitt 3** ausschließlich gegen die Dokumentation von Microsoft (Stand 13.10.2026, Quellen in Abschnitt 3.5). Sie wurden nicht ausgeführt.
>
> Beim ersten Einrichten deshalb genau hinsehen – Abschnitt 5 nennt die Schritte und Abschnitt 9, worauf zu achten ist. Meldungen, die von dieser Beschreibung abweichen, bitte weitergeben.

## 1. Was die Anbindung tut

```
Kunde ──E-Mail──► Support-Postfach (Exchange Online, Ordner „Posteingang“)
                        │  Microsoft Graph, App-Registrierung mit Zugriff nur auf dieses Postfach
                        ▼
              Worker, Job „mail.sync“ (jede Minute)
                 ├─ Antwort auf eine E-Mail eines Tickets ──► Kundennachricht im Ticket
                 ├─ bekannter Absender, neues Anliegen ─────► neues Ticket (Kanal „E-Mail“)
                 ├─ unbekannter Absender ───────────────────► Liste „Nicht zugeordnet“ (ein Mitarbeiter ordnet zu)
                 ├─ von einem Mitarbeiter weitergeleitete
                 │  E-Mail eines Kunden (Absender bestätigt) ─► wie vom ursprünglichen Absender (Abschnitt 6.11)
                 └─ automatische Nachricht, eigene E-Mail ──► aussortiert (kein Ticket)

Mitarbeiter schreibt eine öffentliche Antwort und wählt „per E-Mail senden“
                 └─► Worker, Job „mail.send“ ──► Entwurf im Postfach ──► gesendet (liegt danach in „Gesendete Elemente“)

Neues Ticket aus einer E-Mail, Eingangsbestätigung eingeschaltet (Standard: aus)
                 └─► Eingangsbestätigung an den Absender, auf demselben Weg gesendet

Mitarbeiter leitet das Ticket an Dritte weiter („Weiterleiten“, z. B. an den Hersteller-Support)
                 └─► E-Mail „WG: … [SD-…]“ nur an die bestätigten Empfänger, auf demselben Weg gesendet
                     Antwort des Dritten ──► interne Nachricht im Ticket (keine Kundennachricht)
```

**Eingang.** Der Worker gleicht den Posteingang des Postfachs regelmäßig ab (Standard: alle 60 Sekunden). Jede neue Nachricht wird genau einmal verarbeitet: als Kundennachricht eines bestehenden Tickets, als neues Ticket oder – wenn der Absender keinem Kunden zugeordnet werden kann – als Eintrag in der Liste „Nicht zugeordnet“. Automatische Nachrichten (Abwesenheitsnotizen, Newsletter, Zustellberichte) werden aussortiert. Anhänge kommen mit ins Ticket. Die zuständigen Mitarbeiter erhalten eine Benachrichtigung in der Anwendung.

**Farbiger Text.** Kunden antworten gern farbig im zitierten Text. Das `style`-Attribut einer E-Mail wird nie übernommen; aus Textfarbe und Textmarker wird eine von acht Farbgruppen (`data-color`, `data-highlight`: Rot, Orange, Gelb, Grün, Türkis, Blau, Lila, Pink), die die Oberfläche in hell und dunkel lesbar zeichnet. Schwarz, Weiß und Grau gelten als normale Schrift, Links behalten die Linkfarbe. Steht farbiger Text des Absenders im zitierten Teil (und stammt er nicht aus einer früheren Nachricht des Verlaufs), zeigt der Verlauf die ganze E-Mail statt nur des neuen Teils – sonst fehlten die Antworten. Für bereits übernommene E-Mails: „Original anzeigen“ → „Darstellung neu aus dem Postfach laden“ (nicht für weitergeleitete E-Mails; eingebettete Bilder werden nur bei eindeutiger Zuordnung übernommen, sonst bleibt die gespeicherte Fassung).

**Erscheinungsbild.** Alle E-Mails nutzen dieselben Bausteine (`lib/mail-brand.ts`): Schrift Segoe UI 11 pt, Dunkelblau und Hellblau des Logos, ein Knopf, Links in Markenblau.

- **Automatische E-Mails** (Eingangsbestätigung, Lösungsmeldung, Zufriedenheitsumfrage, Erinnerungen einer Regel, Anmeldung und Einladung ins Kundenportal, Einladung und Benachrichtigungen für Mitarbeiter) stehen in einem Rahmen: 640 px breit, Kopf mit Logo und „ServiceDesk“ (eingebettetes Bild), Fuß mit den Pflichtangaben der GmbH. Lösungsmeldung und Umfrage enden mit „Mit freundlichen Grüßen – Ihr xperteer Support“ statt der Signatur einer Person. Im Ticket erscheinen Kopf und Fuß nicht.
- **Antworten eines Mitarbeiters** bleiben briefartig, ohne Rahmen: Text, der Hinweis auf das Kundenportal, dann die Signatur (mit Logo und Pflichtangaben, wenn die xperteer-Vorlage gespeichert ist), darunter der bisherige Verlauf.
- **Anrede:** Der Platzhalter „Ansprechpartner“ (`{{contact.name}}`) ergibt „Frau Schaaf“ bzw. „Ms Schaaf“, wenn die Anrede des Ansprechpartners bekannt ist, sonst Vor- und Nachname.
- **Ticketnummer:** gegenüber Kunden immer in der Form des Betreffs („SD-1042“), auch im zitierten Verlauf. Intern (Benachrichtigungen an Mitarbeiter) bleibt „#1042“ wie in der Oberfläche.
- Die Logo-Datei hat einen weißen Hintergrund, damit sie in dunklen Mailprogrammen lesbar bleibt.

**Ausgang.** Per E-Mail verschickt wird eine **öffentliche Antwort**, bei der ein Mitarbeiter den Versand ausdrücklich gewählt und die Empfänger bestätigt hat. Die E-Mail enthält genau den Text der Antwort, die Signatur des Postfachs und die Anhänge der Antwort – keinen zitierten Verlauf und keine automatisch ergänzten Empfänger. Absender ist das Support-Postfach. Die einzige automatische E-Mail an Kunden ist die **Eingangsbestätigung** für neue Tickets; sie ist ausgeschaltet, bis ein Administrator sie einschaltet (Abschnitt 6.6). Außerdem kann ein Mitarbeiter ein Ticket ausdrücklich an **Dritte weiterleiten** – etwa an den Support eines Herstellers (Abschnitt 6.7). Eine Weiterleitung geht nie an den Kunden und ist keine Antwort an ihn.

**Was nie versendet wird.**

- **Interne Notizen.** Das ist dreifach abgesichert: Der Dienst lehnt den Versand ab, die Datenbank lässt zu einer internen Notiz keine ausgehende E-Mail zu (Trigger `MailMessage_guard`), und der Worker prüft vor dem Senden noch einmal. Die einzige Ausnahme ist die **Weiterleitung an Dritte** (Abschnitt 6.7): Sie ist eine eigene Art von Nachricht (intern, als Weiterleitung gekennzeichnet und danach unveränderlich), ihre E-Mail geht ausschließlich an die vom Mitarbeiter bestätigten Empfänger – und die Datenbank lehnt sie ab, sobald ein Empfänger Ansprechpartner des Kunden ist oder zu einer E-Mail-Domain des Kunden gehört. Eine gewöhnliche interne Notiz kann auch auf diesem Weg nicht versendet werden.
- Von Hand erfasste Kundennachrichten, Statuswechsel, Zuweisungen und Zeitbuchungen.
- Andere automatische E-Mails an Kunden als die Eingangsbestätigung (Abschnitt 6.6) – etwa bei Statuswechseln oder beim Lösen eines Tickets: Es gibt keine.
- Benachrichtigungen an Mitarbeiter: Sie erscheinen nur in der Anwendung.

## 2. Voraussetzungen

- Ein **freigegebenes Postfach** (Shared Mailbox) in Exchange Online, zum Beispiel `support@firma.de`. Nach Angabe von Microsoft braucht ein freigegebenes Postfach bis 50 GB keine eigene Lizenz; darüber sowie für Archiv und Aufbewahrungsfunktionen sind Lizenzen nötig. Ein gewöhnliches Benutzerpostfach funktioniert technisch ebenso.
- Eine **App-Registrierung** in Microsoft Entra ID. Ohne weitere Angabe verwendet die Anbindung die App-Registrierung der Anmeldung (`ENTRA_…`); eine eigene Registrierung für das Postfach ist möglich (Abschnitt 4).
- Ein Konto, das in Exchange Online Berechtigungen vergeben darf: in Entra ID die Rolle **Exchange-Administrator** bzw. Mitglied der Rollengruppe „Organization Management“.
- Ausgehende HTTPS-Verbindungen (Port 443) vom Host bzw. von den Containern zu `login.microsoftonline.com` und `graph.microsoft.com`. Anhänge ab 3 MB lädt die Anwendung über eine von Graph gelieferte Adresse hoch, die auf einem weiteren Host von Microsoft liegt (in Microsofts Beispielen `outlook.office.com`). Einen Eingang von Microsoft zur Anwendung braucht es nicht: Die Anwendung fragt ab, sie wird nicht benachrichtigt.
- Ein laufender **Worker**. Ohne ihn wird weder abgerufen noch gesendet; vorgemerkte E-Mails bleiben liegen, bis er wieder läuft.

Das Postfach sollte nichts enthalten, was nicht in den ServiceDesk gehört: Ab dem Einschalten wird jede Nachricht, die im Posteingang ankommt, verarbeitet und ihr bereinigter Inhalt in der Datenbank der Anwendung gespeichert – auch aussortierte Nachrichten.

## 3. Zugriff auf das Postfach erteilen

Die Anwendung braucht zwei Rechte auf **genau dieses eine Postfach**: E-Mails lesen und bearbeiten (`Mail.ReadWrite` – lesen, als gelesen markieren, Entwürfe und Anhänge anlegen) und senden (`Mail.Send`). Es gibt zwei Wege, sie zu erteilen:

| | Weg A – empfohlen | Weg B – Ausweichweg |
|---|---|---|
| Wo werden die Rechte vergeben? | in **Exchange Online** („RBAC for Applications“) | in **Entra ID** (Anwendungsberechtigungen für Microsoft Graph) |
| Reichweite | von Anfang an nur das genannte Postfach | zunächst **alle Postfächer des Mandanten**; erst eine zusätzliche Richtlinie in Exchange schränkt ein |
| Einschätzung von Microsoft | der vorgesehene Weg | abgelöst: neue Richtlinien dieser Art sollen nicht mehr angelegt werden |

Die Bereitstellungsskripte (`infra/azure/…`, `infra/host/install.sh`) erteilen bewusst **keine** dieser Berechtigungen. Dieser Schritt ist einmalig von Hand auszuführen.

### 3.1 Die beiden Kennungen der App-Registrierung

Für Weg A werden zwei Kennungen gebraucht – beide von der **Unternehmensanwendung** (dem Dienstprinzipal), nicht von der Seite „App-Registrierungen“:

- die **Anwendungs-ID** (Client-ID) und
- die **Objekt-ID der Unternehmensanwendung**.

Microsoft weist ausdrücklich darauf hin, dass die Seite „App-Registrierungen“ eine andere Objekt-ID zeigt, die hier nicht funktioniert.

```bash
# Anwendungs-ID: nennt „deploy“ am Ende; auf dem Host zeigt sie „sudo servicedesk-status“ (Zeile „Anmeldung“ bzw. „E-Mail“).
az ad sp show --id <Anwendungs-ID> --query "{AnwendungsId:appId, ObjektId:id, Name:displayName}" -o table
```

Alternativ im Entra Admin Center unter *Unternehmensanwendungen* → Anwendung auswählen → *Übersicht*: „Anwendungs-ID“ und „Objekt-ID“.

### 3.2 Weg A (empfohlen): RBAC for Applications in Exchange Online

**Kurzweg:** Das Skript `infra/m365/grant-mailbox-access.ps1` führt die folgenden Schritte aus – es erkennt Vorhandenes, fragt vor der ersten Änderung nach und prüft am Ende wie in Abschnitt 3.3. In der Azure Cloud Shell ist alles Nötige vorhanden:

```bash
pwsh infra/m365/grant-mailbox-access.ps1 -Mailbox support@firma.de -AppId <Anwendungs-ID>
```

Mit `-CheckOnly` zeigt es nur den Stand. Die einzelnen Schritte von Hand:

In PowerShell (Windows, macOS oder Linux; Modul `ExchangeOnlineManagement`):

```powershell
# Einmalig: Modul installieren, dann als Exchange-Administrator anmelden
Install-Module -Name ExchangeOnlineManagement -Scope CurrentUser
Connect-ExchangeOnline -UserPrincipalName admin@firma.de

# Platzhalter ersetzen
$AppId    = "<Anwendungs-ID der App-Registrierung>"
$ObjectId = "<Objekt-ID der Unternehmensanwendung>"
$Mailbox  = "support@firma.de"

# 1. Verweis auf den Dienstprinzipal in Exchange anlegen
New-ServicePrincipal -AppId $AppId -ObjectId $ObjectId -DisplayName "xperteer ServiceDesk"

# 2. Bereich anlegen, der genau dieses eine Postfach enthält (über seine unveränderliche Kennung)
$Guid = (Get-Mailbox -Identity $Mailbox).Guid
New-ManagementScope -Name "ServiceDesk-Postfach" -RecipientRestrictionFilter "Guid -eq '$Guid'"

# 3. Die beiden Rollen zuweisen – beschränkt auf diesen Bereich
New-ManagementRoleAssignment -Name "ServiceDesk Mail.ReadWrite" -App $ObjectId -Role "Application Mail.ReadWrite" -CustomResourceScope "ServiceDesk-Postfach"
New-ManagementRoleAssignment -Name "ServiceDesk Mail.Send"      -App $ObjectId -Role "Application Mail.Send"      -CustomResourceScope "ServiceDesk-Postfach"
```

Wichtig:

- **In Entra ID dürfen für diese App-Registrierung keine Anwendungsberechtigungen `Mail.…` für Microsoft Graph erteilt sein.** Die Rechte aus Entra ID und aus Exchange addieren sich: Eine dort erteilte, unbeschränkte Berechtigung macht die Beschränkung auf das eine Postfach wirkungslos – die Anwendung könnte dann auf alle Postfächer zugreifen. Kontrolle: Entra Admin Center → *App-Registrierungen* → Anwendung → *API-Berechtigungen* (dort darf unter „Microsoft Graph“ keine Anwendungsberechtigung für E-Mail stehen) oder `az ad app permission list --id <Anwendungs-ID>`. Die delegierten Berechtigungen der Anmeldung (Name und Anmeldename lesen) sind davon nicht betroffen.
- **Änderungen wirken verzögert.** Microsoft nennt für Änderungen an den Berechtigungen einer Anwendung einen Zwischenspeicher von 30 Minuten bis 2 Stunden. Der Prüfbefehl in Abschnitt 3.3 umgeht ihn – er kann also bereits Erfolg zeigen, während die Anwendung noch „kein Zugriff“ meldet.
- Der Filter in Schritt 2 verwendet die Kennung des Postfachs statt seiner Adresse: Laut Microsoft erfasst ein Filter auf die Adresse auch Postfächer, die diese Adresse nur als weitere Adresse führen. Microsofts eigene Beispiele bilden Bereiche über ein benutzerdefiniertes Attribut oder über die Mitgliedschaft in einer Gruppe (`MemberOfGroup`, direkte Mitglieder); beides geht ebenso. Maßgeblich ist das Ergebnis der Prüfung im nächsten Abschnitt.
- In der Syntaxübersicht von `New-ServicePrincipal` führt Microsoft zusätzlich einen Parameter `-ServiceId`, der laut Beschreibung durch `-ObjectId` abgelöst ist; Microsofts Beispiele kommen ohne ihn aus. Verlangt die Sitzung ihn dennoch, ist derselbe Wert wie bei `-ObjectId` anzugeben.
- Wird die Unternehmensanwendung in Entra ID gelöscht (etwa durch `destroy` der Azure-Skripte), entfernt Exchange laut Microsoft Verweis und Zuweisungen von selbst; der Bereich bleibt bestehen. Eine neu angelegte App-Registrierung hat neue Kennungen – die Schritte 1 und 3 sind dann zu wiederholen.

### 3.3 Prüfen

```powershell
# Muss für beide Rollen „InScope: True“ zeigen:
Test-ServicePrincipalAuthorization -Identity $ObjectId -Resource $Mailbox | Format-Table

# Gegenprobe mit einem beliebigen anderen Postfach – muss „InScope: False“ zeigen:
Test-ServicePrincipalAuthorization -Identity $ObjectId -Resource "<anderes Postfach>" | Format-Table
```

Die Ausgabe listet je Zeile eine Rolle (`Application Mail.ReadWrite`, `Application Mail.Send`), den Bereich (`ServiceDesk-Postfach`) und in der Spalte `InScope`, ob das genannte Postfach dazugehört. Der Befehl berücksichtigt nur die in Exchange vergebenen Rechte – eine zusätzlich in Entra ID erteilte Berechtigung zeigt er nicht an (siehe oben).

Danach den Verbindungstest der Anwendung ausführen (Abschnitt 5).

### 3.4 Weg B (Ausweichweg): Anwendungsberechtigungen in Entra ID mit Anwendungszugriffsrichtlinie

Nur verwenden, wenn Weg A im Mandanten nicht möglich ist. Microsoft schreibt zu den Anwendungszugriffsrichtlinien: Sie sind durch RBAC for Applications abgelöst, neue sollen nicht mehr angelegt werden, weil sie später migriert werden müssen.

1. Entra Admin Center → *App-Registrierungen* → Anwendung → *API-Berechtigungen* → *Berechtigung hinzufügen* → *Microsoft Graph* → *Anwendungsberechtigungen*: `Mail.ReadWrite` und `Mail.Send` auswählen und die **Administratorzustimmung** erteilen. **Ab diesem Moment darf die Anwendung auf alle Postfächer des Mandanten zugreifen.**
2. Unmittelbar danach in Exchange Online eine Richtlinie anlegen, die den Zugriff auf das Support-Postfach beschränkt. Als Ziel dient eine E-Mail-aktivierte Sicherheitsgruppe, deren einziges Mitglied das Support-Postfach ist:

```powershell
Connect-ExchangeOnline -UserPrincipalName admin@firma.de
New-ApplicationAccessPolicy -AppId "<Anwendungs-ID>" -PolicyScopeGroupId "<Adresse der Sicherheitsgruppe>" -AccessRight RestrictAccess -Description "xperteer ServiceDesk: nur das Support-Postfach"

# Prüfen: für das Support-Postfach muss der Zugriff gewährt, für jedes andere verweigert sein
Test-ApplicationAccessPolicy -Identity "support@firma.de" -AppId "<Anwendungs-ID>"
Test-ApplicationAccessPolicy -Identity "<anderes Postfach>" -AppId "<Anwendungs-ID>"
```

Auch diese Richtlinie wirkt nicht sofort. Bis sie greift – und immer dann, wenn sie fehlt oder gelöscht wird – hat die Anwendung Zugriff auf alle Postfächer. Wer später auf Weg A wechselt, folgt der Migrationsanleitung von Microsoft: Bereich und Rollenzuweisungen anlegen, danach die Zustimmung in Entra ID und die Richtlinie entfernen.

### 3.5 Quellen (Microsoft Learn, abgerufen am 13.10.2026)

- Role Based Access Control for Applications in Exchange Online – Ablauf, Rollennamen, Zusammenwirken mit Entra ID, Verzögerung, Migration: <https://learn.microsoft.com/exchange/permissions-exo/application-rbac>
- `New-ServicePrincipal`: <https://learn.microsoft.com/powershell/module/exchangepowershell/new-serviceprincipal>
- `New-ManagementScope` und die filterbaren Eigenschaften: <https://learn.microsoft.com/powershell/module/exchangepowershell/new-managementscope>, <https://learn.microsoft.com/powershell/exchange/recipientfilter-properties>
- `New-ManagementRoleAssignment` (Parameter `-App`, `-CustomResourceScope`): <https://learn.microsoft.com/powershell/module/exchangepowershell/new-managementroleassignment>
- `Test-ServicePrincipalAuthorization`: <https://learn.microsoft.com/powershell/module/exchangepowershell/test-serviceprincipalauthorization>
- `New-ApplicationAccessPolicy`, `Test-ApplicationAccessPolicy` (mit dem Hinweis auf die Ablösung): <https://learn.microsoft.com/powershell/module/exchangepowershell/new-applicationaccesspolicy>, <https://learn.microsoft.com/powershell/module/exchangepowershell/test-applicationaccesspolicy>
- Exchange Online PowerShell (Installation, Anmeldung): <https://learn.microsoft.com/powershell/exchange/exchange-online-powershell-v2>, <https://learn.microsoft.com/powershell/exchange/connect-to-exchange-online-powershell>
- Freigegebene Postfächer (Lizenz, Größe): <https://learn.microsoft.com/microsoft-365/admin/email/about-shared-mailboxes>
- Grenzen von Exchange Online (Nachrichtengröße, Sendegrenzen): <https://learn.microsoft.com/office365/servicedescriptions/exchange-online-service-description/exchange-online-limits>

Nicht aus der Dokumentation zu klären und deshalb beim ersten Einrichten zu beobachten:

- **Filter des Bereichs.** `Guid` steht in Microsofts Liste der filterbaren Eigenschaften, auf die `New-ManagementScope` verweist; ausgeführt haben wir den Befehl nicht. Zeigt die Prüfung aus Abschnitt 3.3 für das Support-Postfach nicht `True` und für ein anderes Postfach nicht `False`, die beiden Rollenzuweisungen und den Bereich wieder entfernen (Befehle in Abschnitt 10) und den Bereich nach Microsofts Beispiel über eine Gruppe bilden, deren einziges Mitglied das Support-Postfach ist (`"MemberOfGroup -eq '<DistinguishedName der Gruppe>'"`).
- **Zugriff ganz ohne Graph-Berechtigung in Entra ID.** Microsofts Migrationsanleitung entfernt die Zustimmung in Entra ID, ohne dass der Zugriff unterbrochen wird; der Betrieb allein mit den in Exchange vergebenen Rechten ist also vorgesehen. Ausgeführt haben wir das nicht.
- **Adresse des Postfachs in Graph.** Die Anwendung spricht das Postfach über seine E-Mail-Adresse an (`/users/<MAIL_MAILBOX>/…`). Microsoft dokumentiert an dieser Stelle die Kennung oder den Anmeldenamen (userPrincipalName) des Kontos. Bei freigegebenen Postfächern stimmen Anmeldename und Adresse üblicherweise überein; weichen sie ab, kann der Zugriff mit „Postfach nicht gefunden (404)“ scheitern – dann den Anmeldenamen des Postfachs an seine Adresse angleichen.
- **Schritt „Senden“ des Verbindungstests** (Abschnitt 5): Er liest die Sendeberechtigung am Zugriffstoken ab. Bei Weg A stehen die Rechte nach unserem Verständnis nicht im Token, weil sie in Exchange vergeben sind; der Test meldet dann „nicht prüfbar“ statt „in Ordnung“. Microsoft dokumentiert das nicht ausdrücklich.

## 4. Einstellungen

| Einstellung der Anwendung (`.env`, Konfigurationsdatei des Hosts) | In den Azure-Skripten | Standard | Bedeutung |
|---|---|---|---|
| `MAIL_MAILBOX` | `SD_MAIL_MAILBOX` | – (leer: ausgeschaltet) | Adresse des Support-Postfachs. Leer oder nicht vorhanden: kein Abruf, kein Versand, keine Aufrufe an Microsoft Graph |
| `MAIL_TICKET_TAG` | `SD_MAIL_TICKET_TAG` | `SD` | Kürzel der Ticketkennung im Betreff, z. B. `[SD-1042]`: 2 bis 8 Zeichen aus A–Z und 0–9. **Nach der Inbetriebnahme nicht mehr ändern** – Antworten auf ältere E-Mails ließen sich sonst nur noch über die Nachrichtenkennung zuordnen |
| `MAIL_SYNC_INTERVAL_SECONDS` | `SD_MAIL_SYNC_INTERVAL_SECONDS` | `60` | Abstand des Abrufs in Sekunden (30 bis 3600) |
| `MAIL_MAX_ATTACHMENTS_MB` | `SD_MAIL_MAX_ATTACHMENTS_MB` | `20` | Obergrenze für die Summe der Anhänge einer ausgehenden E-Mail in MB (1 bis 100). Exchange Online erlaubt beim Senden standardmäßig 35 MB je Nachricht einschließlich der Kodierung, die Anhänge um etwa ein Drittel vergrößert |
| `MAIL_GRAPH_CLIENT_ID`, `MAIL_GRAPH_CLIENT_SECRET` | `SD_MAIL_GRAPH_CLIENT_ID`, `SD_MAIL_GRAPH_CLIENT_SECRET` | App-Registrierung der Anmeldung | eigene App-Registrierung für das Postfach (Anwendungs-ID und geheimer Clientschlüssel) |
| `MAIL_GRAPH_TENANT_ID` | `SD_MAIL_GRAPH_TENANT_ID` | Mandant der Anmeldung | Mandant des Postfachs, falls er von dem der Anmeldung abweicht (Verzeichnis-ID oder Domainname) |

Außerdem wirkt `MAX_UPLOAD_MB` (Standard 25): Größere Anhänge eingehender E-Mails werden nicht übernommen (Abschnitt 7).

Eigenheiten der Skripte (`infra/host/install.sh`, `infra/azure/servicedesk-vm.sh`, `infra/azure/servicedesk-azure.sh`):

- Sie prüfen die Angaben vorab mit denselben Grenzen wie die Anwendung und brechen bei einem Fehler ab, bevor etwas verändert wird.
- **Ohne Postfach gelangt keine der übrigen E-Mail-Angaben in die Einstellungen.** Ein zuvor hinterlegter Clientschlüssel einer eigenen App-Registrierung wird dabei entfernt.
- Anwendungs-ID und Clientschlüssel einer eigenen App-Registrierung gehören zusammen. Der Schlüssel muss nur beim ersten Mal angegeben werden: Solange die Anwendungs-ID dieselbe bleibt, behalten Host bzw. Container Apps den hinterlegten Schlüssel. Fehlt er, bricht der Lauf mit einem Hinweis ab (`SERVICEDESK_NEED_MAIL_CLIENT_SECRET` bzw. „Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen“). `SD_ROTATE_SECRETS=1` erneuert diesen Schlüssel nicht – die Skripte verwalten nur die App-Registrierung der Anmeldung.
- Der Clientschlüssel steht auf dem Host in `/etc/servicedesk/servicedesk.env` (lesbar nur für root und den Dienst), bei Container Apps als Geheimnis `mail-graph-client-secret`. In Befehlszeilen, Ausgaben und Protokollen erscheint er nicht.
- Die Basisadressen von Graph und der Microsoft-Anmeldung (`MAIL_GRAPH_BASE_URL`, `MAIL_LOGIN_BASE_URL`) dienen ausschließlich den automatisierten Tests. Die Skripte bieten sie nicht an; in Produktion müssen sie mit `https://` beginnen.

Signatur, Anzeigename des Postfachs und Antwortvorlagen sind keine Einstellungen der Installation: Administratoren pflegen sie in der Anwendung.

## 5. Einschalten und erster Test

**1. Zugriff erteilen** (Abschnitt 3) – am besten zuerst, weil die Berechtigung verzögert wirkt.

**2. Postfach eintragen und Einstellungen anwenden.**

| Betriebsart | Vorgehen |
|---|---|
| Host ohne Docker | `MAIL_MAILBOX=support@firma.de` in die Konfigurationsdatei eintragen, dann `sudo infra/host/install.sh --config /root/servicedesk.conf` ([HOST.md](HOST.md)) |
| Azure, kleiner Host | `SD_MAIL_MAILBOX=support@firma.de` in `infra/azure/settings.env`, dann `infra/azure/servicedesk-vm.sh deploy` ([AZURE-VM.md](AZURE-VM.md)) |
| Azure, Container Apps | `SD_MAIL_MAILBOX=support@firma.de` in `infra/azure/settings.env`, dann `infra/azure/servicedesk-azure.sh deploy` ([AZURE.md](AZURE.md)) |
| Docker Compose | `MAIL_MAILBOX=support@firma.de` in `.env`, dann `docker compose up -d` ([OPERATIONS.md](OPERATIONS.md)) |

**Achtung:** Bei den Skripten setzt jeder Lauf mit `--config` bzw. jeder `deploy` die Einstellungen neu. Fehlt die Angabe des Postfachs bei einem späteren Lauf, wird die Anbindung **ausgeschaltet**. Die Angabe gehört deshalb dauerhaft in die Konfigurationsdatei bzw. in `settings.env`. Ein reines Einspielen einer neuen Version (`--keep-config`, `update`) lässt die Einstellungen unverändert.

**3. Stichtag beachten.** Beim ersten Start mit eingetragenem Postfach merkt sich die Anwendung den Zeitpunkt. **Nur E-Mails, die danach eingehen, werden übernommen** – der bisherige Inhalt des Postfachs wird nie importiert. Der Zeitpunkt bleibt auch nach Neustarts und Aktualisierungen derselbe.

**4. Verbindung testen.** Administratoren finden unter „Verwaltung“ → „E-Mail“ den Zustand des Postfachs und die Schaltfläche „Verbindung testen“. Der Test führt echte Aufrufe aus, sendet aber nichts. Er meldet Schritt für Schritt „in Ordnung“, „fehlgeschlagen“ oder „nicht prüfbar“:

| Schritt | Was geschieht |
|---|---|
| Konfiguration | Postfach und Mandant sind eingestellt |
| Anmeldung | Die App-Registrierung erhält ein Zugriffstoken (Mandant, Anwendungs-ID und Clientschlüssel stimmen) |
| Postfach | Der Posteingang ist erreichbar; die Zahl der Nachrichten wird genannt |
| Lesen | Nachrichten können gelesen werden |
| Schreiben | Ein Entwurf „ServiceDesk-Verbindungstest“ wird angelegt und sofort wieder gelöscht |
| Senden | „in Ordnung“, wenn das Zugriffstoken die Berechtigung `Mail.Send` nennt; sonst „nicht prüfbar“ – bei Weg A ist das zu erwarten (Abschnitt 3.5). Gewissheit bringt erst Schritt 5 |

Schlagen „Postfach“, „Lesen“ oder „Schreiben“ kurz nach dem Erteilen der Berechtigung mit „kein Zugriff (403)“ fehl, obwohl die Prüfung in Abschnitt 3.3 stimmt: bis zu zwei Stunden warten und wiederholen.

Ohne Oberfläche lässt sich der Zustand auch so ablesen: `sudo servicedesk-status` auf dem Host (Zeilen „E-Mail“ und „E-Mail-Abruf“), `infra/azure/servicedesk-vm.sh status` bzw. `infra/azure/servicedesk-azure.sh status` und das Protokoll des Workers (Abschnitt 9).

**5. Probelauf mit einem Testkunden.**

1. Einen Testkunden mit einem Ansprechpartner anlegen, dessen E-Mail-Adresse Sie selbst lesen können.
2. Von dieser Adresse eine E-Mail an das Support-Postfach senden. Nach spätestens ein bis zwei Minuten gibt es ein neues Ticket mit dem Kanal „E-Mail“; die E-Mail ist im Postfach als gelesen markiert.
3. Im Ticket öffentlich antworten; „Per E-Mail senden“ ist eingeschaltet, die Schaltfläche heißt „Antwort senden“. Die Antwort kommt beim Absender an, der Betreff endet auf die Ticketkennung (z. B. `[SD-1042]`), im Postfach liegt sie unter „Gesendete Elemente“.
4. Auf diese E-Mail antworten. Die Antwort erscheint als Kundennachricht im selben Ticket.
5. Von einer Adresse schreiben, die keinem Kunden zugeordnet ist. Es entsteht kein Ticket; die E-Mail steht im E-Mail-Eingang unter „Nicht zugeordnet“.
6. Zur Kontrolle eine interne Notiz schreiben: Für sie ist kein Versand möglich – die Angaben zum E-Mail-Versand erscheinen dort nicht.

## 6. Verhalten im Einzelnen

### 6.1 Zuordnung zum Kunden

Der Absender einer E-Mail wird ausschließlich über gepflegte Stammdaten einem Kunden zugeordnet:

1. **Ansprechpartner:** Die Absenderadresse ist bei einem aktiven Ansprechpartner eines aktiven Kunden hinterlegt (Groß-/Kleinschreibung spielt keine Rolle). Steht dieselbe Adresse bei mehreren Kunden, gilt der Absender als nicht zugeordnet; ebenso, wenn der Ansprechpartner oder sein Kunde deaktiviert ist.
2. **Domain des Kunden:** Sonst zählt die Domain der Absenderadresse, wenn sie bei genau einem aktiven Kunden als E-Mail-Domain hinterlegt ist. Der Absender wird dann als neuer Ansprechpartner dieses Kunden angelegt (Name aus dem Anzeigenamen der E-Mail; im Audit-Log mit der Quelle „E-Mail“ vermerkt). Domains öffentlicher E-Mail-Anbieter (gmail.com, gmx.de, t-online.de, outlook.com und ähnliche) ordnen nie zu.
3. **Sonst: nicht zugeordnet.** Die E-Mail erscheint in der Liste „Nicht zugeordnet“; es entsteht kein Ticket. Benutzer, die alle Kunden sehen dürfen, erhalten die Benachrichtigung „E-Mail ohne Kundenzuordnung“. Die Anhänge bleiben bis zur Zuordnung im Postfach.

Nicht zugeordnete E-Mails bearbeiten dürfen nur Administratoren und Agenten ohne Kundenbeschränkung – eine solche E-Mail gehört noch zu keinem Kunden. Sie können die E-Mail

- einem **bestehenden Ticket** zuordnen (nicht einem geschlossenen oder zusammengeführten),
- einem **Kunden** zuordnen – daraus wird ein neues Ticket; dabei lässt sich der Absender als Ansprechpartner anlegen und seine Domain beim Kunden hinterlegen, damit künftige E-Mails von selbst zugeordnet werden (nicht bei Domains öffentlicher E-Mail-Anbieter und nicht, wenn die Domain schon bei einem anderen Kunden steht) –,
- **aussortieren** (z. B. Werbung) oder
- eine aussortierte oder fehlgeschlagene E-Mail **erneut verarbeiten** lassen.

Beim Zuordnen werden die Anhänge aus dem Postfach geholt. Ist die E-Mail dort inzwischen gelöscht, entsteht das Ticket aus dem gespeicherten Text mit einem sichtbaren Hinweis auf die fehlenden Anhänge. Jede dieser Handlungen steht im Audit-Log.

### 6.2 Zuordnung zum Ticket und die Ticketkennung im Betreff

Eine eingehende E-Mail gehört zu einem bestehenden Ticket, wenn eine dieser Bedingungen zutrifft (in dieser Reihenfolge):

1. **Antwortbezug:** Ihre Kopfzeilen `In-Reply-To` oder `References` nennen die Nachrichtenkennung einer E-Mail, die zu einem Ticket gehört. Das gilt unabhängig vom Absender – Nachrichtenkennungen lassen sich nicht erraten. Leitet ein Kunde die Antwort an eine Kollegin weiter und diese antwortet, landet ihre E-Mail also im selben Ticket.
2. **Ticketkennung im Betreff** (`[SD-1042]`, Groß-/Kleinschreibung und Leerzeichen sind unerheblich) – **nur wenn der Absender zum Kunden dieses Tickets gehört.**
3. **Dieselbe Unterhaltung in Exchange** wie eine E-Mail des Tickets – ebenfalls **nur für Absender desselben Kunden.**

Kennung oder Unterhaltung allein genügen nie: Sonst könnte ein Fremder durch Raten einer Ticketnummer Nachrichten in fremde Tickets einschleusen. Eine solche E-Mail wird wie ein neues Anliegen behandelt (Abschnitt 6.1).

**Antworten auf Weiterleitungen** (Abschnitt 6.7): Bezieht sich eine E-Mail über `In-Reply-To`/`References` auf eine Weiterleitung des Tickets (oder auf eine frühere Antwort darauf) – oder nennt sie die Ticketkennung im Betreff und ihr Absender war Empfänger (An oder CC) einer Weiterleitung dieses Tickets –, ist sie die Antwort des Dritten. Sie wird zur **internen Nachricht** „Antwort von … (Weiterleitung)“, nicht zur Kundennachricht. Schreibt in diesem Verlauf der Kunde selbst (Absender gehört zum Kunden des Tickets), gilt das Übliche: Kundennachricht. Die Exchange-Unterhaltung (Punkt 3) zählt nur für den Verlauf mit dem Kunden.

Weiter gilt:

- Wurde das Ticket **zusammengeführt**, geht die Nachricht an das Zielticket.
- Ist das Ticket **geschlossen**, entsteht für denselben Kunden ein neues, mit dem geschlossenen verknüpftes Ticket (Folgeticket).
- Liegt das Ticket **im Papierkorb** (oder ist es endgültig gelöscht), wird die E-Mail behandelt, als gäbe es das Ticket nicht: Ein bekannter Absender erhält ein neues Ticket (ohne Verknüpfung), ein unbekannter landet unter „Nicht zugeordnet“. Sie landet nie unbemerkt im gelöschten Ticket und holt es auch nicht zurück. Unzustellbarkeitsberichte zu Antworten aus gelöschten Tickets werden aussortiert.
- Sonst wird die E-Mail zur **Kundennachricht** des Tickets – mit denselben Folgen wie eine von Hand erfasste: Wartende, zurückgestellte und gelöste Tickets werden wieder geöffnet, die SLA-Uhr läuft weiter, der Bearbeiter wird benachrichtigt („Neue Kundenantwort per E-Mail“; ohne Bearbeiter alle Benutzer mit Zugriff auf den Kunden).
- In ein bestehendes Ticket kommt nur der **neue Teil** der E-Mail, ohne den zitierten Verlauf (sofern Exchange ihn abgrenzen kann). Das vollständige Original bleibt abrufbar. Ein neues Ticket erhält die ganze Nachricht.
- **Weitere Empfänger** der E-Mail (An und CC, ohne Postfach und Absender) werden als CC-Vorgabe des Tickets gemerkt – nur wenn der Absender zum Kunden des Tickets gehört, höchstens 20.

Neue Tickets erhalten den Betreff der E-Mail ohne Antwort- und Weiterleitungskürzel (`AW:`, `RE:`, `WG:`, `Fwd:` …), den Kanal „E-Mail“ und den Absender als Ansprechpartner. Alle Benutzer mit Zugriff auf den Kunden werden benachrichtigt („Neues Ticket per E-Mail“).

Ausgehende E-Mails tragen die Ticketkennung genau einmal am Ende des Betreffs: ohne bisherigen E-Mail-Verlauf `<Betreff des Tickets> [SD-1042]`, sonst `AW: <Betreff des Verlaufs> [SD-1042]` – Kürzel werden nicht gestapelt. Weiterleitungen heißen `WG: <Betreff des Tickets> [SD-1042]`; sie und die Antworten der Dritten gehören nicht zum Verlauf mit dem Kunden – die nächste Antwort an den Kunden knüpft weiter an dessen letzte E-Mail an.

### 6.3 Was aussortiert wird; Unzustellbarkeitsberichte

Ohne Ticket und ohne Benachrichtigung aussortiert (Status „Aussortiert“, mit Begründung) werden:

- **eigene Nachrichten** des Postfachs (Absender ist das Postfach selbst, oder die E-Mail trägt die Kennzeichnung einer vom ServiceDesk gesendeten Nachricht) – das verhindert Schleifen;
- **automatisch erzeugte Nachrichten:** Kopfzeile `Auto-Submitted` (außer `no`), `X-Auto-Response-Suppress`, `X-Autoreply`/`X-Autorespond`, `Precedence: bulk`, `junk` oder `list`, `List-Id` oder `List-Unsubscribe` (Verteilerlisten, Newsletter), leerer `Return-Path`, Zustellberichte (`multipart/report`) sowie typische Systemabsender (`mailer-daemon`, `postmaster`, `no-reply`, `noreply`, `donotreply`);
- Nachrichten ohne gültige Absenderadresse.

Irrt die Erkennung, lässt sich die E-Mail in der Liste der aussortierten Nachrichten erneut verarbeiten; sie wird dann wie eine gewöhnliche E-Mail behandelt.

**Unzustellbarkeitsberichte** zu einer vom ServiceDesk gesendeten E-Mail werden dieser zugeordnet (über den Antwortbezug, sonst über die Unterhaltung): Die gesendete E-Mail erhält den Status „Fehlgeschlagen“ mit dem Grund „Unzustellbar: …“, das Ticket eine interne Systemnotiz, und der Verfasser der Antwort sowie der Bearbeiter des Tickets werden benachrichtigt („E-Mail konnte nicht zugestellt werden“). Berichte über verzögerte oder erfolgte Zustellung sowie Lesebestätigungen lösen das nicht aus. Ein Bericht ohne zugehörige gesendete E-Mail wird nur aussortiert.

### 6.4 Antworten per E-Mail

- Der Versand ist nur für **öffentliche Antworten** möglich und muss je Antwort gewählt werden. Vorgeschlagen wird als Empfänger der Ansprechpartner des Tickets (ohne ihn der Absender der jüngsten Kunden-E-Mail), als CC die am Ticket gemerkten Adressen. Gesendet wird an genau die Empfänger, die der Mitarbeiter bestätigt: höchstens 10 unter „An“ und 20 unter „CC“, nie an das Support-Postfach selbst.
- Die E-Mail wird **zusammen mit der Antwort** gespeichert und unmittelbar danach vom Worker gesendet – in der Regel innerhalb weniger Sekunden. Zu jeder Antwort gehört der Stand ihres Versands: „Wartet auf Versand“, „Wird gesendet“, „Gesendet“ oder „Fehlgeschlagen“ mit Grund – ablesbar an der Antwort im Ticket und im E-Mail-Eingang unter „Ausgang“ (Abschnitt 11.2).
- Unter den Text setzt die Anwendung die **Signatur** des Postfachs (Verwaltung → E-Mail → Signatur), im Namen des Verfassers der Antwort:
  - **Platzhalter:** `{{agent.name}}`, `{{agent.title}}` (Position), `{{agent.phone}}`, `{{agent.mobile}}`, `{{agent.email}}`, `{{agent.contact}}` (Telefon, Mobil und E-Mail-Adresse in einer Zeile) und `{{logo}}`. Position, Telefon und Mobil stehen im Benutzerprofil (Verwaltung → Benutzer). Fehlt eine Angabe, entfällt die Stelle samt angrenzendem Trennzeichen – „{{agent.title}} | xperteer GmbH“ wird zu „xperteer GmbH“.
  - **Gestaltung:** Gespeichert und im Ticket angezeigt wird die Signatur als schlichter Text. Erst die ausgehende E-Mail erhält die feste Gestaltung (`modules/mail/signature-style.ts`): Schrift Segoe UI, Name in Dunkelblau, Links in Markenblau, das Logo an der Stelle von `{{logo}}`. Alles unter einem Absatz nur aus `---` erscheint nach einer kurzen blauen Linie klein und grau (Pflichtangaben der GmbH, rechtlicher Hinweis). Stile kommen nie aus dem gespeicherten Inhalt.
  - **Logo:** `public/brand/xperteer-logo-mail.png`, als eingebettetes Bild der E-Mail (`cid:`) – der Empfänger lädt nichts nach, und es erscheint nicht als Anhang. Fehlt die Datei, bleibt die Stelle leer.
  - **Vorlage:** „xperteer-Vorlage einsetzen“ füllt den Editor mit dem Aufbau der Unternehmenssignatur (deutsch bzw. englisch).
- **Anhänge** der Antwort gehen als Anhänge der E-Mail mit. In den Text eingebettete Bilder werden in der E-Mail durch ihren Alternativtext ersetzt. Ist die Summe der Anhänge größer als `MAIL_MAX_ATTACHMENTS_MB`, wird die Antwort mit einem klaren Hinweis nicht gespeichert – sie lässt sich dann ohne E-Mail oder mit weniger Anhängen senden.
- **Bisheriger Verlauf:** Unter der Signatur steht – grau abgesetzt und als Zitat – der bisherige **öffentliche** Verlauf des Tickets, neueste Nachricht zuerst, höchstens **5 Nachrichten** (Verfasser, Datum, Text; Anhänge nur mit Namen, sie werden nicht erneut gesendet; sehr lange Nachrichten gekürzt). So hat auch ein neu in CC Genommener den Zusammenhang, und E-Mail-Programme klappen das Zitat wie gewohnt ein. **Nie** enthalten sind interne Notizen, Weiterleitungen an Dritte samt deren Antworten und Systemnachrichten (Eingangsbestätigung, Umfrage). Abschaltbar unter „Verwaltung“ → „E-Mail“ → „Verlauf in Antworten“ (Standard: an); die Änderung steht im Protokoll.
- Die E-Mail wird als **Antwort auf die jüngste E-Mail des Tickets** gesendet, damit sie beim Empfänger im selben Verlauf erscheint; die erste E-Mail eines Tickets ist eine neue Nachricht.
- **Fehlversuche** wiederholt der Worker nach 1, 5, 15 und 60 Minuten. Nach dem fünften Fehlversuch – oder sofort, wenn Microsoft die Nachricht oder den Zugriff endgültig ablehnt (ungültiger Empfänger, fehlende Berechtigung, zu groß) – erhält die E-Mail den Status „Fehlgeschlagen“, und der Verfasser wird benachrichtigt („E-Mail konnte nicht gesendet werden“). Wer das Ticket bearbeiten darf, kann eine fehlgeschlagene E-Mail **erneut senden** – mit unveränderten Empfängern und unverändertem Inhalt.
- **Keine doppelten E-Mails:** Der Versand hält jeden Schritt fest, bevor der nächste beginnt. Nach einem Absturz prüft der Worker zuerst, was aus dem Entwurf im Postfach geworden ist, und sendet nur, wenn feststeht, dass noch nicht gesendet wurde. Lässt sich das nicht klären, sendet er im Zweifel **nicht** erneut, sondern meldet nach 15 Minuten einen Fehlschlag mit der Bitte, im Ordner „Gesendete Elemente“ nachzusehen.

#### Anrede

Das Antwortfenster einer öffentlichen Antwort beginnt mit der Anrede an den ersten Empfänger unter „An“, in dessen
Sprache. Darunter steht eine leere Zeile, die Schreibmarke steht dort. Ein- und ausschalten lässt sich das unter
Verwaltung → E-Mail → „Anrede in Antworten“; voreingestellt ist es an.

| Angaben beim Ansprechpartner | Anrede |
|---|---|
| frühere Antworten an ihn nennen seinen Namen | die häufigste davon, z. B. „Hallo Anna,“ (je Sprache) |
| Anrede Frau/Herr | „Guten Tag Frau Albrecht,“ / „Hello Ms Albright,“ |
| ohne Anrede, mit Vor- und Nachnamen | „Guten Tag Anna Albrecht,“ |
| sonst, auch bei Empfängern, die keine Ansprechpartner sind | „Guten Tag,“ / „Hello,“ |

- **Herkunft der Anrede:** Lexware Office liefert sie (Herr/Frau). Sie lässt sich auch beim Ansprechpartner pflegen.
  Lexware überschreibt eine gepflegte Anrede nur mit einer eigenen, nie mit einer leeren.
- **Aus früheren Antworten gelernt** (`src/modules/organizations/greeting-learning.ts`):
  - **Grundlage:** die ersten Zeilen der jüngsten 30 öffentlichen Antworten der Mitarbeiter in Tickets dieses
    Ansprechpartners. Es zählen nur Anreden, die seinen Vor- oder Nachnamen nennen. „Guten Tag,“ und Antworten an
    Kollegen im CC zählen nicht.
  - **Vorrang:** Die gelernte Anrede geht der aus Frau/Herr gebildeten vor, weil sie zeigt, wie man tatsächlich
    miteinander spricht, etwa per Du.
  - **Formular:** Im Formular des Ansprechpartners steht „Bisher angesprochen mit …“. Fehlt dort die Anrede, gibt es
    „Anrede „Frau“ übernehmen“.
  - **Gesammelt übernehmen:** Unter Verwaltung → E-Mail → „Anrede in Antworten“ → „Vorschläge aus früheren Antworten“
    stehen alle Ansprechpartner ohne Anrede mit Vorschlag (Antworten der letzten 2 Jahre). Man prüft sie und übernimmt
    sie gesammelt (Recht `customer.write`, Audit je Ansprechpartner). Automatisch gesetzt wird nichts.
- **Nur die Anrede gilt als leer:** Daraus entsteht kein Entwurf, man kann sie nicht senden, und es erscheint kein
  „schreibt …“.
- **Anrede wird angepasst:** Ändern sich Empfänger, Sprache oder Modus, bevor etwas geschrieben ist, folgt die Anrede.
  Eine interne Notiz beginnt leer.
- **Selbst gelöscht bleibt gelöscht:** Löscht der Mitarbeiter die Anrede, wird sie nicht erneut eingesetzt.
- **KI-Entwürfe:** Steht nur die Anrede im Editor, ersetzt ein KI-Entwurf sie. Dessen allgemeine Anrede („Guten Tag,“)
  wird dabei durch die persönliche ersetzt.

### 6.5 Was mit dem Postfach selbst geschieht

- **Gelesen wird nur der Ordner „Posteingang“.** Was eine Regel oder der Spamfilter in einen anderen Ordner legt (auch „Junk-E-Mail“), sieht die Anwendung nicht.
- **Eingegangene E-Mails werden nie gelöscht und nie verschoben.** Eine in ein Ticket übernommene E-Mail wird als gelesen markiert – als Hinweis für Menschen, die das Postfach in Outlook öffnen. Aussortierte und nicht zugeordnete E-Mails bleiben im Postfach unverändert.
- **Es werden nur E-Mails übernommen, die nach dem Stichtag eingegangen sind** (Abschnitt 5). Ältere bleiben unberührt.
- **Ausgehende E-Mails** legt die Anwendung als Entwurf im Postfach an und sendet diesen Entwurf; danach liegt die E-Mail in „Gesendete Elemente“. Bricht ein Versand ab, kann ein Entwurf zurückbleiben; er wird beim nächsten Versuch weiterverwendet. Gelöscht werden im Postfach ausschließlich eigene, nie gesendete Entwürfe und deren Anhänge: der Entwurf des Verbindungstests, ein überzähliger Entwurf, falls zwei Läufe dieselbe E-Mail gleichzeitig begonnen haben, und Anhänge an einem eigenen Entwurf, bevor die Anhänge der Antwort angefügt werden.
- Menschen dürfen das Postfach weiter in Outlook benutzen. Wird eine E-Mail dort gelöscht oder aus dem Posteingang verschoben, bevor die Anwendung sie abgeholt hat, wird sie nicht übernommen. Was Menschen direkt aus Outlook senden, erscheint nicht im Ticket.

### 6.6 Eingangsbestätigung

Ist sie eingeschaltet („Verwaltung“ → „E-Mail“ → „Eingangsbestätigung“, Abschnitt 11.5), erhält der Absender einer E-Mail automatisch eine kurze Bestätigung, sobald daraus ein **neues Ticket** entsteht. Sie nennt die Ticketnummer im Betreff (`AW: <Betreff> [SD-1042]`) und wird als Antwort auf seine E-Mail gesendet – antwortet der Kunde darauf, landet seine Nachricht im richtigen Ticket.

- **Wann:** nur wenn der E-Mail-Eingang das Ticket selbst angelegt hat, der Absender also einem Kunden zugeordnet ist (Abschnitt 6.1) – auch für ein Folgeticket zu einem geschlossenen Ticket.
- **Wann nicht:** bei Antworten auf bestehende Tickets; bei E-Mails unter „Nicht zugeordnet“, auch nicht, wenn ein Mitarbeiter sie später von Hand zuordnet; bei Tickets aus E-Mails, die ein Mitarbeiter an das Postfach weitergeleitet hat (Abschnitt 6.11) – es sei denn, „Auch bei von Mitarbeitern weitergeleiteten E-Mails senden“ ist eingeschaltet; dann geht sie an den ursprünglichen Absender; bei aussortierten Nachrichten (Abschnitt 6.3), auch nicht, wenn ein Mitarbeiter eine aussortierte Nachricht erneut verarbeiten lässt; solange die Anbindung pausiert ist.
- **Schutz vor E-Mail-Schleifen:** Je E-Mail-Adresse geht höchstens **eine Bestätigung in 60 Minuten** hinaus. Entsteht in dieser Zeit ein weiteres Ticket desselben Absenders, vermerkt eine interne Notiz im Ticket, dass keine Bestätigung gesendet wurde. Die Bestätigung trägt außerdem die Kopfzeile `X-Auto-Response-Suppress: All`, die Exchange und Outlook beim Empfänger bitten, keine Abwesenheitsnotiz zurückzuschicken. Ob die Kopfzeile auf diesem Weg (Microsoft Graph) tatsächlich in der gesendeten E-Mail steht, ist nicht gegen einen echten Mandanten geprüft; die beiden anderen Schutzmaßnahmen wirken unabhängig davon.
- **Empfänger** ist nur der Absender – nicht die Empfänger in „CC“ und nicht eine abweichende Antwortadresse (`Reply-To`).
- **Inhalt:** der in der Verwaltung hinterlegte Text mit den Platzhaltern `{{ticket.number}}` (Ticketnummer wie im Betreff, z. B. `SD-1042`), `{{ticket.subject}}` (Betreff des Tickets) und `{{contact.name}}` (Name des Ansprechpartners) sowie – als **Antwortzeit-Versprechen** – `{{sla.firstResponse}}` (Reaktionsfrist der SLA-Richtlinie des Tickets für seine Priorität, z. B. „4 Stunden“) und `{{sla.businessHours}}` (z. B. „Mo–Fr 8:00–17:00 Uhr“). Was zwischen `{{#sla}}` und `{{/sla}}` steht, entfällt bei Tickets ohne SLA ([AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 4). Die Signatur wird nicht angehängt; Gruß und Absender gehören in den Text. Unbekannte Platzhalter weist die Verwaltung beim Speichern zurück.
- **Im Ticket** steht sie als öffentliche Nachricht des Systems mit dem Vermerk **„Eingangsbestätigung · automatisch per E-Mail“** und dem Stand des Versands. Sie ist **keine Antwort**: Status, Bearbeiter, „Erste Antwort“ und die SLA-Fristen bleiben unverändert. Im Suchindex steht ihr Text nicht.
- **Fehlschläge** werden wiederholt wie bei Antworten (Abschnitt 6.4) und stehen unter „E-Mail-Eingang“ → „Ausgang“ mit dem Vermerk „Eingangsbestätigung“. Eine Benachrichtigung erhält nur der Bearbeiter des Tickets, falls es schon einen gibt.

**Erinnerungen durch Regeln** (z. B. „Wartet auf Kunde seit 3 Werktagen“) nutzen denselben Versandweg wie Antworten – mit Signatur, Betreff mit Ticketkennung und `X-Auto-Response-Suppress: All` –, gehen nur an den Ansprechpartner des Tickets und nur, wenn ein Administrator den E-Mail-Versand für genau diese Regel freigegeben hat. Im Verlauf stehen sie als „Automatisch gesendet (Regel „…“)“; Einzelheiten und Schutzregeln: [AUTOMATIONEN.md](AUTOMATIONEN.md), Abschnitt 4.

### 6.7 Weiterleitung an Dritte

Manche Anfragen muss jemand außerhalb des Kunden prüfen – etwa der Support eines Softwareherstellers. Dafür gibt es im Ticket „Weiterleiten“ (Kurzanleitung in Abschnitt 11.6).

- **Empfänger:** frei eingegeben oder aus den gespeicherten **Weiterleitungszielen** (z. B. „SAP Support“ → Adresse; Pflege durch Administratoren, Abschnitt 11.5). Höchstens 10 unter „An“ und 20 unter „CC“, nie das Support-Postfach. **Nie der Kunde:** Adressen von Ansprechpartnern des Kunden (auch deaktivierten) und Adressen aus seinen E-Mail-Domains werden abgelehnt – im Editor, im Dienst und in der Datenbank. Vorgeschlagen werden nur die Weiterleitungsziele und Empfänger früherer Weiterleitungen dieses Tickets; nichts wird automatisch eingetragen.
- **Inhalt:** der eigene Text (freiwillig), die Signatur des Postfachs, darunter die gewählten Nachrichten des Tickets als Zitat mit Kopf („Von“, „Gesendet“, „Betreff“) – vorausgewählt ist die erste Nachricht des Kunden. Zitieren lassen sich nur Kundennachrichten und öffentliche Antworten, nie interne Notizen. Eingebettete Bilder werden wie bei Antworten durch ihren Alternativtext ersetzt.
- **Anhänge:** wählbar aus den Anhängen dieses Tickets (nie aus anderen Tickets); zusammen höchstens `MAIL_MAX_ATTACHMENTS_MB`.
- **Betreff:** `WG: <Betreff des Tickets> [SD-1042]`. Die Kennung bleibt, damit die Antwort des Dritten ins Ticket findet. Die Weiterleitung beginnt einen eigenen E-Mail-Verlauf (keine Antwort auf eine E-Mail des Kunden).
- **Im Ticket** steht sie als **interner** Eintrag „Weitergeleitet an …“ (mit dem Namen des Weiterleitungsziels, sonst der Adresse) mit dem Stand des Versands, „E-Mail anzeigen“ und – bei Fehlschlag – „Erneut senden“. Versand, Wiederholungen und Fehlermeldungen laufen wie bei Antworten (Abschnitt 6.4).
- **Keine Antwort an den Kunden:** Erste Reaktion, SLA-Fristen, „letzte Antwort“ und Bearbeiter bleiben unverändert. Auf Wunsch („Status auf ‚Wartet auf Dritte‘ setzen“) wechselt das Ticket in den Status **„Wartet auf Dritte“**; dann ruht die Lösungsfrist wie bei „Wartet auf Kunde“.
- **Antwort des Dritten** (Zuordnung siehe Abschnitt 6.2): interne Nachricht „Antwort von … (Weiterleitung)“ mit Anhängen und „Original anzeigen“. Ein Ticket im Status „Wartet auf Dritte“ wird wieder „Offen“ (die Lösungsfrist läuft weiter); sonst ändert sich am Ticket nichts – keine Kundennachricht, keine Wiedereröffnung, keine Eingangsbestätigung. Auch geschlossene Tickets nehmen die Antwort auf (ohne Statusänderung). Benachrichtigt wird wie bei Kundenantworten der Bearbeiter, sonst alle Benutzer mit Zugriff auf den Kunden („Antwort auf Weiterleitung per E-Mail“).
- **Geschlossene Tickets** lassen sich nicht weiterleiten; ist die Anbindung nicht eingerichtet oder pausiert, auch nicht.
- **Protokoll:** `ticket.forward` mit Empfängern, Betreff und Zahl der Zitate und Anhänge – ohne den Text. Weiterleitungsziele: `forward_target.create`, `.update`, `.delete`.

### 6.8 Benachrichtigungen an Mitarbeiter und „Später senden“

- **Benachrichtigungen per E-Mail** an Mitarbeiter (wer sie unter „Mein Profil“ einschaltet) gehen ebenfalls aus diesem Postfach – mit `sendMail` in einem Schritt, ohne Entwurf, ohne Kopie in „Gesendete Elemente“ und ohne Bezug zu einem Ticket im Postfach. Die vorhandene Rolle `Application Mail.Send` genügt: Ihre Beschränkung betrifft das Absenderpostfach, nicht die Empfänger. Ist die Anbindung pausiert, gehen keine hinaus. Einzelheiten: [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md), Abschnitt 1.6.
- **„Später senden“:** Eine geplante Antwort wird erst zum gewählten Zeitpunkt zur Nachricht des Tickets und erst dann – wie jede Antwort (Abschnitt 6.4) – per E-Mail vorgemerkt und gesendet. Antwortet der Kunde vorher, wird sie angehalten ([BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md), Abschnitt 5).

### 6.9 Zufriedenheitsumfrage

Ist sie eingeschaltet („Verwaltung“ → „E-Mail“ → „Zufriedenheitsumfrage“, Standard: aus), erhält der Ansprechpartner eines **gelösten** Tickets eine kurze Umfrage – vorgemerkt vom Worker auf das Ereignis „Status → Gelöst“ hin, gesendet über denselben Weg wie Antworten (Abschnitt 6.4): als Antwort im E-Mail-Verlauf des Tickets, Betreff `Wie zufrieden waren Sie? – <Betreff> [SD-1042]`, mit Signatur (im Namen des Bearbeiters), Kopfzeile `X-Auto-Response-Suppress: All` und dem Hinweis „Diese E-Mail wurde automatisch gesendet“.

- **Bedingungen:** aktiver Ansprechpartner mit Adresse, Kunde nicht ausgenommen, Austausch mit dem Kunden im Ticket, höchstens eine Umfrage je Ticket und je Ansprechpartner eine in 14 Tagen (einstellbar), nicht im Papierkorb, Anbindung nicht pausiert.
- **Links:** drei Schaltflächen 😊/😐/☹️ auf die Seite `/umfrage/<Token>` des Kundenportals. Gespeichert ist in `MailMessage.bodyHtml` und in der Nachricht des Verlaufs nur ein Platzhalter; das signierte Token setzt erst der Versand ein. „Original anzeigen“ zeigt also keinen gültigen Link. Ein Aufruf des Links speichert nichts (Vorabrufe von Scannern); gespeichert wird erst „Bewertung senden“.
- **Im Ticket:** „Zufriedenheitsumfrage gesendet“ (öffentliche Nachricht des Systems, keine Antwort, nicht im Suchindex, nicht im Kundenportal); im Ausgang mit `survey: true`. Fehlschläge wie bei der Eingangsbestätigung.
- **Worker:** Weil der Worker die Links bildet, braucht er dieselbe `PORTAL_HOSTNAME` wie die Anwendung (bei Docker Compose und der Host-Installation ohnehin gemeinsam).

Einzelheiten, Datenschutz und Auswertung: [AUSWERTUNG.md](AUSWERTUNG.md), Abschnitt 2.

### 6.10 Sprachen (Deutsch/Englisch)

Kunden erhalten E-Mails auf **Deutsch oder Englisch**. Die Oberfläche der Mitarbeiter bleibt deutsch.

- **Sprache des Kunden:** am Ansprechpartner „Sprache“ (Deutsch, Englisch oder „Wie der Kunde“) und am Kunden „Sprache der Kundenkommunikation“ (Standard Deutsch). Maßgeblich ist die Sprache des Ansprechpartners, ohne eigene Angabe die des Kunden. Sie bestimmt auch die Sprache im Kundenportal ([PORTAL.md](PORTAL.md), Abschnitt 3). Ansprechpartner mit Englisch tragen in der Liste der Kundenseite „EN“.
- **Texte mit Sprachfassungen:** Antwortvorlagen, Signatur, Eingangsbestätigung und Zufriedenheitsumfrage haben eine Pflichtfassung auf Deutsch und eine **optionale englische Fassung** (Reiter „Deutsch | Englisch (optional)“ in der Verwaltung, Abschnitt 11.5). Fehlt die englische Fassung, gilt die deutsche.
- **Antworten:** Sprache der E-Mail ist die des ersten Empfängers unter „An“, der Ansprechpartner des Kunden ist – sonst die des Ansprechpartners des Tickets. Ihr folgen das Betreff-Präfix (`AW:` bzw. `RE:`), die Signatur (englische Fassung, sonst deutsch) und der Hinweis auf das Kundenportal. Den Text schreibt der Mitarbeiter selbst; das Menü „Vorlage“ fügt die Fassung in der Sprache der E-Mail ein (in der Liste mit „EN“ bzw. „DE“ gekennzeichnet). Der Editor zeigt die Sprache neben dem Betreff („Englisch“) und – wenn die jüngste Nachricht des Kunden vermutlich in der anderen Sprache geschrieben ist – einen Hinweis mit „Ansprechpartner auf Englisch stellen“. Die Erkennung ist eine einfache Heuristik über häufige Wörter; sie ändert nie selbst etwas.
- **Automatische E-Mails** (Eingangsbestätigung, Zufriedenheitsumfrage, Erinnerung einer Regel): die Fassung in der Sprache des Ansprechpartners. Ist sie englisch, ist es die ganze E-Mail – Betreff-Präfix `RE:`, „How satisfied were you? – …“, Bewertungslinks „Satisfied / Neutral / Dissatisfied“, der Hinweis „This email was sent automatically …“ und das Antwortzeit-Versprechen („4 hours“, „Mon–Fri 8:00–17:00“). Ohne englische Fassung geht die **ganze** E-Mail auf Deutsch hinaus (auch Präfix und Hinweise) – nie halb deutsch, halb englisch. Im Audit-Log stehen `mail.acknowledge` und `survey.send` mit `language`.
- **Weiterleitungen an Dritte** folgen der Sprache des Kunden des Tickets: `WG:` bzw. `FW:` im Betreff, Zitatkopf „Von/Gesendet/Betreff“ bzw. „From/Sent/Subject“, Signatur.
- **Eingehende E-Mails** werden nicht übersetzt. Auch die Zuordnung (Präfixe beim Lesen, Ticketkennung) erkennt deutsche wie englische Präfixe (`AW`, `RE`, `WG`, `FW`, `Fwd`, `Weitergeleitet` …). Den Kopf weitergeleiteter Nachrichten (Abschnitt 6.11) liest sie ebenfalls auf Deutsch und Englisch („Von/Gesendet/An/Betreff“ bzw. „From/Sent/To/Subject“, „Datum/Date“, „Weitergeleitete Nachricht/Forwarded message“, „Anfang der weitergeleiteten Nachricht/Begin forwarded message“).

### 6.11 Von Mitarbeitern weitergeleitete E-Mails

Schreibt ein Kunde einem Mitarbeiter direkt, kann dieser die E-Mail einfach an das Support-Postfach **weiterleiten** (in Outlook „Weiterleiten“, nicht „Als Anlage weiterleiten“). Der ServiceDesk ordnet sie dann dem **ursprünglichen Absender** zu – so, als hätte der Kunde selbst an den Support geschrieben.

**Wann eine E-Mail als Weiterleitung eines Mitarbeiters gilt** – alle Bedingungen zusammen:

1. **Absender ist ein aktiver Benutzer des ServiceDesk:** Die Absenderadresse ist genau die E-Mail-Adresse eines aktiven Benutzers (ohne Rücksicht auf Groß-/Kleinschreibung). Weitere Adressen, Aliasse oder Domains der Mitarbeiter zählen bewusst nicht.
2. **Der Absender ist von Exchange bestätigt** (siehe „Vertrauensmodell“ unten). Ist er es nicht, gibt es keine Sonderbehandlung.
3. **Die E-Mail ist eine Weiterleitung:** Ihr Text enthält den Kopf der weitergeleiteten Nachricht, und entweder beginnt der Betreff mit einem Weiterleitungspräfix (`WG:`, `Fwd:`, `FW:`, `TR:`, `Weitergeleitet:`; eine Kennung in eckigen Klammern davor zählt nicht) oder der Kopf trägt eine eindeutige Weiterleitungszeile (Gmail „Forwarded message“/„Weitergeleitete Nachricht“, Apple Mail „Begin forwarded message:“/„Anfang der weitergeleiteten Nachricht:“, Thunderbird). Ein bloß zitierter Verlauf unter einer Antwort („AW: …“ mit „-----Ursprüngliche Nachricht-----“) ist keine Weiterleitung.

Erkannt wird der Kopf so, wie Outlook (Desktop, im Web und das neue Outlook), Gmail, Apple Mail und Thunderbird ihn auf Deutsch und Englisch schreiben – als HTML und als reiner Text: eine Zeile „Von:“/„From:“ mit Adresse (`Name <adresse>`, `Name [mailto:adresse]` oder bloße Adresse) und mindestens „Gesendet:“/„Sent:“/„Datum:“/„Date:“ oder „Betreff:“/„Subject:“, wahlweise nach einer Trennzeile (`-----Ursprüngliche Nachricht-----`, `-----Original Message-----`, Linie aus Unterstrichen). **Maßgeblich ist der erste (äußerste) Kopf**: Was darüber steht, ist der eigene Text des Mitarbeiters; was darunter steht, ist die ursprüngliche Nachricht – auch wenn sie ihrerseits weitere Weiterleitungen oder Zitate enthält.

**Was dann geschieht:**

- **Zuordnung** nach den üblichen Regeln (Abschnitt 6.1) – mit der Adresse des ursprünglichen Absenders: Ansprechpartner, sonst Kundendomain (der Absender wird als Ansprechpartner angelegt; im Audit-Log mit der Quelle „E-Mail (weitergeleitet)“), sonst „Nicht zugeordnet“.
- **Neues Ticket:** Betreff der ursprünglichen Nachricht (ohne Präfixe), Kanal „E-Mail“, der ursprüngliche Absender als Ansprechpartner. **Erste Nachricht** ist der Text des ursprünglichen Absenders als **Kundennachricht** seines Ansprechpartners – mit dem Vermerk „per Weiterleitung von <Mitarbeiter> übernommen; ursprünglich gesendet am …“ (Datum so, wie es im Kopf stand). Die **Anhänge** der Weiterleitung gehören zu dieser Kundennachricht. Der **eigene Text des Mitarbeiters** steht – falls vorhanden – als **interne Notiz** von ihm direkt danach. „Erstellt von“ ist der Mitarbeiter; das Audit-Log vermerkt die Übernahme als „Weiterleitung eines Mitarbeiters übernommen“ (`mail.forward_import`) mit dem ursprünglichen Absender, Datum, Betreff und dem Ergebnis der Absenderprüfung. „Original anzeigen“ zeigt die vollständige Weiterleitung.
- **Antworten** aus dem Ticket gehen an den Ansprechpartner, also an den ursprünglichen Absender – nie an den Mitarbeiter. Er wird nicht in CC übernommen und nicht als Empfänger vorgeschlagen; die CC-Empfänger der Weiterleitung werden nicht übernommen. Die erste Antwort beginnt beim Kunden einen neuen E-Mail-Verlauf (keine Antwort auf die Weiterleitung, die der Kunde nie gesehen hat).
- **Eingangsbestätigung:** standardmäßig **nicht** – der Kunde hat ja nicht an den Support geschrieben. Wer das möchte, schaltet unter „Verwaltung“ → „E-Mail“ → „Eingangsbestätigung“ zusätzlich **„Auch bei von Mitarbeitern weitergeleiteten E-Mails senden“** ein; dann geht sie (bei eingeschalteter Eingangsbestätigung) an den ursprünglichen Absender.
- **Benachrichtigungen** wie bei jedem neuen Ticket per E-Mail („Neues Ticket per E-Mail“, mit dem Zusatz „weitergeleitet von …“) – nur nicht an den Mitarbeiter, der weitergeleitet hat.
- **Regeln** mit dem Auslöser „Ticket erstellt“ ([AUTOMATIONEN.md](AUTOMATIONEN.md)) wirken wie bei jedem Ticket aus einer E-Mail: Kanal „E-Mail“, „E-Mail des Ansprechpartners“ ist die des ursprünglichen Absenders, „Nachrichtentext“ sein Text.
- **Ticketkennung im Betreff** (z. B. `WG: AW: Druckproblem [SD-1042]`) eines Tickets, auf das der Mitarbeiter Zugriff hat: Gehört der ursprüngliche Absender zum Kunden dieses Tickets, wird sein Text zur **Kundennachricht** im Ticket (ein geschlossenes Ticket erhält wie üblich ein Folgeticket); der eigene Text des Mitarbeiters folgt als interne Notiz. Gehört er nicht dazu, steht die **ganze Weiterleitung als interne Notiz** des Mitarbeiters im Ticket (mit den Anhängen) – keine Kundennachricht, kein neuer Ansprechpartner, keine Benachrichtigung. Bei geschlossenen Tickets anderer Kunden zählt die Kennung nicht. Antwortbezug (`In-Reply-To`) und Exchange-Unterhaltung der Weiterleitung zählen nicht: Sie gehören zum Verlauf des Mitarbeiters.
- **Auf Kunden beschränkte Mitarbeiter** legen über Weiterleitungen nichts für Kunden an, die sie nicht sehen dürfen: Die E-Mail landet unter „Nicht zugeordnet“ („… hat keinen Zugriff auf den Kunden dieses Absenders“).

**Ursprünglicher Absender unbekannt:** Die E-Mail steht unter „Nicht zugeordnet“ („Von <Mitarbeiter> weitergeleitete E-Mail von <Adresse>: …“). Liste und Ansicht zeigen den erkannten ursprünglichen Absender; „Kunde zuordnen“ schlägt die zu ihm passenden Kunden vor und belegt ihn als neuen Ansprechpartner vor (Name und Adresse aus dem Kopf). Beim Zuordnen gilt das Obige – Kundennachricht des ursprünglichen Absenders, interne Notiz des Mitarbeiters, keine Eingangsbestätigung; angelegt von dem, der zuordnet.

**Keine Sonderbehandlung** – die E-Mail wird wie jede andere verarbeitet (meist „Nicht zugeordnet“, denn Mitarbeiter sind keine Ansprechpartner) –, wenn der Absender nicht bestätigt ist, im Kopf keine gültige Adresse steht (z. B. nur ein Name), die weitergeleitete Nachricht vom Support-Postfach selbst oder von einem anderen Mitarbeiter stammt, oder wenn ein Kunde (kein Mitarbeiter) weiterleitet. Unter „Nicht zugeordnet“ nennt die Ansicht dann den erkannten Absender und den Grund, warum er nicht übernommen wurde (z. B. „Absender nicht bestätigt: von außerhalb des Mandanten, dmarc=fail“); zugeordnet wird von Hand nach dem tatsächlichen Absender.

**Als Anhang weitergeleitete E-Mails** (Outlook „Als Anlage weiterleiten“, `.eml`/`message/rfc822`) werden nicht ausgewertet; wie bisher bleiben angehängte Outlook-Elemente mit einem Hinweis im Postfach (Abschnitt 7).

**Vertrauensmodell.** Die Absenderadresse einer E-Mail (`From`) lässt sich beliebig fälschen. Ohne Prüfung könnte ein Fremder eine E-Mail „von einem Mitarbeiter“ schicken, in deren Text „Von: Kunde“ steht – und so im Namen beliebiger Kunden Tickets anlegen, Ansprechpartner erzeugen oder Kundennachrichten in fremde Tickets schreiben. Deshalb gilt die Sonderbehandlung nur, wenn Exchange Online den Absender bestätigt hat – eine dieser Bedingungen:

1. **Im eigenen Mandanten angemeldet gesendet:** Jede Kopfzeile `X-MS-Exchange-Organization-AuthAs` lautet `Internal`. Exchange entfernt Kopfzeilen `X-MS-Exchange-Organization-*`, die aus dem Internet ankommen („Header-Firewall“), und setzt eigene (`Anonymous`); von außen lassen sie sich nicht fälschen. Das ist der Normalfall für Mitarbeiter mit Postfach im selben Microsoft-365-Mandanten.
2. **DMARC bestanden:** Mindestens eine Kopfzeile `Authentication-Results` meldet `dmarc=pass` für genau die Domain der Absenderadresse (`header.from`), und keine meldet einen anderen DMARC-Befund oder `compauth=fail`. Weil alle diese Kopfzeilen zählen, hilft es einem Fälscher nicht, eine eigene „pass“-Zeile mitzuschicken: Exchange stellt seinen eigenen Befund dazu. Dieser Weg greift z. B., wenn Mitarbeiter von einem anderen, per DKIM/SPF berechtigten System senden.

Alles andere – keine dieser Kopfzeilen, `Anonymous` ohne bestandene DMARC-Prüfung, `dmarc=none` (die Domain hat keinen DMARC-Eintrag) oder `fail` – gilt als **nicht bestätigt**. Hinweise für den Betrieb:

- Die Prüfung verlässt sich darauf, dass Microsoft Graph die Kopfzeilen der Nachricht (`internetMessageHeaders`) samt der von Exchange gesetzten liefert. Gegen einen echten Mandanten ist das nicht geprüft (Abschnitt „Stand der Prüfung“). Werden Weiterleitungen echter Mitarbeiter als „nicht bestätigt“ gemeldet, unter „Original anzeigen“ bzw. im Postfach die Kopfzeilen der E-Mail ansehen; die Begründung steht in der Liste „Nicht zugeordnet“. Für den DMARC-Weg braucht die Domain der Mitarbeiter einen DMARC-Eintrag.
- Wer das Konto eines Mitarbeiters übernimmt, kann auch so Tickets anlegen – wie über die Oberfläche. Die Übernahme steht mit dem Mitarbeiter im Audit-Log.
- Der Text der Weiterleitung (Kopf, Absender, Datum, Betreff, Inhalt) bleibt nicht vertrauenswürdig: Adressen werden geprüft, Werte gekürzt, HTML wie jede eingehende E-Mail bereinigt (Abschnitt 8). Ein bestätigter Mitarbeiter kann so allerdings Kundennachrichten im Namen beliebiger Absender anlegen – so viel, wie er auch von Hand erfassen dürfte (Kundennachricht, Ansprechpartner anlegen).

## 7. Grenzen

| Grenze | Wert | Folge beim Überschreiten |
|---|---|---|
| Abstand des Abrufs | 60 s (einstellbar, 30–3600) | – |
| Arbeit je Abruf | etwa 50 Sekunden bzw. 2000 Einträge | der Rest folgt im nächsten Abruf |
| Größe eines eingehenden Anhangs | `MAX_UPLOAD_MB`, Standard 25 MB | Der Anhang wird nicht übernommen; in der Nachricht steht ein sichtbarer Hinweis mit Name und Größe. Die Datei liegt weiter im Postfach |
| Anhänge je eingehender E-Mail | 30 | Die übrigen werden nicht übernommen (Hinweis in der Nachricht) |
| Arten von Anhängen | nur Dateien | Angehängte Outlook-Elemente (als Anlage weitergeleitete E-Mails, Termine) und Verknüpfungen zu Cloud-Dateien werden nicht übernommen (Hinweis in der Nachricht); ihr Inhalt wird auch nicht als Weiterleitung ausgewertet (Abschnitt 6.11) |
| Text einer eingehenden E-Mail | 150 000 Zeichen in der Ticketnachricht, 1 000 000 Zeichen im gespeicherten Original; verarbeitet werden höchstens die ersten 2 000 000 Zeichen des Rohinhalts | Der Text wird gekürzt, mit sichtbarem Hinweis; vollständig liegt die E-Mail im Postfach |
| Sehr große oder ungewöhnlich aufgebaute E-Mails | Abruf einer Nachricht bis 30 MB (ohne Anhänge, die getrennt geladen werden); sehr tief verschachteltes HTML | Über 30 MB wird die E-Mail ohne ihren Text übernommen, tief verschachteltes HTML ohne Formatierung – jeweils mit sichtbarem Hinweis |
| Empfänger einer Antwort oder Weiterleitung | 10 unter „An“, 20 unter „CC“ | Die Antwort bzw. Weiterleitung wird mit Hinweis abgelehnt |
| Anhänge einer ausgehenden E-Mail | zusammen `MAIL_MAX_ATTACHMENTS_MB`, Standard 20 MB | Die Antwort bzw. Weiterleitung wird mit Hinweis abgelehnt |
| Versandversuche | 5 (Wartezeiten 1, 5, 15, 60 Minuten) | Status „Fehlgeschlagen“, Benachrichtigung an den Verfasser |
| Verarbeitungsversuche einer eingehenden E-Mail | 5 (Wartezeiten 2, 10, 30, 120 Minuten) | Status „Fehlgeschlagen“ in der Liste der nicht verarbeiteten E-Mails, Benachrichtigung „E-Mail konnte nicht verarbeitet werden“ |
| Betreff | 250 Zeichen | wird gekürzt |
| Signatur | 20 000 Zeichen | – |

Dazu kommen die Grenzen von Exchange Online für das Postfach selbst. Microsoft nennt unter anderem: 35 MB je gesendeter Nachricht (Standard, vom Administrator änderbar), 30 Nachrichten je Minute und 10 000 Empfänger je Tag. Für einen Support mit zwei Mitarbeitern sind sie weit entfernt.

## 8. Sicherheit und Datenschutz

- **Zugriff:** Bei Weg A (Abschnitt 3) kann die App-Registrierung ausschließlich auf das Support-Postfach zugreifen – nicht auf die Postfächer der Mitarbeiter. Der Zugriff lässt sich in Exchange jederzeit entziehen (Abschnitt 10).
- **Zugangsdaten:** Clientschlüssel kommen nur über Umgebungsvariablen; sie stehen weder im Code noch in der Datenbank. Zugriffstoken hält die Anwendung nur im Arbeitsspeicher. Protokolle schwärzen Token und Schlüssel.
- **Inhalte eingehender E-Mails sind nicht vertrauenswürdig** und werden so behandelt:
  - HTML wird auf eine kleine Positivliste einfacher Textformatierung reduziert. Skripte, Formulare, eingebettete Seiten und sämtliche Formatvorlagen entfallen.
  - **Es werden keine Inhalte aus dem Internet nachgeladen.** Bilder mit fremder Adresse – auch Zählpixel – werden entfernt und, falls vorhanden, durch ihren Alternativtext ersetzt. Angezeigt werden nur Bilder, die der E-Mail als Datei beilagen und im Text verwendet sind (PNG, JPEG, GIF, WebP); sie werden wie jeder Anhang über die angemeldete Anwendung ausgeliefert.
  - Links öffnen in einem neuen Tab und geben weder Herkunft noch Fensterbezug weiter. Erlaubt sind nur vollständige Adressen mit `http`, `https`, `mailto` oder `tel`; Links ohne Protokoll, die auf die Anwendung selbst zeigen würden, entfallen.
  - Anhänge durchlaufen dieselbe Verarbeitung wie hochgeladene Dateien: Der Typ wird aus dem Inhalt bestimmt (nicht aus Name oder Angabe des Absenders), Namen werden bereinigt, Dateien grundsätzlich als Download ausgeliefert. Einen Virenscan gibt es nicht (siehe [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 4).
  - Kopfzeilen und Betreff entscheiden nur darüber, ob und wohin eine Nachricht einsortiert wird – nach den Regeln aus Abschnitt 6, nie über Berechtigungen.
- **Kundentrennung:** Eine E-Mail gehört zum Kunden ihres Tickets; die Datenbank erzwingt das. E-Mails ohne Ticket sehen nur Benutzer, die alle Kunden sehen dürfen.
- **Was gespeichert wird:** Zu jeder verarbeiteten E-Mail – auch zu aussortierten und nicht zugeordneten – speichert die Anwendung in ihrer Datenbank Absender, Empfänger, Betreff, Zeitpunkt, den bereinigten Text und eine Auswahl technischer Kopfzeilen (bei Weiterleitungen von Mitarbeitern zusätzlich den erkannten ursprünglichen Absender mit Datum, Betreff und dem Ergebnis der Absenderprüfung); Anhänge übernommener E-Mails liegen in der Dateiablage. Die ursprüngliche E-Mail im Rohformat wird nicht gespeichert; sie bleibt im Postfach.
- **Wo die Daten liegen:** in der Datenbank und Dateiablage der Anwendung (bei den Azure-Skripten standardmäßig in Frankfurt) und im Postfach bei Exchange Online, am Datenstandort Ihres Microsoft-365-Mandanten. Die Anwendung überträgt E-Mail-Inhalte an niemanden außer an Microsoft Graph.
- **Aufbewahrung:** E-Mails gehören zu den Daten ihres Tickets und werden wie diese aufbewahrt – auch beim Löschen: Wird ein Ticket endgültig gelöscht (aus dem Papierkorb, siehe [ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 11), verschwinden seine ausgehenden E-Mails ganz; von eingegangenen bleiben nur Graph-ID, Message-ID, Absenderadresse und Eingangszeit (`purgedAt`), damit der Abruf sie wiedererkennt und nicht erneut zum Ticket macht – Betreff, Text, Empfänger, Kopfzeilen und die Angaben zu einer Weiterleitung sind entfernt. Diese Reste erscheinen nirgends und lassen sich nicht erneut verarbeiten. Eine weitere automatische Löschung gibt es nicht – auch nicht für aussortierte und nicht zugeordnete E-Mails. Das in [OPERATIONS.md](OPERATIONS.md), Abschnitt 8, geforderte Löschkonzept muss E-Mails einschließen. Für das Postfach selbst gelten die Aufbewahrungsregeln Ihres Mandanten.
- **Zustellberichte lassen sich nicht auf Echtheit prüfen.** Wer die Kennung (Message-ID) einer gesendeten E-Mail kennt – in der Regel nur deren Empfänger –, kann sie mit einem nachgemachten Bericht als „nicht zugestellt“ kennzeichnen lassen. Die Folge sind eine interne Notiz und eine Benachrichtigung; sonst ändert sich am Ticket nichts.
- **Viele unbekannte Absender:** Jede nicht zugeordnete E-Mail erzeugt eine Benachrichtigung für alle Benutzer, die alle Kunden sehen dürfen. Eine Obergrenze gibt es nicht; Werbung und Spam sollte deshalb schon der Schutz von Exchange Online abfangen.
- **Weiterleitungen von Mitarbeitern** werden nur mit von Exchange bestätigtem Absender dem ursprünglichen Absender zugeordnet (Vertrauensmodell in Abschnitt 6.11) – ein gefälschter Mitarbeiter-Absender führt nie zu Tickets im Namen von Kunden.
- **Nachvollziehbarkeit:** Im Audit-Log stehen die Übernahme jeder E-Mail (bei Weiterleitungen von Mitarbeitern zusätzlich `mail.forward_import` mit dem ursprünglichen Absender), Zuordnen, Aussortieren, erneutes Verarbeiten und erneutes Senden, fehlgeschlagene Zustellungen, Änderungen an den Einstellungen des Postfachs, jeder Verbindungstest, bei jeder versendeten Antwort ihre Empfänger, jede Weiterleitung an Dritte (`ticket.forward`, Empfänger ohne Text) und Änderungen an den Weiterleitungszielen.

## 9. Überwachung und Fehlerbehebung

**Wo nachsehen**

| Ort | Was dort steht |
|---|---|
| Zustand des Postfachs unter „Verwaltung“ → „E-Mail“ | „Aktiv“ oder „Pausiert“, letzter vollständiger Abruf, letzter Fehler des Abrufs im Wortlaut, Zahl der nicht zugeordneten, nicht verarbeiteten, wartenden und fehlgeschlagenen E-Mails |
| Benachrichtigungen | „E-Mail ohne Kundenzuordnung“, „E-Mail konnte nicht verarbeitet werden“, „E-Mail konnte nicht gesendet werden“, „E-Mail konnte nicht zugestellt werden“, „Antwort auf Weiterleitung per E-Mail“ |
| `sudo servicedesk-status` (Host) | Zeile „E-Mail“: Postfach, verwendete App-Registrierung, Abstand des Abrufs. Zeile „E-Mail-Abruf“: letzter vollständiger Abruf oder der letzte Fehler. Microsoft Graph wird dabei nicht aufgerufen |
| Protokoll des Workers | Host: `sudo journalctl -u servicedesk-worker`. Azure: `infra/azure/servicedesk-vm.sh logs worker` bzw. `infra/azure/servicedesk-azure.sh logs worker`. Docker Compose: `docker compose logs worker` |

Im Protokoll des Workers (JSON-Zeilen) steht beim Start „E-Mail-Anbindung aktiv“ mit Postfach und Stichtag – oder „E-Mail-Anbindung ausgeschaltet“. Läufe der Jobs `mail.sync` und `mail.send`, in denen etwas geschah, erscheinen als „Job ausgeführt“ mit Zählern (z. B. neue Tickets, Antworten, gesendete E-Mails); Läufe ohne Arbeit nur mit `LOG_LEVEL=debug`. Störungen heißen „Synchronisation des Postfachs fehlgeschlagen“, „E-Mail konnte nicht verarbeitet werden“ und „E-Mail-Versand fehlgeschlagen“, jeweils mit dem Grund im Feld `err`.

Die Health-Abfrage `/api/health` hängt nicht von der E-Mail-Anbindung ab: Eine Störung bei Microsoft macht die Anwendung nicht „ungesund“ und löst keinen Neustart aus. Wer überwacht, sollte deshalb zusätzlich auf den letzten Fehler des Abrufs achten.

**Regelmäßig prüfen:** die Liste „Nicht zugeordnet“ (täglich – dort warten echte Anfragen unbekannter Absender), fehlgeschlagene E-Mails und den **Ablauf des Clientschlüssels**. Läuft er ab, scheitern Abruf und Versand mit „Anmeldung … fehlgeschlagen (invalid_client)“. Der von den Azure-Skripten erzeugte Schlüssel der Anmeldung gilt ein Jahr und wird mit `SD_ROTATE_SECRETS=1 … deploy` erneuert; den Schlüssel einer eigenen App-Registrierung für das Postfach erneuern Sie in Entra ID selbst und tragen ihn als `MAIL_GRAPH_CLIENT_SECRET` bzw. `SD_MAIL_GRAPH_CLIENT_SECRET` neu ein.

**Meldungen und Abhilfe**

| Meldung bzw. Symptom | Ursache und Abhilfe |
|---|---|
| „Die Anmeldung der App-Registrierung bei Microsoft ist fehlgeschlagen (invalid_client)“ | Clientschlüssel falsch oder abgelaufen. Schlüssel erneuern (siehe oben) und Einstellungen anwenden |
| „… fehlgeschlagen (unauthorized_client)“ oder „(invalid_request)“ | Mandant oder Anwendungs-ID stimmen nicht: `ENTRA_TENANT_ID`/`ENTRA_CLIENT_ID` bzw. `MAIL_GRAPH_TENANT_ID`/`MAIL_GRAPH_CLIENT_ID` prüfen |
| „Microsoft Graph hat das Zugriffstoken abgelehnt (401)“ | Die Anwendung hat bereits ein frisches Token versucht. App-Registrierung prüfen (gelöscht, deaktiviert, anderer Mandant) |
| „Die App-Registrierung hat keinen Zugriff auf das Postfach … (403)“ | Die Berechtigung fehlt, wirkt noch nicht (bis zu zwei Stunden nach dem Erteilen) oder der Bereich enthält das Postfach nicht. Prüfung aus Abschnitt 3.3 ausführen. Der Abruf versucht es von selbst weiter; E-Mails, deren Versand daran scheiterte, sind „Fehlgeschlagen“ und müssen nach der Korrektur einzeln erneut gesendet werden |
| „Das Postfach … wurde nicht gefunden oder ist für die App-Registrierung nicht erreichbar (404)“ | Adresse in `MAIL_MAILBOX` falsch, Postfach gelöscht, oder sein Anmeldename weicht von der Adresse ab (Abschnitt 3.5) |
| „Die Nachricht ist im Postfach … nicht (mehr) vorhanden (404)“ | Die E-Mail wurde im Postfach endgültig gelöscht. Eine noch nicht übernommene E-Mail lässt sich dann nicht mehr verarbeiten |
| „Microsoft Graph drosselt die Anfragen (429)“ | Die Anwendung wartet die von Microsoft genannte Zeit ab und wiederholt. Tritt es dauerhaft auf: `MAIL_SYNC_INTERVAL_SECONDS` erhöhen und prüfen, ob weitere Programme dasselbe Postfach abfragen |
| „Microsoft Graph ist vorübergehend nicht verfügbar (500, 502, 503, 504)“ | Störung bei Microsoft; wird von selbst wiederholt. Nichts geht verloren: Der Abruf setzt dort fort, wo er stand |
| „Microsoft Graph ist nicht erreichbar (…)“ oder „Die Microsoft-Anmeldung ist nicht erreichbar (…)“ | Der Host erreicht `graph.microsoft.com` bzw. `login.microsoftonline.com` nicht: Namensauflösung, Firewall oder Proxy für ausgehende Verbindungen prüfen |
| „Microsoft Graph hat die Anfrage abgelehnt (400 …)“ beim Versand | Meist ein von Exchange nicht akzeptierter Empfänger. Die E-Mail ist „Fehlgeschlagen“; mit berichtigten Empfängern als neue Antwort senden |
| „… als zu groß abgelehnt (413)“ | Die Anhänge überschreiten die Grenze des Postfachs. `MAIL_MAX_ATTACHMENTS_MB` senken oder die Grenze in Exchange anheben |
| „Der Versand wurde angefordert, die Nachricht ist im Postfach aber nicht auffindbar …“ | Der Ausgang des Sendens ließ sich nicht klären (Abschnitt 6.4). In „Gesendete Elemente“ nachsehen und nur dann erneut senden, wenn die E-Mail dort fehlt |
| „Das Postfach, über das diese E-Mail gesendet werden sollte, ist nicht mehr angebunden“ | `MAIL_MAILBOX` wurde auf ein anderes Postfach umgestellt, während E-Mails auf den Versand warteten |
| Beim Antworten: „Die E-Mail-Anbindung ist nicht eingerichtet“ | `MAIL_MAILBOX` ist nicht (mehr) gesetzt – häufig nach einem Lauf mit `--config` bzw. `deploy` ohne die Angabe (Abschnitt 5) |
| Beim Antworten: „Die E-Mail-Anbindung ist pausiert“ | Ein Administrator hat sie in der Anwendung angehalten (Abschnitt 10) |
| Eine E-Mail liegt im Postfach, aber es gibt kein Ticket | Der Reihe nach prüfen: Liegt sie im Posteingang (nicht in „Junk-E-Mail“ oder einem Unterordner)? Ging sie nach dem Stichtag ein? Steht sie unter „Nicht zugeordnet“, „Aussortiert“ oder „Fehlgeschlagen“? Meldet der Zustand des Postfachs einen Fehler des Abrufs? Läuft der Worker? |
| Die Antwort eines Kunden wird ein neues Ticket statt einer Nachricht im alten | Sein E-Mail-Programm hat weder Antwortbezug noch Ticketkennung erhalten, oder der Absender gehört nicht zum Kunden des Tickets (Abschnitt 6.2). Tickets desselben Kunden lassen sich zusammenführen |
| Die Anwendung startet nach einer Änderung nicht, das Protokoll nennt `MAIL_…` | Nur bei von Hand gepflegten Einstellungen (Docker Compose): ungültige Adresse, ungültiges Kürzel oder unvollständige Zugangsdaten. Die Skripte fangen das vorab ab |
| `SERVICEDESK_NEED_MAIL_CLIENT_SECRET` bzw. „Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen“ | Für die angegebene eigene App-Registrierung des Postfachs ist kein Clientschlüssel hinterlegt: Schlüssel einmal mitgeben (Abschnitt 4) |

## 10. Pausieren, Ausschalten, Wiederherstellen

**Pausieren** (vorübergehend, in der Anwendung): Administratoren können die Anbindung unter „Verwaltung“ → „E-Mail“ mit „Anbindung pausieren“ anhalten und mit „Anbindung fortsetzen“ wieder aufnehmen. Dann wird nichts abgerufen und nichts gesendet; bereits vorgemerkte E-Mails bleiben liegen, und der Versand neuer Antworten per E-Mail wird mit einem Hinweis abgelehnt. Nach dem Fortsetzen holt der Worker nach, was inzwischen im Posteingang eingegangen ist, und sendet die wartenden E-Mails.

**Ausschalten** (über die Einstellungen): die Angabe des Postfachs entfernen und die Einstellungen anwenden.

| Betriebsart | Vorgehen |
|---|---|
| Host ohne Docker | Zeile `MAIL_MAILBOX=…` aus der Konfigurationsdatei entfernen, dann `sudo infra/host/install.sh --config …` |
| Azure | `SD_MAIL_MAILBOX` aus `settings.env` entfernen, dann `deploy` |
| Docker Compose | `MAIL_MAILBOX=` in `.env` leeren, dann `docker compose up -d` |

Danach ruft die Anwendung Microsoft Graph nicht mehr auf; die Jobs `mail.sync` und `mail.send` tun nichts. Bereits übernommene E-Mails bleiben in ihren Tickets lesbar, das Postfach bleibt unverändert. Zu beachten:

- **Wartende E-Mails vorher klären.** E-Mails mit dem Status „Wartet auf Versand“ bleiben vorgemerkt und würden gesendet, sobald dasselbe Postfach später wieder eingeschaltet wird.
- **Wiedereinschalten desselben Postfachs** setzt den Abruf dort fort, wo er stand: E-Mails, die in der Zwischenzeit eingegangen sind und noch im Posteingang liegen, werden nachträglich übernommen. Der Stichtag bleibt der ursprüngliche.
- **Umstellen auf ein anderes Postfach** beginnt für dieses mit einem neuen Stichtag. E-Mails, die noch über das bisherige Postfach gesendet werden sollten, werden als fehlgeschlagen gemeldet.
- Bei Container Apps bleibt ein zuvor hinterlegtes Geheimnis `mail-graph-client-secret` möglicherweise in der Definition der Apps gespeichert, auch wenn es nicht mehr verwendet wird (gegen Azure nicht geprüft). Entfernen: `az containerapp secret remove -g <gruppe> -n sd-app --secret-names mail-graph-client-secret` und ebenso für `sd-worker`.

**Nach einer Wiederherstellung aus der Sicherung** (Datenbank auf einen älteren Stand zurückgesetzt) setzt der Abruf an dem Stand fort, der in der Sicherung steht: E-Mails, die seither eingegangen sind und noch im Posteingang liegen, werden erneut übernommen. Antworten, die nach der Sicherung geschrieben wurden, fehlen im ServiceDesk, sind beim Kunden aber angekommen und liegen im Postfach unter „Gesendete Elemente“. Eine E-Mail, die im Augenblick der Sicherung gerade auf den Versand wartete, wird nach der Wiederherstellung gesendet – auch wenn sie inzwischen schon einmal gesendet worden war. Dieser Zustand dauert in der Regel nur Sekunden; nach einer Wiederherstellung trotzdem die wartenden E-Mails ansehen.

**Zugriff entziehen** (wenn die Anbindung dauerhaft entfällt), in Exchange Online PowerShell:

```powershell
Remove-ManagementRoleAssignment -Identity "ServiceDesk Mail.ReadWrite"
Remove-ManagementRoleAssignment -Identity "ServiceDesk Mail.Send"
Remove-ManagementScope -Identity "ServiceDesk-Postfach"
Remove-ServicePrincipal -Identity "<Objekt-ID der Unternehmensanwendung>"
```

Bei Weg B zusätzlich die Anwendungsberechtigungen in Entra ID und die Anwendungszugriffsrichtlinie entfernen. Den Clientschlüssel einer eigenen App-Registrierung für das Postfach in Entra ID löschen.

## 11. Kurzanleitung für Mitarbeiter

Dieser Abschnitt beschreibt die Bedienung. Die Bezeichnungen in Anführungszeichen stehen so in der Oberfläche; das Verhalten dahinter beschreiben die Abschnitte 5 bis 7 und 10.

### 11.1 Eine Antwort per E-Mail senden

1. Im Ticket den Reiter **„Öffentliche Antwort“** wählen. Über dem Textfeld steht das Kästchen **„Per E-Mail senden“** mit der Absenderadresse (dem Support-Postfach). Es ist von selbst eingeschaltet, wenn ein Empfänger bekannt ist – der Ansprechpartner des Tickets, sonst der Absender der jüngsten Kunden-E-Mail. Ohne bekannten Empfänger ist es aus und sagt, warum.
2. **„An“** prüfen. Jede Adresse lässt sich mit × entfernen. Weitere Empfänger wählen Sie aus den Vorschlägen (Ansprechpartner des Kunden und Adressen aus dem bisherigen E-Mail-Verlauf) oder tippen sie ein; Enter, Komma oder Semikolon übernimmt die Adresse, eine eingefügte Liste wird zerlegt. Eine ungültige Adresse bleibt mit einer Meldung im Feld stehen.
3. Über **„CC hinzufügen“** erscheint die Zeile **„CC“**. Sie ist mit den CC-Empfängern des Tickets vorbelegt (**„E-Mail-CC“** in den Eigenschaften links; dort lassen sie sich auch ohne Antwort pflegen). Die beim Senden verwendete CC-Liste gilt als Vorgabe für die nächste Antwort.
4. Die Zeile **„Betreff“** zeigt, welchen Betreff die E-Mail trägt – mit der Ticketkennung, über die Antworten des Kunden zurück ins Ticket finden. Daneben steht **„Signatur wird angehängt“**; ein Klick zeigt die Signatur mit Ihrem Namen. Ist keine hinterlegt, steht dort „ohne Signatur“.
5. Text schreiben. Das Menü **„Vorlage“** in der Werkzeugleiste fügt eine Antwortvorlage an der Schreibmarke ein. Dateien hängen Sie über die Büroklammer an; unter dem Editor steht dann, wie viel von der Obergrenze für E-Mail-Anhänge belegt ist. Sind die Anhänge zusammen zu groß, nennt eine Meldung die Grenze, und das Senden ist gesperrt, bis Sie Anhänge entfernen oder „Per E-Mail senden“ ausschalten.
6. **„Antwort senden“** speichert die Antwort im Ticket und sendet die E-Mail an genau die angezeigten Empfänger (Tastenkürzel Strg+Enter; der Pfeil daneben setzt zugleich den Status). Heißt die Schaltfläche **„Antwort dokumentieren“**, geht keine E-Mail hinaus: Die Antwort steht dann nur im Ticket – weil das Kästchen aus ist, kein Empfänger eingetragen ist oder die Anbindung nicht eingerichtet bzw. pausiert ist (ein Hinweis unter dem Editor nennt den Grund).

Für **interne Notizen** und von Hand erfasste **Kundennachrichten** gibt es keinen Versand; der Bereich erscheint dort nicht. An Dritte geht ein Ticket über den eigenen Reiter „Weiterleiten“ (Abschnitt 11.6).

### 11.2 Was aus der E-Mail geworden ist

Im Verlauf steht an jeder öffentlichen Antwort, ob und wie sie den Kunden erreicht hat:

| Anzeige an der Antwort | Bedeutung |
|---|---|
| „Öffentliche Antwort · nur dokumentiert“ | Es wurde keine E-Mail gesendet; die Antwort steht nur im Ticket |
| „Weitergeleitet an … · intern“ | Weiterleitung an Dritte (Abschnitt 6.7) – farblich wie eine interne Notiz; darunter derselbe Stand des Versands wie bei Antworten. Der Kunde erhält sie nicht |
| „Antwort von … (Weiterleitung) · intern“ | Antwort eines Weiterleitungsempfängers per E-Mail, mit „Original anzeigen“ |
| „Eingangsbestätigung · automatisch per E-Mail“ | Automatische Bestätigung an den Absender eines neuen Tickets (Abschnitt 6.6); **„Text der Bestätigung“** klappt den gesendeten Text auf. Darunter derselbe Stand des Versands wie bei Antworten |
| „E-Mail an … wird gesendet …“ | Die E-Mail ist vorgemerkt bzw. wird gerade gesendet. Die Anzeige aktualisiert sich von selbst |
| „Gesendet an … · Zeitpunkt“ | An Exchange übergeben. **„Empfänger“** zeigt An und CC vollständig, **„E-Mail anzeigen“** genau den gesendeten Inhalt samt Signatur |
| „Versand verzögert – nächster Versuch …“ | Ein Versuch ist gescheitert; der ServiceDesk wiederholt ihn von selbst (Abschnitt 6.4). Der Grund steht darunter |
| Roter Kasten „E-Mail an … wurde nicht gesendet“ bzw. „… wurde nicht zugestellt“ | Endgültig fehlgeschlagen oder als unzustellbar gemeldet – mit dem Grund im Wortlaut |

Im roten Kasten sendet **„Erneut senden“** dieselbe E-Mail noch einmal, mit unveränderten Empfängern und unverändertem Inhalt. War eine Adresse falsch, schreiben Sie stattdessen eine neue Antwort mit berichtigtem Empfänger. Über einen Fehlschlag informiert außerdem eine Benachrichtigung („E-Mail konnte nicht gesendet werden“ bzw. „E-Mail konnte nicht zugestellt werden“); alle fehlgeschlagenen und wartenden E-Mails stehen im E-Mail-Eingang unter **„Ausgang“** (Abschnitt 11.4).

### 11.3 Eingegangene E-Mails im Ticket

Eine per E-Mail eingegangene Nachricht trägt den Vermerk **„Kunde · per E-Mail“**, darunter die Absenderadresse – bei einer von einem Mitarbeiter weitergeleiteten E-Mail die des ursprünglichen Absenders mit dem Vermerk **„per Weiterleitung von … übernommen; ursprünglich gesendet am …“** (Abschnitt 6.11). **„Empfänger“** zeigt, an wen die E-Mail außerdem ging. **„Original anzeigen“** öffnet die vollständige E-Mail mit zitiertem Verlauf, Absender, Empfängern, Eingangszeit und – unter **„Kopfzeilen“** – den technischen Angaben; in der Unterhaltung selbst steht bei Antworten nur der neue Teil. Bilder aus dem Internet werden nie geladen; an ihrer Stelle steht „[Bild: …]“.

Tickets aus E-Mails haben den Kanal „E-Mail“. Über neue Tickets und Antworten informieren die Benachrichtigungen „Neues Ticket per E-Mail“ und „Neue Kundenantwort per E-Mail“; ein Klick führt zum Ticket. Zu einem Unzustellbarkeitsbericht steht im Verlauf eine Systemzeile mit **„Bericht anzeigen“**.

### 11.4 Der E-Mail-Eingang

Der Bereich **„E-Mail-Eingang“** (Briefsymbol in der Navigation links, Tastenkürzel G dann E) zeigt, was nicht von selbst zu einem Ticket wurde. Die Zahl am Symbol nennt, wie viele E-Mails zu bearbeiten sind. Administratoren und Agenten ohne Kundenbeschränkung sehen alle Bereiche; andere Benutzer sehen den Eintrag nur, wenn eine ihrer E-Mails nicht gesendet werden konnte, und dort nur den „Ausgang“.

Links steht die Liste, rechts die ausgewählte E-Mail (auf schmalen Bildschirmen nacheinander; J und K wechseln zur nächsten bzw. vorherigen E-Mail).

| Bereich | Inhalt | Was Sie tun können |
|---|---|---|
| **„Nicht zugeordnet“** | E-Mails, deren Absender keinem Kunden zugeordnet werden konnte. Es gibt noch kein Ticket | „Kunde zuordnen“, „Bestehendem Ticket zuordnen“ oder „Aussortieren“ |
| **„Aussortiert“** | Automatische Nachrichten und von Hand aussortierte E-Mails, jeweils mit Grund | „Erneut verarbeiten“ – die E-Mail wird dann wie eine gewöhnliche behandelt |
| **„Fehlgeschlagen“** | E-Mails, die sich nicht verarbeiten ließen, mit Grund und dem nächsten automatischen Versuch | „Erneut verarbeiten“ |
| **„Ausgang“** | Ausgehende E-Mails, umschaltbar zwischen „Fehlgeschlagen“, „Wartet auf Versand“, „Wird gesendet“ und „Gesendet“ | „Erneut senden“ bei fehlgeschlagenen; „Ticket #… öffnen“ |

Von einem Mitarbeiter weitergeleitete E-Mails (Abschnitt 6.11) tragen in der Liste die Zeile **„Weitergeleitet · ursprünglich von …“**; die Ansicht nennt über dem Umschlag den Mitarbeiter, den erkannten ursprünglichen Absender und das Datum. Ist der Absender bestätigt, gelten Vorschläge und „Kunde zuordnen“ dem ursprünglichen Absender (vorbelegt); sonst steht dort, warum er nicht übernommen wird.

**„Kunde zuordnen“** legt aus der E-Mail ein neues Ticket an:

1. Kunde wählen. Passt der Absender zu einem Kunden (Adresse eines Ansprechpartners oder hinterlegte Domain), steht dieser Kunde oben in der Auswahl.
2. Ansprechpartner bestimmen: **„Absender als neuen Ansprechpartner anlegen“** (Vor- und Nachname sind aus der E-Mail vorbelegt und änderbar), **„Vorhandenen Ansprechpartner verwenden“** oder **„Ohne Ansprechpartner“**.
3. Auf Wunsch **„Domain … beim Kunden hinterlegen“** ankreuzen. Künftige E-Mails von Absendern dieser Domain werden dann von selbst diesem Kunden zugeordnet: Es entsteht sofort ein Ticket, und noch unbekannte Absender werden als Ansprechpartner angelegt. Die Möglichkeit fehlt bei Domains öffentlicher E-Mail-Anbieter und wenn die Domain schon bei einem anderen Kunden steht – der Dialog sagt, welcher Fall vorliegt.
4. **„Zuordnen und Ticket anlegen“**. Danach bietet der Dialog **„Ticket #… öffnen“** an. Die Anhänge der E-Mail werden in diesem Moment aus dem Postfach geholt.

**„Bestehendem Ticket zuordnen“** sucht ein Ticket nach Nummer, Betreff oder Stichwort und übernimmt die E-Mail als Kundennachricht; geschlossene Tickets nehmen nichts mehr an. **„Aussortieren“** fragt nach einem Grund (freiwillig); die E-Mail bleibt im Postfach unverändert und steht danach unter „Aussortiert“.

Die Benachrichtigung „E-Mail ohne Kundenzuordnung“ öffnet den E-Mail-Eingang mit genau dieser E-Mail.

### 11.5 Für Administratoren: „Verwaltung“ → „E-Mail“

- **„Postfach“** zeigt die Adresse mit dem Zustand „Aktiv“ oder „Pausiert“, den letzten Abruf, den letzten Fehler des Abrufs im Wortlaut, den Stichtag („Übernahme ab“) und unter „Zu bearbeiten“ die Zahl der nicht zugeordneten, nicht verarbeiteten, nicht gesendeten und wartenden E-Mails – jeweils mit Sprung in den E-Mail-Eingang.
- **„Verbindung testen“** führt die Schritte aus Abschnitt 5 aus und zeigt je Schritt „in Ordnung“, „fehlgeschlagen“ oder „nicht prüfbar“ mit der Meldung im Wortlaut. Es wird nichts gesendet.
- **„Anbindung pausieren“** hält Abruf und Versand nach einer Rückfrage an; **„Anbindung fortsetzen“** nimmt beides wieder auf (Abschnitt 10). Solange pausiert ist, lassen sich Antworten nur dokumentieren.
- **„Anzeigename“** ist die Bezeichnung des Postfachs im ServiceDesk.
- **„Signatur“**: Text mit den Platzhaltern `{{agent.name}}` und `{{agent.email}}` (Schaltflächen „+ Name“ und „+ E-Mail-Adresse“). Rechts daneben steht die Vorschau mit Ihren eigenen Angaben; **„Signatur speichern“** übernimmt sie (beide Sprachen). Eine leere Signatur wird entfernt. Reiter **„Englisch (optional)“**: Signatur für englischsprachige Empfänger (Abschnitt 6.10); ohne sie gilt die deutsche.
- **„Eingangsbestätigung“** (Abschnitt 6.6): Zustand „Eingeschaltet“ oder „Ausgeschaltet“ mit der Schaltfläche **„Einschalten“** bzw. **„Ausschalten“** (jeweils mit Rückfrage). Solange noch kein Text gespeichert ist, steht im Editor ein Vorschlag. Platzhalter fügen die Schaltflächen „+ Ticketnummer“, „+ Betreff“, „+ Ansprechpartner“, „+ Antwortzeit (SLA)“ und „+ Geschäftszeiten“ ein; rechts steht die Vorschau mit Beispielwerten samt Betreff. **„Text speichern“** übernimmt den Text; beim Einschalten wird ein geänderter Text mitgespeichert. Ausschalten behält den Text. **„Auch bei von Mitarbeitern weitergeleiteten E-Mails senden“** (Standard: aus) bestätigt auch Tickets aus Weiterleitungen von Mitarbeitern – an den ursprünglichen Absender (Abschnitt 6.11). Reiter **„Englisch (optional)“**: englische Fassung, mit „Englischen Vorschlag einfügen“ vorbelegbar; die Vorschau zeigt sie mit englischen Beispielwerten und dem Betreff `RE: …`.
- **„Zufriedenheitsumfrage“** (Abschnitt 6.9): Ein-/Ausschalten mit Rückfrage, Abstand je Ansprechpartner in Tagen, Einleitungstext mit den Platzhaltern „+ Ticketnummer“, „+ Betreff“, „+ Ansprechpartner“ und Vorschau samt Bewertungslinks – auch als englische Fassung (Reiter „Englisch (optional)“); darunter die ausgenommenen Kunden. Ohne Postfach erscheint der Bereich ebenfalls (dann nur Umfragen im Kundenportal).
- **„Weiterleitungsziele“**: gespeicherte Empfänger für „Weiterleiten“ (z. B. „SAP Support“ → `support@…`): „Ziel anlegen“ mit Name, E-Mail-Adresse und optionaler Beschreibung, bearbeiten, „Deaktivieren“ bzw. „Aktivieren“ (inaktive Ziele erscheinen im Editor nicht) und – nach Rückfrage – löschen. Bereits gesendete Weiterleitungen bleiben unverändert; Antworten der Adresse werden weiterhin zugeordnet. Die Liste steht auch ohne eingerichtete Anbindung zur Verfügung.
- **„Antwortvorlagen“**: „Vorlage anlegen“, mit den Pfeilen die Reihenfolge im Menü „Vorlage“ festlegen, „Deaktivieren“ bzw. „Aktivieren“, bearbeiten und – nach Rückfrage – löschen. Im Dialog der Reiter „Englisch (optional)“ für die englische Fassung (in der Liste „EN“); sie gilt im Editor und für Erinnerungen von Regeln bei englischsprachigen Ansprechpartnern. Antwortvorlagen stehen auch ohne E-Mail-Anbindung zur Verfügung.

Ist kein Postfach eingestellt, steht unter „Verwaltung“ → „E-Mail“ statt dieser Angaben ein Hinweis auf die Einrichtung (Abschnitte 2 bis 5).

### 11.6 Ein Ticket an Dritte weiterleiten

1. Im Ticket den Reiter **„Weiterleiten“** wählen (neben „Öffentliche Antwort“, „Interne Notiz“ und „Kundennachricht“). Der Bereich **„Weiterleitung an Dritte“** sagt, dass die E-Mail nicht an den Kunden geht und im Ticket als interne Nachricht steht.
2. Empfänger bestimmen: ein gespeichertes Ziel unter **„Ziel“** anklicken (z. B. „SAP Support“; erneutes Klicken entfernt es) oder die Adresse unter **„An“** eintippen; **„CC hinzufügen“** wie bei Antworten. Eine Adresse des Kunden lehnt der Editor beim Senden mit einem Hinweis ab.
3. **„Betreff“** zeigt `WG: <Betreff> [SD-…]`, daneben ggf. „Signatur wird angehängt“.
4. **„Zitat“**: Vorausgewählt ist die erste Nachricht des Kunden; ein Klick klappt die Liste der Kundennachrichten und öffentlichen Antworten zum An- und Abwählen auf. **„Anhänge“**: die Anhänge des Tickets zum Ankreuzen, mit der belegten Größe; zu viel für eine E-Mail sperrt das Senden mit einem Hinweis.
5. Eigenen Text schreiben (freiwillig), auf Wunsch **„Status auf ‚Wartet auf Dritte‘ setzen“** ankreuzen.
6. **„Weiterleitung senden“** (oder Strg+Enter). Erst jetzt wird gesendet. Im Verlauf erscheint „Weitergeleitet an …“ mit dem Stand des Versands; der Editor kehrt zum begonnenen Entwurf zurück (ohne Entwurf zur öffentlichen Antwort); der Entwurf bleibt erhalten.

Antwortet der Empfänger, steht seine E-Mail als „Antwort von … (Weiterleitung)“ im Verlauf; ein Ticket in „Wartet auf Dritte“ ist danach wieder „Offen“. Geschlossene Tickets lassen sich nicht weiterleiten.
