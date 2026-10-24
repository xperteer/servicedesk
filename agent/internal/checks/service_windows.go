//go:build windows

package checks

import (
	"errors"

	"golang.org/x/sys/windows"
)

// platformQueryService fragt die Dienststeuerung mit den geringsten nötigen Rechten ab
// (SC_MANAGER_CONNECT und SERVICE_QUERY_STATUS – nur lesen, nie starten oder beenden).
func platformQueryService(name string) (ServiceState, error) {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return 0, err
	}
	defer windows.CloseServiceHandle(m)
	n, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0, err
	}
	s, err := windows.OpenService(m, n, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
			return 0, ErrServiceNotFound
		}
		return 0, err
	}
	defer windows.CloseServiceHandle(s)
	var status windows.SERVICE_STATUS
	if err := windows.QueryServiceStatus(s, &status); err != nil {
		return 0, err
	}
	switch status.CurrentState {
	case windows.SERVICE_RUNNING:
		return ServiceRunning, nil
	case windows.SERVICE_STOPPED:
		return ServiceStopped, nil
	case windows.SERVICE_START_PENDING, windows.SERVICE_CONTINUE_PENDING:
		return ServiceStartPending, nil
	case windows.SERVICE_STOP_PENDING, windows.SERVICE_PAUSE_PENDING:
		return ServiceStopPending, nil
	case windows.SERVICE_PAUSED:
		return ServicePaused, nil
	default:
		return ServiceOther, nil
	}
}
