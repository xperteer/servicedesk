# Betrieb auf einem Host ohne Docker

`infra/host/install.sh` richtet den ServiceDesk auf einem frischen **Ubuntu 24.04** vollständig ein und spielt später auf dieselbe Weise neue Versionen ein. Docker wird nicht gebraucht: Web-Anwendung und Worker laufen als Systemdienste, daneben PostgreSQL, Redis und der Webserver Caddy mit automatischem TLS-Zertifikat.

Für Azure legt `infra/azure/servicedesk-vm.sh` den Host an und ruft dieses Skript auf – siehe [AZURE-VM.md](AZURE-VM.md). Dieses Dokument beschreibt, was auf dem Host geschieht, und die Installation auf einem beliebigen anderen Host.

> **Stand der Prüfung:** Das Skript ist auf einem echten Ubuntu 24.04 mit systemd ausgeführt worden (in der Entwicklungsumgebung als Container gestartet, jeweils ausgehend von einem frischen Minimalsystem):
>
> - Erstinstallation samt Paketen; Start der Dienste mit ihrer Abschottung; Zugriff über Caddy mit HTTPS; Anlegen von Kunden, Tickets und Anhängen über die laufende Anwendung
> - Aktualisierung mit und ohne Änderung der Einstellungen; Wechsel des Datenbankkennworts; Neustart des Hosts
> - Zurückrollen bei fehlgeschlagenem Build, fehlgeschlagener Migration, nicht startender Version, Abbruch durch ein Signal und bei einer scheiternden Erstinstallation – jeweils mit Kontrolle, dass danach die vorherige Version mit ihren Einstellungen läuft
> - Sicherung lokal und in ein nachgebildetes Blob-Ziel (in Teilen), Verhalten bei falscher Berechtigung und nicht erreichbarer Datenbank; Wiederherstellung aus beiden Formen, auch auf einem zweiten Host; Erkennen einer abgeschnittenen Sicherung
> - Stichproben der Prozessliste während einer Installation: keine Zugangsdaten in Befehlszeilen
> - E-Mail-Anbindung: Einrichten mit Postfach und eigener App-Registrierung, Ändern der Angaben mit und ohne erneute Angabe des Clientschlüssels, reine Aktualisierung, Zurückrollen einer gescheiterten Umstellung und Ablehnen ungültiger Angaben – jeweils mit Kontrolle der Einstellungen des Hosts, der Protokolle und der Befehlszeilen. Der Abruf selbst war dort nicht prüfbar: Microsoft Graph ist aus der Entwicklungsumgebung nicht erreichbar; der Worker meldete das wie vorgesehen, die Anwendung lief unberührt weiter (siehe [MAIL.md](MAIL.md))
>
> Dort **nicht** prüfbar waren: die Einrichtung von Node.js aus dem Paketarchiv von NodeSource (gesperrt – Node.js 22 war vorab vorhanden), ein öffentliches Zertifikat von Let's Encrypt (geprüft wurde TLS mit der eigenen Zertifizierungsstelle von Caddy; die Konfiguration für das öffentliche Zertifikat ist nur von Caddy validiert), das Einschalten der Firewall (nur die Regeln im Probelauf), die Auslagerungsdatei, das Warten auf eine belegte Paketverwaltung direkt nach dem ersten Start eines Cloud-Hosts und `prisma migrate deploy` über die Prisma-CLI (dort gesperrt; angewendet wurden die Migrationen mit der WebAssembly-Variante derselben Engine).

## 1. Was eingerichtet wird

| Baustein | Zweck | Einzelheiten |
|---|---|---|
| Node.js 22 | Laufzeit | aus dem Paketarchiv von NodeSource (Ubuntu 24.04 liefert Node.js 18) |
| PostgreSQL 16 | Datenbank | Paket von Ubuntu; nur lokal erreichbar; Benutzer und Datenbank `servicedesk` mit zufälligem Kennwort; dazu die Erweiterung pgvector (Paket `postgresql-16-pgvector`, Bereich „universe“) für den KI-Suchindex – das Skript legt sie vor jedem Migrationslauf als Benutzer `postgres` an, weil der Anwendungsbenutzer keine Erweiterungen anlegen darf |
| Redis 7 | Zeitpläne der Hintergrundjobs, Anwesenheit im Ticket | Paket von Ubuntu; nur lokal erreichbar; keine fachlichen Daten (die Anwesenheit „… sieht sich das Ticket an“ lebt dort höchstens 80 Sekunden) |
| Caddy | Webserver | einziger Dienst mit Eingang von außen (80, 443); holt und erneuert das TLS-Zertifikat selbst. Seine Verwaltungsschnittstelle ist abgeschaltet – nach Änderungen an `/etc/caddy/Caddyfile` von Hand deshalb `systemctl restart caddy` (nicht `reload`) |
| `servicedesk-web`, `servicedesk-worker` | Anwendung | Systemdienste unter dem Benutzer `servicedesk`; die Web-Anwendung lauscht nur auf `127.0.0.1:3000` (angegeben als `-H localhost` mit `--dns-result-order=ipv4first` – mit `-H 127.0.0.1` schlagen die Umschreibungen des Kundenportals fehl) |
| `servicedesk-backup.timer` | nächtliche Sicherung | täglich gegen 02:15 UTC, siehe Abschnitt 5 |
| Firewall (ufw) | Absicherung | wird eingeschaltet mit: SSH (auf dem Port, auf dem der SSH-Dienst lauscht), 80, 443. Ist die Firewall schon aktiv, bleiben ihre Regeln für SSH unverändert |
| Automatische Sicherheitsupdates | Absicherung | täglich, für Ubuntu und für Node.js; ein nötiger Neustart erfolgt um 03:30 Uhr (Zeitzone des Hosts; in Azure UTC) |
| Auslagerungsdatei (2 GB) | Build auf kleinen Hosts | nur bei weniger als 6 GB Arbeitsspeicher und wenn noch keine Auslagerung aktiv ist |

| Pfad | Inhalt |
|---|---|
| `/opt/servicedesk/releases/<zeit>` | eingespielte Versionen (die drei jüngsten bleiben) |
| `/opt/servicedesk/current` | Verweis auf die aktive Version |
| `/usr/local/lib/servicedesk/host/<zeit>` | Dienstdefinitionen und Hilfsprogramme je Version (im Besitz von root) |
| `/etc/servicedesk/servicedesk.env` | Einstellungen und Zugangsdaten der Anwendung (lesbar nur für root und den Dienst) |
| `/etc/servicedesk/backup.env` | Ziel der Sicherung (lesbar nur für root) |
| `/var/lib/servicedesk/storage` | Anhänge |
| `/var/backups/servicedesk` | lokale Sicherungen |
| `/var/log/servicedesk-install.log` | ausführliches Protokoll der Installationen |

## 2. Voraussetzungen

- Ubuntu 24.04 LTS, 2 CPU-Kerne, 4 GB Arbeitsspeicher, 30 GB Datenträger oder mehr; Standort in der EU.
- Ein DNS-Name, der auf den Host zeigt, und von außen erreichbare Ports 80 und 443 – sonst erhält der Host kein Zertifikat.
- Eine App-Registrierung in Microsoft Entra ID (Plattform „Web“, nur Konten dieses Verzeichnisses) mit der Umleitungs-URI `https://<name>/api/auth/callback` und einem geheimen Clientschlüssel.

## 3. Installation

```bash
sudo apt-get update && sudo apt-get install -y git
git clone <repository> servicedesk && cd servicedesk

sudo tee /root/servicedesk.conf >/dev/null <<'EOF'
APP_HOSTNAME=servicedesk.example.de
ENTRA_TENANT_ID=<Verzeichnis-ID>
ENTRA_CLIENT_ID=<Anwendungs-ID>
ENTRA_CLIENT_SECRET=<geheimer Clientschlüssel>
INITIAL_ADMIN_EMAILS=vorname.nachname@firma.de
EOF
sudo chmod 600 /root/servicedesk.conf

sudo infra/host/install.sh --config /root/servicedesk.conf
```

Der erste Lauf dauert etwa zehn Minuten (Pakete, Abhängigkeiten, Build). Am Ende steht `SERVICEDESK_INSTALL_OK` mit der Adresse. Danach mit einem Konto aus `INITIAL_ADMIN_EMAILS` anmelden.

Eingespielt wird der **eingecheckte Stand** des Repositorys. Die Konfigurationsdatei enthält eine Angabe je Zeile (`NAME=Wert`, ohne Anführungszeichen und Leerzeichen). Sie wird gelesen, nicht ausgeführt.

| Angabe | Standard | Bedeutung |
|---|---|---|
| `APP_HOSTNAME` | – (Pflicht) | DNS-Name der Anwendung, ohne `https://` |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` | – (Pflicht) | App-Registrierung |
| `ENTRA_CLIENT_SECRET` | – | geheimer Clientschlüssel. Pflicht beim ersten Lauf; danach bleibt der auf dem Host gespeicherte erhalten, solange hier keiner steht – die Zeile kann also wieder entfernt werden |
| `INITIAL_ADMIN_EMAILS` | – (Pflicht beim ersten Lauf) | Anmeldenamen, die beim ersten Login Administrator werden (kommagetrennt) |
| `ENTRA_AUTO_PROVISION` | `false` | `true`: jedes Konto des Verzeichnisses wird beim ersten Login Agent |
| `TLS_MODE` | `auto` | `auto`: öffentliches Zertifikat (Let's Encrypt). `internal`: Zertifikat einer eigenen Zertifizierungsstelle des Hosts – nur für Tests ohne öffentlichen DNS-Namen |
| `ACME_EMAIL` | – | Kontaktadresse für die Zertifizierungsstelle (empfohlen) |
| `MAX_UPLOAD_MB`, `SESSION_TTL_HOURS`, `SESSION_MAX_HOURS`, `AUTO_CLOSE_SOLVED_AFTER_DAYS`, `LOG_LEVEL` | wie `.env.example` | Einstellungen der Anwendung |
| `MAIL_MAILBOX` | – (E-Mail-Anbindung aus) | Adresse des Support-Postfachs in Exchange Online. Schaltet die E-Mail-Anbindung ein – Voraussetzungen, Berechtigung für das Postfach und erster Test: [MAIL.md](MAIL.md). **Fehlt die Zeile bei einem späteren Lauf mit `--config`, wird die Anbindung wieder ausgeschaltet** |
| `MAIL_TICKET_TAG`, `MAIL_SYNC_INTERVAL_SECONDS`, `MAIL_MAX_ATTACHMENTS_MB` | `SD`, `60`, `20` | Kürzel der Ticketkennung im Betreff (2–8 Zeichen, A–Z und 0–9; nach der Inbetriebnahme nicht mehr ändern), Abstand des Abrufs in Sekunden (30–3600), Obergrenze für die Anhänge einer ausgehenden E-Mail in MB (1–100). Nur wirksam mit `MAIL_MAILBOX` |
| `MAIL_GRAPH_CLIENT_ID`, `MAIL_GRAPH_CLIENT_SECRET`, `MAIL_GRAPH_TENANT_ID` | App-Registrierung und Mandant der Anmeldung | eigene App-Registrierung (und gegebenenfalls anderer Mandant) für den Zugriff auf das Postfach. Für den Clientschlüssel gilt dasselbe wie bei `ENTRA_CLIENT_SECRET`: Pflicht beim ersten Lauf mit dieser Anwendungs-ID; danach bleibt der gespeicherte erhalten, solange hier keiner steht |
| `PORTAL_HOSTNAME` | – (Kundenportal aus) | eigener DNS-Name des Kundenportals, ohne `https://` (muss sich von `APP_HOSTNAME` unterscheiden). Der Webserver erhält dafür einen zweiten Eintrag mit eigenem Zertifikat; die Anwendung liefert unter diesem Namen nur das Portal. **Fehlt die Zeile bei einem späteren Lauf mit `--config`, wird das Portal wieder ausgeschaltet.** Siehe [PORTAL.md](PORTAL.md) |
| `PORTAL_ENTRA_CLIENT_ID`, `PORTAL_ENTRA_CLIENT_SECRET` | – | App-Registrierung „xperteer Support-Portal“ (mehrere Mandanten). Pflicht mit `PORTAL_HOSTNAME`; für den Clientschlüssel gilt dasselbe wie bei `ENTRA_CLIENT_SECRET` |
| `WEB_PUSH_SUBJECT` | `mailto:<MAIL_MAILBOX>` bzw. `mailto:servicedesk@<APP_HOSTNAME>` | Kontakt für die Betreiber der Push-Dienste (`mailto:…` oder `https://…`). Das Schlüsselpaar für Web Push erzeugt das Skript selbst – siehe unten |
| `BACKUP_URL`, `BACKUP_SAS`, `BACKUP_PREFIX` | – | Ziel der Sicherung außerhalb des Hosts, siehe Abschnitt 5 |
| `BACKUP_KEEP_LOCAL_DAYS` | `7` | etwa so viele Tage bleiben Sicherungen auf dem Host liegen |
| `ROTATE_DB_PASSWORD` | `0` | `1`: bei diesem Lauf ein neues Datenbankkennwort setzen |

**Erzeugte Schlüssel:** Das Skript erzeugt beim ersten Einrichten selbst den Schlüssel für gespeicherte Zugangsdaten (`SETTINGS_ENCRYPTION_KEY`) und das **VAPID-Schlüsselpaar für Web Push** (`WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`; mit Node.js, P-256) und schreibt sie nach `/etc/servicedesk/servicedesk.env`. Beide bleiben bei jedem weiteren Lauf erhalten – mit `--config` wie mit `--keep-config`; Hosts, die vor Web Push eingerichtet wurden, erhalten das Paar beim nächsten `--keep-config` (Schritt „Schlüssel für Web Push“), ohne dass sich an den übrigen Einstellungen etwas ändert. Ein neues Paar würde alle für Push registrierten Geräte ungültig machen; es entsteht deshalb nur, wenn keines vorhanden ist. Geprüft wird das ohne Host mit `infra/host/test/web-push-keys.sh` (Teil von `npm run test:infra`). Benachrichtigungen: [BENACHRICHTIGUNGEN.md](BENACHRICHTIGUNGEN.md).

Schalter für besondere Fälle, anzugeben hinter `sudo` (z. B. `sudo SD_SKIP_FIREWALL=1 infra/host/install.sh --config …`): `SD_SKIP_FIREWALL=1` lässt die Firewall unangetastet (etwa wenn eine andere Firewall davorsteht), `SD_SKIP_SWAP=1` legt keine Auslagerungsdatei an, `SD_SKIP_PACKAGES=1` überspringt die Paketinstallation.

## 4. Betrieb

```bash
sudo servicedesk-status                                        # Zustand auf einen Blick (auch: E-Mail-Postfach und letzter Abruf)
sudo journalctl -u servicedesk-web -u servicedesk-worker -f    # Protokolle
git pull && sudo infra/host/install.sh --keep-config           # neue Version einspielen
sudo infra/host/install.sh --config /root/servicedesk.conf     # Einstellungen ändern
```

- `--keep-config` baut die neue Version, wendet die Datenbankmigrationen an und schaltet um. Einstellungen und Zugangsdaten bleiben unverändert. Die Anwendung ist dabei für wenige Sekunden nicht erreichbar. Voraussetzung ist ein vollständig eingerichteter Host (ein erfolgreicher Lauf mit `--config`).
- `--config` wendet zusätzlich die Einstellungen aus der Datei an. Angaben, die dort fehlen, fallen auf den Standard zurück – Ausnahmen: Clientschlüssel, Datenbankkennwort, die Liste der ersten Administratoren und ein bereits eingerichtetes Sicherungsziel bleiben erhalten. Das gilt auch für die E-Mail-Anbindung: Ohne `MAIL_MAILBOX` in der Datei ist sie nach dem Lauf ausgeschaltet, und ein gespeicherter Clientschlüssel einer eigenen App-Registrierung für das Postfach wird vom Host entfernt.
- **Scheitert ein Lauf, läuft die bisherige Version mit ihren Einstellungen weiter.** Der lange Teil (Pakete, Build) geschieht, bevor irgendetwas umgestellt wird. Danach gilt: Läuft die neue Version nicht stabil – oder bricht der Lauf ab, auch durch eine getrennte Verbindung –, stellt das Skript die vorherige Version, ihre Einstellungen, ihr Datenbankkennwort, ihr Sicherungsziel, ihre Dienstdefinitionen und die Konfiguration des Webservers wieder her. Ausnahme: Bereits angewendete Datenbankmigrationen bleiben angewendet.
- Bricht eine Migration mittendrin ab, verweigert Prisma weitere Migrationen, bis der Zustand geklärt ist (`npx prisma migrate resolve`, siehe Prisma-Dokumentation). Dann bitte die Meldung aus `/var/log/servicedesk-install.log` weitergeben.
- Zwei Läufe gleichzeitig sind ausgeschlossen; der zweite bricht sofort ab.
- Ein aktualisiertes Node.js wird wirksam, sobald die Dienste neu starten – spätestens beim nächsten Einspielen einer Version oder Neustart des Hosts.

## 5. Sicherung und Wiederherstellung

Jede Nacht sichert `servicedesk-backup` die Datenbank (`pg_dump`) und die Anhänge.

- **Mit Ziel außerhalb des Hosts** (empfohlen): Datenbank und Anhänge werden in einen Blob-Container von Azure Storage übertragen. `BACKUP_URL` ist die Adresse des Containers (`https://<konto>.blob.core.windows.net/<container>`), `BACKUP_SAS` eine Zugriffssignatur, die nur das **Anlegen** neuer Blobs erlauben muss: Der Host kann vorhandene Sicherungen dann weder überschreiben noch löschen. Große Dateien gehen in Teilen von 512 MB; die Datei `MANIFEST` kommt zuletzt und kennzeichnet eine vollständige Sicherung. Wie lange Sicherungen dort liegen, regelt das Speicherkonto (Lebenszyklusregel). Auf dem Host bleibt zusätzlich **nur der Datenbankabzug** der letzten Tage – die Anhänge liegen dann ausschließlich im entfernten Ziel.
- **Ohne solches Ziel** liegen Datenbankabzüge der letzten Tage und genau eine Kopie der Anhänge unter `/var/backups/servicedesk` – das schützt vor Bedienfehlern, nicht vor dem Verlust des Hosts. `servicedesk-status` und die Installation weisen darauf hin.

Werden während der Sicherung gerade Anhänge hochgeladen oder gelöscht, läuft sie trotzdem durch; die betroffenen Dateien sind spätestens in der nächsten Sicherung enthalten. Scheitert eine Sicherung, meldet `servicedesk-status` das.

```bash
sudo systemctl start servicedesk-backup.service            # Sicherung jetzt ausführen
sudo servicedesk-restore /var/backups/servicedesk/<zeit>   # lokale Sicherung zurückspielen
sudo servicedesk-restore <verzeichnis>                     # heruntergeladene Sicherung (Teile + MANIFEST)
```

`servicedesk-restore` arbeitet in zwei Schritten. Zuerst – während der Betrieb weiterläuft – prüft es die Sicherung vollständig (bei Teilen: Größe und Prüfsumme aus dem `MANIFEST`; der Datenbankabzug wird ganz gelesen) und spielt sie in eine zweite Datenbank und einen zweiten Ordner ein. Erst wenn das gelungen ist, halten die Dienste kurz an, der vorbereitete Stand wird eingesetzt, die Datenbankmigrationen der installierten Version werden angewendet (die Sicherung kann von einer älteren Version stammen), und die Dienste starten wieder. Scheitert die Vorbereitung, bleibt alles unverändert. Für die Vorbereitung braucht der Host vorübergehend Platz für eine zweite Datenbank und einen zweiten Satz Anhänge. Während einer Installation ist keine Wiederherstellung möglich und umgekehrt.

Die Einstellungen des Hosts (`/etc/servicedesk/servicedesk.env`) sind nicht Teil der Sicherung. Wer auf einem **anderen** Host wiederherstellt, muss deshalb den API-Schlüssel für Lexware Office und die Zugangsdaten der KI-Anbieter unter „Verwaltung“ neu hinterlegen – oder vorher `SETTINGS_ENCRYPTION_KEY` vom alten Host in die Einstellungen des neuen übernehmen ([LEXWARE.md](LEXWARE.md), [AI.md](AI.md)).

Die Erweiterung pgvector legt `servicedesk-restore` vor dem Einspielen als `postgres` in der zweiten Datenbank an und überspringt ihre Einträge im Abzug; andernfalls scheiterte das Einspielen mit der Rolle der Anwendung („must be owner of extension vector“).

Die Datenbank wird immer ersetzt. Die Anhänge nur, wenn die Sicherung welche enthält; die bisherigen werden dann nicht gelöscht, sondern in einen Nachbarordner `storage.vor-wiederherstellung-<zeit>` verschoben (nach der Kontrolle von Hand löschen).

Eine Sicherung ist erst etwas wert, wenn die Wiederherstellung einmal geübt wurde – am besten auf einem zweiten Host.

## 6. Sicherheit

- **Eingänge:** Von außen erreichbar sind Caddy (80 für die Zertifikatsausstellung und die Umleitung auf HTTPS, 443 für die Anwendung) und der SSH-Dienst des Hosts. Die Web-Anwendung, PostgreSQL und Redis lauschen nur auf dem Host selbst.
- **Dienste:** Web-Anwendung und Worker laufen ohne besondere Rechte unter einem eigenen Benutzer. systemd schottet sie ab: Sie können nur die Dateiablage und ihren Cache beschreiben; Programmdateien, Einstellungen und Systemverzeichnisse sind für sie schreibgeschützt, `/home` und `/root` unsichtbar.
- **Build:** Abhängigkeiten werden unter dem Benutzer des Dienstes installiert und gebaut, nie als root. Die Dateien, die später als root laufen (Dienstdefinitionen, Sicherung), legt das Skript vorher beiseite – Code aus Abhängigkeiten kann sie nicht verändern.
- **Zugangsdaten:** Das Datenbankkennwort wird zufällig erzeugt, ebenso beim ersten Lauf der Schlüssel `SETTINGS_ENCRYPTION_KEY`, mit dem die Anwendung in der Oberfläche hinterlegte Zugangsdaten (API-Schlüssel für Lexware Office) verschlüsselt. Er bleibt bei jedem weiteren Lauf erhalten; ältere Hosts erhalten ihn beim nächsten Lauf – auch mit `--keep-config`. Es steht mit dem Clientschlüssel – und gegebenenfalls dem Clientschlüssel einer eigenen App-Registrierung für das Support-Postfach – in `/etc/servicedesk/servicedesk.env`, lesbar nur für root und die Gruppe des Dienstes. In Protokollen, Ausgaben und Befehlszeilen erscheinen keine Geheimnisse; die Datenbankmigrationen melden sich dafür über den lokalen Socket von PostgreSQL an, ohne Kennwort.
- **Updates:** Sicherheitsupdates von Ubuntu und Node.js werden täglich eingespielt; ein nötiger Neustart erfolgt nachts. Neue Versionen der Anwendung spielen Sie selbst ein.
- **SSH:** Das Skript ändert die Einstellungen des SSH-Dienstes nicht. Empfohlen: Anmeldung nur mit Schlüssel und der Zugriff nur aus dem eigenen Netz (Regel in der Firewall – das Skript lässt eine bestehende Einschränkung unangetastet).
- **Datenträger:** Datenbank, Anhänge und lokale Sicherungen liegen auf dem Datenträger des Hosts. Ob er verschlüsselt ist, entscheidet der Anbieter bzw. die Einrichtung des Hosts.

## 7. Fehlerbehebung

| Symptom | Ursache und Abhilfe |
|---|---|
| `SERVICEDESK_INSTALL_FAILED: …` | Die Meldung nennt den Schritt; die letzten Zeilen des Protokolls stehen darüber, alles Weitere in `/var/log/servicedesk-install.log`. Nach der Korrektur erneut starten |
| `SERVICEDESK_NEED_CLIENT_SECRET` | Auf dem Host liegt für die angegebene App-Registrierung kein Clientschlüssel: `ENTRA_CLIENT_SECRET` in die Konfigurationsdatei eintragen |
| `SERVICEDESK_NEED_MAIL_CLIENT_SECRET` | Für die in `MAIL_GRAPH_CLIENT_ID` genannte App-Registrierung des Postfachs liegt auf dem Host kein Clientschlüssel: `MAIL_GRAPH_CLIENT_SECRET` in die Konfigurationsdatei eintragen |
| „Dieser Host ist noch nicht vollständig eingerichtet“ | `--keep-config` setzt einen erfolgreichen Lauf mit `--config` voraus |
| Der Browser meldet ein ungültiges Zertifikat oder keine Verbindung | `sudo journalctl -u caddy -n 50`: Meist zeigt der DNS-Name noch nicht auf den Host, oder Port 80/443 ist von außen gesperrt. Caddy versucht es selbstständig erneut |
| „Die neue Version läuft nicht stabil“ | Das Skript hat zurückgeschaltet. Grund: `sudo journalctl -u servicedesk-web -u servicedesk-worker -n 50` aus der Zeit des Laufs (z. B. ungültige Einstellung) |
| Login endet mit „Für dieses Konto ist kein Zugang eingerichtet“ | Der Anmeldename steht nicht in `INITIAL_ADMIN_EMAILS` und ist nicht als Benutzer angelegt |
| E-Mails werden nicht abgerufen oder nicht gesendet | `sudo servicedesk-status` zeigt in den Zeilen „E-Mail“ und „E-Mail-Abruf“ das eingestellte Postfach und den letzten Fehler. Ursachen und Abhilfe: [MAIL.md](MAIL.md), Abschnitt 9 |
| Hintergrundjobs laufen nicht | `sudo journalctl -u servicedesk-worker -n 50`. Erreicht der Worker Redis nicht, beendet er sich mit einer klaren Meldung und wird neu gestartet |
| Sicherung fehlgeschlagen (`servicedesk-status`) | `sudo journalctl -u servicedesk-backup -n 30`: häufig eine abgelaufene oder falsche Zugriffssignatur (Status 403) |
| Der Datenträger läuft voll | `sudo du -xh --max-depth=2 /var /opt | sort -h | tail`: meist Anhänge, lokale Sicherungen oder alte Ordner `storage.vor-wiederherstellung-…` |
