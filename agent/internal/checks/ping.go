package checks

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"os"
	"runtime"
	"syscall"
	"time"
)

// PingParams: ICMP-Echo. Braucht ein Raw-Socket – unter Windows läuft der Dienst als LocalSystem, unter Linux als
// root bzw. mit CAP_NET_RAW. Ohne diese Rechte meldet die Prüfung „unbekannt“ mit klarer Meldung; der Agent startet
// dafür bewusst kein externes Programm (kein „ping.exe“).
type PingParams struct {
	Host      string `json:"host"`
	TimeoutMs int    `json:"timeoutMs"`
}

func (p PingParams) validate() error {
	if !validHost(p.Host) {
		return errors.New("ungültiger Rechnername")
	}
	return nil
}

func (p PingParams) Timeout() time.Duration { return timeout(p.TimeoutMs, 3*time.Second) }

// listenICMP ist austauschbar, damit Tests den Fall „keine Berechtigung“ nachbilden können.
var listenICMP = func(network string) (net.PacketConn, error) { return net.ListenPacket(network, "") }

const (
	icmpEchoRequestV4 = 8
	icmpEchoReplyV4   = 0
	icmpEchoRequestV6 = 128
	icmpEchoReplyV6   = 129
)

func (p PingParams) Run(ctx context.Context) Result {
	ctx, cancel := context.WithTimeout(ctx, p.Timeout())
	defer cancel()
	ip, err := resolve(ctx, p.Host)
	if err != nil {
		return Result{Status: Fail, Message: errMessage(err)}
	}
	v4 := ip.To4() != nil
	network, request, reply := "ip4:icmp", byte(icmpEchoRequestV4), byte(icmpEchoReplyV4)
	if !v4 {
		network, request, reply = "ip6:ipv6-icmp", icmpEchoRequestV6, icmpEchoReplyV6
	}
	conn, err := listenICMP(network)
	if err != nil {
		if isPermission(err) {
			return Result{Status: Unknown, Message: "ICMP nicht erlaubt – der Agent braucht Administratorrechte bzw. CAP_NET_RAW für Ping"}
		}
		return Result{Status: Unknown, Message: "ICMP nicht verfügbar: " + errMessage(err)}
	}
	defer conn.Close()

	var idSeq [4]byte
	_, _ = rand.Read(idSeq[:])
	id, seq := binary.BigEndian.Uint16(idSeq[:2]), binary.BigEndian.Uint16(idSeq[2:])
	msg := echoMessage(request, id, seq, v4)
	deadline, _ := ctx.Deadline()
	_ = conn.SetDeadline(deadline)

	start := time.Now()
	if _, err := conn.WriteTo(msg, &net.IPAddr{IP: ip}); err != nil {
		if isPermission(err) {
			return Result{Status: Unknown, Message: "ICMP nicht erlaubt – der Agent braucht Administratorrechte bzw. CAP_NET_RAW für Ping"}
		}
		return Result{Status: Fail, Message: fmt.Sprintf("%s – %s", p.Host, errMessage(err))}
	}
	buf := make([]byte, 1500)
	for {
		n, peer, err := conn.ReadFrom(buf)
		if err != nil {
			return Result{Status: Fail, Message: fmt.Sprintf("%s (%s) – keine Antwort (Zeitüberschreitung)", p.Host, ip)}
		}
		if addr, ok := peer.(*net.IPAddr); ok && !addr.IP.Equal(ip) {
			continue
		}
		if isEchoReply(buf[:n], reply, id, seq) {
			return Result{Status: OK, LatencyMs: latency(start)}
		}
	}
}

func resolve(ctx context.Context, host string) (net.IP, error) {
	if ip := net.ParseIP(host); ip != nil {
		return ip, nil
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	for _, a := range addrs {
		if a.IP.To4() != nil {
			return a.IP, nil
		}
	}
	if len(addrs) == 0 {
		return nil, &net.DNSError{Err: "keine Adresse", Name: host, IsNotFound: true}
	}
	return addrs[0].IP, nil
}

// echoMessage baut ein ICMP-Echo mit kurzem, festem Inhalt. Bei ICMPv6 berechnet der Kernel die Prüfsumme.
func echoMessage(typ byte, id, seq uint16, v4 bool) []byte {
	msg := make([]byte, 8, 8+16)
	msg[0] = typ
	binary.BigEndian.PutUint16(msg[4:], id)
	binary.BigEndian.PutUint16(msg[6:], seq)
	msg = append(msg, []byte("xperteer-agent..")...)
	if v4 {
		binary.BigEndian.PutUint16(msg[2:], checksum(msg))
	}
	return msg
}

// isEchoReply erkennt die passende Antwort; ein vorangestellter IPv4-Kopf (je nach System) wird übersprungen.
func isEchoReply(b []byte, reply byte, id, seq uint16) bool {
	if len(b) >= 20 && b[0]>>4 == 4 && reply == icmpEchoReplyV4 {
		hl := int(b[0]&0x0f) * 4
		if hl >= 20 && len(b) >= hl+8 {
			b = b[hl:]
		}
	}
	if len(b) < 8 || b[0] != reply || b[1] != 0 {
		return false
	}
	return binary.BigEndian.Uint16(b[4:]) == id && binary.BigEndian.Uint16(b[6:]) == seq
}

func checksum(b []byte) uint16 {
	var sum uint32
	for i := 0; i+1 < len(b); i += 2 {
		sum += uint32(b[i])<<8 | uint32(b[i+1])
	}
	if len(b)%2 == 1 {
		sum += uint32(b[len(b)-1]) << 8
	}
	for sum>>16 != 0 {
		sum = (sum & 0xffff) + (sum >> 16)
	}
	return ^uint16(sum)
}

// wsaeacces: Windows meldet ein fehlendes Recht für Raw-Sockets als WSAEACCES (10013).
const wsaeacces = 10013

func isPermission(err error) bool {
	var errno syscall.Errno
	if errors.As(err, &errno) && runtime.GOOS == "windows" && errno == wsaeacces {
		return true
	}
	return errors.Is(err, os.ErrPermission) || errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES)
}
