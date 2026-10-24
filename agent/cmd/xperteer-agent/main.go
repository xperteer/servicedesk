// xperteer ServiceDesk Agent – prüft interne Systeme beim Kunden und meldet die Ergebnisse per HTTPS.
//
//	xperteer-agent install --server https://servicedesk.example.de --code ABCD-EFGH-JKLM
//	xperteer-agent uninstall
//	xperteer-agent run        (im Vordergrund; so startet ihn auch der Dienst)
//	xperteer-agent status
//	xperteer-agent version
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
	"xperteer.com/servicedesk-agent/internal/store"
)

// Version setzt der Build (-ldflags "-X main.Version=…").
var Version = "dev"

func usage() {
	fmt.Fprintf(os.Stderr, `xperteer ServiceDesk Agent %s

Befehle:
  install --server URL --code CODE   Mit dem Einrichtungscode aus dem ServiceDesk einrichten und als Dienst starten
  uninstall                          Dienst entfernen und Zugangsdaten löschen
  run                                Im Vordergrund ausführen (so startet ihn auch der Dienst)
  status                             Einrichtung, Dienst und Verbindung zum Server prüfen
  version                            Version anzeigen

Der Agent baut nur ausgehende HTTPS-Verbindungen zum ServiceDesk auf und führt ausschließlich die fest eingebauten
Prüfarten aus (TCP-Port, HTTP(S), Windows-Dienst, Ping, Plattenplatz) – keine Befehle.
`, Version)
}

func main() {
	checks.UserAgent = "xperteer-agent/" + Version
	if len(os.Args) < 2 {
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
	client, err := api.New(*server, "", Version)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	enrolled, err := client.Enroll(ctx, *code, agentInfo())
	if err != nil {
		return fmt.Errorf("Einrichtung fehlgeschlagen: %w", err)
	}
	st := store.Default()
	if err := st.Save(store.Credentials{Server: client.Server(), AgentID: enrolled.AgentID, Name: enrolled.Name, Token: enrolled.Token}); err != nil {
		return fmt.Errorf("Zugangsdaten konnten nicht gespeichert werden: %w", err)
	}
	fmt.Printf("Eingerichtet: Agent „%s“ für %s (%s)\n", enrolled.Name, enrolled.Organization, enrolled.AgentID)
	if *noService {
		return nil
	}
	if err := platform.InstallService(); err != nil {
		return fmt.Errorf("Dienst konnte nicht eingerichtet werden: %w", err)
	}
	fmt.Printf("Dienst „%s“ eingerichtet und gestartet. Der Agent erscheint in Kürze im ServiceDesk als „online“.\n", platform.ServiceName)
	return nil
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
	r := runner.New(runner.Options{Client: client, State: st, Info: agentInfo(), Log: logger})
	err = r.Run(ctx)
	logger.Printf("xperteer-agent beendet (%d Ergebnisse im Puffer gesichert)", r.Buffer().Len())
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
