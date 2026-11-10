//go:build !windows

package platform

import (
	"errors"
	"fmt"
	"os"
)

// IsElevated: Läuft der Prozess als root?
func IsElevated() bool { return os.Geteuid() == 0 }

// RelaunchElevated gibt es nur unter Windows (Benutzerkontensteuerung).
func RelaunchElevated() error { return errors.New("bitte als root ausführen (sudo)") }

// Notify schreibt das Ergebnis der Einrichtung auf die Konsole.
func Notify(title, text string, isError bool) {
	out := os.Stdout
	if isError {
		out = os.Stderr
	}
	fmt.Fprintf(out, "%s: %s\n", title, text)
}
