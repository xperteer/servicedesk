// Package inventory sammelt die Systemdiagnose des Rechners, auf dem der Agent läuft: Betriebssystem, Laufzeit,
// Arbeitsspeicher, Laufwerke, relevante Dienste und installierte SAP-, SQL-Server- und HANA-Komponenten.
//
// Grundsatz: nur lesen. Es werden keine Befehle ausgeführt, keine Dateien geändert und keine Zugangsdaten,
// Benutzer, Dokumente oder Datenbankinhalte erfasst – nur Namen, Versionen und Zustände.
package inventory

import (
	"context"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

// Obergrenzen, damit die Diagnose klein bleibt (der Server prüft sie erneut).
const (
	MaxDisks    = 26
	MaxServices = 80
	MaxSoftware = 80
)

type OS struct {
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	Build   string `json:"build,omitempty"`
	Arch    string `json:"arch"`
}

type Memory struct {
	TotalMB uint64 `json:"totalMb"`
	FreeMB  uint64 `json:"freeMb"`
}

type Disk struct {
	Mount   string `json:"mount"`
	TotalMB uint64 `json:"totalMb"`
	FreeMB  uint64 `json:"freeMb"`
}

type Service struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName,omitempty"`
	// running | stopped | starting | stopping | paused | other
	State string `json:"state"`
	// auto | manual | disabled | other
	StartType string `json:"startType,omitempty"`
}

type Software struct {
	Name      string `json:"name"`
	Version   string `json:"version,omitempty"`
	Publisher string `json:"publisher,omitempty"`
}

// TeamViewer auf diesem Rechner: ID (für die Fernwartung aus dem Ticket) und Version. Nur gesetzt, wenn installiert.
type TeamViewer struct {
	ID      string `json:"id"`
	Version string `json:"version,omitempty"`
}

type Inventory struct {
	CollectedAt   time.Time   `json:"collectedAt"`
	Hostname      string      `json:"hostname"`
	OS            OS          `json:"os"`
	UptimeSeconds uint64      `json:"uptimeSeconds,omitempty"`
	CPUCount      int         `json:"cpuCount"`
	Memory        *Memory     `json:"memory,omitempty"`
	Disks         []Disk      `json:"disks"`
	Services      []Service   `json:"services"`
	Software      []Software  `json:"software"`
	TeamViewer    *TeamViewer `json:"teamViewer,omitempty"`
	// Hinweise, falls ein Teil nicht ermittelt werden konnte (z. B. fehlende Rechte).
	Notes []string `json:"notes,omitempty"`
}

// Relevante Dienste und Programme: SAP Business One, SQL Server, SAP HANA, Crystal Reports und der Agent selbst.
var relevant = regexp.MustCompile(`(?i)(sap|business ?one|\bb1|b1if|sld|mssql|sql ?server|sqlagent|hana|hdb|crystal|xperteer)`)

// IsRelevant meldet, ob ein Dienst- oder Programmname in die Diagnose gehört.
func IsRelevant(names ...string) bool {
	for _, n := range names {
		if n != "" && relevant.MatchString(n) {
			return true
		}
	}
	return false
}

// Collect sammelt die Diagnose. Teile, die nicht ermittelbar sind, fehlen und werden in Notes genannt.
func Collect(ctx context.Context) Inventory {
	host, _ := os.Hostname()
	inv := Inventory{CollectedAt: time.Now().UTC(), Hostname: clean(host, 255), CPUCount: runtime.NumCPU(), OS: OS{Name: runtime.GOOS, Arch: runtime.GOARCH}}
	collectPlatform(ctx, &inv)
	inv.Disks = limitDisks(inv.Disks)
	sort.Slice(inv.Services, func(i, j int) bool {
		return strings.ToLower(inv.Services[i].Name) < strings.ToLower(inv.Services[j].Name)
	})
	if len(inv.Services) > MaxServices {
		inv.Services = inv.Services[:MaxServices]
	}
	sort.Slice(inv.Software, func(i, j int) bool {
		return strings.ToLower(inv.Software[i].Name) < strings.ToLower(inv.Software[j].Name)
	})
	inv.Software = dedupeSoftware(inv.Software)
	if len(inv.Software) > MaxSoftware {
		inv.Software = inv.Software[:MaxSoftware]
	}
	if inv.Services == nil {
		inv.Services = []Service{}
	}
	if inv.Software == nil {
		inv.Software = []Software{}
	}
	return inv
}

func limitDisks(disks []Disk) []Disk {
	if disks == nil {
		return []Disk{}
	}
	sort.Slice(disks, func(i, j int) bool { return disks[i].Mount < disks[j].Mount })
	if len(disks) > MaxDisks {
		return disks[:MaxDisks]
	}
	return disks
}

func dedupeSoftware(list []Software) []Software {
	out := list[:0]
	seen := map[string]bool{}
	for _, s := range list {
		key := strings.ToLower(s.Name + "|" + s.Version)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, s)
	}
	return out
}

// clean entfernt Steuerzeichen und kürzt.
func clean(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if len([]rune(s)) > max {
		s = string([]rune(s)[:max])
	}
	return s
}

const mb = 1024 * 1024

// teamViewerID prüft eine ausgelesene TeamViewer-ID: nur Ziffern, 6 bis 12 Stellen, nicht 0.
func teamViewerID(raw string) string {
	id := strings.TrimSpace(raw)
	if len(id) < 6 || len(id) > 12 || strings.Trim(id, "0") == "" {
		return ""
	}
	for _, c := range id {
		if c < '0' || c > '9' {
			return ""
		}
	}
	return id
}

// parseTeamViewerConf liest ClientID und Version aus /etc/teamviewer/global.conf (Linux), z. B.
// `[int32] ClientID = 123456789` und `[strng] Version = "15.47.3"`.
func parseTeamViewerConf(content string) *TeamViewer {
	var tv TeamViewer
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if i := strings.Index(line, "]"); strings.HasPrefix(line, "[") && i > 0 {
			line = strings.TrimSpace(line[i+1:])
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		value = strings.Trim(strings.TrimSpace(value), `"`)
		switch strings.TrimSpace(key) {
		case "ClientID":
			tv.ID = teamViewerID(value)
		case "Version":
			tv.Version = clean(value, 40)
		}
	}
	if tv.ID == "" {
		return nil
	}
	return &tv
}

// hanaVersion liest die Version aus der Manifest-Datei einer HANA-Instanz (`fullversion: 2.00.059.08.1680000000 …`,
// sonst `release: 2.00.059.08`).
func hanaVersion(manifest string) string {
	var release string
	for _, line := range strings.Split(manifest, "\n") {
		key, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		switch strings.TrimSpace(key) {
		case "fullversion":
			if f := strings.Fields(value); len(f) > 0 {
				return clean(f[0], 60)
			}
		case "release":
			release = clean(value, 60)
		}
	}
	return release
}
