//go:build windows

package checks

import "golang.org/x/sys/windows"

func platformDiskUsage(path string) (free, total uint64, err error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, 0, err
	}
	var available, totalBytes, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &available, &totalBytes, &totalFree); err != nil {
		return 0, 0, err
	}
	return available, totalBytes, nil
}
