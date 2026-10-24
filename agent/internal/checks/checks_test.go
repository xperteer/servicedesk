package checks

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

func build(t *testing.T, typ string, params any) Runner {
	t.Helper()
	raw, _ := json.Marshal(params)
	r, err := Build(Check{ID: "c1", Name: "x", Type: typ, IntervalSeconds: 60, Params: raw})
	if err != nil {
		t.Fatalf("Build(%s): %v", typ, err)
	}
	return r
}

func TestTCP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	if res := build(t, "TCP", map[string]any{"host": "127.0.0.1", "port": port, "timeoutMs": 2000}).Run(context.Background()); res.Status != OK {
		t.Errorf("offener Port: %+v", res)
	}
	ln.Close()
	if res := build(t, "TCP", map[string]any{"host": "127.0.0.1", "port": port, "timeoutMs": 1000}).Run(context.Background()); res.Status != Fail {
		t.Errorf("geschlossener Port: %+v", res)
	}
}

func TestHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/down" {
			w.WriteHeader(503)
			return
		}
		fmt.Fprint(w, "SAP Business One Service Layer")
	}))
	defer srv.Close()
	ok := build(t, "HTTP", map[string]any{"url": srv.URL + "/b1s/v1/", "expectStatus": 200, "contains": "Service Layer", "timeoutMs": 2000}).Run(context.Background())
	if ok.Status != OK {
		t.Errorf("erwartet OK: %+v", ok)
	}
	missing := build(t, "HTTP", map[string]any{"url": srv.URL, "expectStatus": 200, "contains": "Anmeldung", "timeoutMs": 2000}).Run(context.Background())
	if missing.Status != Fail {
		t.Errorf("Suchtext fehlt – erwartet FAIL: %+v", missing)
	}
	down := build(t, "HTTP", map[string]any{"url": srv.URL + "/down", "expectStatus": 200, "timeoutMs": 2000}).Run(context.Background())
	if down.Status != Fail {
		t.Errorf("503 – erwartet FAIL: %+v", down)
	}
}

func TestBuildRejectsUnknownTypeAndBadParams(t *testing.T) {
	if _, err := Build(Check{Type: "COMMAND", Params: json.RawMessage(`{"cmd":"whoami"}`)}); err == nil {
		t.Error("unbekannte Prüfart muss abgelehnt werden")
	}
	if _, err := Build(Check{Type: "TCP", Params: json.RawMessage(`{"host":"a b","port":1}`)}); err == nil {
		t.Error("ungültiger Host muss abgelehnt werden")
	}
	if _, err := Build(Check{Type: "HTTP", Params: json.RawMessage(`{"url":"file:///etc/passwd"}`)}); err == nil {
		t.Error("file:// muss abgelehnt werden")
	}
}

func TestDisk(t *testing.T) {
	res := build(t, "DISK", map[string]any{"path": "/", "minFreePercent": 1}).Run(context.Background())
	if res.Status == Unknown {
		t.Errorf("Plattenplatz nicht ermittelbar: %+v", res)
	}
}
