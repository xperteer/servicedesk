//go:build windows

package store

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

func programData() string {
	if dir := os.Getenv("ProgramData"); dir != "" {
		return dir
	}
	return `C:\ProgramData`
}

func defaultDir() string      { return filepath.Join(programData(), "xperteer-agent") }
func defaultStateDir() string { return filepath.Join(programData(), "xperteer-agent", "state") }

// entropy bindet die verschlüsselten Daten zusätzlich an diesen Zweck.
var entropy = []byte("xperteer-servicedesk-agent-token-v1")

func blob(b []byte) *windows.DataBlob {
	if len(b) == 0 {
		return &windows.DataBlob{}
	}
	return &windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}

// protect verschlüsselt den Schlüssel mit DPAPI im Bereich „Computer“: Die Einrichtung läuft als Administrator,
// der Dienst als LocalSystem – beide müssen ihn lesen können. Auf einem anderen Rechner ist die Datei wertlos;
// auf diesem Rechner schützt zusätzlich die Zugriffsliste der Datei (nur SYSTEM und Administratoren).
func protect(token string) (string, string, error) {
	var out windows.DataBlob
	in := []byte(token)
	if err := windows.CryptProtectData(blob(in), nil, blob(entropy), 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN|windows.CRYPTPROTECT_LOCAL_MACHINE, &out); err != nil {
		return "", "", err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	enc := unsafe.Slice(out.Data, out.Size)
	return base64.StdEncoding.EncodeToString(enc), "dpapi-machine", nil
}

func unprotect(value, scheme string) (string, error) {
	if scheme != "dpapi-machine" {
		return "", errUnsupportedScheme(scheme)
	}
	enc, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		return "", err
	}
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(blob(enc), nil, blob(entropy), 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return "", err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return string(unsafe.Slice(out.Data, out.Size)), nil
}

// restrictFile setzt eine geschützte Zugriffsliste: Vollzugriff nur für SYSTEM und Administratoren, ohne Vererbung.
func restrictFile(path string) error {
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;SY)(A;;FA;;;BA)")
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}
