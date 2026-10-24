//go:build !windows

package checks

import "syscall"

func platformDiskUsage(path string) (free, total uint64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0, err
	}
	// Bavail: für normale Benutzer verfügbar (ohne die für root reservierten Blöcke).
	return uint64(st.Bavail) * uint64(st.Bsize), uint64(st.Blocks) * uint64(st.Bsize), nil //nolint:unconvert // Typen je Plattform verschieden
}
