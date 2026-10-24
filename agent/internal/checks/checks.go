// Package checks enthält die fest eingebauten Prüfarten des Agenten.
//
// Grundsatz: Der Agent führt ausschließlich diese Prüfarten mit ihren Parametern aus. Es gibt keine Prüfart, die einen
// Befehl, ein Skript oder einen Programmpfad entgegennimmt – auch nicht über die Prüfliste vom Server. Die Parameter
// werden hier ein zweites Mal geprüft (der Server prüft sie bereits beim Anlegen).
package checks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"regexp"
	"strings"
	"time"
)

// Status eines Ergebnisses, wie ihn die Schnittstelle erwartet.
type Status string

const (
	OK      Status = "OK"
	Fail    Status = "FAIL"
	Unknown Status = "UNKNOWN"
)

// Result ist das Ergebnis einer Prüfung. Message ist eine kurze, deutsche Meldung; Warning ein Hinweis ohne Störung.
type Result struct {
	Status    Status
	LatencyMs *int
	Message   string
	Warning   string
}

// Check ist eine Prüfung aus der Prüfliste des Servers.
type Check struct {
	ID              string          `json:"id"`
	Name            string          `json:"name"`
	Type            string          `json:"type"`
	IntervalSeconds int             `json:"intervalSeconds"`
	Params          json.RawMessage `json:"params"`
}

// Runner führt eine Prüfung aus. Implementierungen beachten ctx (Zeitgrenze) und liefern nie einen Fehler,
// sondern immer ein Ergebnis.
type Runner interface {
	Run(ctx context.Context) Result
	// Timeout ist die Zeitgrenze der Prüfung selbst (der Aufrufer gibt etwas Spielraum dazu).
	Timeout() time.Duration
}

// Build prüft Art und Parameter und liefert die ausführbare Prüfung.
func Build(c Check) (Runner, error) {
	switch c.Type {
	case "TCP":
		var p TCPParams
		if err := decode(c.Params, &p); err != nil {
			return nil, err
		}
		return p, p.validate()
	case "HTTP":
		var p HTTPParams
		if err := decode(c.Params, &p); err != nil {
			return nil, err
		}
		return p, p.validate()
	case "WINDOWS_SERVICE":
		var p ServiceParams
		if err := decode(c.Params, &p); err != nil {
			return nil, err
		}
		return p, p.validate()
	case "PING":
		var p PingParams
		if err := decode(c.Params, &p); err != nil {
			return nil, err
		}
		return p, p.validate()
	case "DISK":
		var p DiskParams
		if err := decode(c.Params, &p); err != nil {
			return nil, err
		}
		return p, p.validate()
	default:
		return nil, fmt.Errorf("unbekannte Prüfart %q", c.Type)
	}
}

// decode lehnt unbekannte Felder ab – eine Prüfliste mit zusätzlichen Angaben stammt nicht von diesem Server.
func decode(raw json.RawMessage, target any) error {
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(target); err != nil {
		return fmt.Errorf("ungültige Parameter: %w", err)
	}
	return nil
}

var hostnamePattern = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?)*\.?$`)

func validHost(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	if net.ParseIP(strings.Trim(host, "[]")) != nil {
		return true
	}
	return hostnamePattern.MatchString(host)
}

// timeout begrenzt eine Zeitgrenze auf 0,5–30 s (Vorgabe, wenn nicht gesetzt).
func timeout(ms int, fallback time.Duration) time.Duration {
	if ms <= 0 {
		return fallback
	}
	d := time.Duration(ms) * time.Millisecond
	if d < 500*time.Millisecond {
		return 500 * time.Millisecond
	}
	if d > 30*time.Second {
		return 30 * time.Second
	}
	return d
}

func latency(start time.Time) *int {
	ms := int(time.Since(start).Milliseconds())
	return &ms
}

// errMessage übersetzt typische Netzwerkfehler in eine kurze deutsche Meldung.
func errMessage(err error) string {
	var dnsErr *net.DNSError
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return "Zeitüberschreitung"
	case errors.As(err, &dnsErr):
		if dnsErr.IsNotFound {
			return fmt.Sprintf("Name %s ist nicht auflösbar", dnsErr.Name)
		}
		return fmt.Sprintf("Namensauflösung für %s fehlgeschlagen", dnsErr.Name)
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "Zeitüberschreitung"
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "connection refused"), strings.Contains(msg, "actively refused"):
		return "Verbindung abgelehnt (ECONNREFUSED)"
	case strings.Contains(msg, "no route to host"), strings.Contains(msg, "network is unreachable"), strings.Contains(msg, "unreachable"):
		return "Ziel nicht erreichbar"
	case strings.Contains(msg, "connection reset"):
		return "Verbindung zurückgesetzt"
	}
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return msg
}

// formatGerman formatiert eine Zahl mit Komma und einer Nachkommastelle.
func formatGerman(v float64) string {
	return strings.Replace(fmt.Sprintf("%.1f", v), ".", ",", 1)
}

// FormatBytes liefert z. B. „45,6 GB“.
func FormatBytes(b uint64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := uint64(unit), 0
	for n := b / unit; n >= unit && exp < 4; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%s %cB", formatGerman(float64(b)/float64(div)), "KMGTP"[exp])
}
