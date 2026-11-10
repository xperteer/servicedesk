// Package update ersetzt die Programmdatei des Agenten durch eine neuere Version vom eingerichteten ServiceDesk.
//
// Sicherheit: Die Datei kommt ausschließlich von der eingerichteten Serveradresse (HTTPS, Zertifikatsprüfung, keine
// Weiterleitung), ihre Größe und SHA-256-Prüfsumme müssen zu den Angaben aus der – mit dem Agent-Schlüssel
// abgerufenen – Prüfliste passen, und sie muss sich vor dem Austausch starten lassen und die erwartete Version nennen.
// Ältere oder gleiche Versionen werden nie eingespielt. Die bisherige Datei bleibt als „….old“ liegen.
package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"xperteer.com/servicedesk-agent/internal/api"
)

// MaxSize: größere Dateien werden nicht geladen.
const MaxSize = 64 << 20

var (
	versionPattern = regexp.MustCompile(`^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$`)
	pathPattern    = regexp.MustCompile(`^download/[A-Za-z0-9][A-Za-z0-9._-]{0,100}$`)
	hashPattern    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func parse(v string) ([3]int, bool) {
	m := versionPattern.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return [3]int{}, false
	}
	var out [3]int
	for i := range out {
		out[i], _ = strconv.Atoi(m[i+1])
	}
	return out, true
}

// Newer: Ist `offered` eine höhere Version als `current`? Entwicklungsstände („dev“) aktualisieren sich nie.
func Newer(current, offered string) bool {
	c, ok1 := parse(current)
	o, ok2 := parse(offered)
	if !ok1 || !ok2 {
		return false
	}
	for i := range c {
		if o[i] != c[i] {
			return o[i] > c[i]
		}
	}
	return false
}

// Downloader lädt eine Datei der Agent-Schnittstelle (Pfad relativ zu /api/agent/v1/).
type Downloader interface {
	Download(ctx context.Context, path string, w io.Writer, max int64) (int64, error)
}

type Options struct {
	// Exe: die zu ersetzende Programmdatei (die laufende).
	Exe string
	// Current: die laufende Version.
	Current string
	// Verify startet die neue Datei zur Probe; Vorgabe: „<Datei> version“ muss die erwartete Version ausgeben.
	Verify func(ctx context.Context, path, version string) error
}

// Check prüft die Angaben des Servers, ohne etwas zu laden.
func Check(u api.Update, current string) error {
	switch {
	case !Newer(current, u.Version):
		return fmt.Errorf("Version %q ist nicht neuer als %q", u.Version, current)
	case !pathPattern.MatchString(u.Path):
		return errors.New("ungültiger Pfad der Aktualisierung")
	case !hashPattern.MatchString(u.SHA256):
		return errors.New("ungültige Prüfsumme der Aktualisierung")
	case u.Size <= 0 || u.Size > MaxSize:
		return errors.New("ungültige Größe der Aktualisierung")
	}
	return nil
}

// Apply lädt, prüft und tauscht die Programmdatei. Danach muss der Aufrufer den Prozess beenden – die Dienststeuerung
// (Windows) bzw. systemd startet die neue Version.
func Apply(ctx context.Context, dl Downloader, u api.Update, o Options) error {
	if err := Check(u, o.Current); err != nil {
		return err
	}
	verify := o.Verify
	if verify == nil {
		verify = RunVersion
	}
	tmp := filepath.Join(filepath.Dir(o.Exe), "xperteer-agent-update"+filepath.Ext(o.Exe))
	defer os.Remove(tmp) // nach dem Austausch gibt es die Datei nicht mehr
	if err := fetch(ctx, dl, u, tmp); err != nil {
		return err
	}
	if err := verify(ctx, tmp, u.Version); err != nil {
		return fmt.Errorf("neue Version lässt sich nicht starten: %w", err)
	}
	old := o.Exe + ".old"
	_ = os.Remove(old)
	// Eine laufende Programmdatei lässt sich (auch unter Windows) umbenennen, aber nicht überschreiben.
	if err := os.Rename(o.Exe, old); err != nil {
		return fmt.Errorf("bisherige Datei kann nicht beiseitegelegt werden: %w", err)
	}
	if err := os.Rename(tmp, o.Exe); err != nil {
		if back := os.Rename(old, o.Exe); back != nil {
			return fmt.Errorf("Austausch fehlgeschlagen (%v) und bisherige Datei nicht wiederhergestellt: %w", err, back)
		}
		return fmt.Errorf("Austausch fehlgeschlagen, bisherige Version bleibt: %w", err)
	}
	return nil
}

func fetch(ctx context.Context, dl Downloader, u api.Update, tmp string) error {
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	hash := sha256.New()
	n, err := dl.Download(ctx, u.Path, io.MultiWriter(f, hash), u.Size)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("Download fehlgeschlagen: %w", err)
	}
	if n != u.Size {
		return fmt.Errorf("Größe passt nicht (%d statt %d Byte)", n, u.Size)
	}
	if got := hex.EncodeToString(hash.Sum(nil)); got != u.SHA256 {
		return errors.New("Prüfsumme passt nicht – Datei verworfen")
	}
	return nil
}

// RunVersion startet „<Datei> version“ und vergleicht die Ausgabe. Der Pfad ist der eigene, eben geprüfte Download –
// nie etwas aus der Prüfliste.
func RunVersion(ctx context.Context, path, version string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "version").Output()
	if err != nil {
		return err
	}
	if got := strings.TrimSpace(string(out)); got != version {
		return fmt.Errorf("meldet Version %q statt %q", got, version)
	}
	return nil
}
