package checks

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"time"
)

// TCPParams: TCP-Port erreichbar (z. B. SQL Server 1433, HANA 30015, SAP-B1-Lizenzserver 30000).
type TCPParams struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	TimeoutMs int    `json:"timeoutMs"`
}

func (p TCPParams) validate() error {
	if !validHost(p.Host) {
		return errors.New("ungültiger Rechnername")
	}
	if p.Port < 1 || p.Port > 65535 {
		return errors.New("ungültiger Port")
	}
	return nil
}

func (p TCPParams) Timeout() time.Duration { return timeout(p.TimeoutMs, 5*time.Second) }

func (p TCPParams) Run(ctx context.Context) Result {
	ctx, cancel := context.WithTimeout(ctx, p.Timeout())
	defer cancel()
	start := time.Now()
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(p.Host, strconv.Itoa(p.Port)))
	if err != nil {
		return Result{Status: Fail, Message: fmt.Sprintf("%s:%d – %s", p.Host, p.Port, errMessage(err))}
	}
	ms := latency(start)
	_ = conn.Close()
	return Result{Status: OK, LatencyMs: ms}
}
