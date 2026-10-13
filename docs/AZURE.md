# Betrieb in Azure

Für Azure gibt es zwei Varianten, jeweils mit einem Skript, das alles mit der Azure CLI aufsetzt:

| | Kleiner Host (ohne Docker) | Container Apps |
|---|---|---|
| Skript | `infra/azure/servicedesk-vm.sh` | `infra/azure/servicedesk-azure.sh` |
| Anleitung | [AZURE-VM.md](AZURE-VM.md) | dieses Dokument |
| Aufbau | eine virtuelle Maschine mit Anwendung, PostgreSQL, Redis und Webserver | Container Apps, PostgreSQL Flexible Server im privaten Netz, Azure Files, Container Registry |
| Kosten (Größenordnung) | 35–45 € im Monat | 60–90 € im Monat |
| Sicherung | nächtlich in ein Speicherkonto (Datenbank und Anhänge), 30 Tage | Datenbank durch Azure (14 Tage, auf einen Zeitpunkt genau); Anhänge von Hand einzurichten |
| Ausfall des Rechners | Wiederherstellung von Hand aus der Sicherung | Datenbank und Container werden von Azure betrieben und neu gestartet |
| Pflege des Betriebssystems | automatische Sicherheitsupdates auf dem Host | entfällt |

Für zwei Mitarbeiter genügt der kleine Host; er ist günstiger und einfacher zu durchschauen. Die Variante mit Container Apps lohnt sich, wenn die Datenbank von Azure betrieben werden soll. Beide Varianten lassen sich nicht in derselben Ressourcengruppe mischen. Die Kostenangaben sind Schätzungen; maßgeblich ist der Azure-Preisrechner.

Der Rest dieses Dokuments beschreibt die Variante mit **Container Apps**: Das Skript `infra/azure/servicedesk-azure.sh` setzt Datenbank, Container, Dateiablage und die App-Registrierung für die Anmeldung über Microsoft Entra ID auf.

> **Stand der Prüfung:** Das Skript wurde noch nicht gegen ein echtes Azure-Abonnement ausgeführt – in der Umgebung, in der es entstand, war Azure nicht erreichbar. Geprüft sind: die Befehle und Parameter gegen die Dokumentation und den Quelltext der Azure CLI, der gesamte Ablauf in einem Trockenlauf mit nachgebildeter CLI (`npm run test:infra`, 57 Prüfungen) und die Schritte des Dockerfiles auf Dateiebene. Der erste echte Lauf ist deshalb auch der erste Test des Container-Builds. Abschnitt 9 nennt, worauf dabei zu achten ist. Schlägt ein Schritt fehl, lässt sich das Skript nach der Korrektur einfach erneut starten.

## 1. Was angelegt wird

```
Internet ──HTTPS──► Container App „sd-app“ (Web, 1 Replikat)
                         │                     ┌─ Container App „sd-worker“ (Hintergrundjobs)
                         │                     ├─ Container App „sd-redis“  (nur intern, mit Kennwort)
   Container-Apps-Umgebung im virtuellen Netz ─┤
                         │                     └─ Azure Files „attachments“ (Anhänge)
                         ▼
        PostgreSQL Flexible Server (privates Subnetz, kein öffentlicher Endpunkt)
```

| Ressource | Zweck | Einstellung |
|---|---|---|
| Ressourcengruppe `rg-servicedesk` | Klammer um alles | Region `germanywestcentral` (Frankfurt) |
| Virtuelles Netz mit zwei Subnetzen | Container Apps und Datenbank | Datenbank nur aus diesem Netz erreichbar |
| PostgreSQL Flexible Server | Datenbank | Version 16, `Standard_B1ms`, 32 GB, Sicherungen 14 Tage, TLS erzwungen |
| Container Registry (Basic) | Images der Anwendung | Build läuft in Azure (`az acr build`), lokal ist kein Docker nötig |
| Container-Apps-Umgebung | Web, Worker, Redis | Je 1 Replikat; Logs in einem Log-Analytics-Arbeitsbereich |
| Speicherkonto mit Dateifreigabe | Anhänge | In Web und Worker unter `/data/storage` eingebunden |
| App-Registrierung in Entra ID | Anmeldung – und, falls eingerichtet, Zugriff auf das Support-Postfach | Nur Konten des eigenen Mandanten, Umleitungs-URI passend zur Adresse. Berechtigungen für Postfächer erteilt das Skript nicht ([MAIL.md](MAIL.md)) |

Die Ressourcen liegen in der Ressourcengruppe. Zwei Ausnahmen: die App-Registrierung (sie gehört zum Mandanten) und eine zweite, von Azure selbst angelegte und verwaltete Ressourcengruppe für die Netzinfrastruktur der Container-Apps-Umgebung (Name beginnt mit `ME_`); sie verschwindet mit der Umgebung.

PostgreSQL, die Container Apps, die Registry, das Speicherkonto und Log Analytics kosten laufend Geld; die Größenordnung zeigt der Azure-Preisrechner für die oben genannten Einstellungen.

Die Web-App wendet bei jedem Start zuerst die Datenbankmigrationen an und stellt die Basis-Stammdaten sicher. Der Worker wird erst ausgerollt, wenn die neue Revision der Web-App bereit ist.

## 2. Voraussetzungen

- Ein Azure-Abonnement mit der Rolle **Mitwirkender** oder **Besitzer**.
- Das Recht, in Entra ID **Anwendungen zu registrieren** (Standard für Benutzer, in manchen Mandanten Administratoren vorbehalten – dann siehe „Vorhandene App-Registrierung verwenden“).
- Eine aktuelle Azure CLI (`az upgrade`), `bash` und `git`; `curl` ist optional. Am einfachsten ist die **Azure Cloud Shell** (Bash) im Azure-Portal: Dort ist alles vorhanden und Sie sind bereits angemeldet.

## 3. Bereitstellen

In der Azure Cloud Shell:

```bash
gh auth login                                   # einmalig: Zugriff auf das private Repository
gh repo clone xperteer/servicedesk
cd servicedesk
az account set --subscription "<Name oder ID>"  # nur bei mehreren Abonnements
infra/azure/servicedesk-azure.sh deploy
```

Das Skript zeigt zuerst Abonnement, Mandant, Region, den ersten Administrator und die kostenpflichtigen Ressourcen an und fragt nach. Der erste Lauf dauert etwa 20 bis 30 Minuten (am längsten: Image-Build, Datenbank, Container-Apps-Umgebung). Am Ende steht die Adresse der Anwendung.

**Zeitlimit der Cloud Shell:** Sie beendet Sitzungen nach 20 Minuten ohne Tastatureingabe – auch wenn ein Skript läuft. Drücken Sie während des Laufs gelegentlich die Eingabetaste. Wird die Sitzung trotzdem beendet, starten Sie `deploy` einfach erneut: Vorhandenes wird erkannt und der Lauf setzt fort; auf Ressourcen, die Azure noch bereitstellt, wartet das Skript. Alternativ läuft das Skript auf jedem Rechner mit Azure CLI (`az login`).

**Erste Anmeldung:** Adresse öffnen und mit dem Microsoft-Konto anmelden, mit dem das Skript ausgeführt wurde – dieses Konto wird Administrator. Weitere Benutzer legen Sie unter *Verwaltung → Benutzer* an. Beim ersten Login fragt Microsoft einmalig nach der Zustimmung, dass die Anwendung Name und Anmeldename lesen darf.

**E-Mail-Anbindung:** Mit `SD_MAIL_MAILBOX=support@firma.de` (Abschnitt 5) rufen Web-App und Worker das Support-Postfach ab und senden öffentliche Antworten per E-Mail. `deploy` trägt dafür nur die Einstellungen ein und nennt am Ende die App-Registrierung. Den Zugriff auf das Postfach erteilen Sie einmalig selbst in Exchange Online – beschränkt auf genau dieses Postfach. Anleitung, erster Test und Fehlerbehebung: [MAIL.md](MAIL.md).

Demo-Daten gibt es in dieser Umgebung bewusst nicht: Das Demo-Skript verweigert die Ausführung im Produktionsmodus.

## 4. Laufender Betrieb

```bash
git pull && infra/azure/servicedesk-azure.sh update   # neue Version bauen und ausrollen
infra/azure/servicedesk-azure.sh status               # Adresse, Health, Revisionen
infra/azure/servicedesk-azure.sh logs app             # Logs: app | worker | redis
infra/azure/servicedesk-azure.sh destroy              # alles entfernen (mit Rückfrage)
```

- `update` baut ein neues Image und rollt es erst für die Web-App (inklusive Migrationen), dann für den Worker aus. Maßgeblich ist, dass die **neue Revision** bereit wird – bis dahin bedient die alte Revision weiter. Wird die neue nicht bereit, bricht das Skript ab und der Worker bleibt auf dem alten Stand. Konfiguration und Zugangsdaten bleiben unverändert.
- `deploy` lässt sich jederzeit wiederholen: Vorhandenes wird erkannt, nichts doppelt angelegt, Zugangsdaten bleiben erhalten. Die Einstellungen der Anwendung werden dabei neu gesetzt – siehe Abschnitt 5.
- `SD_ROTATE_SECRETS=1 infra/azure/servicedesk-azure.sh deploy` erneuert Datenbankkennwort, Redis-Kennwort und den geheimen Clientschlüssel und startet alle drei Apps damit neu. Die bisherigen Clientschlüssel der eigenen App-Registrierung werden nach dem erfolgreichen Ausrollen entfernt. **Der Clientschlüssel läuft nach einem Jahr ab** – vorher einmal auf diese Weise erneuern, sonst schlägt die Anmeldung fehl; mit ihr fallen auch Abruf und Versand von E-Mails aus, solange die E-Mail-Anbindung dieselbe App-Registrierung verwendet. Den Clientschlüssel einer eigenen App-Registrierung für das Postfach (`SD_MAIL_GRAPH_CLIENT_ID`) erneuert das Skript nicht. Bricht ein solcher Lauf ab, nennt das Skript den Befehl zum Wiederholen.
- `destroy` löscht die Ressourcengruppe mit allen Daten und Sicherungen sowie die zugehörige App-Registrierung. Eine Ressourcengruppe, die schon vor dem ersten `deploy` bestand oder die Host-Variante enthält, wird nur mit `SD_FORCE_DESTROY=1` gelöscht.

## 5. Einstellungen

Alle Angaben sind optional. Sie werden als Umgebungsvariablen vor dem Aufruf gesetzt (`SD_LOCATION=westeurope infra/azure/servicedesk-azure.sh deploy`) oder dauerhaft in die Datei `infra/azure/settings.env` geschrieben. Format: eine Zeile je `SD_NAME=Wert`, ohne `export` und ohne Kommentar hinter dem Wert; Zeilen mit `#` am Anfang sind Kommentare. Die Datei wird nicht ins Repository übernommen. Beim Aufruf gesetzte Umgebungsvariablen haben Vorrang; `SD_SETTINGS_FILE` nennt bei Bedarf eine andere Datei.

**Wichtig:** Jeder `deploy` setzt die Einstellungen der Anwendung neu. Was Sie nicht angeben, fällt auf den Standard zurück – auch `SD_ADMIN_EMAILS`, `SD_APP_HOSTNAME`, eine vorgegebene App-Registrierung oder das Postfach der E-Mail-Anbindung (ohne `SD_MAIL_MAILBOX` wird sie ausgeschaltet). Abweichungen vom Standard gehören deshalb in `settings.env`. Region, Ressourcengruppe und Präfix bestimmen die Namen aller Ressourcen und müssen bei jedem Aufruf dieselben sein.

| Variable | Standard | Bedeutung |
|---|---|---|
| `SD_LOCATION` | `germanywestcentral` | Azure-Region. Für Datenhaltung in der EU eine EU-Region wählen |
| `SD_RESOURCE_GROUP` | `rg-servicedesk` | Name der Ressourcengruppe |
| `SD_PREFIX` | `sd` | Präfix der Ressourcennamen (2–8 Kleinbuchstaben/Ziffern) |
| `SD_ADMIN_EMAILS` | angemeldetes Azure-Konto | Anmeldenamen, die beim ersten Login Administrator werden (kommagetrennt). Bei Gastkonten zwingend anzugeben |
| `SD_APP_HOSTNAME` | von Azure vergebene Adresse | Eigene Domain der Anwendung (ohne `https://`); stellt `APP_URL` und Umleitungs-URI um |
| `SD_ENTRA_APP_NAME` | `xperteer ServiceDesk`, bei anderer Ressourcengruppe mit deren Namen in Klammern | Anzeigename der App-Registrierung (beim Anlegen). Muss im Mandanten eindeutig sein |
| `SD_ENTRA_CLIENT_ID`, `SD_ENTRA_CLIENT_SECRET` | – | Vorhandene App-Registrierung verwenden statt eine anzulegen |
| `SD_ENTRA_AUTO_PROVISION` | `false` | `true`: jedes Konto des Mandanten wird beim ersten Login Agent |
| `SD_IMAGE` | – | Bereits in die Registry geschobenes Image verwenden statt in Azure zu bauen |
| `SD_PG_SKU`, `SD_PG_TIER`, `SD_PG_STORAGE_GB`, `SD_PG_VERSION`, `SD_PG_BACKUP_DAYS` | `Standard_B1ms`, `Burstable`, `32`, `16`, `14` | Größe, Version und Sicherung der Datenbank (nur beim Anlegen wirksam) |
| `SD_PG_SSLMODE` | `require` | `require`: verschlüsselt, die Anwendung prüft das Serverzertifikat. `no-verify`: verschlüsselt ohne Prüfung – nur als vorübergehender Ausweg, siehe Abschnitt 9 |
| `SD_SHARE_QUOTA_GB` | `100` | Größe der Dateifreigabe für Anhänge (nur beim Anlegen wirksam) |
| `SD_REDIS_IMAGE` | `docker.io/library/redis:7-alpine` | Image für Redis |
| `SD_MAX_UPLOAD_MB`, `SD_SESSION_TTL_HOURS`, `SD_SESSION_MAX_HOURS`, `SD_AUTO_CLOSE_SOLVED_AFTER_DAYS`, `SD_LOG_LEVEL` | wie `.env.example` | Einstellungen der Anwendung |
| `SD_MAIL_MAILBOX` | – (E-Mail-Anbindung aus) | Adresse des Support-Postfachs in Exchange Online. Schaltet die E-Mail-Anbindung in Web-App und Worker ein; ohne die Angabe schaltet der nächste `deploy` sie wieder aus. Die Berechtigung für das Postfach ist einmalig von Hand zu erteilen: [MAIL.md](MAIL.md) |
| `SD_MAIL_TICKET_TAG`, `SD_MAIL_SYNC_INTERVAL_SECONDS`, `SD_MAIL_MAX_ATTACHMENTS_MB` | `SD`, `60`, `20` | Kürzel der Ticketkennung im Betreff (2–8 Zeichen, A–Z und 0–9; nach der Inbetriebnahme nicht mehr ändern), Abstand des Abrufs in Sekunden (30–3600), Obergrenze für die Anhänge einer ausgehenden E-Mail in MB (1–100). Nur wirksam mit `SD_MAIL_MAILBOX` |
| `SD_MAIL_GRAPH_CLIENT_ID`, `SD_MAIL_GRAPH_CLIENT_SECRET`, `SD_MAIL_GRAPH_TENANT_ID` | App-Registrierung und Mandant der Anmeldung | eigene App-Registrierung (und gegebenenfalls anderer Mandant) für den Zugriff auf das Postfach. Der Clientschlüssel liegt als Geheimnis `mail-graph-client-secret` in den Container Apps und muss nur beim ersten Mal angegeben werden: Solange die Anwendungs-ID dieselbe bleibt, gilt der ausgerollte weiter. Er kann danach aus `settings.env` entfernt werden |
| `SD_ROTATE_SECRETS` | `0` | `1`: Zugangsdaten erneuern (nicht den Clientschlüssel einer eigenen App-Registrierung für das Postfach) |
| `SD_KEEP_ENTRA_APP`, `SD_FORCE_DESTROY` | `0` | Für `destroy`: App-Registrierung behalten bzw. auch eine nicht selbst angelegte Ressourcengruppe löschen |
| `SD_ASSUME_YES` | `0` | `1`: keine Rückfragen (für Automatisierung) |

### Mehrere Umgebungen

Test und Produktion im selben Mandanten sind möglich: jeweils eine eigene Ressourcengruppe (`SD_RESOURCE_GROUP=rg-servicedesk-test`). Jede Bereitstellung bekommt ihre eigene App-Registrierung mit eigenem Namen, zum Beispiel „xperteer ServiceDesk (rg-servicedesk-test)“; die Zuordnung steht als Kennzeichnung `servicedeskEntraAppId` an der Ressourcengruppe.

Gibt es im Mandanten bereits eine App-Registrierung mit dem vorgesehenen Namen, die nicht zu dieser Bereitstellung gehört, bricht das Skript ab, statt sie zu verändern. Dann entweder `SD_ENTRA_APP_NAME` anders wählen oder die vorhandene Registrierung bewusst vorgeben (nächster Abschnitt).

### Vorhandene App-Registrierung verwenden

Wenn Sie in Entra ID keine Anwendungen registrieren dürfen, legt ein Administrator die Registrierung an (Kontotyp: nur dieses Organisationsverzeichnis, Plattform „Web“) und erzeugt einen geheimen Clientschlüssel. Das Skript nennt beim Lauf die einzutragende Umleitungs-URI. In `infra/azure/settings.env`:

```
SD_ENTRA_CLIENT_ID=<Anwendungs-ID>
SD_ENTRA_CLIENT_SECRET=<Schlüssel>
```

## 6. Sicherheit und Datenschutz

- **Datenbank:** kein öffentlicher Endpunkt; erreichbar nur aus dem virtuellen Netz der Anwendung. Die Verbindung ist verschlüsselt (`sslmode=require`), die Anwendung prüft dabei das Serverzertifikat.
- **Eingänge:** Nur die Web-App nimmt Anfragen von außen an, ausschließlich über HTTPS und geschützt durch die Entra-ID-Anmeldung. Redis ist nur innerhalb der Umgebung erreichbar, der Worker hat keinen Eingang.
- **Speicherkonto und Registry** haben öffentliche Endpunkte, die nur mit Schlüssel bzw. Kennwort zugänglich sind (TLS erzwungen, kein anonymer Zugriff). Wer das einschränken will: siehe Abschnitt 7.
- **Zugangsdaten:** werden vom Skript zufällig erzeugt, liegen als Geheimnisse der Container Apps in Azure und erscheinen weder in der Ausgabe noch im Repository. Eine lokale Zustandsdatei gibt es nicht; einzige Ausnahme ist der Clientschlüssel einer von Hand vorgegebenen App-Registrierung in `settings.env` (Anmeldung: bei jedem `deploy`; Postfach: nur beim ersten Mal). Variablen wie `DATABASE_URL` aus der aufrufenden Shell werden nie übernommen.
- **Region:** Alle Daten liegen in der gewählten Region; Standard ist Frankfurt. Mit eingeschalteter E-Mail-Anbindung tauscht die Anwendung E-Mails mit dem Postfach in Exchange Online aus; was dabei gespeichert wird, beschreibt [MAIL.md](MAIL.md), Abschnitt 8.
- **Sicherungen:** PostgreSQL sichert automatisch und erlaubt die Wiederherstellung auf einen Zeitpunkt der letzten 14 Tage. **Die Dateifreigabe mit den Anhängen wird nicht automatisch gesichert** – siehe nächster Abschnitt.
- **Audit-Log:** Die protokollierte IP-Adresse stammt aus dem Eintrag, den Azure Container Apps selbst an `X-Forwarded-For` anhängt; vom Client mitgeschickte Werte werden ignoriert.

## 7. Bewusst nicht automatisiert

Diese Punkte hängen von Ihren Vorgaben ab und sind vor dem Betrieb mit echten Kundendaten zu entscheiden:

- **Zugriff auf das Support-Postfach:** Die Berechtigung der App-Registrierung für das Postfach wird in Exchange Online vergeben, beschränkt auf genau dieses Postfach ([MAIL.md](MAIL.md), Abschnitt 3). Das Skript erteilt der App-Registrierung keine Berechtigungen für Microsoft Graph – eine dort erteilte Berechtigung gälte für alle Postfächer des Mandanten.
- **Zugriff auf feste IP-Adressen beschränken** (Büro, VPN) – die Anwendung ist ein internes Werkzeug:
  ```bash
  az containerapp ingress access-restriction set --name sd-app --resource-group rg-servicedesk \
    --rule-name buero --ip-address 203.0.113.10/32 --action Allow
  ```
  Sobald eine Allow-Regel existiert, wird jeder andere Zugriff abgewiesen. Das Skript funktioniert weiter: Es wertet den Zustand der Revision aus und meldet die abgewiesene Abfrage von außen nur als Hinweis.
- **Sicherung der Anhänge:** Azure Backup für die Dateifreigabe `attachments` einrichten (Recovery-Services-Tresor), passend zur Aufbewahrung der Datenbank.
- **Eigene Adresse** (z. B. `servicedesk.xperteer.de`): Domain mit verwaltetem Zertifikat an die Container App `sd-app` binden (Azure-Portal → Container App → Benutzerdefinierte Domänen). Sobald sie erreichbar ist, `SD_APP_HOSTNAME=servicedesk.xperteer.de` in `settings.env` eintragen und `deploy` ausführen – das stellt die Anwendung und die Umleitungs-URI der Anmeldung um.
- **Speicherkonto und Registry abschotten:** Zugriff auf das virtuelle Netz beschränken (Dienstendpunkt bzw. privater Endpunkt) und für die Registry eine verwaltete Identität statt des Administratorkontos verwenden.
- **Benachrichtigung bei Störungen:** Warnregeln in Azure Monitor (App nicht bereit, Datenbank-Speicher, Worker-Neustarts).
- **Eigener Datenbankbenutzer:** Die Anwendung verwendet das Administratorkonto des Servers, weil sie auch die Migrationen ausführt.

## 8. Fehlerbehebung

| Symptom | Ursache und Abhilfe |
|---|---|
| `az acr build` wird abgelehnt (ACR Tasks nicht erlaubt) | In manchen Abonnements (Testguthaben) sind Builds in der Registry gesperrt. Dann auf einem Rechner mit Docker bauen und schieben: `az acr login -n <registry>`, `docker build -t <registry>.azurecr.io/servicedesk:manuell .`, `docker push <registry>.azurecr.io/servicedesk:manuell` – und mit `SD_IMAGE=<registry>.azurecr.io/servicedesk:manuell` bereitstellen. Den Namen der Registry nennt das Skript |
| Der Build scheitert mit `toomanyrequests` | Docker Hub begrenzt anonyme Abrufe der Basis-Images. Einige Minuten warten und `deploy` erneut starten |
| Der Image-Build bricht in einem Dockerfile-Schritt ab | Die Ausgabe zeigt den Schritt. Bitte die letzten Zeilen weitergeben – der Build wurde bisher nur auf Dateiebene nachgestellt |
| PostgreSQL lässt sich in der Region nicht anlegen | Für manche Abonnements ist die Region gesperrt. Andere EU-Region wählen: `SD_LOCATION=westeurope` mit neuer Ressourcengruppe |
| „Die App-Registrierung konnte nicht angelegt werden“ | Recht zum Registrieren von Anwendungen fehlt – siehe „Vorhandene App-Registrierung verwenden“ |
| „… fehlt der Clientschlüssel: Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen“ | Für die in `SD_MAIL_GRAPH_CLIENT_ID` genannte Registrierung ist noch kein Schlüssel ausgerollt (erste Bereitstellung, andere Registrierung), oder die CLI liefert das vorhandene Geheimnis nicht im Klartext: `SD_MAIL_GRAPH_CLIENT_SECRET` mitgeben. Der Abbruch geschieht, bevor etwas verändert wird |
| E-Mails werden nicht abgerufen oder nicht gesendet | `status` nennt das ausgerollte Postfach (oder „ausgeschaltet“); den Grund zeigt `logs worker`. Ursachen und Abhilfe: [MAIL.md](MAIL.md), Abschnitt 9. Nach einem `deploy` ohne `SD_MAIL_MAILBOX` ist die Anbindung ausgeschaltet |
| „Die neue Revision … wird nicht bereit“ | `infra/azure/servicedesk-azure.sh logs app` zeigt den Grund (Migration, Konfiguration, Datenbankverbindung). Nach der Korrektur `deploy` erneut starten |
| Login endet mit „Für dieses Konto ist kein Zugang eingerichtet“ | Der Anmeldename steht nicht in `SD_ADMIN_EMAILS` und ist nicht als Benutzer angelegt. `SD_ADMIN_EMAILS` korrigieren und `deploy` erneut ausführen |
| Microsoft meldet „Genehmigung durch Administrator erforderlich“ | Im Mandanten ist die Zustimmung durch Benutzer abgeschaltet: Ein Administrator erteilt sie im Entra Admin Center bei der Unternehmensanwendung „xperteer ServiceDesk“ |
| Hintergrundjobs laufen nach einem Redis-Neustart nicht | Der Worker legt fehlende Zeitpläne innerhalb einer Minute selbst neu an (Log: „Zeitpläne fehlten in Redis …“). Sonst: `logs worker` |

## 9. Beim ersten echten Lauf beobachten

Diese Punkte ließen sich ohne Azure nicht abschließend klären. Bei allen gilt: Meldung aus den Logs weitergeben, dann lässt es sich gezielt beheben.

- **Image-Build:** erster echter Lauf des Dockerfiles.
- **Zertifikatsprüfung der Datenbankverbindung:** Die Anwendung prüft das Serverzertifikat gegen die in Node.js enthaltenen Stammzertifikate. Zeigen die Logs der Web-App beim Start einen Zertifikatsfehler (`self-signed certificate`, `unable to verify`, `altnames`), hilft vorübergehend `SD_PG_SSLMODE=no-verify` (weiterhin verschlüsselt, im privaten Netz). Dann bitte melden – die saubere Lösung ist, das richtige Stammzertifikat mitzugeben.
- **Schreibrechte auf der Dateifreigabe:** Der Container läuft nicht als root. Schlägt das Hochladen von Anhängen mit `EACCES` fehl, braucht die Einbindung der Freigabe feste Benutzer-IDs.
- **E-Mail-Anbindung:** Sie wurde noch nie gegen ein echtes Postfach ausgeführt. Was dabei zu beobachten ist, steht in [MAIL.md](MAIL.md), Abschnitte 3.5 und 5.
- **Zustand des Workers:** Der Worker hat keinen Eingang, Azure kann seine Bereitschaft deshalb nur am laufenden Prozess erkennen. Erreicht er Redis nicht, beendet er sich nach 30 Sekunden mit einer klaren Meldung und wird neu gestartet. Nach `deploy` mit `logs worker` prüfen, dass „Worker gestartet“ erscheint.

## 10. Trockenlauf

```bash
npm run test:infra
```

führt beide Azure-Skripte gegen eine Attrappe der Azure CLI aus (`infra/azure/test/mock/az`) und prüft für diese Variante Ablauf, Reihenfolge, Wiederholbarkeit, das Verhalten nach Abbrüchen, den Umgang mit Sonderzeichen in Geheimnissen, die erzeugten Definitionen der Container Apps und die Einstellungen der E-Mail-Anbindung (Prüfung vor dem ersten Anlegen, Variablen und Geheimnis in Web-App und Worker, Ausschalten, keine Graph-Berechtigung für die App-Registrierung). Die Attrappe bildet auch nach, dass geänderte Geheimnisse laufende Container erst mit einer neuen Revision erreichen. Benötigt `bash` und `python3` mit PyYAML. Nach Änderungen am Skript bitte ausführen.
