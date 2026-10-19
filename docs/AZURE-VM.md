# Betrieb in Azure auf einem kleinen Host (ohne Docker)

Das Skript `infra/azure/servicedesk-vm.sh` legt mit der Azure CLI eine virtuelle Maschine an und richtet darauf den ServiceDesk vollständig ein: Anwendung, Datenbank, TLS-Zertifikat, nächtliche Sicherung in ein Speicherkonto und die App-Registrierung für die Anmeldung über Microsoft Entra ID. Für zwei Mitarbeiter ist das die einfachste und günstigste Variante; die Alternative mit Container Apps und verwalteter Datenbank beschreibt [AZURE.md](AZURE.md).

> **Stand der Prüfung:** Seit Oktober 2026 betreibt das Skript die Produktivumgebung: `deploy` hat sie angelegt (Region Frankfurt, ARM-Größe `Standard_D2pls_v6`), `update` und `status` laufen seitdem regelmäßig. Zusätzlich geprüft sind:
>
> - **Alles, was auf dem Host geschieht**, auf einem echten Ubuntu 24.04 (siehe [HOST.md](HOST.md)) – auch im Zusammenspiel mit diesem Skript: Packen, Hochladen, Laden auf dem Host über eine Zugriffssignatur, Installation, `update`, `status`, `logs`, `run`, `backup`, `backups` und `restore` liefen gegen einen Test-Host und ein nachgebildetes Blob-Ziel, einschließlich der Wiederherstellung auf einem zweiten Host. Ebenso die Einstellungen der E-Mail-Anbindung: `deploy` mit Postfach und eigener App-Registrierung, `status`, `update` und ein weiterer `deploy` ohne erneute Angabe des Clientschlüssels.
> - **Der Ablauf in Azure** in einem Trockenlauf mit nachgebildeter Azure CLI (`npm run test:infra`, 69 Prüfungen für diese Variante) – auch das Einrichten des automatischen Ausrollens aus GitHub (Abschnitt 4).
> - **Die Befehle der Azure CLI** in einem unabhängigen Prüflauf gegen die Dokumentation, den Quelltext der CLI und – für das Speicherkonto – gegen einen Emulator. Dabei fiel ein Befehl auf, der sich anders verhält als angenommen und den ersten Lauf gestoppt hätte; er ist korrigiert.
>
> Abschnitt 10 nennt, worauf beim ersten Lauf in einem anderen Abonnement zu achten ist. Schlägt ein Schritt fehl, lässt sich das Skript nach der Korrektur einfach erneut starten.

## 1. Was angelegt wird

```
Internet ──80/443──► Virtuelle Maschine „sd-vm“ (Ubuntu 24.04)
                       Caddy (TLS) ─► Web-Anwendung ─► PostgreSQL
                                      Worker ───────► Redis
                       nächtliche Sicherung ──► Speicherkonto (Container „backup“)
```

| Ressource | Zweck | Einstellung |
|---|---|---|
| Ressourcengruppe `rg-servicedesk` | Klammer um alles | Region `germanywestcentral` (Frankfurt) |
| Virtuelle Maschine `sd-vm` | Anwendung, Datenbank, Webserver | Ubuntu 24.04, `Standard_B2ls_v2` (2 vCPU, 4 GB), 64 GB Standard-SSD |
| Öffentliche IP-Adresse mit DNS-Namen | Adresse der Anwendung | fest; `servicedesk-<kennung>.germanywestcentral.cloudapp.azure.com` |
| Netzwerksicherheitsgruppe | Firewall vor dem Host | offen nur 80 und 443; SSH gesperrt |
| Speicherkonto | Sicherungen | Container `backup` (Aufbewahrung 30 Tage) und `deploy` (kurzzeitige Ablage beim Ausrollen) |
| App-Registrierung in Entra ID | Anmeldung – und, falls eingerichtet, Zugriff auf das Support-Postfach | nur Konten des eigenen Mandanten, Umleitungs-URI passend zur Adresse. Berechtigungen für Postfächer erteilt das Skript nicht ([MAIL.md](MAIL.md)) |

Was auf dem Host eingerichtet wird, beschreibt [HOST.md](HOST.md). Das Skript braucht dafür kein SSH: Es lädt die Anwendung in das Speicherkonto und startet die Installation über die Funktion „Run Command“ von Azure.

**Kosten:** Laufend Geld kosten die virtuelle Maschine, ihr Datenträger, die öffentliche IP-Adresse und – in geringem Umfang – das Speicherkonto. Größenordnung bei den oben genannten Einstellungen: 35 bis 45 € im Monat (Listenpreis der Maschine im Oktober 2026: rund 0,048 US-Dollar je Stunde); maßgeblich ist der Azure-Preisrechner. Eine angehaltene (freigegebene) Maschine kostet nur noch Datenträger und Adresse.

## 2. Voraussetzungen

- Ein Azure-Abonnement mit der Rolle **Mitwirkender** oder **Besitzer**.
- Das Recht, in Entra ID **Anwendungen zu registrieren** (Standard für Benutzer; sonst siehe „Vorhandene App-Registrierung verwenden“ in [AZURE.md](AZURE.md), Abschnitt 5 – die Angaben gelten für beide Varianten).
- Eine aktuelle Azure CLI, `bash`, `git`, `tar`; `curl` ist optional. Am einfachsten ist die **Azure Cloud Shell** (Bash) im Azure-Portal: Dort ist alles vorhanden und Sie sind bereits angemeldet.

## 3. Bereitstellen

In der Azure Cloud Shell:

```bash
gh auth login                                   # einmalig: Zugriff auf das private Repository
gh repo clone xperteer/servicedesk
cd servicedesk
az account set --subscription "<Name oder ID>"  # nur bei mehreren Abonnements
infra/azure/servicedesk-vm.sh deploy
```

Das Skript zeigt zuerst Abonnement, Mandant, Region, den ersten Administrator und die kostenpflichtigen Ressourcen an und fragt nach. Der erste Lauf dauert etwa 15 Minuten; die meiste Zeit installiert und baut der Host. Am Ende steht die Adresse der Anwendung.

**Ausgerollt wird der eingecheckte Stand** des Repositorys. Auf nicht eingecheckte Änderungen weist das Skript hin.

**Zertifikat:** Der Host fordert sein TLS-Zertifikat beim ersten Start selbst an. Für die Azure-Adresse (`…cloudapp.azure.com`) teilen sich alle Azure-Kunden einer Region ein Kontingent bei Let's Encrypt; ist es gerade ausgeschöpft, kann die Ausstellung Stunden dauern (der Host versucht es selbstständig weiter und kann auf eine zweite Zertifizierungsstelle ausweichen). **Für den Produktivbetrieb empfiehlt sich deshalb eine eigene Domain** (`SD_APP_HOSTNAME`, Abschnitt 5) – dann gibt es diese Abhängigkeit nicht.

**Cloud Shell:** Sie beendet Sitzungen nach 20 Minuten ohne Tastatureingabe. Drücken Sie während des Laufs gelegentlich die Eingabetaste. Wird die Sitzung trotzdem beendet, läuft eine bereits gestartete Installation auf dem Host zu Ende; starten Sie `deploy` danach einfach erneut. Ohne eingebundenes Speicherkonto vergisst die Cloud Shell beim Ende der Sitzung ihr Heimatverzeichnis – und damit das geklonte Repository samt `infra/azure/settings.env`. Bewahren Sie abweichende Einstellungen deshalb zusätzlich an anderer Stelle auf (siehe Abschnitt 5); der dort ebenfalls abgelegte SSH-Schlüssel wird für den Betrieb nicht gebraucht.

**Erste Anmeldung:** Adresse öffnen und mit dem Microsoft-Konto anmelden, mit dem das Skript ausgeführt wurde – dieses Konto wird Administrator. Weitere Benutzer legen Sie unter *Verwaltung → Benutzer* an. Beim ersten Login fragt Microsoft einmalig nach der Zustimmung, dass die Anwendung Name und Anmeldename lesen darf.

**E-Mail-Anbindung:** Mit `SD_MAIL_MAILBOX=support@firma.de` (Abschnitt 5) ruft die Anwendung das Support-Postfach ab und sendet öffentliche Antworten per E-Mail. `deploy` trägt dafür nur die Einstellungen ein und nennt am Ende die App-Registrierung. Den Zugriff auf das Postfach erteilen Sie einmalig selbst in Exchange Online – beschränkt auf genau dieses Postfach. Anleitung, erster Test und Fehlerbehebung: [MAIL.md](MAIL.md).

**Kundenportal:** Mit `SD_PORTAL_HOSTNAME=support.xperteer.com` (Abschnitt 5) richtet `deploy` das Kundenportal unter diesem Namen ein – samt eigener App-Registrierung für Microsoft-Geschäftskonten beliebiger Mandanten und eigenem TLS-Zertifikat. Vorher bzw. danach beim DNS-Anbieter: `support.xperteer.com CNAME <Azure-Adresse>` (`deploy` nennt den Eintrag). Danach Ansprechpartner im ServiceDesk freischalten. Einrichtung, Zustimmung in den Mandanten der Kunden und Datenschutz: [PORTAL.md](PORTAL.md).

## 4. Laufender Betrieb

```bash
git pull && infra/azure/servicedesk-vm.sh update   # neue Version einspielen
infra/azure/servicedesk-vm.sh status               # Adresse, Erreichbarkeit, Zustand auf dem Host
infra/azure/servicedesk-vm.sh logs web             # Protokolle: web | worker | caddy | backup | install
infra/azure/servicedesk-vm.sh backup               # Sicherung jetzt ausführen
infra/azure/servicedesk-vm.sh backups              # vorhandene Sicherungen
infra/azure/servicedesk-vm.sh restore [zeit]       # Sicherung zurückspielen (mit Rückfrage)
infra/azure/servicedesk-vm.sh run '<befehl>'       # Wartungsbefehl als root auf dem Host
infra/azure/servicedesk-vm.sh github-setup         # automatisches Ausrollen aus GitHub einrichten (einmalig)
infra/azure/servicedesk-vm.sh destroy              # alles entfernen (mit Rückfrage)
```

- `update` spielt nur die neue Version ein (2–3 Minuten, davon wenige Sekunden ohne Erreichbarkeit). Einstellungen und Zugangsdaten bleiben unverändert und verlassen den Host nicht. **Scheitert etwas, läuft die bisherige Version weiter** – Einzelheiten in [HOST.md](HOST.md), Abschnitt 4.
- `deploy` lässt sich jederzeit wiederholen: Vorhandenes wird erkannt, nichts doppelt angelegt. Es wendet die Einstellungen aus Abschnitt 5 an und spielt dabei ebenfalls die aktuelle Version ein. Eine angehaltene Maschine starten `deploy` und `update` von selbst.
- `SD_ROTATE_SECRETS=1 infra/azure/servicedesk-vm.sh deploy` erneuert das Datenbankkennwort und den geheimen Clientschlüssel. Die bisherigen Clientschlüssel der eigenen App-Registrierung werden erst nach erfolgreicher Installation entfernt. **Der Clientschlüssel läuft nach einem Jahr ab** – vorher einmal auf diese Weise erneuern, sonst schlägt die Anmeldung fehl; mit ihr fallen auch Abruf und Versand von E-Mails aus, solange die E-Mail-Anbindung dieselbe App-Registrierung verwendet. Den Clientschlüssel einer eigenen App-Registrierung für das Postfach (`SD_MAIL_GRAPH_CLIENT_ID`) erneuert das Skript nicht.
- `logs` und `run` zeigen höchstens die letzten 4096 Zeichen der Ausgabe – mehr liefert Azure über diesen Weg nicht. Ein Aufruf dauert etwa eine halbe Minute. `run` gibt den Status des Befehls weiter. Für längere Arbeiten SSH vorübergehend öffnen (`SD_SSH_SOURCE`, Abschnitt 5).
- `destroy` löscht die Ressourcengruppe mit Host, Datenbank, Anhängen **und allen Sicherungen** sowie die zugehörige App-Registrierung – und, falls eingerichtet, App-Registrierung und Rolle für das automatische Ausrollen. Eine Ressourcengruppe, die schon vor dem ersten `deploy` bestand oder die Container-Apps-Variante enthält, wird nur mit `SD_FORCE_DESTROY=1` gelöscht.

Ein Befehl nach dem anderen: Azure führt auf dem Host immer nur einen Befehl gleichzeitig aus. Läuft noch einer, bricht das Skript mit einem Hinweis ab.

### Automatisch ausrollen aus GitHub

Statt `update` von Hand auszuführen, kann GitHub jede neue Version selbst einspielen: Der Ablauf `.github/workflows/deploy-azure.yml` („Ausrollen auf Azure“) startet bei jeder Änderung am Zweig **`production`** und führt `infra/azure/servicedesk-vm.sh update` aus – mit demselben Ergebnis wie von Hand. Scheitert etwas, läuft die bisherige Version weiter.

Einmalig einrichten, in der Cloud Shell mit einem Konto, das Rollen vergeben darf (*Besitzer* oder *Benutzerzugriffsadministrator* des Abonnements):

```bash
infra/azure/servicedesk-vm.sh github-setup
```

Das Skript zeigt an, was es anlegt, und fragt nach:

| Was | Zweck |
|---|---|
| App-Registrierung „xperteer ServiceDesk - Ausrollen (GitHub)“ | Identität des Ablaufs in Azure – **ohne Kennwort und ohne Schlüssel**. Entra ID stellt ihr ein Token nur für Läufe von GitHub Actions aus diesem Repository auf dem Zweig `production` aus (OpenID Connect; Verbundanmeldeinformation „github-actions“). Repositories, die seit dem 15.07.2026 angelegt wurden, nennen im Token zusätzlich die unveränderlichen Kennungen von Inhaber und Repository (`repo:xperteer@…/servicedesk@…:ref:refs/heads/production`); das Skript fragt sie über die GitHub CLI ab. Ohne GitHub CLI oder für Sonderfälle gibt `SD_GITHUB_SUBJECT` den Wert vor – den genauen Wert nennt sonst die Fehlermeldung des ersten Laufs (`AADSTS700213 … presented assertion subject`). |
| Rolle „xperteer ServiceDesk - Ausrollen (rg-servicedesk, …)“ | eigene Rolle, zuweisbar nur in der Ressourcengruppe, mit genau den Rechten von `update`: Gruppe, Maschine und öffentliche Adresse lesen, die Maschine starten, die Installation über „Run Command“ starten und den Schlüssel des Speicherkontos lesen (zum Hochladen der Anwendung). Ressourcen anlegen, ändern oder löschen, Netzregeln ändern oder Berechtigungen vergeben kann sie nicht. |
| Variablen im Repository | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `SD_RESOURCE_GROUP`, `SD_PREFIX` – Kennungen, keine Geheimnisse. Ist die GitHub CLI angemeldet, trägt das Skript sie selbst ein; sonst nennt es die Werte für *Settings → Secrets and variables → Actions → Variables*. |

Danach rollt ein Push auf `production` aus:

```bash
git push origin HEAD:production              # oder ein bestimmter Stand: git push origin <commit>:production
```

Den Verlauf zeigt GitHub unter *Actions → Ausrollen auf Azure*; dort lässt sich ein Lauf auch wiederholen (*Re-run jobs*). Kommen mehrere Stände kurz nacheinander, wird nach dem laufenden nur der jüngste ausgerollt. Zurück auf einen älteren Stand geht es ebenso (`git push --force origin <commit>:production`); Änderungen an der Datenbank, die eine neuere Version vorgenommen hat, nimmt das nicht zurück.

**Wer auf den Zweig `production` schreiben darf, kann damit Programme auf dem Host ausführen** – und so auf alle Daten zugreifen. Schreibrecht am Repository deshalb sparsam vergeben. `github-setup` lässt sich jederzeit wiederholen und gleicht dabei die Rechte der Rolle ab; ein anderer Zweig (`SD_GITHUB_BRANCH`) ersetzt den bisherigen. Widerrufen: die App-Registrierung „… - Ausrollen (GitHub)“ in Entra ID löschen – `destroy` entfernt sie samt Rolle ohnehin.

## 5. Einstellungen

Alle Angaben sind optional. Sie werden als Umgebungsvariablen vor dem Aufruf gesetzt oder dauerhaft in die Datei `infra/azure/settings.env` geschrieben (eine Zeile je `SD_NAME=Wert`, ohne `export`; die Datei wird nicht ins Repository übernommen und nicht ausgerollt). Beim Aufruf gesetzte Umgebungsvariablen haben Vorrang; `SD_SETTINGS_FILE` nennt bei Bedarf eine Datei an anderer Stelle.

**Wichtig:** Jeder `deploy` setzt die Einstellungen neu. Was Sie nicht angeben, fällt auf den Standard zurück – eine fehlende `settings.env` hebt also zum Beispiel eine Zugriffsbeschränkung oder eine eigene Domain wieder auf und schaltet die E-Mail-Anbindung aus. Region, Ressourcengruppe und Präfix bestimmen die Namen aller Ressourcen und müssen bei jedem Aufruf dieselben sein.

| Variable | Standard | Bedeutung |
|---|---|---|
| `SD_LOCATION` | `germanywestcentral` | Azure-Region. Für Datenhaltung in der EU eine EU-Region wählen |
| `SD_RESOURCE_GROUP` | `rg-servicedesk` | Name der Ressourcengruppe |
| `SD_PREFIX` | `sd` | Präfix der Ressourcennamen (2–8 Kleinbuchstaben/Ziffern) |
| `SD_ADMIN_EMAILS` | angemeldetes Azure-Konto | Anmeldenamen, die beim ersten Login Administrator werden (kommagetrennt). Bei Gastkonten zwingend anzugeben |
| `SD_APP_HOSTNAME` | Azure-Adresse | eigene Domain der Anwendung (ohne `https://`). Voraussetzung: ein DNS-Eintrag (CNAME auf die Azure-Adresse), den das Skript nennt. Das Zertifikat besorgt der Host selbst |
| `SD_DNS_LABEL` | `servicedesk-<kennung>` | vorderer Teil der Azure-Adresse; muss in der Region frei sein (nur beim Anlegen wirksam) |
| `SD_ALLOWED_SOURCES` | – | Anwendung nur von diesen IPv4-Adressen oder -Netzen erreichbar (kommagetrennt, z. B. Büro und VPN) |
| `SD_SSH_SOURCE` | – | SSH (Port 22) für diese IPv4-Adresse oder dieses IPv4-Netz öffnen. Ohne die Angabe wird SSH beim nächsten `deploy` wieder gesperrt |
| `SD_VM_SIZE` | `Standard_B2ls_v2` | Größe der Maschine (nur beim Anlegen wirksam). Etwas günstiger bei gleicher Ausstattung: `Standard_B2als_v2`. Manche Abonnements (Sponsoring, Start-up-Guthaben) bieten die B-Serie in einer Region nicht an – dann zum Beispiel `Standard_D2pls_v6` (ARM, 2 vCPU, 4 GB) oder `Standard_D2ls_v7` (x64). Für Größen mit ARM-Prozessor wählt das Skript das passende Ubuntu-Abbild selbst |
| `SD_VM_DISK_GB`, `SD_VM_DISK_SKU` | `64`, `StandardSSD_LRS` | Datenträger (nur beim Anlegen wirksam) |
| `SD_BACKUP_RETENTION_DAYS` | `30` | so lange bleiben Sicherungen im Speicherkonto |
| `SD_BACKUP_REDUNDANCY` | `Standard_LRS` | Redundanz des Speicherkontos; `Standard_GRS` hält zusätzlich eine Kopie in der Partnerregion (nur beim Anlegen wirksam) |
| `SD_ENTRA_APP_NAME` | `xperteer ServiceDesk`, bei anderer Ressourcengruppe mit deren Namen in Klammern | Anzeigename der App-Registrierung (beim Anlegen). Muss im Mandanten eindeutig sein |
| `SD_ENTRA_CLIENT_ID`, `SD_ENTRA_CLIENT_SECRET` | – | vorhandene App-Registrierung verwenden statt eine anzulegen |
| `SD_ENTRA_AUTO_PROVISION` | `false` | `true`: jedes Konto des Mandanten wird beim ersten Login Agent |
| `SD_ACME_EMAIL` | erster Administrator | Kontaktadresse für die Zertifizierungsstelle |
| `SD_MAX_UPLOAD_MB`, `SD_SESSION_TTL_HOURS`, `SD_SESSION_MAX_HOURS`, `SD_AUTO_CLOSE_SOLVED_AFTER_DAYS`, `SD_LOG_LEVEL` | wie `.env.example` | Einstellungen der Anwendung |
| `SD_MAIL_MAILBOX` | – (E-Mail-Anbindung aus) | Adresse des Support-Postfachs in Exchange Online. Schaltet die E-Mail-Anbindung ein; ohne die Angabe schaltet der nächste `deploy` sie wieder aus. Die Berechtigung für das Postfach ist einmalig von Hand zu erteilen: [MAIL.md](MAIL.md) |
| `SD_MAIL_TICKET_TAG`, `SD_MAIL_SYNC_INTERVAL_SECONDS`, `SD_MAIL_MAX_ATTACHMENTS_MB` | `SD`, `60`, `20` | Kürzel der Ticketkennung im Betreff (2–8 Zeichen, A–Z und 0–9; nach der Inbetriebnahme nicht mehr ändern), Abstand des Abrufs in Sekunden (30–3600), Obergrenze für die Anhänge einer ausgehenden E-Mail in MB (1–100). Nur wirksam mit `SD_MAIL_MAILBOX` |
| `SD_MAIL_GRAPH_CLIENT_ID`, `SD_MAIL_GRAPH_CLIENT_SECRET`, `SD_MAIL_GRAPH_TENANT_ID` | App-Registrierung und Mandant der Anmeldung | eigene App-Registrierung (und gegebenenfalls anderer Mandant) für den Zugriff auf das Postfach. Der Clientschlüssel muss nur beim ersten Mal angegeben werden: Solange die Anwendungs-ID dieselbe bleibt, behält der Host den gespeicherten. Er kann danach aus `settings.env` entfernt werden |
| `SD_PORTAL_HOSTNAME` | – (Kundenportal aus) | eigener Hostname des Kundenportals (z. B. `support.xperteer.com`, ohne `https://`). `deploy` legt die App-Registrierung „xperteer Support-Portal“ an (mehrere Mandanten, nur `openid`, `profile`, `email`), vermerkt sie an der Ressourcengruppe, richtet den zweiten Eintrag im Webserver ein und nennt den nötigen DNS-Eintrag (CNAME auf die Azure-Adresse). Ohne die Angabe schaltet der nächste `deploy` das Portal wieder aus; `destroy` entfernt die Registrierung. Siehe [PORTAL.md](PORTAL.md) |
| `SD_PORTAL_APP_NAME` | `xperteer Support-Portal`, bei anderer Ressourcengruppe mit deren Namen in Klammern | Anzeigename der App-Registrierung des Portals (beim Anlegen; diesen Namen sehen die Kunden bei der Zustimmung) |
| `SD_PORTAL_ENTRA_CLIENT_ID`, `SD_PORTAL_ENTRA_CLIENT_SECRET` | – | vorhandene App-Registrierung für das Portal verwenden statt eine anzulegen |
| `SD_ROTATE_SECRETS` | `0` | `1`: Datenbankkennwort und Clientschlüssel der Anmeldung (und des Kundenportals) erneuern |
| `SD_GITHUB_REPO`, `SD_GITHUB_BRANCH` | aus der Adresse von `origin`, `production` | für `github-setup`: Repository (`inhaber/name`) und Zweig, aus denen automatisch ausgerollt wird |
| `SD_GITHUB_SUBJECT` | aus Repository, Kennungen und Zweig | für `github-setup`: Antragsteller (`sub`) im Token von GitHub, falls die Ermittlung nicht passt |
| `SD_DEPLOY_APP_NAME` | Name der App-Registrierung + „ - Ausrollen (GitHub)“ | für `github-setup`: Anzeigename der App-Registrierung für das Ausrollen (beim Anlegen) |
| `SD_GITHUB_VARIABLES` | `1` | für `github-setup`: `0` setzt die Variablen im Repository nicht mit der GitHub CLI, sondern zeigt sie nur an |
| `SD_KEEP_ENTRA_APP`, `SD_FORCE_DESTROY` | `0` | für `destroy`: App-Registrierung behalten bzw. auch eine nicht selbst angelegte Ressourcengruppe löschen |
| `SD_ASSUME_YES` | `0` | `1`: keine Rückfragen (für Automatisierung) |

Eine Ressourcengruppe nimmt nur eine Variante auf: `servicedesk-vm.sh` und `servicedesk-azure.sh` weigern sich, in die Gruppe der jeweils anderen auszurollen oder sie zu entfernen. Test und Produktion bekommen je eine eigene Ressourcengruppe (`SD_RESOURCE_GROUP=rg-servicedesk-test`) und damit eine eigene App-Registrierung.

## 6. Sicherung und Wiederherstellung

Jede Nacht (gegen 02:15 UTC) überträgt der Host eine Sicherung der Datenbank und der Anhänge in den Container `backup` des Speicherkontos. Dort bleibt sie `SD_BACKUP_RETENTION_DAYS` Tage. Der Host hat nur das Recht, neue Sicherungen **anzulegen**: Er kann vorhandene weder überschreiben noch löschen und im normalen Betrieb auch nicht lesen.

```bash
infra/azure/servicedesk-vm.sh backups                  # Liste (Zeit in UTC)
infra/azure/servicedesk-vm.sh restore                  # jüngste Sicherung zurückspielen
infra/azure/servicedesk-vm.sh restore 20261013-021900  # eine bestimmte
```

`restore` lädt die Sicherung mit einer Leseberechtigung, die nach einer Stunde verfällt, auf den Host, prüft sie vollständig und setzt sie dann ein – Einzelheiten in [HOST.md](HOST.md), Abschnitt 5. Die bisherigen Anhänge bleiben auf dem Host in einem Nachbarordner liegen.

**Verlust des Hosts:** `deploy` legt die fehlende Maschine neu an und richtet sie ein; danach `restore <zeit>` mit einer Sicherung **aus der Zeit vor dem Verlust** (`backups` zeigt die Liste). Ohne Zeitangabe nähme `restore` die jüngste Sicherung – und das kann bereits eine des neuen, leeren Hosts sein. Die Adresse bleibt dieselbe, solange die öffentliche IP-Adresse noch besteht.

**Grenzen:** Die Sicherungen liegen in derselben Ressourcengruppe. Wer sie löscht (`destroy` oder im Portal), löscht auch die Sicherungen. Soll davor geschützt werden: eine Löschsperre auf das Speicherkonto setzen (`az lock create --lock-type CanNotDelete …`) oder die Sicherungen zusätzlich in ein zweites Abonnement kopieren. Üben Sie die Wiederherstellung einmal, bevor echte Kundendaten im System sind.

## 7. Sicherheit und Datenschutz

- **Eingänge:** Von außen erreichbar sind nur die Ports 80 und 443 des Hosts; dahinter steht die Anmeldung über Entra ID. Mit `SD_ALLOWED_SOURCES` lässt sich die Anwendung zusätzlich auf feste Adressen beschränken (Büro, VPN) – für ein internes Werkzeug empfohlen. Port 80 bleibt dabei offen, weil der Host darüber sein Zertifikat erneuert; die Anwendung selbst antwortet dort nur mit der Umleitung auf HTTPS.
- **SSH** ist von außen gesperrt. Die Maschine hat eine Anmeldung nur mit SSH-Schlüssel (er liegt unter `~/.ssh` dort, wo `deploy` zuerst lief) und kein Kennwort.
- **Datenbank und Redis** sind nur auf dem Host selbst erreichbar.
- **Zugangsdaten:** Das Datenbankkennwort entsteht auf dem Host und verlässt ihn nie. Der Clientschlüssel – ebenso der Clientschlüssel einer eigenen App-Registrierung für das Support-Postfach, wenn Sie einen angeben – wird beim Einrichten einmal übertragen: als Datei im privaten Container `deploy`, die der Host mit einer drei Stunden gültigen Leseberechtigung abholt und die das Skript am Ende des Laufs löscht (bricht der Lauf hart ab: beim nächsten Lauf, sonst nach ein bis zwei Tagen durch eine Regel des Speicherkontos). In der Ausgabe und auf Befehlszeilen erscheinen keine Geheimnisse; eine lokale Zustandsdatei gibt es nicht.
- **Leseberechtigungen auf dem Host:** Die Skripte, die „Run Command“ ausführt, legt Azure auf dem Host ab (nur für root lesbar). Sie enthalten die kurzlebigen Leseberechtigungen – nach einem `deploy`/`update` für die Ablage `deploy` (drei Stunden), nach einem `restore` für den Container `backup` (eine Stunde).
- **Speicherkonto:** kein anonymer Zugriff, nur HTTPS, mindestens TLS 1.2. Es hat einen öffentlichen Endpunkt, der nur mit Schlüssel oder Zugriffssignatur zugänglich ist.
- **Datenträger:** Azure verschlüsselt verwaltete Datenträger und Speicherkonten im Ruhezustand.
- **Region:** Alle Daten liegen in der gewählten Region; Standard ist Frankfurt. Mit eingeschalteter E-Mail-Anbindung tauscht die Anwendung E-Mails mit dem Postfach in Exchange Online aus; was dabei gespeichert wird, beschreibt [MAIL.md](MAIL.md), Abschnitt 8.
- **Updates:** Der Host spielt Sicherheitsupdates des Betriebssystems und von Node.js täglich ein und startet bei Bedarf nachts um 03:30 UTC neu.
- **Audit-Log:** Die protokollierte IP-Adresse setzt der Webserver des Hosts; vom Client mitgeschickte Werte werden verworfen.
- **Automatisches Ausrollen** (falls eingerichtet, Abschnitt 4): Der Ablauf in GitHub kennt kein Geheimnis; Azure vertraut nur Läufen aus diesem Repository auf dem Zweig `production`. Seine Rolle gilt nur für die Ressourcengruppe und reicht nur für `update` – über „Run Command“ führt sie allerdings Programme als root auf dem Host aus. Schreibrecht auf `production` wiegt deshalb so schwer wie ein Zugang zum Host.

## 8. Bewusst nicht automatisiert

- **Zugriff auf das Support-Postfach:** Die Berechtigung der App-Registrierung für das Postfach wird in Exchange Online vergeben, beschränkt auf genau dieses Postfach ([MAIL.md](MAIL.md), Abschnitt 3). Das Skript erteilt der App-Registrierung keine Berechtigungen für Microsoft Graph – eine dort erteilte Berechtigung gälte für alle Postfächer des Mandanten.
- **Benachrichtigung bei Störungen:** Warnregeln in Azure Monitor (Maschine nicht erreichbar, Datenträger voll) oder eine externe Überwachung der Adresse `https://<name>/api/health`.
- **Ausfallsicherheit:** Ein einzelner Host hat keine. Fällt er aus, ist die Anwendung bis zur Wiederherstellung nicht erreichbar; verloren gehen können die Änderungen seit der letzten nächtlichen Sicherung. Wer mehr braucht, nimmt die Variante mit verwalteter Datenbank ([AZURE.md](AZURE.md)).
- **Größe ändern:** `az vm resize` bzw. den Datenträger im Portal vergrößern.
- **Schutz der Sicherungen vor dem Löschen der Ressourcengruppe:** siehe Abschnitt 6.

## 9. Fehlerbehebung

| Symptom | Ursache und Abhilfe |
|---|---|
| „Die virtuelle Maschine konnte nicht angelegt werden“ | Die Größe ist in der Region nicht verfügbar oder das Kontingent an vCPUs erschöpft. Was das Abonnement in der Region anbietet, zeigt `az vm list-skus -l germanywestcentral --resource-type virtualMachines -o table` (dauert ein bis zwei Minuten). Dann `SD_VM_SIZE` passend setzen – etwa `Standard_D2pls_v6` (ARM) oder `Standard_D2ls_v7` – oder eine andere EU-Region (`SD_LOCATION=westeurope`, neue Ressourcengruppe) versuchen |
| „Ist der DNS-Name … schon vergeben?“ | `SD_DNS_LABEL` anders wählen |
| „Die Installation auf dem Host ist fehlgeschlagen“ | Die Ausgabe zeigt die Meldung des Hosts; mehr mit `logs install`. Eine bereits laufende Version arbeitet weiter. Nach der Korrektur `deploy` bzw. `update` erneut starten |
| „Auf dem Host läuft noch ein anderer Befehl“ | Eine frühere Installation ist noch nicht fertig (z. B. nach einer beendeten Cloud-Shell-Sitzung). Einige Minuten warten |
| „Der Host … ist angehalten“ | `az vm start -g <gruppe> -n sd-vm` – oder `deploy` bzw. `update`, die ihn selbst starten |
| Die Adresse antwortet nicht, `status` zeigt aber „antwortet“ auf dem Host | Das Zertifikat fehlt noch: `logs caddy` (siehe „Zertifikat“ in Abschnitt 3). Bei eigener Domain zeigt der DNS-Eintrag noch nicht auf den Host. Bei `SD_ALLOWED_SOURCES` ist die Anwendung nur von den genannten Adressen erreichbar |
| „Die App-Registrierung konnte nicht angelegt werden“ | Recht zum Registrieren von Anwendungen fehlt – Registrierung vorgeben (`SD_ENTRA_CLIENT_ID`, `SD_ENTRA_CLIENT_SECRET`) |
| „… kein Clientschlüssel für die App-Registrierung des Postfachs“ bzw. „… fehlt der Clientschlüssel: Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen“ | Für die in `SD_MAIL_GRAPH_CLIENT_ID` genannte Registrierung kennt der Host keinen Schlüssel (neuer Host oder andere Registrierung): `SD_MAIL_GRAPH_CLIENT_SECRET` einmal mitgeben. Eine bereits laufende Version arbeitet unverändert weiter |
| E-Mails werden nicht abgerufen oder nicht gesendet | `status` zeigt in den Zeilen „E-Mail“ und „E-Mail-Abruf“ das Postfach und den letzten Fehler; mehr mit `logs worker`. Ursachen und Abhilfe: [MAIL.md](MAIL.md), Abschnitt 9. Nach einem `deploy` ohne `SD_MAIL_MAILBOX` ist die Anbindung ausgeschaltet |
| Login endet mit „Für dieses Konto ist kein Zugang eingerichtet“ | Der Anmeldename steht nicht in `SD_ADMIN_EMAILS` und ist nicht als Benutzer angelegt. `SD_ADMIN_EMAILS` korrigieren und `deploy` erneut ausführen |
| Microsoft meldet „Genehmigung durch Administrator erforderlich“ | Im Mandanten ist die Zustimmung durch Benutzer abgeschaltet: Ein Administrator erteilt sie im Entra Admin Center bei der Unternehmensanwendung „xperteer ServiceDesk“ |
| `status` meldet eine fehlgeschlagene Sicherung | `logs backup` zeigt den Grund. Ein erneuter `deploy` stellt Berechtigung und Ziel der Sicherung neu ein |

## 10. Beim ersten echten Lauf beobachten

Diese Punkte hängen vom Abonnement ab und ließen sich vor dem ersten echten Lauf nicht abschließend klären. Bei allen gilt: Meldung weitergeben, dann lässt es sich gezielt beheben.

- **Anlegen der Maschine:** Verfügbarkeit und Kontingent der Größe `Standard_B2ls_v2` im Abonnement.
- **Rückmeldung von „Run Command“:** Das Skript erkennt Erfolg und Misserfolg an Kennzeichen in der Ausgabe des Hosts. Zeigt es einen Fehlschlag, obwohl die Ausgabe `SERVICEDESK_INSTALL_OK` enthält (oder umgekehrt), bitte die Ausgabe weitergeben.
- **Zertifikat für die Azure-Adresse:** siehe Abschnitt 3. Dauert es länger: `logs caddy`.
- **Berechtigung der Sicherung:** Die Zugriffsrichtlinie erlaubt nur das Anlegen. Nach dem ersten `deploy` einmal `backup` und `backups` ausführen – erscheint die Sicherung in der Liste, stimmt die Kette.
- **Aufbewahrung der Sicherungen:** Im Portal unter dem Speicherkonto → *Lebenszyklusverwaltung* sollten zwei Regeln stehen (Sicherungen nach 30 Tagen, Ausroll-Dateien nach einem Tag).
- **E-Mail-Anbindung:** Sie wurde noch nie gegen ein echtes Postfach ausgeführt. Was dabei zu beobachten ist, steht in [MAIL.md](MAIL.md), Abschnitte 3.5 und 5.
- **Automatisches Ausrollen:** Neue Rollen und Anmeldungen kennt Azure manchmal erst nach einigen Minuten. Scheitert der erste Lauf in GitHub an der Anmeldung oder an fehlenden Rechten, ihn nach kurzer Zeit erneut starten (*Re-run jobs*).
- **Node.js-Paketarchiv und Prisma:** Die Einrichtung von Node.js 22 aus dem Archiv von NodeSource und `prisma migrate deploy` über die Prisma-CLI laufen auf dem Host zum ersten Mal (siehe [HOST.md](HOST.md)).

## 11. Trockenlauf

```bash
npm run test:infra
```

führt beide Azure-Skripte gegen eine Attrappe der Azure CLI aus (`infra/azure/test/mock/az`). Für diese Variante bildet die Attrappe auch das Speicherkonto und den Host nach und prüft unter anderem: Reihenfolge und Wiederholbarkeit, Firewall-Regeln, die Berechtigungen der Zugriffssignaturen, den Inhalt der Einstellungen für den Host, die Einstellungen der E-Mail-Anbindung (Prüfung vor dem ersten Anlegen, Weitergabe an den Host, Umgang mit dem Clientschlüssel einer eigenen App-Registrierung, Ausschalten, keine Graph-Berechtigung für die App-Registrierung), das Nachliefern und Erneuern des Clientschlüssels, das Verhalten bei Fehlschlägen und bei angehaltener Maschine, `restore`, das Einrichten des automatischen Ausrollens (Rechte der Rolle, Beschränkung auf Repository und Zweig, keine Schlüssel, Variablen im Repository), die Abgrenzung der beiden Varianten und dass keine Geheimnisse auf Befehlszeilen oder in der Ausgabe erscheinen. Benötigt `bash`, `python3` mit PyYAML, `git` und `tar`. Nach Änderungen an den Skripten bitte ausführen.
