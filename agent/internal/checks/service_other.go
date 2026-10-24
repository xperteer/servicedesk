//go:build !windows

package checks

func platformQueryService(string) (ServiceState, error) { return 0, ErrServiceUnsupported }
