// Package api spricht die Agent-Schnittstelle des ServiceDesk an (/api/agent/v1): Einrichtung, Prüfliste, Ergebnisse.
//
// Sicherheit: nur HTTPS (http ausschließlich zu localhost für Tests), Zertifikatsprüfung immer an (TLS 1.2+), keine
// Weiterleitungen, begrenzte Antwortgröße. Der Proxy der Umgebung (HTTPS_PROXY) wird beachtet – viele Kundennetze
// erlauben ausgehende Verbindungen nur darüber.
package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"xperteer.com/servicedesk-agent/internal/checks"
	"xperteer.com/servicedesk-agent/internal/inventory"
)

const maxResponseBytes = 2 << 20

// ErrUnauthorized: Schlüssel ungültig, Agent gesperrt oder entfernt (401).
var ErrUnauthorized = errors.New("Agent-Schlüssel ungültig oder Agent gesperrt (401)")

// StatusError beschreibt eine abgelehnte Anfrage mit der Meldung des Servers.
type StatusError struct {
	Code       int
	Message    string
	RetryAfter time.Duration
}

func (e *StatusError) Error() string {
	return fmt.Sprintf("Server antwortet %d: %s", e.Code, e.Message)
}

// Retryable: vorübergehend (Ratenbegrenzung, Serverfehler) – später erneut versuchen.
func (e *StatusError) Retryable() bool { return e.Code == http.StatusTooManyRequests || e.Code >= 500 }

// ValidateServerURL erzwingt HTTPS; http ist nur für localhost (Tests, Entwicklung) erlaubt.
func ValidateServerURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("ungültige Serveradresse %q", raw)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("die Serveradresse darf weder Zugangsdaten noch Parameter enthalten")
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !isLoopback(u.Hostname()) {
			return nil, errors.New("nur https:// ist erlaubt (http:// nur für localhost)")
		}
	default:
		return nil, errors.New("nur https:// ist erlaubt")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	return u, nil
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// AgentInfo meldet der Agent über sich (nur zur Anzeige im ServiceDesk).
type AgentInfo struct {
	Hostname string `json:"hostname,omitempty"`
	Version  string `json:"version,omitempty"`
	OS       string `json:"os,omitempty"`
}

type EnrollResponse struct {
	AgentID              string `json:"agentId"`
	Name                 string `json:"name"`
	Organization         string `json:"organization"`
	Token                string `json:"token"`
	HeartbeatSeconds     int    `json:"heartbeatSeconds"`
	ConfigRefreshSeconds int    `json:"configRefreshSeconds"`
}

type Config struct {
	AgentID              string         `json:"agentId"`
	Name                 string         `json:"name"`
	ServerTime           time.Time      `json:"serverTime"`
	HeartbeatSeconds     int            `json:"heartbeatSeconds"`
	ConfigRefreshSeconds int            `json:"configRefreshSeconds"`
	MaxResultsPerRequest int            `json:"maxResultsPerRequest"`
	Checks               []checks.Check `json:"checks"`
	// InventoryRequested: Im ServiceDesk wurde „Systemdiagnose aktualisieren“ gewählt.
	InventoryRequested bool `json:"inventoryRequested"`
	// InventoryIntervalSeconds: Abstand der regelmäßigen Systemdiagnose.
	InventoryIntervalSeconds int `json:"inventoryIntervalSeconds"`
	// Update: die aktuelle Programmdatei für dieses System (fehlt, wenn die Aktualisierung abgeschaltet ist).
	Update *Update `json:"update,omitempty"`
}

// Update beschreibt die aktuelle Programmdatei auf dem Server. Path ist relativ zu /api/agent/v1/.
type Update struct {
	Version string `json:"version"`
	Path    string `json:"path"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size"`
}

// Timestamp wird als UTC mit Millisekunden übertragen (ISO 8601, z. B. „2026-10-18T10:00:00.123Z“).
type Timestamp time.Time

func (t Timestamp) MarshalJSON() ([]byte, error) {
	return []byte(`"` + time.Time(t).UTC().Format("2006-01-02T15:04:05.000Z") + `"`), nil
}

func (t *Timestamp) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	parsed, err := time.Parse(time.RFC3339Nano, s)
	*t = Timestamp(parsed)
	return err
}

// Result ist ein Ergebnis in der Form der Schnittstelle.
type Result struct {
	CheckID   string    `json:"checkId"`
	At        Timestamp `json:"at"`
	Status    string    `json:"status"`
	LatencyMs *int      `json:"latencyMs,omitempty"`
	Message   string    `json:"message,omitempty"`
	Warning   string    `json:"warning,omitempty"`
}

type ResultsResponse struct {
	Accepted int `json:"accepted"`
	Rejected []struct {
		Index   int    `json:"index"`
		CheckID string `json:"checkId"`
		Reason  string `json:"reason"`
	} `json:"rejected"`
	InventoryRequested bool `json:"inventoryRequested"`
}

// Client für die Agent-Schnittstelle.
type Client struct {
	base      *url.URL
	token     string
	http      *http.Client
	userAgent string
}

// New baut einen Client. `token` darf für die Einrichtung leer sein.
func New(server, token, version string) (*Client, error) {
	base, err := ValidateServerURL(server)
	if err != nil {
		return nil, err
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConns:          2,
		ForceAttemptHTTP2:     true,
	}
	return &Client{
		base:  base,
		token: token,
		http: &http.Client{
			Transport: transport,
			Timeout:   45 * time.Second,
			// Keine Weiterleitungen: Der Schlüssel geht nur an die eingerichtete Adresse.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		userAgent: "xperteer-agent/" + version,
	}, nil
}

// Server liefert die eingerichtete Adresse.
func (c *Client) Server() string { return c.base.String() }

// SetTransport ersetzt den Transport (nur für Tests, z. B. mit einem Testzertifikat).
func (c *Client) SetTransport(rt http.RoundTripper) { c.http.Transport = rt }

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base.String()+"/api/agent/v1/"+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxResponseBytes {
		return errors.New("Antwort des Servers zu groß")
	}
	if res.StatusCode == http.StatusUnauthorized && c.token != "" {
		return ErrUnauthorized
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var e struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(data, &e)
		msg := e.Error.Message
		if msg == "" {
			msg = http.StatusText(res.StatusCode)
		}
		se := &StatusError{Code: res.StatusCode, Message: msg}
		if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s > 0 {
			se.RetryAfter = time.Duration(s) * time.Second
		}
		return se
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("Antwort des Servers nicht lesbar: %w", err)
	}
	return nil
}

// Enroll tauscht den Einrichtungscode gegen den Agent-Schlüssel.
func (c *Client) Enroll(ctx context.Context, code string, info AgentInfo) (EnrollResponse, error) {
	var out EnrollResponse
	body := map[string]string{"code": code, "hostname": info.Hostname, "version": info.Version, "os": info.OS}
	err := c.do(ctx, http.MethodPost, "enroll", body, &out)
	if err == nil && out.Token == "" {
		err = errors.New("der Server hat keinen Schlüssel geliefert")
	}
	return out, err
}

// Config holt die Prüfliste.
func (c *Client) Config(ctx context.Context) (Config, error) {
	var out Config
	err := c.do(ctx, http.MethodGet, "config", nil, &out)
	return out, err
}

// PostResults sendet Ergebnisse (auch leer – das ist dann ein Lebenszeichen).
func (c *Client) PostResults(ctx context.Context, info AgentInfo, results []Result) (ResultsResponse, error) {
	var out ResultsResponse
	if results == nil {
		results = []Result{}
	}
	err := c.do(ctx, http.MethodPost, "results", map[string]any{"agent": info, "results": results}, &out)
	return out, err
}

// PostInventory sendet die Systemdiagnose.
func (c *Client) PostInventory(ctx context.Context, inv inventory.Inventory) error {
	return c.do(ctx, http.MethodPost, "inventory", inv, nil)
}

// Download lädt eine Datei der Agent-Schnittstelle (Pfad relativ zu /api/agent/v1/) – nur von der eingerichteten
// Adresse, ohne Weiterleitung, höchstens max Byte.
func (c *Client) Download(ctx context.Context, path string, w io.Writer, max int64) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base.String()+"/api/agent/v1/"+path, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", "application/octet-stream")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	// Eigener Client ohne Gesamtzeitlimit von 45 s (langsame Leitungen); die Frist setzt der Kontext.
	client := &http.Client{Transport: c.http.Transport, CheckRedirect: c.http.CheckRedirect}
	res, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, &StatusError{Code: res.StatusCode, Message: http.StatusText(res.StatusCode)}
	}
	n, err := io.Copy(w, io.LimitReader(res.Body, max+1))
	if err != nil {
		return n, err
	}
	if n > max {
		return n, errors.New("Datei größer als angekündigt")
	}
	return n, nil
}
