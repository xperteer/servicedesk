package runner

import (
	"sync"

	"xperteer.com/servicedesk-agent/internal/api"
)

// Buffer hält Ergebnisse, bis der Server sie angenommen hat. Ist er voll (z. B. bei längerem Internetausfall beim
// Kunden), werden die ältesten verworfen – das Lebenszeichen und aktuelle Ergebnisse sind wichtiger als lückenlose Historie.
type Buffer struct {
	mu      sync.Mutex
	items   []api.Result
	max     int
	dropped int
}

func NewBuffer(max int) *Buffer {
	if max <= 0 {
		max = 5000
	}
	return &Buffer{max: max}
}

func (b *Buffer) Push(results ...api.Result) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.items = append(b.items, results...)
	if over := len(b.items) - b.max; over > 0 {
		b.items = append([]api.Result(nil), b.items[over:]...)
		b.dropped += over
	}
}

// Peek liefert bis zu n älteste Ergebnisse, ohne sie zu entfernen.
func (b *Buffer) Peek(n int) []api.Result {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n > len(b.items) {
		n = len(b.items)
	}
	return append([]api.Result(nil), b.items[:n]...)
}

// Ack entfernt die ersten n Ergebnisse (nach erfolgreichem Senden). Wurden inzwischen wegen Überlaufs ältere
// verworfen, sind die gesendeten bereits teilweise weg – dann nur noch den Rest entfernen.
func (b *Buffer) Ack(n int, droppedBefore int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n -= b.dropped - droppedBefore
	if n <= 0 {
		return
	}
	if n > len(b.items) {
		n = len(b.items)
	}
	b.items = append([]api.Result(nil), b.items[n:]...)
}

func (b *Buffer) Len() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.items)
}

// Dropped zählt die wegen Überlaufs verworfenen Ergebnisse.
func (b *Buffer) Dropped() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.dropped
}

// Snapshot liefert alle Ergebnisse (zum Sichern beim Beenden).
func (b *Buffer) Snapshot() []api.Result {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]api.Result(nil), b.items...)
}
