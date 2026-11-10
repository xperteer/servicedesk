// xperteer ServiceDesk Agent – prüft interne Systeme beim Kunden und meldet die Ergebnisse per HTTPS.
//
//	xperteer-agent install --server https://servicedesk.example.de --code ABCD-EFGH-JKLM
//	xperteer-agent uninstall
//	xperteer-agent run        (im Vordergrund; so startet ihn auch der Dienst)
//	xperteer-agent status
//	xperteer-agent version
//
// Ohne Befehl gestartet (Doppelklick) richtet sich der Agent ein, wenn sein Dateiname Server und Schlüssel enthält:
// „xperteer-agent--servicedesk.example.de--ABCD-EFGH-JKLM-NPQR.exe“ – so liefert ihn der ServiceDesk aus.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"runtime"
	"time"

	"xperteer.com/servicedesk-agent/internal/api"
	"xperteer.com/servicedesk-agent/internal/checks"
	"xperteer.com/servicedesk-agent/internal/platform"
	"xperteer.com/servicedesk-agent/internal/runner"
	"xperteer.com/servicedesk-agent/internal/setup"
	"xperteer.com/servicedesk-agent/internal/store"
	"xperteer.com/servicedesk-agent/internal/update"
)

// Version setzt der Build (-ldflags "-X main.Version=…").
var Version = "dev"

func usage() {
	fmt.Fprintf(os.Stderr, `xperteer ServiceDesk Agent %s

Befehle:
  install --server URL --code CODE   Mit dem Einrichtungscode oder Kundenschlüssel aus dem ServiceDesk einrichten
                                     und als Dienst starten
  uninstall                          Dienst entfernen und Zugangsdaten löschen
  run                                Im Vordergrund ausführen (so startet ihn auch der Dienst)
  status                             Einrichtung, Dienst und Verbindung zum Server prüfen
  version                            Version anzeigen

Der Agent baut nur ausgehende HTTPS-Verbindungen zum ServiceDesk auf und führt ausschließlich die fest eingebauten
Prüfarten aus (TCP-Port, HTTP(S), Windows-Dienst, Ping, Plattenplatz) – keine Befehle. Neue Versionen holt er sich
vom eingerichteten ServiceDesk (geprüft per SHA-256), sofern dort nicht abgeschaltet.

Tipp: Die Datei aus dem ServiceDesk („xperteer-agent--<Server>--<Schlüssel>.exe“) richtet sich per Doppelklick ein.
`, Version)
}

func main() {
	checks.UserAgent = "xperteer-agent/" + Version
	if len(os.Args) < 2 {
		if self, err := os.Executable(); err == nil {
			if embedded, ok := setup.FromFileName(self); ok {
				os.Exit(guidedSetup(embedded))
			}
		}
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "install":
		err = install(os.Args[2:])
	case "uninstall":
		err = uninstall()
	case "run":
		err = platform.RunService(run)
	case "status":
		err = status()
	case "version", "--version", "-v":
		fmt.Println(Version)
	case "help", "--help", "-h":
		usage()
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Fehler:", err)
		os.Exit(1)
	}
}

func agentInfo() api.AgentInfo {
	host, _ := os.Hostname()
	return api.AgentInfo{Hostname: host, Version: Version, OS: runtime.GOOS + "/" + runtime.GOARCH}
}

func install(args []string) error {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	server := fs.String("server", "", "Adresse des ServiceDesk, z. B. https://servicedesk.example.de")
	code := fs.String("code", "", "Einrichtungscode aus „Verwaltung“ → „Monitoring“")
	noService := fs.Bool("no-service", false, "nur einrichten, keinen Dienst anlegen (z. B. für Tests)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *server == "" || *code == "" {
		return errors.New("--server und --code sind erforderlich")
	}
	text, err := enrollAndInstall(*server, *code, *noService)
	if text != "" {
		fmt.Println(text)
	}
	return err
}

// guidedSetup: Einrichtung per Doppelklick. Fordert Administratorrechte an und zeigt das Ergebnis in einem Fenster.
func guidedSetup(e setup.Embedded) int {
	const title = "xperteer ServiceDesk Agent"
	if !platform.IsElevated() {
		// Die erhöhte Instanz trägt denselben Dateinamen und richtet ein; diese hier endet.
		if err := platform.RelaunchElevated(); err != nil {
			platform.Notify(title, "Für die Einrichtung sind Administratorrechte nötig.\n\n"+err.Error(), true)
			return 1
		}
		return 0
	}
	fmt.Printf("xperteer ServiceDesk Agent %s wird eingerichtet (%s) …\n", Version, e.Server)
	text, err := enrollAndInstall(e.Server, e.Code, false)
	if err != nil {
		platform.Notify(title, "Die Einrichtung ist fehlgeschlagen:\n\n"+err.Error()+"\n\nBitte wenden Sie sich an Ihren Ansprechpartner bei xperteer.", true)
		return 1
	}
	platform.Notify(title, text+"\n\nSie können dieses Fenster schließen und die heruntergeladene Datei löschen.", false)
	return 0
}

// enrollAndInstall tauscht den Code gegen den Agent-Schlüssel, speichert ihn und richtet den Dienst ein.
func enrollAndInstall(server, code string, noService bool) (string, error) {
	client, err := api.New(server, "", Version)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	enrolled, err := client.Enroll(ctx, code, agentInfo())
	if err != nil {
		return "", fmt.Errorf("Einrichtung fehlgeschlagen: %w", err)
	}
	st := store.Default()
	if err := st.Save(store.Credentials{Server: client.Server(), AgentID: enrolled.AgentID, Name: enrolled.Name, Token: enrolled.Token}); err != nil {
		return "", fmt.Errorf("Zugangsdaten konnten nicht gespeichert werden: %w", err)
	}
	text := fmt.Sprintf("Eingerichtet: Agent „%s“ für %s.", enrolled.Name, enrolled.Organization)
	if noService {
		return text, nil
	}
	if err := platform.InstallService(); err != nil {
		return text, fmt.Errorf("Dienst konnte nicht eingerichtet werden: %w", err)
	}
	return text + fmt.Sprintf("\nDer Dienst „%s“ läuft. Der Agent erscheint in Kürze im ServiceDesk als „online“.", platform.ServiceName), nil
}

// updater spielt eine neuere Programmdatei vom eingerichteten Server ein (nur für gebaute Versionen, nie „dev“).
func updater(client *api.Client, logger *log.Logger) func(ctx context.Context, u api.Update) (bool, error) {
	return func(ctx context.Context, u api.Update) (bool, error) {
		if !update.Newer(Version, u.Version) {
			return false, nil
		}
		self, err := os.Executable()
		if err != nil {
			return false, err
		}
		logger.Printf("Neue Version %s verfügbar (läuft: %s) – wird geladen und geprüft", u.Version, Version)
		if err := update.Apply(ctx, client, u, update.Options{Exe: self, Current: Version}); err != nil {
			return false, err
		}
		logger.Printf("Version %s eingespielt – der Dienst startet neu", u.Version)
		return true, nil
	}
}

func uninstall() error {
	if err := platform.UninstallService(); err != nil {
		return err
	}
	if err := store.Default().Remove(); err != nil {
		return err
	}
	fmt.Println("Dienst entfernt und Zugangsdaten gelöscht. Den Agenten bitte auch im ServiceDesk entfernen oder sperren.")
	return nil
}

func run(ctx context.Context, logger *log.Logger) error {
	st := store.Default()
	creds, err := st.Load()
	if err != nil {
		return err
	}
	client, err := api.New(creds.Server, creds.Token, Version)
	if err != nil {
		return err
	}
	logger.Printf("xperteer-agent %s gestartet – Server %s, Agent %s", Version, creds.Server, creds.AgentID)
	r := runner.New(runner.Options{Client: client, State: st, Info: agentInfo(), Log: logger, Updater: updater(client, logger)})
	err = r.Run(ctx)
	logger.Printf("xperteer-agent beendet (%d Ergebnisse im Puffer gesichert)", r.Buffer().Len())
	if errors.Is(err, runner.ErrRestart) {
		// Bewusst ohne geordnete Abmeldung beenden: Die Dienststeuerung (Windows, Wiederherstellung nach Fehler) bzw.
		// systemd (Restart=always) startet den Dienst dann mit der neuen Datei.
		os.Exit(3)
	}
	return err
}

func status() error {
	creds, err := store.Default().Load()
	if err != nil {
		return err
	}
	fmt.Printf("Server:  %s\nAgent:   %s (%s)\nVersion: %s\nDienst:  %s\n", creds.Server, creds.Name, creds.AgentID, Version, platform.ServiceStatus())
	client, err := api.New(creds.Server, creds.Token, Version)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cfg, err := client.Config(ctx)
	if err != nil {
		return fmt.Errorf("Verbindung zum Server: %w", err)
	}
	fmt.Printf("Verbindung: in Ordnung – %d Prüfung(en)\n", len(cfg.Checks))
	for _, c := range cfg.Checks {
		fmt.Printf("  - %s (%s, alle %d s)\n", c.Name, c.Type, c.IntervalSeconds)
	}
	return nil
}
