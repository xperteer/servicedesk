package inventory

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestIsRelevant(t *testing.T) {
	for _, n := range []string{"SAP Business One Server Tools", "MSSQLSERVER", "SQLAgent$B1", "B1iServerTool", "SAP HANA Database Client", "Crystal Reports Runtime", "xperteer-agent", "SLD Service"} {
		if !IsRelevant(n) {
			t.Errorf("%q sollte relevant sein", n)
		}
	}
	for _, n := range []string{"Spooler", "Windows Update", "Google Chrome", "Dropbox", ""} {
		if IsRelevant(n) {
			t.Errorf("%q sollte nicht relevant sein", n)
		}
	}
}

func TestCollect(t *testing.T) {
	inv := Collect(context.Background())
	if inv.Hostname == "" || inv.OS.Arch == "" || inv.CPUCount < 1 {
		t.Fatalf("unvollständig: %+v", inv)
	}
	data, err := json.Marshal(inv)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"disks":[`, `"services":[`, `"software":[`, `"collectedAt"`} {
		if !strings.Contains(string(data), key) {
			t.Errorf("JSON ohne %s: %s", key, data)
		}
	}
}

func TestClean(t *testing.T) {
	if got := clean("a\x00b\n c  ", 10); got != "a b  c" {
		t.Errorf("clean = %q", got)
	}
	if got := clean(strings.Repeat("ä", 20), 5); got != "äääää" {
		t.Errorf("clean kürzt falsch: %q", got)
	}
}
