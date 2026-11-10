package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"xperteer.com/servicedesk-agent/internal/api"
)

func TestNewer(t *testing.T) {
	cases := []struct {
		current, offered string
		want             bool
	}{
		{"1.2.0", "1.3.0", true},
		{"1.9.0", "1.10.0", true},
		{"1.3.0", "1.3.0", false},
		{"1.3.1", "1.3.0", false},
		{"2.0.0", "1.9.9", false},
		{"dev", "1.3.0", false},
		{"1.3.0", "latest", false},
		{"1.3.0", "1.4", false},
	}
	for _, c := range cases {
		if got := Newer(c.current, c.offered); got != c.want {
			t.Errorf("Newer(%q, %q) = %v", c.current, c.offered, got)
		}
	}
}

type fakeDownload struct {
	data []byte
	path string
}

func (f *fakeDownload) Download(_ context.Context, path string, w io.Writer, max int64) (int64, error) {
	f.path = path
	if int64(len(f.data)) > max {
		return 0, errors.New("zu groß")
	}
	n, err := w.Write(f.data)
	return int64(n), err
}

func offer(data []byte) api.Update {
	sum := sha256.Sum256(data)
	return api.Update{Version: "1.3.0", Path: "download/xperteer-agent.exe", SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data))}
}

func setup(t *testing.T) (string, Options) {
	t.Helper()
	exe := filepath.Join(t.TempDir(), "xperteer-agent.exe")
	if err := os.WriteFile(exe, []byte("alt"), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe, Options{Exe: exe, Current: "1.2.0", Verify: func(context.Context, string, string) error { return nil }}
}

func content(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestApplyReplacesExecutableAndKeepsOld(t *testing.T) {
	exe, o := setup(t)
	dl := &fakeDownload{data: []byte("neu")}
	if err := Apply(context.Background(), dl, offer(dl.data), o); err != nil {
		t.Fatal(err)
	}
	if content(t, exe) != "neu" || content(t, exe+".old") != "alt" {
		t.Fatal("Datei nicht getauscht")
	}
	if dl.path != "download/xperteer-agent.exe" {
		t.Fatalf("Pfad %q", dl.path)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(exe), "xperteer-agent-update.exe")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Zwischendatei bleibt liegen")
	}
}

func TestApplyRejects(t *testing.T) {
	data := []byte("neu")
	cases := map[string]func(u *api.Update, o *Options, dl *fakeDownload){
		"Prüfsumme":      func(u *api.Update, _ *Options, _ *fakeDownload) { u.SHA256 = offer([]byte("anders")).SHA256 },
		"Größe":          func(u *api.Update, _ *Options, _ *fakeDownload) { u.Size = 99 },
		"gleiche":        func(u *api.Update, _ *Options, _ *fakeDownload) { u.Version = "1.2.0" },
		"ältere":         func(u *api.Update, _ *Options, _ *fakeDownload) { u.Version = "1.1.9" },
		"fremder Pfad":   func(u *api.Update, _ *Options, _ *fakeDownload) { u.Path = "https://boese.example/x.exe" },
		"Pfad nach oben": func(u *api.Update, _ *Options, _ *fakeDownload) { u.Path = "download/../../x" },
		"startet nicht": func(_ *api.Update, o *Options, _ *fakeDownload) {
			o.Verify = func(context.Context, string, string) error { return errors.New("kaputt") }
		},
		"Entwicklungsstand": func(_ *api.Update, o *Options, _ *fakeDownload) { o.Current = "dev" },
	}
	for name, change := range cases {
		exe, o := setup(t)
		dl := &fakeDownload{data: data}
		u := offer(data)
		change(&u, &o, dl)
		if err := Apply(context.Background(), dl, u, o); err == nil {
			t.Errorf("%s: kein Fehler", name)
		}
		if content(t, exe) != "alt" {
			t.Errorf("%s: Datei wurde verändert", name)
		}
		if _, err := os.Stat(exe + ".old"); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s: .old angelegt", name)
		}
	}
}
