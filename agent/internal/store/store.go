// Package store legt die Zugangsdaten des Agenten (Serveradresse, Agent-ID, Schlüssel) und seine Arbeitsdaten ab.
//
//   - Linux:   /etc/xperteer-agent/agent.json (Datei 0600, Verzeichnis 0700, Eigentümer root);
//     Arbeitsdaten unter /var/lib/xperteer-agent.
//   - Windows: %ProgramData%\xperteer-agent\agent.json; der Schlüssel ist per DPAPI (Bereich „Computer“) verschlüsselt,
//     die Datei nur für SYSTEM und Administratoren lesbar.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Credentials sind die Angaben nach der Einrichtung.
type Credentials struct {
	Server  string `json:"server"`
	AgentID string `json:"agentId"`
	Name    string `json:"name,omitempty"`
	// Token ist im Speicher immer im Klartext; auf der Platte je nach System geschützt (siehe protect/unprotect).
	Token string `json:"-"`
}

type fileFormat struct {
	Server  string `json:"server"`
	AgentID string `json:"agentId"`
	Name    string `json:"name,omitempty"`
	// TokenProtection: "file-permissions" (Linux) oder "dpapi-machine" (Windows).
	TokenProtection string `json:"tokenProtection"`
	Token           string `json:"token"`
}

// ErrNotEnrolled: Der Agent ist noch nicht eingerichtet.
var ErrNotEnrolled = errors.New("der Agent ist nicht eingerichtet – zuerst „install --server … --code …“ ausführen")

// Store kapselt die Ablageorte; Dir und StateDir lassen sich für Tests umbiegen.
type Store struct {
	Dir      string
	StateDir string
}

// Default liefert die Ablageorte des Betriebssystems.
func Default() Store { return Store{Dir: defaultDir(), StateDir: defaultStateDir()} }

func (s Store) credentialsPath() string { return filepath.Join(s.Dir, "agent.json") }

// Save schreibt die Zugangsdaten atomar mit eingeschränkten Rechten.
func (s Store) Save(c Credentials) error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	protected, scheme, err := protect(c.Token)
	if err != nil {
		return fmt.Errorf("Schlüssel konnte nicht geschützt werden: %w", err)
	}
	data, err := json.MarshalIndent(fileFormat{Server: c.Server, AgentID: c.AgentID, Name: c.Name, TokenProtection: scheme, Token: protected}, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.credentialsPath() + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := restrictFile(tmp); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, s.credentialsPath())
}

// Load liest die Zugangsdaten; ErrNotEnrolled, wenn keine vorhanden sind.
func (s Store) Load() (Credentials, error) {
	data, err := os.ReadFile(s.credentialsPath())
	if errors.Is(err, os.ErrNotExist) {
		return Credentials{}, ErrNotEnrolled
	}
	if err != nil {
		return Credentials{}, err
	}
	var f fileFormat
	if err := json.Unmarshal(data, &f); err != nil {
		return Credentials{}, fmt.Errorf("%s ist beschädigt: %w", s.credentialsPath(), err)
	}
	token, err := unprotect(f.Token, f.TokenProtection)
	if err != nil {
		return Credentials{}, fmt.Errorf("Schlüssel nicht lesbar: %w", err)
	}
	return Credentials{Server: f.Server, AgentID: f.AgentID, Name: f.Name, Token: token}, nil
}

// Remove löscht Zugangsdaten und Arbeitsdaten (Deinstallation).
func (s Store) Remove() error {
	err1 := os.Remove(s.credentialsPath())
	if errors.Is(err1, os.ErrNotExist) {
		err1 = nil
	}
	err2 := os.RemoveAll(s.StateDir)
	if s.StateDir != s.Dir {
		_ = os.Remove(s.Dir) // nur, wenn leer
	}
	return errors.Join(err1, err2)
}

// StatePath liefert eine Datei im Arbeitsverzeichnis (Prüfliste, Puffer) und legt das Verzeichnis an.
func (s Store) StatePath(name string) (string, error) {
	if err := os.MkdirAll(s.StateDir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(s.StateDir, name), nil
}

// WriteState schreibt eine Arbeitsdatei atomar (0600).
func (s Store) WriteState(name string, data []byte) error {
	p, err := s.StatePath(name)
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// ReadState liest eine Arbeitsdatei (nil ohne Datei).
func (s Store) ReadState(name string) ([]byte, error) {
	data, err := os.ReadFile(filepath.Join(s.StateDir, name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	return data, err
}
