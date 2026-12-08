package main

import (
	"bufio"
	"encoding/json"
	"io"
	"strings"
	"testing"
)

func TestBuiltinRelayUnsealAndRedaction(t *testing.T) {
	uri := unsealBuiltinRelayURI()
	if !strings.HasPrefix(uri, "synctool://relay?v=1&u=") {
		t.Fatalf("expected valid synctool://relay URI, got empty or invalid prefix")
	}
	prof, err := builtinRelayProfile()
	if err != nil {
		t.Fatalf("builtinRelayProfile failed: %v", err)
	}
	if prof.Endpoint == "" || prof.AccessKey == "" || len(prof.SPKIPins) == 0 {
		t.Fatalf("builtinRelayProfile missing required fields")
	}

	redacted := redactSyncText("connect error to " + prof.Endpoint + "#k=" + prof.AccessKey)
	if strings.Contains(redacted, prof.AccessKey) {
		t.Fatalf("redacted text leaked access key")
	}
	if strings.Contains(redacted, prof.Endpoint) {
		t.Fatalf("redacted text leaked builtin relay endpoint: %s", redacted)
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
	call := func(line string) syncRPCResponse {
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
		if !resp.Ok {
			t.Fatalf("rpc %d failed: %s", resp.ID, resp.Error)
		}
		return resp
	}

	_ = call(`{"id":1,"method":"getOverview","params":{}}`)
	_ = call(`{"id":2,"method":"setDeviceLabel","params":{"label":"我的电脑"}}`)
	r3 := call(`{"id":3,"method":"getOverview","params":{}}`)

	_ = inW.Close()
	if err := <-errCh; err != nil {
		t.Fatalf("runSyncDaemon error: %v", err)
	}

	raw3, _ := json.Marshal(r3.Result)
	var ov SyncOverviewDTO
	if err := json.Unmarshal(raw3, &ov); err != nil {
		t.Fatalf("unmarshal overview: %v", err)
	}
	if ov.Relay.Mode != "default" {
		t.Fatalf("expected default relay mode, got %q", ov.Relay.Mode)
	}
	if ov.LocalDeviceLabel != "我的电脑" {
		t.Fatalf("expected label '我的电脑', got %q", ov.LocalDeviceLabel)
	}
	if len(ov.LocalDeviceID) != 32 {
		t.Fatalf("expected 32-hex localDeviceId, got %q", ov.LocalDeviceID)
	}
}
