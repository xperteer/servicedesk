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

1. **Verwaltung → Monitoring → Agent anlegen** (Kunde, Name). Der Einrichtungscode und der Installationsbefehl erscheinen nur einmal.
2. **Agent-Datei** aus dem Release „agent-v…“ des Repositorys laden (siehe unten), Prüfsumme prüfen, auf den Rechner im Kundennetz kopieren.
3. Installieren:
   - Windows (PowerShell als Administrator): `.\xperteer-agent.exe install --server https://<ServiceDesk> --code ABCD-EFGH-JKLM`
     – richtet den Windows-Dienst „xperteer ServiceDesk Agent“ ein (Konto LocalSystem, Start automatisch).
   - Linux (root, systemd): `sudo ./xperteer-agent-linux-amd64 install --server https://<ServiceDesk> --code ABCD-EFGH-JKLM`
4. Der Agent erscheint nach einigen Sekunden als **online**; die erste Systemdiagnose folgt nach etwa 20 Sekunden.
5. **Prüfungen** je Agent anlegen: TCP-Port (z. B. SQL Server 1433, HANA 30015, SAP-B1-Lizenzserver 30000), HTTP(S) (z. B. Service Layer `https://srv:50000/b1s/v1/`, optional Suchtext und Zertifikatswarnung), Windows-Dienst (Dienstname, z. B. `MSSQLSERVER`), Ping, Plattenplatz.

Weitere Befehle: `xperteer-agent status` (Einrichtung, Dienst, Verbindung, Prüfliste), `xperteer-agent uninstall`, `xperteer-agent version`.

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

## Agent-Dateien bauen und veröffentlichen

Quellcode im Verzeichnis `agent/` (Go, ohne Laufzeitumgebung). Der Ablauf `.github/workflows/agent.yml` prüft bei Änderungen (gofmt, vet für Linux und Windows, Tests) und baut bei einem Tag die Dateien:

```bash
git tag agent-v1.1.0 && git push origin agent-v1.1.0
```

Ergebnis: Release „Monitoring-Agent 1.1.0“ mit `xperteer-agent.exe` (Windows amd64), `xperteer-agent-linux-amd64`, `xperteer-agent-linux-arm64` und `SHA256SUMS`. Die Dateien sind **nicht code-signiert** – Windows SmartScreen kann beim ersten Start warnen. Für den breiten Einsatz bei Kunden empfiehlt sich ein Code-Signing-Zertifikat.

Lokal bauen: `cd agent && GOOS=windows GOARCH=amd64 go build -ldflags "-X main.Version=1.1.0" -o xperteer-agent.exe ./cmd/xperteer-agent`.

## Firewall und Datenschutz beim Kunden

- Ausgehend HTTPS (TCP 443) zur Adresse des ServiceDesk; ein Proxy aus den Umgebungsvariablen (`HTTPS_PROXY`) wird verwendet.
- Übertragen werden: Ergebnisse der Prüfungen (OK/Fehler, Antwortzeit, kurze Meldung) und die Systemdiagnose (siehe oben). Die Ziele der Prüfungen (Rechnernamen, Ports, Adressen) pflegt xperteer im ServiceDesk.
- Ergebnisse werden nach 30 Tagen gelöscht; die Tagesverfügbarkeit bleibt als Zusammenfassung erhalten.

## Stand der Prüfung

- Server: Integrationstests (Einrichtung, Schlüssel, Kundentrennung, Zustandswechsel, Tickets, Wartungsfenster, Diagnose) und E2E-Test.
- Agent: Go-Tests der Prüfarten, des Ablaufs und der Diagnose; der **echte Agent unter Linux** wurde gegen einen lokalen ServiceDesk eingerichtet und betrieben (Prüfungen, Diagnose, „Aktualisieren“ nach 12 Sekunden geliefert).
- **Noch nicht auf einem Windows-Server getestet** (Dienst, DPAPI, Registrierung, Dienstliste werden für Windows gebaut und geprüft, aber nicht ausgeführt). Erster Test: Agent auf einem SAP-B1-Server in Ihrem eigenen Netz installieren.

## Installed Base

Unter **Auswertung → Installed Base** (`/reports/installed-base`, Recht „Auswertung“) steht, was bei den Kunden läuft – verdichtet aus der Systemdiagnose der Agenten: **SAP Business One** (Server vor Server Tools vor Client, höchste Version), **SQL Server** (Jahrgang und Version, ohne Werkzeuge wie Management Studio oder Native Client), **SAP HANA** (unter Linux mit Version aus `exe/manifest` der Instanz, ab Agent 1.2.0), **Crystal Reports**, Betriebssystem, TeamViewer-ID und Agent-Version. Oben die Verteilung je Version, darunter alle Rechner (filterbar) und ein CSV-Export für Excel. Dieselben Angaben stehen im Steckbrief des Kunden. Grundlage sind nur Namen und Versionen installierter Programme – unter Linux ist die Version von SAP Business One nicht ermittelbar.

