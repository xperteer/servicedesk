//go:build windows

package inventory

import (
	"context"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	kernel32           = windows.NewLazySystemDLL("kernel32.dll")
	procGetTickCount64 = kernel32.NewProc("GetTickCount64")
	procGlobalMemoryEx = kernel32.NewProc("GlobalMemoryStatusEx")
)

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

func collectPlatform(_ context.Context, inv *Inventory) {
	windowsVersion(inv)
	if procGetTickCount64.Find() == nil {
		ms, _, _ := procGetTickCount64.Call()
		inv.UptimeSeconds = uint64(ms) / 1000
	}
	if procGlobalMemoryEx.Find() == nil {
		var m memoryStatusEx
		m.Length = uint32(unsafe.Sizeof(m))
		if r, _, _ := procGlobalMemoryEx.Call(uintptr(unsafe.Pointer(&m))); r != 0 {
			inv.Memory = &Memory{TotalMB: m.TotalPhys / mb, FreeMB: m.AvailPhys / mb}
		}
	}
	inv.Disks = windowsDisks()
	services, err := windowsServices()
	if err != nil {
		inv.Notes = append(inv.Notes, "Dienste nicht lesbar: "+err.Error())
	}
	inv.Services = services
	inv.Software = windowsSoftware()
	inv.TeamViewer = windowsTeamViewer()
}

// windowsTeamViewer liest die TeamViewer-ID aus der Registry: neue Versionen unter SOFTWARE\TeamViewer (bzw.
// WOW6432Node bei 32-Bit-Installationen), ältere in Unterschlüsseln wie „Version9“. Nur lesen.
func windowsTeamViewer() *TeamViewer {
	for _, base := range []string{`SOFTWARE\TeamViewer`, `SOFTWARE\WOW6432Node\TeamViewer`} {
		k, err := registry.OpenKey(registry.LOCAL_MACHINE, base, registry.QUERY_VALUE|registry.ENUMERATE_SUB_KEYS)
		if err != nil {
			continue
		}
		tv := teamViewerFromKey(k)
		if tv == nil {
			if subs, err := k.ReadSubKeyNames(-1); err == nil {
				for _, name := range subs {
					if !strings.HasPrefix(name, "Version") {
						continue
					}
					if sk, err := registry.OpenKey(k, name, registry.QUERY_VALUE); err == nil {
						tv = teamViewerFromKey(sk)
						sk.Close()
					}
					if tv != nil {
						break
					}
				}
			}
		}
		k.Close()
		if tv != nil {
			return tv
		}
	}
	return nil
}

func teamViewerFromKey(k registry.Key) *TeamViewer {
	id, _, err := k.GetIntegerValue("ClientID")
	if err != nil {
		return nil
	}
	tvID := teamViewerID(strconv.FormatUint(id, 10))
	if tvID == "" {
		return nil
	}
	version, _, _ := k.GetStringValue("Version")
	return &TeamViewer{ID: tvID, Version: clean(version, 40)}
}

func windowsVersion(inv *Inventory) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		inv.OS.Name = "Windows"
		return
	}
	defer k.Close()
	name, _, _ := k.GetStringValue("ProductName")
	display, _, _ := k.GetStringValue("DisplayVersion")
	build, _, _ := k.GetStringValue("CurrentBuild")
	if ubr, _, err := k.GetIntegerValue("UBR"); err == nil && build != "" {
		build += "." + strconv.FormatUint(ubr, 10)
	}
	if name == "" {
		name = "Windows"
	}
	inv.OS.Name, inv.OS.Version, inv.OS.Build = clean(name, 120), clean(display, 40), clean(build, 40)
}

// windowsDisks: nur feste Laufwerke (keine Netzlaufwerke, CD/DVD oder Wechselmedien).
func windowsDisks() []Disk {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var out []Disk
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		p, err := windows.UTF16PtrFromString(root)
		if err != nil || windows.GetDriveType(p) != windows.DRIVE_FIXED {
			continue
		}
		var available, total, totalFree uint64
		if windows.GetDiskFreeSpaceEx(p, &available, &total, &totalFree) != nil {
			continue
		}
		out = append(out, Disk{Mount: root, TotalMB: total / mb, FreeMB: available / mb})
	}
	return out
}

// windowsServices: relevante Dienste mit Zustand und Starttyp – nur lesend (Auflisten, Konfiguration abfragen).
func windowsServices() ([]Service, error) {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT|windows.SC_MANAGER_ENUMERATE_SERVICE)
	if err != nil {
		return nil, err
	}
	defer windows.CloseServiceHandle(m)
	var needed, returned, resume uint32
	buf := make([]byte, 64*1024)
	var out []Service
	for {
		err := windows.EnumServicesStatusEx(m, windows.SC_ENUM_PROCESS_INFO, windows.SERVICE_WIN32, windows.SERVICE_STATE_ALL, &buf[0], uint32(len(buf)), &needed, &returned, &resume, nil)
		if err != nil && err != windows.ERROR_MORE_DATA {
			return out, err
		}
		entries := unsafe.Slice((*windows.ENUM_SERVICE_STATUS_PROCESS)(unsafe.Pointer(&buf[0])), returned)
		for _, e := range entries {
			name := windows.UTF16PtrToString(e.ServiceName)
			display := windows.UTF16PtrToString(e.DisplayName)
			if !IsRelevant(name, display) {
				continue
			}
			out = append(out, Service{Name: clean(name, 256), DisplayName: clean(display, 256), State: stateName(e.ServiceStatusProcess.CurrentState), StartType: startType(m, e.ServiceName)})
		}
		if err == nil {
			return out, nil
		}
		if needed > uint32(len(buf)) && needed < 16<<20 {
			buf = make([]byte, needed)
		}
	}
}

func stateName(s uint32) string {
	switch s {
	case windows.SERVICE_RUNNING:
		return "running"
	case windows.SERVICE_STOPPED:
		return "stopped"
	case windows.SERVICE_START_PENDING, windows.SERVICE_CONTINUE_PENDING:
		return "starting"
	case windows.SERVICE_STOP_PENDING, windows.SERVICE_PAUSE_PENDING:
		return "stopping"
	case windows.SERVICE_PAUSED:
		return "paused"
	}
	return "other"
}

func startType(m windows.Handle, name *uint16) string {
	s, err := windows.OpenService(m, name, windows.SERVICE_QUERY_CONFIG)
	if err != nil {
		return ""
	}
	defer windows.CloseServiceHandle(s)
	var needed uint32
	_ = windows.QueryServiceConfig(s, nil, 0, &needed)
	if needed == 0 || needed > 64*1024 {
		return ""
	}
	buf := make([]byte, needed)
	cfg := (*windows.QUERY_SERVICE_CONFIG)(unsafe.Pointer(&buf[0]))
	if windows.QueryServiceConfig(s, cfg, needed, &needed) != nil {
		return ""
	}
	switch cfg.StartType {
	case windows.SERVICE_AUTO_START, windows.SERVICE_BOOT_START, windows.SERVICE_SYSTEM_START:
		return "auto"
	case windows.SERVICE_DEMAND_START:
		return "manual"
	case windows.SERVICE_DISABLED:
		return "disabled"
	}
	return "other"
}

// windowsSoftware: installierte Programme laut Systemsteuerung (64- und 32-Bit), gefiltert auf SAP, SQL Server, HANA, Crystal.
func windowsSoftware() []Software {
	var out []Software
	for _, path := range []string{`SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`, `SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall`} {
		root, err := registry.OpenKey(registry.LOCAL_MACHINE, path, registry.ENUMERATE_SUB_KEYS)
		if err != nil {
			continue
		}
		names, _ := root.ReadSubKeyNames(-1)
		root.Close()
		for _, n := range names {
			k, err := registry.OpenKey(registry.LOCAL_MACHINE, path+`\`+n, registry.QUERY_VALUE)
			if err != nil {
				continue
			}
			display, _, _ := k.GetStringValue("DisplayName")
			version, _, _ := k.GetStringValue("DisplayVersion")
			publisher, _, _ := k.GetStringValue("Publisher")
			k.Close()
			if display == "" || !IsRelevant(display, publisher) {
				continue
			}
			out = append(out, Software{Name: clean(display, 200), Version: clean(version, 60), Publisher: clean(publisher, 120)})
		}
	}
	return out
}
