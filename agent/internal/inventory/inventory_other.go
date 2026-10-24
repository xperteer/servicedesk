//go:build !linux && !windows

package inventory

import "context"

func collectPlatform(_ context.Context, inv *Inventory) {
	inv.Notes = append(inv.Notes, "Systemdiagnose auf diesem Betriebssystem nur eingeschränkt verfügbar.")
}
