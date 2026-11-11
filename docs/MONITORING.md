# Monitoring und Systemdiagnose

Ein kleiner **Agent** im Netz des Kunden prüft interne Systeme (SAP Business One, SQL Server/HANA, Dienste, Webanwendungen, Plattenplatz) und meldet die Ergebnisse per HTTPS an den ServiceDesk. Fällt etwas aus, entstehen ein Ticket und eine Benachrichtigung; ist es wieder erreichbar, ein Vermerk im Ticket. Zusätzlich liefert der Agent eine **Systemdiagnose** seines Rechners, die im Ticket (Steckbrief) und auf der Kundenseite steht.

```
Kundennetz                                    ServiceDesk (Azure)
┌──────────────────────────────┐  HTTPS 443   ┌─────────────────────────────────────┐
│ xperteer-agent (Dienst)      │ ───────────► │ /api/agent/v1/config     Prüfliste  │
│  Prüfungen (Port, HTTP,      │  Ergebnisse, │ /api/agent/v1/results    Ergebnisse │
│  Dienst, Ping, Plattenplatz) │  Diagnose    │ /api/agent/v1/inventory  Diagnose   │
│  Systemdiagnose alle 6 Std.  │ ◄─────────── │ Worker monitoring.evaluate:         │
│  und auf Anforderung         │  Prüfliste,  │ Ausfall → Ticket + Benachrichtigung │
└──────────────────────────────┘  Anforderung └─────────────────────────────────────┘
```

## Grundsätze

- **Nur ausgehend:** Der Agent baut ausschließlich HTTPS-Verbindungen zum ServiceDesk auf. Kein eingehender Port, kein VPN.
- **Keine Befehle:** Der Agent führt nur fest eingebaute Prüfarten mit Parametern aus. Es gibt keine Prüfart, die einen Befehl, ein Skript oder einen Programmpfad annimmt – auch nicht über die Prüfliste vom Server.
- **Nur lesen:** Die Systemdiagnose liest Namen, Versionen und Zustände (Betriebssystem, Laufwerke, Dienste, installierte SAP-/SQL-/HANA-Komponenten). Keine Zugangsdaten, Benutzer, Dokumente oder Datenbankinhalte.
- **TeamViewer (ab Agent 1.2.0):** Ist TeamViewer installiert, meldet die Systemdiagnose dessen ID und Version – unter Windows aus der Registry (`HKLM\SOFTWARE\TeamViewer`, `WOW6432Node`, ältere Versionen in `Version…`-Unterschlüsseln), unter Linux aus `/etc/teamviewer/global.conf`. Die ID steht im Steckbrief und in der Fernwartung im Ticket (Kopieren, Verbinden). Verbinden verlangt weiterhin die Freigabe bzw. das Kennwort des Kunden. Kein Kennwort wird gelesen.
- **Eigener Schlüssel je Agent:** Einrichtung mit einem einmaligen Code (24 Stunden gültig). Der Schlüssel liegt unter Windows mit DPAPI geschützt, unter Linux mit Dateirechten 0600 (root). Gesperrte oder entfernte Agenten werden abgelehnt (401).
- **Nicht vertrauenswürdig:** Alles, was ein Agent meldet, wird begrenzt und bereinigt (Zod). Ein Agent sieht und meldet nur Prüfungen seines Kunden.

## Einrichten

### Empfohlen: Download-Link (ab Agent 1.3.0)

1. **Verwaltung → Monitoring → „Schlüssel für Kunden“**: Kunde wählen, Gültigkeit (Vorgabe 14 Tage, höchstens 90) und Höchstzahl der Rechner (Vorgabe 25). Der Schlüssel (16 Zeichen) erscheint nur einmal; gespeichert wird sein Hash.
2. **Link an den Kunden schicken** („Link kopieren“ oder „E-Mail an den Kunden vorbereiten“ – die E-Mail geht aus Ihrem eigenen Postfach). Der Link lädt `xperteer-agent--<Server>--<Schlüssel>.exe`: dieselbe Programmdatei, Server und Schlüssel stehen im Dateinamen.
3. **Der Kunde doppelklickt** die Datei und bestätigt die Rückfrage von Windows (Administratorrechte). Der Agent richtet sich als Dienst ein und bestätigt das in einem Fenster. Die Datei darf nicht umbenannt werden („ (1)“ vom Browser stört nicht).
4. **Mehrere Rechner je Kunde:** Dieselbe Datei bzw. derselbe Schlüssel gilt für alle Rechner des Kunden. Jeder Rechner erscheint mit seinem **Rechnernamen** als eigener Agent (umbenennen jederzeit möglich). Meldet sich ein Rechner mit demselben Namen erneut (Neuinstallation), behält sein Agent Prüfungen und Verlauf und erhält einen neuen Agent-Schlüssel – der alte gilt nicht mehr.
5. **Prüfungen** je Agent anlegen: TCP-Port (z. B. SQL Server 1433, HANA 30015, SAP-B1-Lizenzserver 30000), HTTP(S) (z. B. Service Layer `https://srv:50000/b1s/v1/`, optional Suchtext und Zertifikatswarnung), Windows-Dienst (Dienstname, z. B. `MSSQLSERVER`), Ping, Plattenplatz.

Linux (root, systemd) – der Dialog zeigt den fertigen Befehl:
`curl -fsSLo xperteer-agent https://<ServiceDesk>/api/agent/v1/download/xperteer-agent-linux-amd64 && chmod +x xperteer-agent && sudo ./xperteer-agent install --server https://<ServiceDesk> --code <Schlüssel>` (ARM-Server: `xperteer-agent-linux-arm64`).

**Sicherheit des Schlüssels:** Wer Link oder Schlüssel kennt, kann bis zum Ablauf Rechner für **diesen einen Kunden** einrichten (und einen vorhandenen Agenten gleichen Rechnernamens neu einrichten) – mehr nicht: kein Zugriff auf Daten, Tickets oder andere Kunden. Die Liste in der Verwaltung zeigt je Schlüssel, wie viele Rechner ihn genutzt haben; **Widerrufen** sperrt ihn sofort (eingerichtete Agenten laufen weiter). Gesperrte Agenten lassen sich mit einem Schlüssel nicht wieder einrichten. Jede Einrichtung steht im Audit-Log. Der Schlüssel steht in der Download-Adresse und damit im Zugriffsprotokoll des Webservers – deshalb die kurze Gültigkeit.

### Einzelner Agent mit Einrichtungscode

Wie bisher: **„Einzelnen Agenten anlegen“** (Kunde, Name) liefert einen einmaligen Code (12 Zeichen, 24 Stunden) – ebenfalls mit Download-Link für den Doppelklick oder als Befehl:

- Windows (PowerShell als Administrator): `.\xperteer-agent.exe install --server https://<ServiceDesk> --code ABCD-EFGH-JKLM` – richtet den Windows-Dienst „xperteer ServiceDesk Agent“ ein (Konto LocalSystem, Start automatisch).
- Linux (root, systemd): `sudo ./xperteer-agent install --server https://<ServiceDesk> --code ABCD-EFGH-JKLM`

Der Agent erscheint nach einigen Sekunden als **online**; die erste Systemdiagnose folgt nach etwa 20 Sekunden.

Weitere Befehle: `xperteer-agent status` (Einrichtung, Dienst, Verbindung, Prüfliste), `xperteer-agent uninstall`, `xperteer-agent version`.

## Automatische Aktualisierung (ab Agent 1.3.0)

- **Ablauf:** Mit der Prüfliste (alle 5 Minuten) nennt der ServiceDesk Version, Größe und SHA-256 der aktuellen Programmdatei für das System des Agenten. Ist sie **neuer** als die laufende, lädt der Agent sie von der eingerichteten Adresse, prüft Größe und Prüfsumme, startet sie zur Probe (`version`), tauscht die Programmdatei und beendet sich – die Dienststeuerung (Windows, Wiederherstellung nach 10 Sekunden) bzw. systemd startet die neue Version. Ungesendete Ergebnisse bleiben im Puffer erhalten.
- **Schutz:** nur HTTPS zur eingerichteten Adresse (Zertifikatsprüfung, keine Weiterleitung); die Prüfsumme kommt über die mit dem Agent-Schlüssel abgerufene Prüfliste; nie eine ältere oder gleiche Version; nach einem Fehlschlag frühestens nach 6 Stunden ein neuer Versuch mit derselben Version. Die bisherige Datei bleibt als `xperteer-agent.exe.old` bzw. `xperteer-agent.old` liegen (Rückweg von Hand: Dienst anhalten, Datei zurückbenennen, „Agenten automatisch aktualisieren“ abschalten).
- **Grenze:** Startet die neue Version zur Probe, fällt aber später im Betrieb aus, gibt es keinen automatischen Rückweg – der Agent erscheint dann als offline (Ticket wie bei jedem Ausfall).
- **Abschalten:** Verwaltung → Monitoring → Vorgaben → „Agenten automatisch aktualisieren“. Die Agentenliste zeigt „Aktualisierung steht aus“, solange ein Agent eine ältere Version meldet.
- **Ältere Agenten (bis 1.2.x)** kennen die Aktualisierung nicht – sie brauchen einmalig eine Neuinstallation (Download-Link genügt; der Agent behält bei gleichem Rechnernamen seine Prüfungen).
- **Linux:** Die Programmdatei liegt ab 1.3.0 unter `/opt/xperteer-agent/` (nur dieses Verzeichnis darf der Dienst beschreiben); eine Neuinstallation räumt `/usr/local/bin/xperteer-agent` auf.
- **Neue Version herausgeben:** `agent/VERSION` erhöhen und ausrollen – mehr nicht.

## Systemdiagnose

| Inhalt | Windows | Linux |
| --- | --- | --- |
| Betriebssystem, Build, Laufzeit | Registrierung (`ProductName`, `DisplayVersion`, `CurrentBuild.UBR`), `GetTickCount64` | `/etc/os-release`, `uname`, `sysinfo` |
| Arbeitsspeicher, Prozessorkerne | `GlobalMemoryStatusEx` | `sysinfo`, `/proc/meminfo` |
| Laufwerke | feste Laufwerke (`GetDiskFreeSpaceEx`) | echte Dateisysteme aus `/proc/mounts` |
| Dienste | relevante Dienste mit Zustand und Starttyp (Dienststeuerung, nur lesen) | – |
| Komponenten | installierte Programme mit Version (Systemsteuerung, 64 und 32 Bit), gefiltert auf SAP, Business One, B1if, SQL Server, HANA, Crystal Reports | SAP-HANA-Systeme (`/usr/sap/<SID>/HDB<Nr>`), SAP Business One Server-Komponenten (`/usr/sap/SAPBusinessOne`) |

- **Wann:** etwa 20 Sekunden nach dem Start, danach alle 6 Stunden – und auf **„Aktualisieren“** im Ticket bzw. auf der Kundenseite. Die Anforderung erreicht den Agenten mit der nächsten Antwort des Servers (Ergebnisse alle 10–60 Sekunden), in der Regel also innerhalb einer Minute.
- **Auffälligkeiten** (gelb): Laufwerk unter 10 % frei, automatisch startender Dienst läuft nicht, Arbeitsspeicher fast voll.
- **Veraltet:** Stand älter als 12 Stunden (z. B. Agent offline).
- Gespeichert wird nur die jüngste Diagnose je Agent (`MonitorAgent.inventory`).

## Agent-Dateien bauen und ausliefern

Quellcode im Verzeichnis `agent/` (Go, ohne Laufzeitumgebung); die Version steht in `agent/VERSION`. `agent/build.sh <Ziel>` baut `xperteer-agent.exe` (Windows amd64), `xperteer-agent-linux-amd64`, `xperteer-agent-linux-arm64`, `SHA256SUMS` und `manifest.json` (Version, Größe, SHA-256).

- **Beim Ausrollen:** `infra/azure/servicedesk-vm.sh` baut die Dateien auf dem Rechner, der ausrollt (GitHub Actions; Go nötig), und legt sie als `agent-dist` in die neue Version; das `Dockerfile` macht dasselbe für den Betrieb im Container (Einstellung `AGENT_DIST_DIR`, Vorgabe `./agent-dist`). Der ServiceDesk liefert sie unter `/api/agent/v1/download/<Datei>` aus – ohne Anmeldung (die Datei ist nicht geheim), höchstens 30 Downloads je Adresse in 10 Minuten, nur Dateien aus dem Manifest. Fehlt das Verzeichnis (Entwicklung, Ausrollen ohne Go), gibt es weder Download-Link noch Aktualisierung; die Verwaltung zeigt dann nur die Befehle.
- **Prüfung:** Der Ablauf „Prüfung“ prüft den Agenten auf jedem Arbeitszweig (gofmt, vet für Linux und Windows, Tests) und baut die Dateien zur Probe.
- **Release (optional):** Ein Tag `agent-vX.Y.Z` (muss zu `agent/VERSION` passen) hängt dieselben Dateien an ein Release des Repositorys (`.github/workflows/agent.yml`).

Die Dateien sind **nicht code-signiert** – Windows SmartScreen kann beim ersten Start warnen („Weitere Informationen“ → „Trotzdem ausführen“). Für den breiten Einsatz bei Kunden empfiehlt sich ein Code-Signing-Zertifikat.

## Firewall und Datenschutz beim Kunden

- Ausgehend HTTPS (TCP 443) zur Adresse des ServiceDesk; ein Proxy aus den Umgebungsvariablen (`HTTPS_PROXY`) wird verwendet.
- Übertragen werden: Ergebnisse der Prüfungen (OK/Fehler, Antwortzeit, kurze Meldung) und die Systemdiagnose (siehe oben). Die Ziele der Prüfungen (Rechnernamen, Ports, Adressen) pflegt xperteer im ServiceDesk.
- Ergebnisse werden nach 30 Tagen gelöscht; die Tagesverfügbarkeit bleibt als Zusammenfassung erhalten.

## Stand der Prüfung

- Server: Integrationstests (Einrichtung, Schlüssel, Kundentrennung, Zustandswechsel, Tickets, Wartungsfenster, Diagnose) und E2E-Test.
- Agent: Go-Tests der Prüfarten, des Ablaufs und der Diagnose; der **echte Agent unter Linux** wurde gegen einen lokalen ServiceDesk eingerichtet und betrieben (Prüfungen, Diagnose, „Aktualisieren“ nach 12 Sekunden geliefert).
- Selbstaktualisierung: Der **echte Agent unter Linux** hat sich von 1.0.0 auf 1.1.0 aktualisiert (Download, Prüfsumme, Probestart, Austausch, Neustart mit der neuen Version). Unter **Windows nicht ausgeführt**: Doppelklick-Einrichtung (Rückfrage nach Administratorrechten, Fenster), Austausch der laufenden Datei und Neustart über die Dienststeuerung.
- **Noch nicht auf einem Windows-Server getestet** (Dienst, DPAPI, Registrierung, Dienstliste werden für Windows gebaut und geprüft, aber nicht ausgeführt). Erster Test: Agent auf einem SAP-B1-Server in Ihrem eigenen Netz installieren.

## Installed Base

Unter **Auswertung → Installed Base** (`/reports/installed-base`, Recht „Auswertung“) steht, was bei den Kunden läuft – verdichtet aus der Systemdiagnose der Agenten: **SAP Business One** (Server vor Server Tools vor Client, höchste Version), **SQL Server** (Jahrgang und Version, ohne Werkzeuge wie Management Studio oder Native Client), **SAP HANA** (unter Linux mit Version aus `exe/manifest` der Instanz, ab Agent 1.2.0), **Crystal Reports**, Betriebssystem, TeamViewer-ID und Agent-Version. Oben die Verteilung je Version, darunter alle Rechner (filterbar) und ein CSV-Export für Excel. Dieselben Angaben stehen im Steckbrief des Kunden. Grundlage sind nur Namen und Versionen installierter Programme – unter Linux ist die Version von SAP Business One nicht ermittelbar.

