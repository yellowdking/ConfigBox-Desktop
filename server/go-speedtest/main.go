package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/metacubex/mihomo/adapter"
	"github.com/metacubex/mihomo/component/proxydialer"
	"github.com/metacubex/mihomo/component/resolver"
	C "github.com/metacubex/mihomo/constant"
	mihomodns "github.com/metacubex/mihomo/dns"
	mihomolog "github.com/metacubex/mihomo/log"
	"github.com/sirupsen/logrus"
	"gopkg.in/yaml.v3"
)

const (
	helperVersion       = "1.5.0"
	defaultLatencyURL   = "https://cp.cloudflare.com/generate_204"
	defaultDownloadURL  = "https://speed.cloudflare.com/__down?bytes=50000000"
	fallbackDownloadURL = "https://cachefly.cachefly.net/100mb.test"

	defaultTimeoutMs   = 5000
	defaultDurationMs  = 6000
	defaultThreads     = 4
	defaultConcurrency = 20

	cfLatencySamples = 3

	defaultBufSize   = 1 << 20   // 1 MB
	minBufSize       = 64 << 10  // 64 KB
	maxBufSize       = 16 << 20  // 16 MB
	maxSpeedThreads  = 32        // Max parallel HTTP/1.1 download streams
	maxSpeedTotalMem = 256 << 20 // Cap BufSize * Threads <= 256 MB
)

// defaultEgressEndpoints is exposed as a package variable so offline unit tests can override it.
var defaultEgressEndpoints = []string{
	"https://api.ipify.org",
	"https://1.1.1.1/cdn-cgi/trace",
	"https://api64.ipify.org",
}

// TargetNode represents a single node to test from stdin JSON.
type TargetNode struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	RawYAML string `json:"rawYaml"`
}

// ContextGroup represents a Clash proxy-group used when resolving dialer-proxy group chains.
type ContextGroup struct {
	Name    string   `json:"name"`
	Proxies []string `json:"proxies"`
}

// SpeedtestInput matches the exact camelCase stdin JSON schema from Rust speedtest.rs.
type SpeedtestInput struct {
	RequestID       string         `json:"requestId"`
	Mode            string         `json:"mode"` // "latency" | "full"
	Targets         []TargetNode   `json:"targets"`
	ContextProxies  []string       `json:"contextProxies"`
	ContextGroups   []ContextGroup `json:"contextGroups"`
	LatencyURL      string         `json:"latencyUrl"`
	DownloadURL     string         `json:"downloadUrl"`
	TimeoutMs       int64          `json:"timeoutMs"`
	DurationMs      int64          `json:"durationMs"`
	Threads         int            `json:"threads"`
	Concurrency     int            `json:"concurrency"`
	IncludeEgressIP *bool          `json:"includeEgressIp,omitempty"`
}

// ProgressEvent matches the exact camelCase stdout NDJSON schema consumed by Rust & TypeScript.
// Note: speedMBps intentionally uses capital "MB" to match SpeedtestProgressEvent across Rust/TS.
type ProgressEvent struct {
	RequestID string   `json:"requestId"`
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Phase     string   `json:"phase"` // "latency" | "speed" | "done"
	Done      bool     `json:"done"`
	LatencyMs *uint64  `json:"latencyMs"`
	SpeedMBps *float64 `json:"speedMBps"`
	DownMbps  *float64 `json:"downMbps"`
	EgressIP  *string  `json:"egressIp"`
	Error     *string  `json:"error"`
}

type ndjsonWriter struct {
	mu sync.Mutex
	bw *bufio.Writer
}

func newNDJSONWriter(w io.Writer) *ndjsonWriter {
	return &ndjsonWriter{
		bw: bufio.NewWriterSize(w, 16*1024),
	}
}

func (w *ndjsonWriter) Emit(ev ProgressEvent) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	_, _ = w.bw.Write(data)
	_ = w.bw.WriteByte('\n')
	_ = w.bw.Flush()
}

var initMihomoOnce sync.Once

// initMihomoRuntime silences mihomo internal logging so stdout stays 100% pure NDJSON,
// enables IPv6 resolution, and installs an anti-Fake-IP DoH + system fallback resolver.
func initMihomoRuntime() {
	initMihomoOnce.Do(func() {
		logrus.SetOutput(os.Stderr)
		logrus.SetLevel(logrus.PanicLevel)
		mihomolog.SetLevel(mihomolog.SILENT)

		dohServers := []mihomodns.NameServer{
			{Net: "https", Addr: "https://1.12.12.12/dns-query"},
			{Net: "https", Addr: "https://223.5.5.5/dns-query"},
			{Net: "https", Addr: "https://1.1.1.1/dns-query"},
		}
		bootstrapUDP := []mihomodns.NameServer{
			{Addr: "119.29.29.29:53"},
			{Addr: "223.5.5.5:53"},
			{Addr: "1.1.1.1:53"},
		}
		rs := mihomodns.NewResolver(mihomodns.Config{
			Main:        dohServers,
			Default:     bootstrapUDP,
			IPv6:        true,
			IPv6Timeout: 600,
		})

		wrapped := &antiFakeIPResolver{
			Resolver: rs.Resolver,
			fallback: resolver.SystemResolver,
		}
		resolver.DisableIPv6 = false
		resolver.DefaultResolver = wrapped
		resolver.ProxyServerHostResolver = wrapped
		resolver.DirectHostResolver = wrapped
	})
}

// antiFakeIPResolver wraps mihomo's DoH resolver with system-DNS fallback while strictly
// rejecting Clash TUN Fake-IP ranges (198.18.0.0/15, fc00::/18) so host TUN never hijacks dials.
type antiFakeIPResolver struct {
	resolver.Resolver
	fallback resolver.Resolver
}

var _ resolver.Resolver = (*antiFakeIPResolver)(nil)

// Invalid in mihomo's resolver.Resolver interface historically means "is valid / initialized".
func (a *antiFakeIPResolver) Invalid() bool {
	return true
}

func isRejectedFakeOrInvalidIP(ip netip.Addr) bool {
	if !ip.IsValid() {
		return true
	}
	u := ip.Unmap()
	if u.IsUnspecified() || u.IsMulticast() {
		return true
	}
	if u.Is4() {
		b := u.As4()
		// Reject Clash TUN Fake-IP CIDR 198.18.0.0/15 and 255.255.255.255 broadcast
		if b[0] == 198 && (b[1] == 18 || b[1] == 19) {
			return true
		}
		if b[0] == 0 || (b[0] == 255 && b[1] == 255 && b[2] == 255 && b[3] == 255) {
			return true
		}
		return false
	}
	b16 := u.As16()
	// Reject IPv6 Fake-IP range fc00::/18 (0xfc00..0xfc3f)
	if b16[0] == 0xfc && (b16[1]&0xc0) == 0x00 {
		return true
	}
	return false
}

func filterValidResolvedIPs(ips []netip.Addr, wantV4, wantV6 bool) []netip.Addr {
	out := make([]netip.Addr, 0, len(ips))
	for _, raw := range ips {
		ip := raw.Unmap()
		if isRejectedFakeOrInvalidIP(ip) {
			continue
		}
		if ip.IsLoopback() {
			continue
		}
		if ip.Is4() && wantV4 {
			out = append(out, ip)
		} else if ip.Is6() && wantV6 {
			out = append(out, ip)
		}
	}
	return out
}

func tryShortCircuitHostIP(host string, wantV4, wantV6 bool) ([]netip.Addr, bool, error) {
	clean := strings.TrimSpace(host)
	clean = strings.TrimPrefix(clean, "[")
	clean = strings.TrimSuffix(clean, "]")
	if strings.EqualFold(clean, "localhost") {
		if wantV4 {
			return []netip.Addr{netip.AddrFrom4([4]byte{127, 0, 0, 1})}, true, nil
		}
		if wantV6 {
			return []netip.Addr{netip.IPv6Loopback()}, true, nil
		}
		return nil, true, resolver.ErrIPVersion
	}
	ip, err := netip.ParseAddr(clean)
	if err != nil {
		return nil, false, nil
	}
	u := ip.Unmap()
	if isRejectedFakeOrInvalidIP(u) {
		return nil, true, fmt.Errorf("%w: rejected fake-ip %s", resolver.ErrIPNotFound, clean)
	}
	if u.Is4() {
		if wantV4 {
			return []netip.Addr{u}, true, nil
		}
		return nil, true, resolver.ErrIPVersion
	}
	if wantV6 {
		return []netip.Addr{u}, true, nil
	}
	return nil, true, resolver.ErrIPVersion
}

func (a *antiFakeIPResolver) LookupIP(ctx context.Context, host string) ([]netip.Addr, error) {
	if ips, handled, err := tryShortCircuitHostIP(host, true, true); handled {
		return ips, err
	}
	if a.Resolver != nil {
		dohCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
		ips, err := a.Resolver.LookupIP(dohCtx, host)
		cancel()
		if err == nil {
			if clean := filterValidResolvedIPs(ips, true, true); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	if a.fallback != nil {
		ips, err := a.fallback.LookupIP(ctx, host)
		if err == nil {
			if clean := filterValidResolvedIPs(ips, true, true); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	return nil, fmt.Errorf("%w: %s", resolver.ErrIPNotFound, host)
}

func (a *antiFakeIPResolver) LookupIPv4(ctx context.Context, host string) ([]netip.Addr, error) {
	if ips, handled, err := tryShortCircuitHostIP(host, true, false); handled {
		return ips, err
	}
	if a.Resolver != nil {
		dohCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
		ips, err := a.Resolver.LookupIPv4(dohCtx, host)
		cancel()
		if err == nil {
			if clean := filterValidResolvedIPs(ips, true, false); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	if a.fallback != nil {
		ips, err := a.fallback.LookupIPv4(ctx, host)
		if err == nil {
			if clean := filterValidResolvedIPs(ips, true, false); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	return nil, fmt.Errorf("%w: %s", resolver.ErrIPNotFound, host)
}

func (a *antiFakeIPResolver) LookupIPv6(ctx context.Context, host string) ([]netip.Addr, error) {
	if ips, handled, err := tryShortCircuitHostIP(host, false, true); handled {
		return ips, err
	}
	if a.Resolver != nil {
		dohCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
		ips, err := a.Resolver.LookupIPv6(dohCtx, host)
		cancel()
		if err == nil {
			if clean := filterValidResolvedIPs(ips, false, true); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	if a.fallback != nil {
		ips, err := a.fallback.LookupIPv6(ctx, host)
		if err == nil {
			if clean := filterValidResolvedIPs(ips, false, true); len(clean) > 0 {
				return clean, nil
			}
		}
	}
	return nil, fmt.Errorf("%w: %s", resolver.ErrIPNotFound, host)
}

// ============================================================================
// Proxy YAML Normalization (miaomiaowu internal/handler/proxy_normalize.go parity)
// ============================================================================

var containerProxyFields = map[string]struct{}{
	"ws-opts":        {},
	"grpc-opts":      {},
	"h2-opts":        {},
	"http-opts":      {},
	"splithttp-opts": {},
	"xhttp-opts":     {},
	"reality-opts":   {},
	"ech-opts":       {},
	"obfs-opts":      {},
	"plugin-opts":    {},
	"brutal-opts":    {},
	"ss-opts":        {},
	"headers":        {},
	"ws-headers":     {},
	"extra-headers":  {},
	"smux":           {},
	"transport":      {},
	"extra":          {},
}

var listProxyFields = map[string]struct{}{
	"alpn":                {},
	"addresses":           {},
	"allowed-ips":         {},
	"host-key":            {},
	"host-key-algorithms": {},
	"peers":               {},
	"reserved":            {},
}

var nilDeleteScalarFields = map[string]struct{}{
	"dialer-proxy":     {},
	"port":             {},
	"alterId":          {},
	"alterid":          {},
	"udp":              {},
	"tls":              {},
	"skip-cert-verify": {},
	"tfo":              {},
	"mptcp":            {},
	"mtu":              {},
}

func isContainerProxyField(key string) bool {
	_, ok := containerProxyFields[key]
	return ok
}

func isListProxyField(key string) bool {
	_, ok := listProxyFields[key]
	return ok
}

func coerceAnyMap(v any) (map[string]any, bool) {
	switch m := v.(type) {
	case map[string]any:
		return m, true
	case map[any]any:
		out := make(map[string]any, len(m))
		for k, val := range m {
			out[fmt.Sprint(k)] = val
		}
		return out, true
	default:
		return nil, false
	}
}

// normalizeProxyFields removes empty/null container maps and slice fields before adapter.ParseProxy
// so mihomo never fails with "expected a map, got 'string'" on fields like ws-opts: "".
func normalizeProxyFields(m map[string]any) {
	if m == nil {
		return
	}
	for k, v := range m {
		if isContainerProxyField(k) {
			if v == nil {
				delete(m, k)
				continue
			}
			if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
				delete(m, k)
				continue
			}
			sub, ok := coerceAnyMap(v)
			if !ok {
				delete(m, k)
				continue
			}
			normalizeProxyFields(sub)
			m[k] = sub
			continue
		}

		if isListProxyField(k) {
			if v == nil {
				delete(m, k)
				continue
			}
			if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
				delete(m, k)
				continue
			}
			if arr, ok := v.([]any); ok {
				normalizeProxyList(arr)
				m[k] = arr
				continue
			}
			delete(m, k)
			continue
		}

		if v == nil {
			if _, shouldDel := nilDeleteScalarFields[k]; shouldDel {
				delete(m, k)
			} else {
				m[k] = ""
			}
			continue
		}

		if sub, ok := coerceAnyMap(v); ok {
			normalizeProxyFields(sub)
			m[k] = sub
		} else if arr, ok := v.([]any); ok {
			normalizeProxyList(arr)
			m[k] = arr
		}
	}
}

func normalizeProxyList(items []any) {
	for i, item := range items {
		if item == nil {
			items[i] = ""
			continue
		}
		if sub, ok := coerceAnyMap(item); ok {
			normalizeProxyFields(sub)
			items[i] = sub
		} else if arr, ok := item.([]any); ok {
			normalizeProxyList(arr)
			items[i] = arr
		}
	}
}

func cloneProxyMap(src map[string]any) map[string]any {
	if src == nil {
		return nil
	}
	out := make(map[string]any, len(src))
	for k, v := range src {
		if sub, ok := coerceAnyMap(v); ok {
			out[k] = cloneProxyMap(sub)
		} else if arr, ok := v.([]any); ok {
			cp := make([]any, len(arr))
			copy(cp, arr)
			for i, elem := range cp {
				if elemMap, ok2 := coerceAnyMap(elem); ok2 {
					cp[i] = cloneProxyMap(elemMap)
				}
			}
			out[k] = cp
		} else {
			out[k] = v
		}
	}
	return out
}

func parseProxyMapsFromYAML(raw string) ([]map[string]any, error) {
	trimmed := strings.TrimSpace(strings.TrimPrefix(raw, "\uFEFF"))
	if trimmed == "" {
		return nil, errors.New("empty proxy yaml")
	}
	var decoded any
	if err := yaml.Unmarshal([]byte(trimmed), &decoded); err != nil {
		return nil, err
	}
	if m, ok := coerceAnyMap(decoded); ok {
		if rawList, hasProxies := m["proxies"]; hasProxies {
			if seq, okSeq := rawList.([]any); okSeq {
				return extractProxyMapsFromSeq(seq), nil
			}
		}
		normalizeProxyFields(m)
		return []map[string]any{m}, nil
	}
	if seq, ok := decoded.([]any); ok {
		list := extractProxyMapsFromSeq(seq)
		if len(list) == 0 {
			return nil, errors.New("no valid proxy mapping in sequence")
		}
		return list, nil
	}
	return nil, errors.New("unsupported yaml structure for proxy")
}

func extractProxyMapsFromSeq(seq []any) []map[string]any {
	out := make([]map[string]any, 0, len(seq))
	for _, item := range seq {
		if m, ok := coerceAnyMap(item); ok {
			normalizeProxyFields(m)
			out = append(out, m)
		}
	}
	return out
}

func stringField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	return strings.TrimSpace(fmt.Sprint(v))
}

// ============================================================================
// Recursive dialer-proxy (Node & Group) Registry
// ============================================================================

type proxyRegistry struct {
	proxyMaps map[string]map[string]any
	groups    map[string][]string

	mu          sync.Mutex
	parsedCache map[string]C.Proxy
}

func newProxyRegistry(contextProxies []string, targets []TargetNode, contextGroups []ContextGroup) *proxyRegistry {
	reg := &proxyRegistry{
		proxyMaps:   make(map[string]map[string]any),
		groups:      make(map[string][]string, len(contextGroups)),
		parsedCache: make(map[string]C.Proxy),
	}

	for _, raw := range contextProxies {
		maps, err := parseProxyMapsFromYAML(raw)
		if err != nil {
			continue
		}
		for _, m := range maps {
			name := stringField(m, "name")
			if name != "" {
				reg.proxyMaps[name] = m
			}
		}
	}

	// Index targets as fallback upstream candidates if not already in contextProxies.
	for _, t := range targets {
		maps, err := parseProxyMapsFromYAML(t.RawYAML)
		if err != nil || len(maps) == 0 {
			continue
		}
		m := maps[0]
		name := stringField(m, "name")
		if name == "" {
			name = strings.TrimSpace(t.Name)
			if name != "" {
				m["name"] = name
			}
		}
		if name != "" {
			if _, exists := reg.proxyMaps[name]; !exists {
				reg.proxyMaps[name] = m
			}
		}
	}

	for _, g := range contextGroups {
		gName := strings.TrimSpace(g.Name)
		if gName != "" {
			reg.groups[gName] = g.Proxies
		}
	}

	return reg
}

func (r *proxyRegistry) CloseAll() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, p := range r.parsedCache {
		_ = p.Close()
	}
	r.parsedCache = make(map[string]C.Proxy)
}

func isDirectBuiltin(name string) bool {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "DIRECT", "COMPATIBLE", "PASS":
		return true
	default:
		return false
	}
}

func isRejectBuiltin(name string) bool {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "REJECT", "REJECT-DROP":
		return true
	default:
		return false
	}
}

func cloneVisited(src map[string]bool, add string) map[string]bool {
	out := make(map[string]bool, len(src)+1)
	for k, v := range src {
		out[k] = v
	}
	if add != "" {
		out[add] = true
	}
	return out
}

type upstreamCandidate struct {
	proxy    C.Proxy
	isDirect bool
}

// buildTargetProxy parses a single TargetNode and wires any recursive dialer-proxy chain.
func (r *proxyRegistry) buildTargetProxy(t TargetNode) (C.Proxy, error) {
	cands, err := r.buildTargetProxyCandidates(t)
	if err != nil {
		return nil, err
	}
	for i := 1; i < len(cands); i++ {
		_ = cands[i].Close()
	}
	return cands[0], nil
}

func (r *proxyRegistry) buildTargetProxyCandidates(t TargetNode) ([]C.Proxy, error) {
	maps, err := parseProxyMapsFromYAML(t.RawYAML)
	if err != nil || len(maps) == 0 {
		return nil, fmt.Errorf("invalid proxy yaml: %w", err)
	}
	cfg := cloneProxyMap(maps[0])
	normalizeProxyFields(cfg)

	name := stringField(cfg, "name")
	if name == "" {
		name = strings.TrimSpace(t.Name)
		if name == "" {
			name = "node"
		}
		cfg["name"] = name
	}

	visited := map[string]bool{name: true}
	dpName := stringField(cfg, "dialer-proxy")
	delete(cfg, "dialer-proxy")

	if dpName == "" || isDirectBuiltin(dpName) {
		p, perr := adapter.ParseProxy(cfg)
		if perr != nil {
			return nil, perr
		}
		return []C.Proxy{p}, nil
	}
	if isRejectBuiltin(dpName) {
		return nil, fmt.Errorf("dialer-proxy rejected: %s", dpName)
	}

	upstreams, err := r.resolveUpstreamCandidates(dpName, visited)
	if err != nil {
		return nil, err
	}

	built := make([]C.Proxy, 0, len(upstreams))
	var lastErr error
	for _, up := range upstreams {
		cfgCopy := cloneProxyMap(cfg)
		var p C.Proxy
		var perr error
		if up.isDirect || up.proxy == nil {
			p, perr = adapter.ParseProxy(cfgCopy)
		} else {
			dialer := proxydialer.New(up.proxy.Adapter(), false)
			p, perr = adapter.ParseProxy(cfgCopy, adapter.WithDialerForAPI(dialer))
		}
		if perr == nil {
			built = append(built, p)
		} else {
			lastErr = perr
		}
	}
	if len(built) == 0 {
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, fmt.Errorf("dialer-proxy %q produced no usable proxy", dpName)
	}
	return built, nil
}

func (r *proxyRegistry) resolveUpstreamCandidates(name string, visited map[string]bool) ([]upstreamCandidate, error) {
	clean := strings.TrimSpace(name)
	if clean == "" || isDirectBuiltin(clean) {
		return []upstreamCandidate{{isDirect: true}}, nil
	}
	if isRejectBuiltin(clean) {
		return nil, fmt.Errorf("upstream policy is %s", clean)
	}
	if visited[clean] {
		return nil, fmt.Errorf("dialer-proxy cycle detected at %q", clean)
	}

	if _, ok := r.proxyMaps[clean]; ok {
		p, err := r.resolveUpstreamByName(clean, visited)
		if err != nil {
			return nil, err
		}
		if p == nil {
			return []upstreamCandidate{{isDirect: true}}, nil
		}
		return []upstreamCandidate{{proxy: p}}, nil
	}

	if members, isGroup := r.groups[clean]; isGroup {
		nextVisited := cloneVisited(visited, clean)
		out := make([]upstreamCandidate, 0, len(members))
		var lastErr error
		for _, member := range members {
			mTrim := strings.TrimSpace(member)
			if mTrim == "" || isRejectBuiltin(mTrim) {
				continue
			}
			cands, err := r.resolveUpstreamCandidates(mTrim, nextVisited)
			if err == nil {
				out = append(out, cands...)
				if len(out) >= 8 {
					out = out[:8]
					break
				}
				continue
			}
			lastErr = err
		}
		if len(out) > 0 {
			return out, nil
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, fmt.Errorf("proxy group %q has no usable upstream proxy", clean)
	}

	return nil, fmt.Errorf("dialer-proxy %q not found", clean)
}

func (r *proxyRegistry) instantiateProxyMap(cfg map[string]any, visited map[string]bool) (C.Proxy, error) {
	dpName := stringField(cfg, "dialer-proxy")
	delete(cfg, "dialer-proxy")

	if dpName == "" || isDirectBuiltin(dpName) {
		return adapter.ParseProxy(cfg)
	}
	if isRejectBuiltin(dpName) {
		return nil, fmt.Errorf("dialer-proxy rejected: %s", dpName)
	}

	upstream, err := r.resolveUpstreamByName(dpName, visited)
	if err != nil {
		return nil, err
	}
	if upstream == nil {
		// Resolved through a group whose first active policy was DIRECT.
		return adapter.ParseProxy(cfg)
	}

	dialer := proxydialer.New(upstream.Adapter(), false)
	return adapter.ParseProxy(cfg, adapter.WithDialerForAPI(dialer))
}

func (r *proxyRegistry) resolveUpstreamByName(name string, visited map[string]bool) (C.Proxy, error) {
	clean := strings.TrimSpace(name)
	if clean == "" || isDirectBuiltin(clean) {
		return nil, nil
	}
	if isRejectBuiltin(clean) {
		return nil, fmt.Errorf("upstream policy is %s", clean)
	}
	if visited[clean] {
		return nil, fmt.Errorf("dialer-proxy cycle detected at %q", clean)
	}

	r.mu.Lock()
	if cached, ok := r.parsedCache[clean]; ok {
		r.mu.Unlock()
		return cached, nil
	}
	r.mu.Unlock()

	nextVisited := cloneVisited(visited, clean)

	if rawMap, ok := r.proxyMaps[clean]; ok {
		cfg := cloneProxyMap(rawMap)
		normalizeProxyFields(cfg)
		if stringField(cfg, "name") == "" {
			cfg["name"] = clean
		}
		p, err := r.instantiateProxyMap(cfg, nextVisited)
		if err != nil {
			return nil, err
		}
		r.mu.Lock()
		if existing, exists := r.parsedCache[clean]; exists {
			r.mu.Unlock()
			_ = p.Close()
			return existing, nil
		}
		r.parsedCache[clean] = p
		r.mu.Unlock()
		return p, nil
	}

	if members, isGroup := r.groups[clean]; isGroup {
		var lastErr error
		for _, member := range members {
			mTrim := strings.TrimSpace(member)
			if mTrim == "" || isRejectBuiltin(mTrim) {
				continue
			}
			if isDirectBuiltin(mTrim) {
				return nil, nil
			}
			p, err := r.resolveUpstreamByName(mTrim, nextVisited)
			if err == nil {
				return p, nil
			}
			lastErr = err
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, fmt.Errorf("proxy group %q has no usable upstream proxy", clean)
	}

	return nil, fmt.Errorf("dialer-proxy %q not found", clean)
}

// ============================================================================
// HTTP/1.1 Transport, True Latency (3x Fastest-2), Egress IP & Download Engine
// ============================================================================

var copyBufPool sync.Pool

func getCopyBuf(size int) *[]byte {
	if v := copyBufPool.Get(); v != nil {
		b := v.(*[]byte)
		if cap(*b) >= size {
			*b = (*b)[:size]
			return b
		}
	}
	b := make([]byte, size)
	return &b
}

func putCopyBuf(b *[]byte) {
	copyBufPool.Put(b)
}

func clampSpeedTestParams(bufSize, threads int) (int, int) {
	if threads <= 0 {
		threads = defaultThreads
	}
	if threads > maxSpeedThreads {
		threads = maxSpeedThreads
	}
	if bufSize <= 0 {
		bufSize = defaultBufSize
	}
	if bufSize < minBufSize {
		bufSize = minBufSize
	}
	if bufSize > maxBufSize {
		bufSize = maxBufSize
	}
	if int64(bufSize)*int64(threads) > maxSpeedTotalMem {
		bufSize = maxSpeedTotalMem / threads
		if bufSize < minBufSize {
			bufSize = minBufSize
		}
	}
	return bufSize, threads
}

func newProxyTransport(proxy C.Proxy, readBuf int) *http.Transport {
	if readBuf < minBufSize {
		readBuf = minBufSize
	}
	return &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			meta := C.Metadata{
				NetWork: C.TCP,
				Type:    C.INNER,
			}
			if err := meta.SetRemoteAddress(addr); err != nil {
				return nil, err
			}
			return proxy.DialContext(ctx, &meta)
		},
		ReadBufferSize:     readBuf,
		WriteBufferSize:    64 << 10,
		DisableCompression: true,
		ForceAttemptHTTP2:  false,
		TLSNextProto:       map[string]func(string, *tls.Conn) http.RoundTripper{}, // Explicitly disable HTTP/2
		MaxIdleConns:       64,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:    30 * time.Second,
	}
}

func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "timeout") || strings.Contains(msg, "deadline exceeded") || strings.Contains(msg, "i/o timeout")
}

// measureLatencySamples executes miaomiaowu's 3x HTTP/1.1 GET probe and averages the fastest 2 samples
// to eliminate cold-start TLS/proxy handshake inflation. Fails fast if attempt #1 times out.
func measureLatencySamples(ctx context.Context, tr *http.Transport, latencyURL string, timeout time.Duration) (uint64, string, bool) {
	client := &http.Client{
		Transport: tr,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	probes := make([]int64, 0, cfLatencySamples)
	var sawTimeout bool

	for i := 0; i < cfLatencySamples; i++ {
		if ctx.Err() != nil {
			break
		}
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, latencyURL, nil)
		if err != nil {
			cancel()
			return 0, "失败", false
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 mmw-speedtest/1.3")
		req.Header.Set("Accept-Encoding", "identity")

		start := time.Now()
		resp, err := client.Do(req)
		if err != nil {
			timedOut := isTimeoutError(err) || errors.Is(reqCtx.Err(), context.DeadlineExceeded)
			cancel()
			if timedOut {
				sawTimeout = true
			}
			// Fail-fast on sample #1 timeout so dead nodes don't spend 3x timeoutMs.
			if i == 0 && timedOut {
				return 0, "超时", false
			}
			continue
		}

		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		cancel()

		if resp.StatusCode < 200 || resp.StatusCode >= 400 {
			continue
		}

		ms := time.Since(start).Milliseconds()
		if ms < 1 {
			ms = 1
		}
		probes = append(probes, ms)
	}

	if len(probes) == 0 {
		if sawTimeout {
			return 0, "超时", false
		}
		return 0, "失败", false
	}

	sort.Slice(probes, func(i, j int) bool { return probes[i] < probes[j] })
	keep := 2
	if len(probes) < keep {
		keep = len(probes)
	}
	var sum int64
	for i := 0; i < keep; i++ {
		sum += probes[i]
	}
	avg := (sum + int64(keep)/2) / int64(keep)
	if avg < 1 {
		avg = 1
	}
	return uint64(avg), "", true
}

func parseEgressIPBody(body string) string {
	trimmed := strings.TrimSpace(body)
	if trimmed == "" {
		return ""
	}
	// Support Cloudflare /cdn-cgi/trace ("ip=203.0.113.8\n...") as well as plain IP echo endpoints.
	if strings.Contains(trimmed, "=") {
		for _, line := range strings.Split(trimmed, "\n") {
			line = strings.TrimSpace(line)
			if rest, ok := strings.CutPrefix(line, "ip="); ok {
				cand := strings.TrimSpace(rest)
				if addr, err := netip.ParseAddr(cand); err == nil {
					return addr.Unmap().String()
				}
			}
		}
		return ""
	}
	firstLine := strings.TrimSpace(strings.SplitN(trimmed, "\n", 2)[0])
	if addr, err := netip.ParseAddr(firstLine); err == nil {
		return addr.Unmap().String()
	}
	return ""
}

func measureEgressIP(ctx context.Context, tr *http.Transport, endpoints []string) string {
	probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	client := &http.Client{
		Transport: tr,
		Timeout:   3500 * time.Millisecond,
	}

	for _, ep := range endpoints {
		if probeCtx.Err() != nil {
			break
		}
		req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, ep, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "curl/8.5.0")
		req.Header.Set("Accept-Encoding", "identity")

		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		buf, rerr := io.ReadAll(io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		if rerr != nil || resp.StatusCode/100 != 2 {
			continue
		}
		if ip := parseEgressIPBody(string(buf)); ip != "" {
			return ip
		}
	}
	return ""
}

func round1(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	return math.Round(v*10) / 10
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	return math.Round(v*100) / 100
}

func calcSpeeds(bytes int64, elapsed time.Duration) (speedMBps float64, downMbps float64) {
	secs := elapsed.Seconds()
	if bytes <= 0 || secs <= 0 {
		return 0, 0
	}
	rawMbps := (float64(bytes) * 8.0) / secs / 1e6
	rawMBps := float64(bytes) / secs / (1024.0 * 1024.0)
	return round2(rawMBps), round1(rawMbps)
}

func downloadStreamWorker(ctx context.Context, client *http.Client, dlURL string, bufSize int, counter *atomic.Int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dlURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 mmw-speedtest/1.3")
	req.Header.Set("Accept-Encoding", "identity")

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}

	buf := getCopyBuf(bufSize)
	defer putCopyBuf(buf)

	for {
		n, rerr := resp.Body.Read(*buf)
		if n > 0 {
			counter.Add(int64(n))
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) || errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(ctx.Err(), context.Canceled) {
				return nil
			}
			return rerr
		}
	}
}

func runTimedDownloadWithTicks(
	ctx context.Context,
	proxy C.Proxy,
	dlURL string,
	dur time.Duration,
	threads int,
	onTick func(speedMBps, downMbps float64),
) (totalBytes int64, elapsed time.Duration, err error) {
	bufSize, clampedThreads := clampSpeedTestParams(defaultBufSize, threads)
	tr := newProxyTransport(proxy, bufSize)
	defer tr.CloseIdleConnections()

	client := &http.Client{Transport: tr}

	dlCtx, cancel := context.WithTimeout(ctx, dur)
	defer cancel()

	var counter atomic.Int64
	start := time.Now()

	doneWorkers := make(chan struct{})
	errs := make([]error, clampedThreads)
	var wg sync.WaitGroup

	for i := 0; i < clampedThreads; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			errs[idx] = downloadStreamWorker(dlCtx, client, dlURL, bufSize, &counter)
		}(i)
	}

	go func() {
		wg.Wait()
		close(doneWorkers)
	}()

	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()

LOOP:
	for {
		select {
		case <-doneWorkers:
			break LOOP
		case <-ticker.C:
			cur := counter.Load()
			if cur > 0 && onTick != nil {
				mbpsBytes, mbpsBits := calcSpeeds(cur, time.Since(start))
				onTick(mbpsBytes, mbpsBits)
			}
		}
	}

	elapsed = time.Since(start)
	totalBytes = counter.Load()
	if totalBytes > 0 {
		return totalBytes, elapsed, nil
	}
	for _, e := range errs {
		if e != nil {
			return 0, elapsed, e
		}
	}
	return 0, elapsed, errors.New("zero bytes downloaded")
}

// ============================================================================
// Orchestrator (latency concurrent pool vs full sequential pipeline)
// ============================================================================

func strPtrIfNonEmpty(s string) *string {
	if s == "" {
		return nil
	}
	cp := s
	return &cp
}

func executeSpeedtest(ctx context.Context, req SpeedtestInput, out *ndjsonWriter) {
	initMihomoRuntime()

	if len(req.Targets) == 0 {
		return
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "latency"
	}

	latencyURL := strings.TrimSpace(req.LatencyURL)
	if latencyURL == "" {
		latencyURL = defaultLatencyURL
	}

	downloadURL := strings.TrimSpace(req.DownloadURL)
	usedDefaultDownload := false
	if downloadURL == "" {
		downloadURL = defaultDownloadURL
		usedDefaultDownload = true
	} else if downloadURL == defaultDownloadURL {
		usedDefaultDownload = true
	}

	timeoutMs := req.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = defaultTimeoutMs
	}
	if timeoutMs < 400 {
		timeoutMs = 400
	}
	if timeoutMs > 30000 {
		timeoutMs = 30000
	}
	sampleTimeout := time.Duration(timeoutMs) * time.Millisecond

	durationMs := req.DurationMs
	if durationMs <= 0 {
		durationMs = defaultDurationMs
	}
	if durationMs < 500 {
		durationMs = 500
	}
	if durationMs > 30000 {
		durationMs = 30000
	}
	dlDuration := time.Duration(durationMs) * time.Millisecond

	threads := req.Threads
	if threads <= 0 {
		threads = defaultThreads
	}

	concurrency := req.Concurrency
	if concurrency <= 0 {
		concurrency = defaultConcurrency
	}
	if concurrency > 50 {
		concurrency = 50
	}

	includeEgress := true
	if req.IncludeEgressIP != nil {
		includeEgress = *req.IncludeEgressIP
	}

	reg := newProxyRegistry(req.ContextProxies, req.Targets, req.ContextGroups)
	defer reg.CloseAll()

	if mode == "full" {
		runFullSequential(ctx, req.RequestID, req.Targets, reg, latencyURL, downloadURL, usedDefaultDownload, sampleTimeout, dlDuration, threads, includeEgress, out)
		return
	}

	runLatencyConcurrent(ctx, req.RequestID, req.Targets, reg, latencyURL, sampleTimeout, concurrency, out)
}

func displayNodeName(t TargetNode) string {
	if n := strings.TrimSpace(t.Name); n != "" {
		return n
	}
	return t.ID
}

func runLatencyConcurrent(
	ctx context.Context,
	requestID string,
	targets []TargetNode,
	reg *proxyRegistry,
	latencyURL string,
	sampleTimeout time.Duration,
	concurrency int,
	out *ndjsonWriter,
) {
	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup

	for _, target := range targets {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		go func(t TargetNode) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()

			nodeName := displayNodeName(t)
			out.Emit(ProgressEvent{
				RequestID: requestID,
				ID:        t.ID,
				Name:      nodeName,
				Phase:     "latency",
				Done:      false,
			})

			proxies, err := reg.buildTargetProxyCandidates(t)
			if err != nil {
				failMsg := "失败"
				out.Emit(ProgressEvent{
					RequestID: requestID,
					ID:        t.ID,
					Name:      nodeName,
					Phase:     "done",
					Done:      true,
					Error:     &failMsg,
				})
				return
			}
			defer func() {
				for _, p := range proxies {
					_ = p.Close()
				}
			}()

			var ms uint64
			errLabel := "失败"
			ok := false
			for _, proxy := range proxies {
				if ctx.Err() != nil {
					break
				}
				tr := newProxyTransport(proxy, defaultBufSize)
				m, label, hit := measureLatencySamples(ctx, tr, latencyURL, sampleTimeout)
				tr.CloseIdleConnections()
				if hit {
					ms = m
					ok = true
					break
				}
				if label != "" {
					errLabel = label
				}
			}
			if !ok {
				out.Emit(ProgressEvent{
					RequestID: requestID,
					ID:        t.ID,
					Name:      nodeName,
					Phase:     "done",
					Done:      true,
					Error:     &errLabel,
				})
				return
			}

			out.Emit(ProgressEvent{
				RequestID: requestID,
				ID:        t.ID,
				Name:      nodeName,
				Phase:     "done",
				Done:      true,
				LatencyMs: &ms,
			})
		}(target)
	}

	wg.Wait()
}

func runFullSequential(
	ctx context.Context,
	requestID string,
	targets []TargetNode,
	reg *proxyRegistry,
	latencyURL string,
	downloadURL string,
	usedDefaultDownload bool,
	sampleTimeout time.Duration,
	dlDuration time.Duration,
	threads int,
	includeEgress bool,
	out *ndjsonWriter,
) {
	for _, t := range targets {
		if ctx.Err() != nil {
			return
		}
		nodeName := displayNodeName(t)

		out.Emit(ProgressEvent{
			RequestID: requestID,
			ID:        t.ID,
			Name:      nodeName,
			Phase:     "latency",
			Done:      false,
		})

		proxies, err := reg.buildTargetProxyCandidates(t)
		if err != nil {
			failMsg := "失败"
			out.Emit(ProgressEvent{
				RequestID: requestID,
				ID:        t.ID,
				Name:      nodeName,
				Phase:     "done",
				Done:      true,
				Error:     &failMsg,
			})
			continue
		}

		func() {
			defer func() {
				for _, p := range proxies {
					_ = p.Close()
				}
			}()

			var proxy C.Proxy
			var probeTr *http.Transport
			var latencyMs uint64
			errLabel := "失败"
			ok := false
			for _, cand := range proxies {
				if ctx.Err() != nil {
					break
				}
				tr := newProxyTransport(cand, defaultBufSize)
				m, label, hit := measureLatencySamples(ctx, tr, latencyURL, sampleTimeout)
				if hit {
					proxy = cand
					probeTr = tr
					latencyMs = m
					ok = true
					break
				}
				tr.CloseIdleConnections()
				if label != "" {
					errLabel = label
				}
			}
			if !ok || proxy == nil {
				out.Emit(ProgressEvent{
					RequestID: requestID,
					ID:        t.ID,
					Name:      nodeName,
					Phase:     "done",
					Done:      true,
					Error:     &errLabel,
				})
				return
			}
			defer probeTr.CloseIdleConnections()

			out.Emit(ProgressEvent{
				RequestID: requestID,
				ID:        t.ID,
				Name:      nodeName,
				Phase:     "speed",
				Done:      false,
				LatencyMs: &latencyMs,
			})

			var egressVal atomic.Value
			egressDone := make(chan struct{})
			if includeEgress {
				go func() {
					defer close(egressDone)
					ip := measureEgressIP(ctx, probeTr, defaultEgressEndpoints)
					if ip != "" {
						egressVal.Store(ip)
					}
				}()
			} else {
				close(egressDone)
			}

			currentEgressPtr := func() *string {
				if v, ok := egressVal.Load().(string); ok && v != "" {
					return strPtrIfNonEmpty(v)
				}
				return nil
			}

			emitTick := func(mbpsBytes, mbpsBits float64) {
				mbB := mbpsBytes
				mbits := mbpsBits
				out.Emit(ProgressEvent{
					RequestID: requestID,
					ID:        t.ID,
					Name:      nodeName,
					Phase:     "speed",
					Done:      false,
					LatencyMs: &latencyMs,
					SpeedMBps: &mbB,
					DownMbps:  &mbits,
					EgressIP:  currentEgressPtr(),
				})
			}

			nBytes, elapsed, dlErr := runTimedDownloadWithTicks(ctx, proxy, downloadURL, dlDuration, threads, emitTick)
			if (dlErr != nil || nBytes == 0) && usedDefaultDownload && ctx.Err() == nil {
				nBytes, elapsed, dlErr = runTimedDownloadWithTicks(ctx, proxy, fallbackDownloadURL, dlDuration, threads, emitTick)
			}

			select {
			case <-egressDone:
			case <-time.After(600 * time.Millisecond):
			}

			var speedMBpsPtr *float64
			var downMbpsPtr *float64
			var errPtr *string
			if dlErr == nil && nBytes > 0 {
				mbB, mbits := calcSpeeds(nBytes, elapsed)
				speedMBpsPtr = &mbB
				downMbpsPtr = &mbits
			} else if ctx.Err() == nil {
				errMsg := "测速失败"
				if isTimeoutError(dlErr) {
					errMsg = "下载超时"
				}
				errPtr = &errMsg
			}

			out.Emit(ProgressEvent{
				RequestID: requestID,
				ID:        t.ID,
				Name:      nodeName,
				Phase:     "done",
				Done:      true,
				LatencyMs: &latencyMs,
				SpeedMBps: speedMBpsPtr,
				DownMbps:  downMbpsPtr,
				EgressIP:  currentEgressPtr(),
				Error:     errPtr,
			})
		}()
	}
}

func main() {
	// Capture real stdout immediately and redirect os.Stdout -> os.Stderr so no library
	// (e.g. mihomo logrus init) can ever pollute our NDJSON output stream.
	ndjsonFile := os.Stdout
	os.Stdout = os.Stderr

	showVersion := flag.Bool("v", false, "print helper version")
	syncDaemon := flag.Bool("sync-daemon", false, "run persistent synctool JSON-RPC daemon over stdio")
	syncDir := flag.String("sync-dir", "", "directory for synctool keystore and relay settings")
	flag.Parse()
	if *showVersion {
		_, _ = fmt.Fprintf(ndjsonFile, "cb-speedtest %s (mihomo %s)\n", helperVersion, C.Version)
		return
	}
	if *syncDaemon {
		if err := runSyncDaemon(*syncDir, os.Stdin, ndjsonFile); err != nil {
			_, _ = fmt.Fprintf(os.Stderr, "sync daemon error: %v\n", err)
			os.Exit(1)
		}
		return
	}

	initMihomoRuntime()

	rawInput, err := io.ReadAll(os.Stdin)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "read stdin error: %v\n", err)
		os.Exit(1)
	}
	if len(strings.TrimSpace(string(rawInput))) == 0 {
		return
	}

	var req SpeedtestInput
	if err := json.Unmarshal(rawInput, &req); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "invalid speedtest json input: %v\n", err)
		os.Exit(1)
	}

	writer := newNDJSONWriter(ndjsonFile)
	executeSpeedtest(context.Background(), req, writer)
}
