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

func TestTeamViewerConf(t *testing.T) {
	conf := "TeamViewer Global Settings\n[int32] ClientID = 123456789\n[strng] Version = \"15.47.3\"\n"
	tv := parseTeamViewerConf(conf)
	if tv == nil || tv.ID != "123456789" || tv.Version != "15.47.3" {
		t.Fatalf("unerwartet: %+v", tv)
	}
	if parseTeamViewerConf("[int32] ClientID = 0\n") != nil {
		t.Fatal("ID 0 darf nicht gelten")
	}
	if parseTeamViewerConf("kein Inhalt") != nil {
		t.Fatal("ohne ClientID kein Ergebnis")
	}
}

func TestTeamViewerID(t *testing.T) {
	for raw, want := range map[string]string{"123456789": "123456789", " 1234567890 ": "1234567890", "12345": "", "12a456789": "", "0000000": "", "1234567890123": ""} {
		if got := teamViewerID(raw); got != want {
			t.Errorf("teamViewerID(%q) = %q, erwartet %q", raw, got, want)
		}
	}
}

func TestHanaVersion(t *testing.T) {
	if got := hanaVersion("release: 2.00.059.08\nfullversion: 2.00.059.08.1680000000 Release 2.0\n"); got != "2.00.059.08.1680000000" {
		t.Fatalf("fullversion: %q", got)
	}
	if got := hanaVersion("release: 2.00.067.00\n"); got != "2.00.067.00" {
		t.Fatalf("release: %q", got)
	}
}
