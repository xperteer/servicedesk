package checks

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"time"
)

// ServiceParams: Windows-Dienst läuft (Dienstname, nicht Anzeigename – z. B. „MSSQLSERVER“).
type ServiceParams struct {
	Name string `json:"name"`
}

var serviceNamePattern = regexp.MustCompile(`^[^\\/\x00-\x1f"]{1,256}$`)

func (p ServiceParams) validate() error {
	if !serviceNamePattern.MatchString(p.Name) {
		return errors.New("ungültiger Dienstname")
	}
	return nil
}

func (p ServiceParams) Timeout() time.Duration { return 5 * time.Second }

// ServiceState ist der Zustand eines Dienstes, unabhängig vom Betriebssystem.
type ServiceState int

const (
	ServiceRunning ServiceState = iota + 1
	ServiceStopped
	ServiceStartPending
	ServiceStopPending
	ServicePaused
	ServiceOther
)

// ErrServiceNotFound: Den Dienst gibt es auf diesem Rechner nicht.
var ErrServiceNotFound = errors.New("Dienst nicht gefunden")

// ErrServiceUnsupported: Prüfart auf diesem Betriebssystem nicht verfügbar.
var ErrServiceUnsupported = errors.New("nicht unterstützt")

// queryService fragt den Zustand ab (Windows: Dienststeuerung; sonst ErrServiceUnsupported). Austauschbar für Tests.
var queryService = platformQueryService

func (p ServiceParams) Run(ctx context.Context) Result {
	start := time.Now()
	done := make(chan Result, 1)
	go func() {
		state, err := queryService(p.Name)
		done <- evalService(p.Name, state, err, latency(start))
	}()
	select {
	case <-ctx.Done():
		return Result{Status: Unknown, Message: "Zeitüberschreitung bei der Abfrage der Dienststeuerung"}
	case r := <-done:
		return r
	}
}

func evalService(name string, state ServiceState, err error, ms *int) Result {
	switch {
	case errors.Is(err, ErrServiceUnsupported):
		return Result{Status: Unknown, Message: "Windows-Dienste lassen sich nur mit einem Agenten unter Windows prüfen (nicht unterstützt)"}
	case errors.Is(err, ErrServiceNotFound):
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ nicht gefunden", name)}
	case err != nil:
		return Result{Status: Unknown, Message: fmt.Sprintf("Dienst „%s“ nicht abfragbar: %s", name, errMessage(err))}
	}
	switch state {
	case ServiceRunning:
		return Result{Status: OK, LatencyMs: ms}
	case ServiceStopped:
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ ist beendet", name)}
	case ServiceStartPending:
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ wird gerade gestartet", name)}
	case ServiceStopPending:
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ wird gerade beendet", name)}
	case ServicePaused:
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ ist angehalten", name)}
	default:
		return Result{Status: Fail, Message: fmt.Sprintf("Dienst „%s“ in unbekanntem Zustand", name)}
	}
}
