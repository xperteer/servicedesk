package checks

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"time"
)

// DiskParams: freier Plattenplatz eines Laufwerks oder Verzeichnisses beim Agenten.
type DiskParams struct {
	Path           string `json:"path"`
	MinFreePercent int    `json:"minFreePercent"`
}

var diskPathPattern = regexp.MustCompile(`^(?:[A-Za-z]:\\?[^\x00-\x1f"*?<>|]*|/[^\x00-\x1f]*)$`)

func (p DiskParams) validate() error {
	if len(p.Path) == 0 || len(p.Path) > 260 || !diskPathPattern.MatchString(p.Path) {
		return errors.New("ungültiger Pfad")
	}
	if p.MinFreePercent < 0 || p.MinFreePercent > 99 {
		return errors.New("ungültiger Mindestwert")
	}
	return nil
}

func (p DiskParams) Timeout() time.Duration { return 5 * time.Second }

func (p DiskParams) minFree() int {
	if p.MinFreePercent == 0 {
		return 10
	}
	return p.MinFreePercent
}

// diskUsage liefert verfügbare und gesamte Bytes (je Betriebssystem, austauschbar für Tests).
var diskUsage = platformDiskUsage

func (p DiskParams) Run(ctx context.Context) Result {
	start := time.Now()
	type usage struct {
		free, total uint64
		err         error
	}
	done := make(chan usage, 1)
	go func() {
		free, total, err := diskUsage(p.Path)
		done <- usage{free, total, err}
	}()
	select {
	case <-ctx.Done():
		return Result{Status: Unknown, Message: "Zeitüberschreitung beim Abfragen des Laufwerks"}
	case u := <-done:
		return evalDisk(p, u.free, u.total, u.err, latency(start))
	}
}

func evalDisk(p DiskParams, free, total uint64, err error, ms *int) Result {
	if err != nil {
		return Result{Status: Fail, Message: fmt.Sprintf("%s nicht lesbar: %s", p.Path, errMessage(err))}
	}
	if total == 0 {
		return Result{Status: Unknown, Message: fmt.Sprintf("%s meldet keine Größe", p.Path)}
	}
	percent := float64(free) / float64(total) * 100
	text := fmt.Sprintf("%s %% frei (%s von %s)", formatGerman(percent), FormatBytes(free), FormatBytes(total))
	if percent < float64(p.minFree()) {
		return Result{Status: Fail, LatencyMs: ms, Message: fmt.Sprintf("%s: nur %s – Mindestwert %d %%", p.Path, text, p.minFree())}
	}
	return Result{Status: OK, LatencyMs: ms, Message: text}
}
