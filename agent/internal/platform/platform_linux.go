//go:build linux

package platform

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
)

const (
	// Eigenes Verzeichnis: Nur dieses darf der Dienst beschreiben, um sich selbst zu aktualisieren.
	binaryPath = "/opt/xperteer-agent/xperteer-agent"
	// Ablageort bis Agent 1.2 – wird bei Einrichtung und Entfernen aufgeräumt.
	legacyBinaryPath = "/usr/local/bin/xperteer-agent"
	unitPath         = "/etc/systemd/system/xperteer-agent.service"
)

// unit: als root (Raw-Socket für Ping, Lesen der Zugangsdaten), aber stark eingeschränkt.
const unit = `[Unit]
Description=xperteer ServiceDesk Agent
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
ExecStart=/opt/xperteer-agent/xperteer-agent run
Restart=always
RestartSec=10
# Nur ausgehende Verbindungen; keine Rechte über Ping (CAP_NET_RAW) hinaus.
CapabilityBoundingSet=CAP_NET_RAW
AmbientCapabilities=CAP_NET_RAW
NoNewPrivileges=yes
ProtectSystem=strict
# Für die automatische Aktualisierung der Programmdatei.
ReadWritePaths=/opt/xperteer-agent
ProtectHome=read-only
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
StateDirectory=xperteer-agent
StateDirectoryMode=0700

[Install]
WantedBy=multi-user.target
`

func requireRoot() error {
	if os.Geteuid() != 0 {
		return errors.New("bitte als root ausführen (sudo)")
	}
	return nil
}

// systemctl ruft ausschließlich feste Befehle der Diensteinrichtung auf – nie etwas aus der Prüfliste.
func systemctl(args ...string) (string, error) {
	out, err := exec.Command("systemctl", args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func InstallService() error {
	if err := requireRoot(); err != nil {
		return err
	}
	if err := copyExecutable(binaryPath); err != nil {
		return err
	}
	if err := os.WriteFile(unitPath, []byte(unit), 0o644); err != nil {
		return err
	}
	if out, err := systemctl("daemon-reload"); err != nil {
		return fmt.Errorf("systemctl daemon-reload: %v %s", err, out)
	}
	if out, err := systemctl("enable", ServiceName); err != nil {
		return fmt.Errorf("systemctl enable: %v %s", err, out)
	}
	// restart statt start: Bei einer Neuinstallation läuft sonst die alte Datei weiter.
	if out, err := systemctl("restart", ServiceName); err != nil {
		return fmt.Errorf("systemctl restart: %v %s", err, out)
	}
	_ = os.Remove(legacyBinaryPath)
	return nil
}

func UninstallService() error {
	if err := requireRoot(); err != nil {
		return err
	}
	_, _ = systemctl("disable", "--now", ServiceName)
	if err := os.Remove(unitPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_, _ = systemctl("daemon-reload")
	if err := os.Remove(binaryPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_ = os.Remove(binaryPath + ".old")
	_ = os.Remove(legacyBinaryPath)
	_ = os.Remove("/opt/xperteer-agent") // nur, wenn leer
	return nil
}

func ServiceStatus() string {
	out, err := systemctl("is-active", ServiceName)
	if out == "" && err != nil {
		return "unbekannt (" + err.Error() + ")"
	}
	return out
}

// RunService: Unter Linux startet systemd „run“ direkt; beendet wird über SIGTERM.
func RunService(run func(ctx context.Context, logger *log.Logger) error) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return run(ctx, log.New(os.Stderr, "", log.LstdFlags))
}
