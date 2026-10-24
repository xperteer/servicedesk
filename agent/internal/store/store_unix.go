//go:build !windows

package store

import "os"

func defaultDir() string      { return "/etc/xperteer-agent" }
func defaultStateDir() string { return "/var/lib/xperteer-agent" }

// Unter Linux schützen die Dateirechte (0600, root) den Schlüssel.
func protect(token string) (string, string, error) { return token, "file-permissions", nil }

func unprotect(value, scheme string) (string, error) {
	if scheme != "" && scheme != "file-permissions" {
		return "", errUnsupportedScheme(scheme)
	}
	return value, nil
}

func restrictFile(path string) error { return os.Chmod(path, 0o600) }
