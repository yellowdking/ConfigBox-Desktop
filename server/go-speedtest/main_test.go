package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/metacubex/mihomo/adapter"
)

// startMinimalSocks5Server spins up an in-process RFC 1928 no-auth SOCKS5 TCP server
// on 127.0.0.1:0 so mihomo adapter.ParseProxy + proxydialer chains can be tested 100% offline.
func startMinimalSocks5Server(t *testing.T, hitCounter *atomic.Int64) (host string, port int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen socks5: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			if hitCounter != nil {
				hitCounter.Add(1)
			}
			go handleMinimalSocks5Conn(conn)
		}
	}()

	tcpAddr := ln.Addr().(*net.TCPAddr)
	return "127.0.0.1", tcpAddr.Port
}

func handleMinimalSocks5Conn(c net.Conn) {
	defer func() { _ = c.Close() }()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))

	hdr := make([]byte, 2)
	if _, err := io.ReadFull(c, hdr); err != nil || hdr[0] != 0x05 {
		return
	}
	methods := make([]byte, int(hdr[1]))
	if _, err := io.ReadFull(c, methods); err != nil {
		return
	}
	// No authentication required
	if _, err := c.Write([]byte{0x05, 0x00}); err != nil {
		return
	}

	reqHdr := make([]byte, 4)
	if _, err := io.ReadFull(c, reqHdr); err != nil || reqHdr[0] != 0x05 || reqHdr[1] != 0x01 {
		return
	}

	var dstHost string
	switch reqHdr[3] {
	case 0x01: // IPv4
		ip4 := make([]byte, 4)
		if _, err := io.ReadFull(c, ip4); err != nil {
			return
		}
		dstHost = net.IP(ip4).String()
	case 0x03: // Domain
		lb := make([]byte, 1)
		if _, err := io.ReadFull(c, lb); err != nil {
			return
		}
		dom := make([]byte, int(lb[0]))
		if _, err := io.ReadFull(c, dom); err != nil {
			return
		}
		dstHost = string(dom)
	case 0x04: // IPv6
		ip6 := make([]byte, 16)
		if _, err := io.ReadFull(c, ip6); err != nil {
			return
		}
		dstHost = net.IP(ip6).String()
	default:
		return
	}

	portBuf := make([]byte, 2)
	if _, err := io.ReadFull(c, portBuf); err != nil {
		return
	}
	dstPort := binary.BigEndian.Uint16(portBuf)
	targetAddr := net.JoinHostPort(dstHost, strconv.Itoa(int(dstPort)))

	up, err := net.DialTimeout("tcp", targetAddr, 4*time.Second)
	if err != nil {
		_, _ = c.Write([]byte{0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
		return
	}
	defer func() { _ = up.Close() }()

	if _, err := c.Write([]byte{0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0}); err != nil {
		return
	}
	_ = c.SetDeadline(time.Time{})

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(up, c)
		if tc, ok := up.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(c, up)
		if tc, ok := c.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
}

func TestNormalizeProxyFields_StripsEmptyContainersAndParsesAdapter(t *testing.T) {
	initMihomoRuntime()

	rawYAML := `
name: "HK Normalize Node"
type: ss
server: 127.0.0.1
port: 8388
cipher: aes-128-gcm
password: "secret"
udp: null
short-id: null
ws-opts: ""
grpc-opts: null
reality-opts: "   "
plugin-opts: ""
alpn: ""
h2-opts:
  host:
    - cdn.example.com
  path: /h2
`
	maps, err := parseProxyMapsFromYAML(rawYAML)
	if err != nil || len(maps) != 1 {
		t.Fatalf("parseProxyMapsFromYAML failed: %v (len=%d)", err, len(maps))
	}
	m := maps[0]

	for _, removedKey := range []string{"ws-opts", "grpc-opts", "reality-opts", "plugin-opts", "alpn", "udp"} {
		if _, exists := m[removedKey]; exists {
			t.Errorf("expected empty/null field %q to be deleted, still present: %#v", removedKey, m[removedKey])
		}
	}

	if v, ok := m["short-id"].(string); !ok || v != "" {
		t.Errorf("expected scalar nil short-id -> empty string, got %#v", m["short-id"])
	}

	if _, ok := m["h2-opts"].(map[string]any); !ok {
		t.Errorf("expected valid h2-opts map to be preserved, got %#v", m["h2-opts"])
	}

	// Ensure mihomo adapter.ParseProxy accepts the normalized ss config cleanly.
	delete(m, "h2-opts")
	p, perr := adapter.ParseProxy(m)
	if perr != nil {
		t.Fatalf("adapter.ParseProxy failed after normalization: %v", perr)
	}
	_ = p.Close()
}

func TestAntiFakeIPFilterAndEgressParser(t *testing.T) {
	blocked := []string{
		"198.18.0.1",
		"198.19.255.254",
		"::ffff:198.18.2.9",
		"fc00::1234",
		"0.0.0.0",
		"255.255.255.255",
	}
	for _, s := range blocked {
		ip, err := netip.ParseAddr(s)
		if err != nil {
			t.Fatalf("parse %s: %v", s, err)
		}
		if !isRejectedFakeOrInvalidIP(ip) {
			t.Errorf("expected %s to be rejected as Fake-IP / invalid", s)
		}
	}

	allowed := []string{
		"1.1.1.1",
		"203.0.113.8",
		"2606:4700:4700::1111",
	}
	for _, s := range allowed {
		ip, err := netip.ParseAddr(s)
		if err != nil {
			t.Fatalf("parse %s: %v", s, err)
		}
		if isRejectedFakeOrInvalidIP(ip) {
			t.Errorf("expected real public IP %s to be allowed", s)
		}
	}

	if _, handled, err := tryShortCircuitHostIP("198.18.0.55", true, true); !handled || err == nil {
		t.Errorf("expected 198.18.0.55 literal to be short-circuit rejected")
	}
	if ips, handled, err := tryShortCircuitHostIP("127.0.0.1", true, true); !handled || err != nil || len(ips) != 1 {
		t.Errorf("expected 127.0.0.1 literal to short-circuit cleanly, got ips=%v err=%v", ips, err)
	}

	if got := parseEgressIPBody("  203.0.113.77 \n"); got != "203.0.113.77" {
		t.Errorf("plain egress IP parse = %q, want 203.0.113.77", got)
	}
	tracePayload := "fl=29f12\nh=1.1.1.1\nip=2001:db8::42\nts=1700000000\n"
	if got := parseEgressIPBody(tracePayload); got != "2001:db8::42" {
		t.Errorf("cloudflare trace egress IP parse = %q, want 2001:db8::42", got)
	}
}

func parseNDJSONLines(t *testing.T, raw string) []ProgressEvent {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	out := make([]ProgressEvent, 0, len(lines))
	for i, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !strings.Contains(line, `"speedMBps":`) {
			t.Errorf("line %d missing exact camelCase key \"speedMBps\": %s", i, line)
		}
		var ev ProgressEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			t.Fatalf("unmarshal NDJSON line %d (%s): %v", i, line, err)
		}
		out = append(out, ev)
	}
	return out
}

func TestLatencyMode_ConcurrentBatchAndTimeoutFailFast(t *testing.T) {
	var http204Hits atomic.Int64
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http204Hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer ts.Close()

	var socksHits atomic.Int64
	sHost, sPort := startMinimalSocks5Server(t, &socksHits)

	// Blackhole listener: accepts TCP and stalls forever to trigger timeoutMs fail-fast.
	bhLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("blackhole listen: %v", err)
	}
	var bhMu sync.Mutex
	var bhConns []net.Conn
	t.Cleanup(func() {
		_ = bhLn.Close()
		bhMu.Lock()
		for _, c := range bhConns {
			_ = c.Close()
		}
		bhMu.Unlock()
	})
	go func() {
		for {
			c, aerr := bhLn.Accept()
			if aerr != nil {
				return
			}
			bhMu.Lock()
			bhConns = append(bhConns, c)
			bhMu.Unlock()
		}
	}()
	bhPort := bhLn.Addr().(*net.TCPAddr).Port

	req := SpeedtestInput{
		RequestID:   "req_lat_batch",
		Mode:        "latency",
		LatencyURL:  ts.URL + "/generate_204",
		TimeoutMs:   450,
		Concurrency: 8,
		ContextProxies: []string{
			`{name: CycleA, type: socks5, server: 127.0.0.1, port: 1080, dialer-proxy: CycleB}`,
			`{name: CycleB, type: socks5, server: 127.0.0.1, port: 1081, dialer-proxy: CycleA}`,
		},
		Targets: []TargetNode{
			{
				ID:      "n_ok",
				Name:    "OK Socks5",
				RawYAML: fmt.Sprintf("name: OK Socks5\ntype: socks5\nserver: %s\nport: %d\nws-opts: \"\"\n", sHost, sPort),
			},
			{
				ID:      "n_timeout",
				Name:    "Dead Blackhole",
				RawYAML: fmt.Sprintf("name: Dead Blackhole\ntype: socks5\nserver: 127.0.0.1\nport: %d\n", bhPort),
			},
			{
				ID:      "n_cycle",
				Name:    "Cycle Node",
				RawYAML: "name: Cycle Node\ntype: socks5\nserver: 127.0.0.1\nport: 1080\ndialer-proxy: CycleA\n",
			},
		},
	}

	var buf bytes.Buffer
	start := time.Now()
	executeSpeedtest(context.Background(), req, newNDJSONWriter(&buf))
	elapsed := time.Since(start)

	// With fail-fast on sample #1 timeout (450ms), total elapsed should stay well below 3 * 450ms = 1350ms.
	if elapsed > 1250*time.Millisecond {
		t.Errorf("expected fail-fast timeout < 1.25s, took %v", elapsed)
	}

	events := parseNDJSONLines(t, buf.String())
	finalByID := make(map[string]ProgressEvent)
	for _, ev := range events {
		if ev.RequestID != "req_lat_batch" {
			t.Errorf("unexpected requestId %q", ev.RequestID)
		}
		if ev.Done {
			finalByID[ev.ID] = ev
		}
	}

	okEv, hasOK := finalByID["n_ok"]
	if !hasOK || okEv.LatencyMs == nil || *okEv.LatencyMs < 1 || okEv.Error != nil {
		t.Fatalf("expected n_ok connected latency >= 1ms, got %+v", okEv)
	}
	if socksHits.Load() < 1 {
		t.Errorf("expected socks5 tunnel accept >= 1, got %d", socksHits.Load())
	}
	if http204Hits.Load() < cfLatencySamples {
		t.Errorf("expected %d HTTP latency samples over keep-alive tunnel, got %d", cfLatencySamples, http204Hits.Load())
	}

	toEv, hasTO := finalByID["n_timeout"]
	if !hasTO || toEv.LatencyMs != nil || toEv.Error == nil || *toEv.Error != "超时" {
		t.Fatalf("expected n_timeout error='超时', got %+v", toEv)
	}

	cyEv, hasCy := finalByID["n_cycle"]
	if !hasCy || cyEv.LatencyMs != nil || cyEv.Error == nil || *cyEv.Error != "失败" {
		t.Fatalf("expected n_cycle error='失败', got %+v", cyEv)
	}
}

func TestFullMode_TwoHopGroupDialerProxyChainAndLiveSpeed(t *testing.T) {
	chunk := bytes.Repeat([]byte("ConfigBoxSpeedtestPayload!"), 10*1024) // ~260 KB per chunk

	var latReqHits, traceReqHits, dlReqHits atomic.Int64
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/generate_204":
			latReqHits.Add(1)
			w.WriteHeader(http.StatusNoContent)
		case "/trace":
			traceReqHits.Add(1)
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("h=1.1.1.1\nip=198.51.100.42\nvisit_scheme=https\n"))
		case "/download":
			dlReqHits.Add(1)
			w.Header().Set("Content-Type", "application/octet-stream")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			for i := 0; i < 16; i++ {
				if _, err := w.Write(chunk); err != nil {
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
				time.Sleep(55 * time.Millisecond)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	origEgress := defaultEgressEndpoints
	defaultEgressEndpoints = []string{ts.URL + "/trace"}
	t.Cleanup(func() { defaultEgressEndpoints = origEgress })

	var entryHits, exitHits atomic.Int64
	entryHost, entryPort := startMinimalSocks5Server(t, &entryHits)
	exitHost, exitPort := startMinimalSocks5Server(t, &exitHits)

	req := SpeedtestInput{
		RequestID:   "req_full_chain",
		Mode:        "full",
		LatencyURL:  ts.URL + "/generate_204",
		DownloadURL: ts.URL + "/download",
		TimeoutMs:   2000,
		DurationMs:  2500,
		Threads:     2,
		ContextProxies: []string{
			fmt.Sprintf("name: Entry-Relay\ntype: socks5\nserver: %s\nport: %d\n", entryHost, entryPort),
		},
		ContextGroups: []ContextGroup{
			{
				Name:    "🚀 中转入口组",
				Proxies: []string{"REJECT", "NonExistentProxy", "Entry-Relay"},
			},
		},
		Targets: []TargetNode{
			{
				ID:   "n_chain_exit",
				Name: "HK Exit via Relay",
				RawYAML: fmt.Sprintf(
					"name: HK Exit via Relay\ntype: socks5\nserver: %s\nport: %d\ndialer-proxy: \"🚀 中转入口组\"\nreality-opts: \"\"\n",
					exitHost, exitPort,
				),
			},
		},
	}

	var buf bytes.Buffer
	executeSpeedtest(context.Background(), req, newNDJSONWriter(&buf))

	// HTTP/1.1 Keep-Alive reuses 1 probe tunnel for /generate_204 + /trace, plus 2 tunnels for Threads=2 -> 3 accepts per hop.
	if entryHits.Load() < 3 || exitHits.Load() < 3 {
		t.Fatalf("expected 2-hop chain traffic through both entry (%d) and exit (%d) proxies", entryHits.Load(), exitHits.Load())
	}
	if latReqHits.Load() < cfLatencySamples || traceReqHits.Load() < 1 || dlReqHits.Load() < 2 {
		t.Fatalf(
			"expected HTTP hits lat>=%d trace>=1 dl>=2, got lat=%d trace=%d dl=%d",
			cfLatencySamples,
			latReqHits.Load(),
			traceReqHits.Load(),
			dlReqHits.Load(),
		)
	}

	events := parseNDJSONLines(t, buf.String())
	if len(events) < 3 {
		t.Fatalf("expected at least latency -> speed -> done events, got %d: %s", len(events), buf.String())
	}

	if events[0].Phase != "latency" || events[0].Done {
		t.Errorf("first event should be phase=latency done=false, got %+v", events[0])
	}

	var sawLiveSpeedTick bool
	for _, ev := range events {
		if ev.Phase == "speed" && !ev.Done && ev.SpeedMBps != nil && *ev.SpeedMBps > 0 {
			sawLiveSpeedTick = true
		}
	}
	if !sawLiveSpeedTick {
		t.Errorf("expected at least one 500ms live speed tick event during download, events=%s", buf.String())
	}

	last := events[len(events)-1]
	if last.Phase != "done" || !last.Done {
		t.Fatalf("last event should be phase=done done=true, got %+v", last)
	}
	if last.LatencyMs == nil || *last.LatencyMs < 1 {
		t.Errorf("expected valid final latencyMs, got %v", last.LatencyMs)
	}
	if last.SpeedMBps == nil || *last.SpeedMBps <= 0 || last.DownMbps == nil || *last.DownMbps <= 0 {
		t.Errorf("expected positive speedMBps and downMbps, got speedMBps=%v downMbps=%v", last.SpeedMBps, last.DownMbps)
	}
	if last.EgressIP == nil || *last.EgressIP != "198.51.100.42" {
		t.Errorf("expected egressIp=198.51.100.42, got %v", last.EgressIP)
	}
	if last.Error != nil {
		t.Errorf("expected error=nil, got %q", *last.Error)
	}
}

func TestFullMode_DownloadFailurePopulatesErrorAlongsideLatency(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/generate_204":
			w.WriteHeader(http.StatusNoContent)
		case "/download":
			w.WriteHeader(http.StatusInternalServerError)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	origEgress := defaultEgressEndpoints
	defaultEgressEndpoints = nil
	t.Cleanup(func() { defaultEgressEndpoints = origEgress })

	sHost, sPort := startMinimalSocks5Server(t, nil)

	req := SpeedtestInput{
		RequestID:   "req_dl_fail",
		Mode:        "full",
		LatencyURL:  ts.URL + "/generate_204",
		DownloadURL: ts.URL + "/download",
		TimeoutMs:   1500,
		DurationMs:  1000,
		Threads:     1,
		Targets: []TargetNode{
			{
				ID:      "n_dl_fail",
				Name:    "Latency OK Download Fail",
				RawYAML: fmt.Sprintf("name: Latency OK Download Fail\ntype: socks5\nserver: %s\nport: %d\n", sHost, sPort),
			},
		},
	}

	var buf bytes.Buffer
	executeSpeedtest(context.Background(), req, newNDJSONWriter(&buf))

	events := parseNDJSONLines(t, buf.String())
	if len(events) == 0 {
		t.Fatalf("expected events, got none")
	}
	last := events[len(events)-1]
	if !last.Done || last.Phase != "done" {
		t.Fatalf("expected final done event, got %+v", last)
	}
	if last.LatencyMs == nil || *last.LatencyMs < 1 {
		t.Errorf("expected latencyMs >= 1, got %v", last.LatencyMs)
	}
	if last.SpeedMBps != nil || last.DownMbps != nil {
		t.Errorf("expected nil speeds on failed download, got speedMBps=%v downMbps=%v", last.SpeedMBps, last.DownMbps)
	}
	if last.Error == nil || *last.Error == "" {
		t.Errorf("expected non-empty error when download fails, got %v", last.Error)
	}
}

func TestDialerProxyGroup_FallsBackPastUnreachableMember(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer ts.Close()

	// Dead listener that closes connections immediately or blackholes
	deadLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("dead listen: %v", err)
	}
	deadPort := deadLn.Addr().(*net.TCPAddr).Port
	_ = deadLn.Close()

	var aliveHits, exitHits atomic.Int64
	aliveHost, alivePort := startMinimalSocks5Server(t, &aliveHits)
	exitHost, exitPort := startMinimalSocks5Server(t, &exitHits)

	req := SpeedtestInput{
		RequestID:   "req_group_fallback",
		Mode:        "latency",
		LatencyURL:  ts.URL + "/generate_204",
		TimeoutMs:   1000,
		Concurrency: 2,
		ContextProxies: []string{
			fmt.Sprintf("name: Dead-Entry\ntype: socks5\nserver: 127.0.0.1\nport: %d\n", deadPort),
			fmt.Sprintf("name: Alive-Entry\ntype: socks5\nserver: %s\nport: %d\n", aliveHost, alivePort),
		},
		ContextGroups: []ContextGroup{
			{
				Name:    "♻️ 自动入口",
				Proxies: []string{"Dead-Entry", "Alive-Entry"},
			},
		},
		Targets: []TargetNode{
			{
				ID:      "n_fb_exit",
				Name:    "Exit via Group",
				RawYAML: fmt.Sprintf("name: Exit via Group\ntype: socks5\nserver: %s\nport: %d\ndialer-proxy: \"♻️ 自动入口\"\n", exitHost, exitPort),
			},
		},
	}

	var buf bytes.Buffer
	executeSpeedtest(context.Background(), req, newNDJSONWriter(&buf))

	events := parseNDJSONLines(t, buf.String())
	if len(events) == 0 {
		t.Fatalf("expected events, got none")
	}
	last := events[len(events)-1]
	if !last.Done || last.LatencyMs == nil || *last.LatencyMs < 1 || last.Error != nil {
		t.Fatalf("expected group fallback to succeed via Alive-Entry, got %+v", last)
	}
	if aliveHits.Load() < 1 || exitHits.Load() < 1 {
		t.Errorf("expected traffic through Alive-Entry (%d) and Exit (%d)", aliveHits.Load(), exitHits.Load())
	}
}
