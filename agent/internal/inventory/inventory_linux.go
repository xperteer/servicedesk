//go:build linux

package inventory

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func collectPlatform(_ context.Context, inv *Inventory) {
	if f, err := os.Open("/etc/os-release"); err == nil {
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			k, v, ok := strings.Cut(sc.Text(), "=")
			if !ok {
				continue
			}
			v = strings.Trim(v, `"`)
			switch k {
			case "PRETTY_NAME":
				inv.OS.Name = clean(v, 120)
			case "VERSION_ID":
				inv.OS.Version = clean(v, 40)
			}
		}
		f.Close()
	}
	var uts syscall.Utsname
	if syscall.Uname(&uts) == nil {
		inv.OS.Build = clean(charsToString(uts.Release[:]), 80)
	}
	var si syscall.Sysinfo_t
	if syscall.Sysinfo(&si) == nil {
		inv.UptimeSeconds = uint64(si.Uptime)
		unit := uint64(si.Unit)
		if unit == 0 {
			unit = 1
		}
		inv.Memory = &Memory{TotalMB: uint64(si.Totalram) * unit / mb, FreeMB: availableMemoryMB(uint64(si.Freeram) * unit / mb)}
	}
	inv.Disks = linuxDisks()
	inv.Software = linuxSAP()
	// TeamViewer: ID aus der globalen Konfiguration (nur lesen, kein Aufruf von „teamviewer info“).
	if b, err := os.ReadFile("/etc/teamviewer/global.conf"); err == nil && len(b) < 1<<20 {
		inv.TeamViewer = parseTeamViewerConf(string(b))
	}
}

func charsToString(chars []int8) string {
	b := make([]byte, 0, len(chars))
	for _, c := range chars {
		if c == 0 {
			break
		}
		b = append(b, byte(c))
	}
	return string(b)
}

// availableMemoryMB: MemAvailable aus /proc/meminfo (realistischer als „frei“), sonst der übergebene Wert.
func availableMemoryMB(fallback uint64) uint64 {
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return fallback
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "MemAvailable:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				if kb, err := strconv.ParseUint(fields[1], 10, 64); err == nil {
					return kb / 1024
				}
			}
		}
	}
	return fallback
}

// linuxDisks: echte Dateisysteme aus /proc/mounts (ohne tmpfs, proc, overlay usw.).
func linuxDisks() []Disk {
	f, err := os.Open("/proc/mounts")
	if err != nil {
		return nil
	}
	defer f.Close()
	real := map[string]bool{"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true, "vfat": true, "ntfs": true, "nfs": true, "nfs4": true, "cifs": true}
	var out []Disk
	seen := map[string]bool{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 3 || !real[fields[2]] || seen[fields[0]] {
			continue
		}
		seen[fields[0]] = true
		var st syscall.Statfs_t
		if syscall.Statfs(fields[1], &st) != nil {
			continue
		}
		out = append(out, Disk{Mount: clean(fields[1], 200), TotalMB: uint64(st.Blocks) * uint64(st.Bsize) / mb, FreeMB: uint64(st.Bavail) * uint64(st.Bsize) / mb}) //nolint:unconvert
	}
	return out
}

// linuxSAP: SAP-HANA-Systeme (/usr/sap/<SID>/HDB<Nr>) und SAP Business One Server-Komponenten (/usr/sap/SAPBusinessOne).
func linuxSAP() []Software {
	var out []Software
	if dirs, err := filepath.Glob("/usr/sap/*/HDB[0-9][0-9]"); err == nil {
		for _, d := range dirs {
			sid := filepath.Base(filepath.Dir(d))
			version := ""
			if b, err := os.ReadFile(filepath.Join(d, "exe", "manifest")); err == nil && len(b) < 1<<20 {
				version = hanaVersion(string(b))
			}
			out = append(out, Software{Name: clean("SAP HANA "+sid+" ("+filepath.Base(d)+")", 120), Version: version, Publisher: "SAP"})
		}
	}
	if entries, err := os.ReadDir("/usr/sap/SAPBusinessOne"); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				out = append(out, Software{Name: clean("SAP Business One – "+e.Name(), 120), Publisher: "SAP"})
			}
		}
	}
	return out
}
