//go:build windows

package platform

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

func installDir() string {
	dir := os.Getenv("ProgramFiles")
	if dir == "" {
		dir = `C:\Program Files`
	}
	return filepath.Join(dir, "xperteer-agent")
}

func logPath() string {
	dir := os.Getenv("ProgramData")
	if dir == "" {
		dir = `C:\ProgramData`
	}
	return filepath.Join(dir, "xperteer-agent", "agent.log")
}

func InstallService() error {
	target := filepath.Join(installDir(), "xperteer-agent.exe")
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("Dienststeuerung nicht erreichbar (als Administrator ausführen): %w", err)
	}
	defer m.Disconnect()
	if s, err := m.OpenService(ServiceName); err == nil {
		// Neuinstallation: alten Dienst anhalten, damit die Datei ersetzt werden kann.
		stopService(s)
		s.Close()
		if err := copyExecutable(target); err != nil {
			return err
		}
		s, err = m.OpenService(ServiceName)
		if err != nil {
			return err
		}
		defer s.Close()
		return s.Start()
	}
	if err := copyExecutable(target); err != nil {
		return err
	}
	s, err := m.CreateService(ServiceName, target, mgr.Config{
		DisplayName:      displayName,
		Description:      description,
		StartType:        mgr.StartAutomatic,
		DelayedAutoStart: true,
		// LocalSystem: nötig für Ping (Raw-Socket), Dienstabfrage und den per DPAPI geschützten Schlüssel.
	}, "run")
	if err != nil {
		return fmt.Errorf("Dienst konnte nicht angelegt werden: %w", err)
	}
	defer s.Close()
	_ = s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 10 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 30 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 60 * time.Second},
	}, 86400)
	return s.Start()
}

func stopService(s *mgr.Service) {
	status, err := s.Control(svc.Stop)
	if err != nil {
		return
	}
	deadline := time.Now().Add(20 * time.Second)
	for status.State != svc.Stopped && time.Now().Before(deadline) {
		time.Sleep(300 * time.Millisecond)
		if status, err = s.Query(); err != nil {
			return
		}
	}
}

func UninstallService() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("Dienststeuerung nicht erreichbar (als Administrator ausführen): %w", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(ServiceName)
	if err != nil {
		if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
			return nil
		}
		return err
	}
	defer s.Close()
	stopService(s)
	if err := s.Delete(); err != nil {
		return err
	}
	// Die Programmdatei bleibt liegen, wenn sie gerade ausgeführt wird; sonst entfernen.
	_ = os.Remove(filepath.Join(installDir(), "xperteer-agent.exe"))
	_ = os.Remove(filepath.Join(installDir(), "xperteer-agent.exe.old"))
	_ = os.Remove(installDir())
	return nil
}

func ServiceStatus() string {
	m, err := mgr.Connect()
	if err != nil {
		return "unbekannt (" + err.Error() + ")"
	}
	defer m.Disconnect()
	s, err := m.OpenService(ServiceName)
	if err != nil {
		return "nicht installiert"
	}
	defer s.Close()
	st, err := s.Query()
	if err != nil {
		return "unbekannt (" + err.Error() + ")"
	}
	switch st.State {
	case svc.Running:
		return "läuft"
	case svc.Stopped:
		return "beendet"
	case svc.StartPending:
		return "startet"
	case svc.StopPending:
		return "wird beendet"
	default:
		return fmt.Sprintf("Zustand %d", st.State)
	}
}

type handler struct {
	run func(ctx context.Context, logger *log.Logger) error
	log *log.Logger
}

func (h handler) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- h.run(ctx, h.log) }()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case err := <-done:
			cancel()
			if err != nil {
				h.log.Printf("Agent beendet: %v", err)
				return true, 1
			}
			return false, 0
		case req := <-requests:
			switch req.Cmd {
			case svc.Interrogate:
				status <- req.CurrentStatus
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending}
				cancel()
				select {
				case <-done:
				case <-time.After(15 * time.Second):
				}
				return false, 0
			}
		}
	}
}

// RunService: als Windows-Dienst über die Dienststeuerung, sonst im Vordergrund (Strg+C beendet).
func RunService(run func(ctx context.Context, logger *log.Logger) error) error {
	isService, err := svc.IsWindowsService()
	if err != nil {
		return err
	}
	if !isService {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		return run(ctx, log.New(os.Stderr, "", log.LstdFlags))
	}
	file, err := openRotating(logPath(), 5<<20)
	if err != nil {
		return err
	}
	return svc.Run(ServiceName, handler{run: run, log: log.New(file, "", log.LstdFlags)})
}

// IsElevated: Läuft der Prozess mit Administratorrechten?
func IsElevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

// RelaunchElevated startet dieselbe Datei erneut mit Administratorrechten (Windows fragt nach: Benutzerkontensteuerung).
func RelaunchElevated() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, err := windows.UTF16PtrFromString(self)
	if err != nil {
		return err
	}
	dir, _ := windows.UTF16PtrFromString(filepath.Dir(self))
	return windows.ShellExecute(0, verb, file, nil, dir, windows.SW_SHOWNORMAL)
}

// Notify zeigt das Ergebnis der Einrichtung per Doppelklick in einem Fenster.
func Notify(title, text string, isError bool) {
	icon := uint32(windows.MB_ICONINFORMATION)
	if isError {
		icon = windows.MB_ICONERROR
	}
	t, _ := windows.UTF16PtrFromString(text)
	c, _ := windows.UTF16PtrFromString(title)
	_, _ = windows.MessageBox(0, t, c, windows.MB_OK|icon|windows.MB_SETFOREGROUND)
}
