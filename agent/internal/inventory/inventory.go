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

type Inventory struct {
	CollectedAt   time.Time  `json:"collectedAt"`
	Hostname      string     `json:"hostname"`
	OS            OS         `json:"os"`
	UptimeSeconds uint64     `json:"uptimeSeconds,omitempty"`
	CPUCount      int        `json:"cpuCount"`
	Memory        *Memory    `json:"memory,omitempty"`
	Disks         []Disk     `json:"disks"`
	Services      []Service  `json:"services"`
	Software      []Software `json:"software"`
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
