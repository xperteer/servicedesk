//go:build !linux && !windows

package platform

import (
	"context"
	"errors"
	"log"
	"os"
	"os/signal"
	"syscall"
)

var errUnsupported = errors.New("Dienst-Einrichtung nur unter Windows und Linux (systemd)")

func InstallService() error   { return errUnsupported }
func UninstallService() error { return errUnsupported }
func ServiceStatus() string   { return "nicht unterstützt" }

func RunService(run func(ctx context.Context, logger *log.Logger) error) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return run(ctx, log.New(os.Stderr, "", log.LstdFlags))
}
