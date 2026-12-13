package main

import (
	"bufio"
	"encoding/json"
	"io"
	"strings"
	"testing"

	"github.com/yellowdking/synctool/sdk/go/envelope"
)

func TestOfficialRelayLockedByDefaultAndPBKDF2SealRoundtrip(t *testing.T) {
	if uri, ok := unsealOfficialRelayWithKeyHex(""); ok || uri != "" {
		t.Fatalf("expected official relay to remain locked without unlock key")
	}
	if _, err := verifyOfficialUnlockCode("wrong-verification-code"); err == nil {
		t.Fatalf("expected wrong verification code to fail")
	}

	prof, unlocked, err := defaultRelayProfileForKeyHex("")
	if err != nil {
		t.Fatalf("defaultRelayProfileForKeyHex failed: %v", err)
	}
	if unlocked {
		t.Fatalf("expected default relay to report locked by default")
	}
	if !strings.Contains(prof.Endpoint, "127.0.0.1:1") {
		t.Fatalf("expected locked placeholder endpoint 127.0.0.1:1, got %s", prof.Endpoint)
	}

	// Synthetic PBKDF2 + seal/unseal + redaction verification
	syntheticURI := "synctool://relay?v=1&u=https%3A%2F%2F198.51.100.9%3A54843&pin=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef#k=abcdefghijklmnopqrstuvwxyz0123456789ABCDEF"
	key := derivePBKDF2SHA256Key32([]byte("synthetic-pass"), []byte("synthetic-salt"), 1024)
	sealedHex, tagHex := sealRelayURIWithKey(syntheticURI, key)
	recovered, ok := unsealRelayURIWithKey(sealedHex, tagHex, key)
	if !ok || recovered != syntheticURI {
		t.Fatalf("expected seal/unseal roundtrip to match")
	}
	wrongKey := derivePBKDF2SHA256Key32([]byte("wrong-pass"), []byte("synthetic-salt"), 1024)
	if _, ok := unsealRelayURIWithKey(sealedHex, tagHex, wrongKey); ok {
		t.Fatalf("expected wrong key to be rejected")
	}

	redacted := redactSyncText("connect error to https://127.0.0.1:1#k=secretkey123456789012345678901234")
	if strings.Contains(redacted, "secretkey") || strings.Contains(redacted, "127.0.0.1:1") {
		t.Fatalf("redacted text leaked placeholder or key: %s", redacted)
	}
}

func TestSyncDaemonOverviewAndSettingsRPC(t *testing.T) {
	tmpDir := t.TempDir()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()

	errCh := make(chan error, 1)
	go func() {
		errCh <- runSyncDaemon(tmpDir, inR, outW)
		_ = outW.Close()
	}()

	reader := bufio.NewReader(outR)
	callRaw := func(line string) syncRPCResponse {
		t.Helper()
		if _, err := io.WriteString(inW, line+"\n"); err != nil {
			t.Fatalf("write request: %v", err)
		}
		respLine, err := reader.ReadBytes('\n')
		if err != nil {
			t.Fatalf("read response: %v", err)
		}
		var resp syncRPCResponse
		if err := json.Unmarshal(respLine, &resp); err != nil {
			t.Fatalf("unmarshal response %q: %v", string(respLine), err)
		}
		return resp
	}

	r1 := callRaw(`{"id":1,"method":"getOverview","params":{}}`)
	if !r1.Ok {
		t.Fatalf("rpc 1 failed: %s", r1.Error)
	}
	r2 := callRaw(`{"id":2,"method":"setDeviceLabel","params":{"label":"我的电脑"}}`)
	if !r2.Ok {
		t.Fatalf("rpc 2 failed: %s", r2.Error)
	}
	rBad := callRaw(`{"id":3,"method":"unlockOfficialRelay","params":{"code":"invalid"}}`)
	if rBad.Ok {
		t.Fatalf("expected invalid unlock code to fail")
	}
	rPing := callRaw(`{"id":4,"method":"pingRelay","params":{}}`)
	if rPing.Ok {
		t.Fatalf("expected locked default relay ping to fail (unreachable by default)")
	}
	r5 := callRaw(`{"id":5,"method":"getOverview","params":{}}`)
	if !r5.Ok {
		t.Fatalf("rpc 5 failed: %s", r5.Error)
	}

	_ = inW.Close()
	if err := <-errCh; err != nil {
		t.Fatalf("runSyncDaemon error: %v", err)
	}

	raw5, _ := json.Marshal(r5.Result)
	var ov SyncOverviewDTO
	if err := json.Unmarshal(raw5, &ov); err != nil {
		t.Fatalf("unmarshal overview: %v", err)
	}
	if ov.Relay.Mode != "default" || ov.Relay.OfficialUnlocked {
		t.Fatalf("expected default locked relay mode, got mode=%q unlocked=%v", ov.Relay.Mode, ov.Relay.OfficialUnlocked)
	}
	if ov.LocalDeviceLabel != "我的电脑" {
		t.Fatalf("expected label '我的电脑', got %q", ov.LocalDeviceLabel)
	}
	if len(ov.LocalDeviceID) != 32 {
		t.Fatalf("expected 32-hex localDeviceId, got %q", ov.LocalDeviceID)
	}
}

func TestBuildConfigBoxParcelV2AndManifestSummary(t *testing.T) {
	v2Bundle := `{"schemaVersion":2,"exportedAt":"2026-12-13T05:00:00Z","workspace":{"schemaVersion":2,"nodes":[{}],"templates":[{}],"outputs":[{"name":"主力订阅"}]}}`
	summary := SyncBundleSummary{
		ProfileCount:        1,
		ProfileNames:        []string{"主力订阅"},
		ExportedAt:          "2026-12-13T05:00:00Z",
		BundleSchemaVersion: 2,
		NodeCount:           12,
		TemplateCount:       3,
		OutputCount:         2,
	}
	_, cleanup, err := buildConfigBoxParcel(v2Bundle, summary, "测试桌面端")
	if err != nil {
		t.Fatalf("buildConfigBoxParcel v2 failed: %v", err)
	}
	cleanup()

	m := envelope.Manifest{
		InlinePayload: map[string]any{
			"bundleSchemaVersion": float64(2),
			"profileCount":        float64(2),
			"profileNames":        []any{"主力订阅", "游戏分流"},
			"exportedAt":          "2026-12-13T05:00:00Z",
			"sourcePlatform":      "windows",
			"sourceDevice":        "Win11",
			"nodeCount":           float64(12),
			"templateCount":       float64(3),
			"outputCount":         float64(2),
		},
	}
	cnt, names, exp, plat, dev, sver, ncnt, tcnt, ocnt := extractManifestProfileSummary(m)
	if cnt != 2 || len(names) != 2 || exp == "" || plat != "windows" || dev != "Win11" || sver != 2 || ncnt != 12 || tcnt != 3 || ocnt != 2 {
		t.Fatalf("unexpected v2 summary: cnt=%d names=%v sver=%d n=%d t=%d o=%d", cnt, names, sver, ncnt, tcnt, ocnt)
	}
}
