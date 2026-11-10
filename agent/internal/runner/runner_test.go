package runner

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"sync"
	"testing"
	"time"

	"xperteer.com/servicedesk-agent/internal/api"
	"xperteer.com/servicedesk-agent/internal/checks"
	"xperteer.com/servicedesk-agent/internal/inventory"
)

type fakeClient struct {
	mu          sync.Mutex
	cfg         api.Config
	results     []api.Result
	inventories int
	requestInv  bool
}

func (f *fakeClient) Config(context.Context) (api.Config, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cfg, nil
}

func (f *fakeClient) PostResults(_ context.Context, _ api.AgentInfo, results []api.Result) (api.ResultsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.results = append(f.results, results...)
	req := f.requestInv
	f.requestInv = false
	return api.ResultsResponse{Accepted: len(results), InventoryRequested: req}, nil
}

func (f *fakeClient) PostInventory(context.Context, inventory.Inventory) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inventories++
	return nil
}

func (f *fakeClient) snapshot() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.results), f.inventories
}

func TestRunnerExecutesChecksAndSendsInventory(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	params, _ := json.Marshal(map[string]any{"host": "127.0.0.1", "port": ln.Addr().(*net.TCPAddr).Port, "timeoutMs": 1000})
	client := &fakeClient{cfg: api.Config{Checks: []checks.Check{{ID: "c1", Name: "Port", Type: "TCP", IntervalSeconds: 30, Params: params}}}}
	r := New(Options{
		Client:           client,
		Log:              log.New(io.Discard, "", 0),
		Tick:             20 * time.Millisecond,
		SendEvery:        50 * time.Millisecond,
		MinInterval:      time.Millisecond,
		InventoryDelay:   50 * time.Millisecond,
		InventoryEvery:   time.Hour,
		CollectInventory: func(context.Context) inventory.Inventory { return inventory.Inventory{Hostname: "test"} },
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = r.Run(ctx); close(done) }()

	waitFor(t, func() bool { n, inv := client.snapshot(); return n >= 1 && inv == 1 })
	client.mu.Lock()
	first := client.results[0]
	client.mu.Unlock()
	if first.CheckID != "c1" || first.Status != "OK" {
		t.Errorf("unerwartetes Ergebnis: %+v", first)
	}

	// „Systemdiagnose aktualisieren“ im ServiceDesk: kommt mit der Antwort auf Ergebnisse (nach der 30-s-Sperre).
	time.Sleep(10 * time.Millisecond)
	client.mu.Lock()
	client.requestInv = true
	client.mu.Unlock()
	time.Sleep(300 * time.Millisecond)
	if _, inv := client.snapshot(); inv != 1 {
		t.Errorf("Anforderung kurz nach einer Diagnose soll zusammengefasst werden, gesendet: %d", inv)
	}
	cancel()
	<-done
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second) // erster Lauf zufällig um bis zu 10 s versetzt
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("Bedingung nicht erreicht")
}

func TestRunnerRestartsAfterUpdateAndWaitsAfterFailure(t *testing.T) {
	client := &fakeClient{cfg: api.Config{Update: &api.Update{Version: "9.0.0", Path: "download/x", SHA256: "00", Size: 1}}}
	var mu sync.Mutex
	calls := 0
	fail := true
	r := New(Options{
		Client: client, Log: log.New(io.Discard, "", 0), DefaultConfig: 20 * time.Millisecond, UpdateRetry: 150 * time.Millisecond,
		CollectInventory: func(context.Context) inventory.Inventory { return inventory.Inventory{} },
		Updater: func(_ context.Context, u api.Update) (bool, error) {
			mu.Lock()
			defer mu.Unlock()
			calls++
			if u.Version != "9.0.0" {
				t.Errorf("Version %q", u.Version)
			}
			if fail {
				fail = false
				return false, context.DeadlineExceeded
			}
			return true, nil
		},
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	started := time.Now()
	err := r.Run(ctx)
	if err != ErrRestart {
		t.Fatalf("Run: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 2 {
		t.Fatalf("Updater %d-mal aufgerufen, erwartet 2 (Fehlschlag, dann Erfolg nach der Wartezeit)", calls)
	}
	if time.Since(started) < 150*time.Millisecond {
		t.Fatal("zweiter Versuch vor Ablauf der Wartezeit")
	}
}
