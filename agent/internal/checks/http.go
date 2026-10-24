package checks

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// UserAgent der HTTP-Prüfung (setzt main mit der Version).
var UserAgent = "xperteer-agent"

// maxBodyBytes: Für den Suchtext werden höchstens so viele Byte der Antwort gelesen.
const maxBodyBytes = 256 * 1024

// HTTPParams: HTTP(S)-Aufruf mit erwartetem Statuscode, optionalem Suchtext und Warnung vor Ablauf des Zertifikats.
// Interne Adressen sind ausdrücklich erlaubt – die Prüfung läuft im Netz des Kunden.
type HTTPParams struct {
	URL          string `json:"url"`
	ExpectStatus int    `json:"expectStatus"`
	Contains     string `json:"contains,omitempty"`
	CertWarnDays int    `json:"certWarnDays,omitempty"`
	TimeoutMs    int    `json:"timeoutMs"`
	// IgnoreTLSErrors: Zertifikat des Ziels nicht prüfen (z. B. selbst signiert beim SAP B1 Service Layer).
	// Betrifft nur das Prüfziel – die Verbindung zum ServiceDesk prüft ihr Zertifikat immer.
	IgnoreTLSErrors bool `json:"ignoreTlsErrors,omitempty"`
}

func (p HTTPParams) validate() error {
	u, err := url.Parse(p.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || !validHost(u.Hostname()) {
		return errors.New("ungültige Adresse (nur http/https ohne Zugangsdaten)")
	}
	if p.ExpectStatus != 0 && (p.ExpectStatus < 100 || p.ExpectStatus > 599) {
		return errors.New("ungültiger Statuscode")
	}
	if len(p.Contains) > 200 {
		return errors.New("Suchtext zu lang")
	}
	return nil
}

func (p HTTPParams) Timeout() time.Duration { return timeout(p.TimeoutMs, 10*time.Second) }

func (p HTTPParams) expected() int {
	if p.ExpectStatus == 0 {
		return 200
	}
	return p.ExpectStatus
}

func (p HTTPParams) client() *http.Client {
	t := p.Timeout()
	transport := &http.Transport{
		// Interne Ziele: direkt verbinden, ohne Proxy der Umgebung.
		Proxy:                 nil,
		DialContext:           (&net.Dialer{Timeout: t}).DialContext,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: p.IgnoreTLSErrors}, //nolint:gosec // nur auf ausdrücklichen Wunsch je Prüfung
		TLSHandshakeTimeout:   t,
		ResponseHeaderTimeout: t,
		DisableKeepAlives:     true,
		ForceAttemptHTTP2:     true,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   t,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("mehr als 5 Weiterleitungen")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return errors.New("Weiterleitung auf ein anderes Protokoll")
			}
			return nil
		},
	}
}

func (p HTTPParams) Run(ctx context.Context) Result {
	return p.run(ctx, time.Now)
}

func (p HTTPParams) run(ctx context.Context, now func() time.Time) Result {
	ctx, cancel := context.WithTimeout(ctx, p.Timeout())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.URL, nil)
	if err != nil {
		return Result{Status: Unknown, Message: "Ungültige Adresse"}
	}
	req.Header.Set("User-Agent", UserAgent)
	start := time.Now()
	res, err := p.client().Do(req)
	if err != nil {
		return Result{Status: Fail, Message: httpErrMessage(err)}
	}
	defer res.Body.Close()
	ms := latency(start)

	result := Result{Status: OK, LatencyMs: ms}
	if res.TLS != nil && len(res.TLS.PeerCertificates) > 0 {
		leaf := res.TLS.PeerCertificates[0]
		days := int(leaf.NotAfter.Sub(now()).Hours() / 24)
		switch {
		case now().After(leaf.NotAfter):
			return Result{Status: Fail, LatencyMs: ms, Message: fmt.Sprintf("Zertifikat abgelaufen am %s", leaf.NotAfter.Format("02.01.2006"))}
		case p.CertWarnDays > 0 && days < p.CertWarnDays:
			result.Warning = fmt.Sprintf("Zertifikat läuft in %d Tagen ab (%s)", days, leaf.NotAfter.Format("02.01.2006"))
		}
	}
	if res.StatusCode != p.expected() {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, maxBodyBytes))
		return Result{Status: Fail, LatencyMs: ms, Message: fmt.Sprintf("HTTP %d statt %d", res.StatusCode, p.expected()), Warning: result.Warning}
	}
	if p.Contains != "" {
		body, err := io.ReadAll(io.LimitReader(res.Body, maxBodyBytes))
		if err != nil {
			return Result{Status: Fail, LatencyMs: ms, Message: "Antwort konnte nicht gelesen werden: " + errMessage(err), Warning: result.Warning}
		}
		if !strings.Contains(string(body), p.Contains) {
			return Result{Status: Fail, LatencyMs: ms, Message: fmt.Sprintf("Suchtext „%s“ nicht in der Antwort", p.Contains), Warning: result.Warning}
		}
	}
	return result
}

func httpErrMessage(err error) string {
	var unknownAuthority x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalid x509.CertificateInvalidError
	switch {
	case errors.As(err, &unknownAuthority):
		return "Zertifikat nicht vertrauenswürdig (unbekannte Zertifizierungsstelle) – bei selbst signierten Zertifikaten „Zertifikat nicht prüfen“ wählen"
	case errors.As(err, &hostname):
		return "Zertifikat passt nicht zum Rechnernamen"
	case errors.As(err, &invalid):
		if invalid.Reason == x509.Expired {
			return "Zertifikat abgelaufen oder noch nicht gültig"
		}
		return "Zertifikat ungültig"
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return errMessage(urlErr.Err)
	}
	return errMessage(err)
}
