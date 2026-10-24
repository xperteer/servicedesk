// Package platform richtet den Agenten als Dienst ein: Windows-Dienst (Dienststeuerung) bzw. systemd-Unit unter Linux.
package platform

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
)

const (
	// ServiceName ist der Name des Dienstes bzw. der systemd-Unit.
	ServiceName = "xperteer-agent"
	displayName = "xperteer ServiceDesk Agent"
	description = "Prüft interne Systeme (Ports, Webanwendungen, Dienste, Ping, Plattenplatz) und meldet die Ergebnisse per HTTPS an den xperteer ServiceDesk."
)

// copyExecutable kopiert die laufende Datei an ihren festen Ort (falls sie nicht schon dort liegt).
func copyExecutable(target string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(self); err == nil {
		self = resolved
	}
	if abs, _ := filepath.Abs(target); abs == self {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	in, err := os.Open(self)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := target + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		return fmt.Errorf("%s kann nicht ersetzt werden (läuft der Dienst noch?): %w", target, err)
	}
	return nil
}

// rotatingFile ist ein einfaches Protokoll mit Größenbegrenzung (Windows-Dienst; unter Linux protokolliert journald).
type rotatingFile struct {
	mu   sync.Mutex
	path string
	max  int64
	f    *os.File
	size int64
}

func openRotating(path string, max int64) (*rotatingFile, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	st, _ := f.Stat()
	size := int64(0)
	if st != nil {
		size = st.Size()
	}
	return &rotatingFile{path: path, max: max, f: f, size: size}, nil
}

func (r *rotatingFile) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.size+int64(len(p)) > r.max {
		_ = r.f.Close()
		_ = os.Rename(r.path, r.path+".1")
		f, err := os.OpenFile(r.path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
		if err != nil {
			return 0, err
		}
		r.f, r.size = f, 0
	}
	n, err := r.f.Write(p)
	r.size += int64(n)
	return n, err
}
