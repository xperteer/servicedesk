// Package setup liest die Einrichtung aus dem Dateinamen: Der ServiceDesk liefert die Datei als
// „xperteer-agent--<Server>--<Schlüssel>.exe“ aus. Ein Doppelklick genügt dann – ohne Befehlszeile.
package setup

import (
	"path/filepath"
	"regexp"
	"strings"
)

// Embedded sind Serveradresse und Einrichtungsschlüssel aus dem Dateinamen.
type Embedded struct {
	Server string
	Code   string
}

// Rechnername mit mindestens einem Punkt, danach ein Code aus drei oder vier Vierergruppen. Browser hängen bei
// doppelten Downloads „ (1)“ an – deshalb ist das Muster am Ende nicht verankert.
var pattern = regexp.MustCompile(`(?i)--([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)--([a-z2-9]{4}(?:-[a-z2-9]{4}){2,3})(?:[^a-z0-9-]|$)`)

// FromFileName liefert die Einrichtung aus einem Dateinamen (oder Pfad); ok ist false, wenn keine enthalten ist.
func FromFileName(path string) (Embedded, bool) {
	base := filepath.Base(strings.ReplaceAll(path, `\`, "/"))
	m := pattern.FindStringSubmatch(base)
	if m == nil || len(m[1]) > 253 {
		return Embedded{}, false
	}
	return Embedded{Server: "https://" + strings.ToLower(m[1]), Code: strings.ToUpper(m[2])}, true
}
