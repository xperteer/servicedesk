package store

import "fmt"

func errUnsupportedScheme(scheme string) error {
	return fmt.Errorf("Schutzverfahren %q wird auf diesem System nicht unterstützt (Datei von einem anderen Rechner kopiert?)", scheme)
}
