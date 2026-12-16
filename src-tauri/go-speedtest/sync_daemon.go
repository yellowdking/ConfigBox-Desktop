package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/yellowdking/synctool/sdk/go/client"
	synccrypto "github.com/yellowdking/synctool/sdk/go/crypto"
	"github.com/yellowdking/synctool/sdk/go/envelope"
)

const (
	syncAppID      = "com.yellowdking.configbox"
	syncSchema     = "configbox.sync.v1"
	syncSchemaV2   = "configbox.sync.v2"
	syncRoleBundle = "configbox_bundle"
	syncBlobName   = "configbox_bundle.json.gz"
	syncBlobMIME   = "application/gzip"

	maxDecompressedBundleBytes = 16 << 20
	maxInlineSummaryBytes      = 1024
	defaultSyncFlowTTLSec      = 300
	maxTrackedSyncFlows        = 24
	maxStagedPreviews          = 16

	officialRelaySalt        = "configbox:official-relay:v2"
	officialRelayPBKDF2Iters = 65536
	officialRelaySealedHex   = "7e512b1b6c9face2f2a027910b15367caedfb2650ae5ab84ba6da18a7d638c01b1e8e84372a493d3d434e127fabab93412636da94069e5dce799d1234f755bae0555a97fbc1b1d71ecfdeeadf0bc5000e80f8c373d3ec8a0ed8f847ac92f7a1dc204471b37e68c0846d475aa23b3941acbe04a91d9edca017ca301abd76a22fbb57704f795138af5b161b5b991e1c007753355e9b74a104e5a5f480820f99f8809b3edbea54f097ac039a9d4"
	officialRelayTagHex      = "3492eccb7c865316b5c1896d460f14910e1c27d73b4cf2874c54ae4485160e63"
	lockedPlaceholderURI     = "synctool://relay?v=1&u=https%3A%2F%2F127.0.0.1%3A1&pin=0000000000000000000000000000000000000000000000000000000000000000#k=0000000000000000000000000000000000000000000000000000000000000000"
)

var (
	reRelayURIExtract = regexp.MustCompile(`(?i)synctool://relay[^\s"'` + "`" + `<>|;]+`)
	rePairURIExtract  = regexp.MustCompile(`(?i)synctool://(?:pair|oneshot)[^\s"'` + "`" + `<>|;]+`)
	reSecretFrag      = regexp.MustCompile(`(?i)([#?&](?:k|s)=)[^&\s"'<>#]+`)
)

func newRandomHexID(nBytes int) string {
	if nBytes <= 0 {
		nBytes = 12
	}
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func derivePBKDF2SHA256Key32(passcode, salt []byte, iters int) []byte {
	if iters < 1 {
		iters = 1
	}
	var blockIdx [4]byte
	binary.BigEndian.PutUint32(blockIdx[:], 1)
	mac := hmac.New(sha256.New, passcode)
	mac.Write(salt)
	mac.Write(blockIdx[:])
	u := mac.Sum(nil)
	out := make([]byte, len(u))
	copy(out, u)
	for i := 1; i < iters; i++ {
		mac.Reset()
		mac.Write(u)
		u = mac.Sum(u[:0])
		for j := range out {
			out[j] ^= u[j]
		}
	}
	clear(u)
	return out
}

func sealRelayURIWithKey(plainURI string, key32 []byte) (sealedHex, tagHex string) {
	plain := []byte(strings.TrimSpace(plainURI))
	stream := make([]byte, len(plain))
	var ctr uint32
	var ctrBuf [4]byte
	offset := 0
	for offset < len(plain) {
		mac := hmac.New(sha256.New, key32)
		mac.Write([]byte("stream:"))
		binary.BigEndian.PutUint32(ctrBuf[:], ctr)
		mac.Write(ctrBuf[:])
		block := mac.Sum(nil)
		n := copy(stream[offset:], block)
		offset += n
		ctr++
	}
	cipher := make([]byte, len(plain))
	for i := range plain {
		cipher[i] = plain[i] ^ stream[i]
	}
	clear(stream)
	tagMac := hmac.New(sha256.New, key32)
	tagMac.Write([]byte("verify:"))
	tagMac.Write(cipher)
	tag := tagMac.Sum(nil)
	return hex.EncodeToString(cipher), hex.EncodeToString(tag)
}

func unsealRelayURIWithKey(sealedHex, tagHex string, key32 []byte) (string, bool) {
	if len(key32) != 32 {
		return "", false
	}
	raw, err := hex.DecodeString(strings.TrimSpace(sealedHex))
	if err != nil || len(raw) == 0 {
		return "", false
	}
	expectedTag, err := hex.DecodeString(strings.TrimSpace(tagHex))
	if err != nil || len(expectedTag) != 32 {
		return "", false
	}
	tagMac := hmac.New(sha256.New, key32)
	tagMac.Write([]byte("verify:"))
	tagMac.Write(raw)
	actualTag := tagMac.Sum(nil)
	if subtle.ConstantTimeCompare(actualTag, expectedTag) != 1 {
		return "", false
	}

	stream := make([]byte, len(raw))
	var ctr uint32
	var ctrBuf [4]byte
	offset := 0
	for offset < len(raw) {
		mac := hmac.New(sha256.New, key32)
		mac.Write([]byte("stream:"))
		binary.BigEndian.PutUint32(ctrBuf[:], ctr)
		mac.Write(ctrBuf[:])
		block := mac.Sum(nil)
		n := copy(stream[offset:], block)
		offset += n
		ctr++
	}
	plain := make([]byte, len(raw))
	for i := range raw {
		plain[i] = raw[i] ^ stream[i]
	}
	uri := strings.TrimSpace(string(plain))
	clear(plain)
	clear(stream)
	if !strings.HasPrefix(strings.ToLower(uri), "synctool://relay") {
		return "", false
	}
	return uri, true
}

func unsealOfficialRelayWithKeyHex(keyHex string) (string, bool) {
	clean := strings.TrimSpace(keyHex)
	if len(clean) != 64 {
		return "", false
	}
	key32, err := hex.DecodeString(clean)
	if err != nil || len(key32) != 32 {
		return "", false
	}
	defer clear(key32)
	return unsealRelayURIWithKey(officialRelaySealedHex, officialRelayTagHex, key32)
}

func verifyOfficialUnlockCode(code string) (string, error) {
	trimmed := strings.TrimSpace(code)
	if trimmed == "" {
		return "", errors.New("验证失败")
	}
	key32 := derivePBKDF2SHA256Key32([]byte(trimmed), []byte(officialRelaySalt), officialRelayPBKDF2Iters)
	defer clear(key32)
	if _, ok := unsealRelayURIWithKey(officialRelaySealedHex, officialRelayTagHex, key32); !ok {
		return "", errors.New("验证失败")
	}
	return hex.EncodeToString(key32), nil
}

func defaultRelayProfileForKeyHex(keyHex string) (*envelope.RelayProfile, bool, error) {
	if envURI := strings.TrimSpace(os.Getenv("SYNCTOOL_DEFAULT_RELAY_URI")); envURI != "" {
		prof, err := envelope.ParseRelayURI(envURI)
		if err != nil {
			return nil, false, err
		}
		prof.IsDefault = true
		return prof, true, nil
	}
	if uri, ok := unsealOfficialRelayWithKeyHex(keyHex); ok {
		prof, err := envelope.ParseRelayURI(uri)
		if err != nil {
			return nil, false, err
		}
		prof.IsDefault = true
		return prof, true, nil
	}
	prof, err := envelope.ParseRelayURI(lockedPlaceholderURI)
	if err != nil {
		return nil, false, err
	}
	prof.IsDefault = true
	return prof, false, nil
}

func redactEndpointFromURI(out, relayURI string) string {
	if relayURI == "" {
		return out
	}
	prof, err := envelope.ParseRelayURI(relayURI)
	if err != nil || prof == nil {
		return out
	}
	parsed, uErr := url.Parse(prof.Endpoint)
	if uErr != nil || parsed == nil {
		return out
	}
	host := strings.TrimSpace(parsed.Hostname())
	port := strings.TrimSpace(parsed.Port())
	if host == "" {
		return out
	}
	var tokens []string
	if port != "" {
		tokens = append(tokens,
			"https://"+host+":"+port,
			"http://"+host+":"+port,
			url.QueryEscape("https://"+host+":"+port),
			host+":"+port,
		)
	}
	tokens = append(tokens, "https://"+host, "http://"+host, host)
	for _, tok := range tokens {
		if tok != "" {
			out = strings.ReplaceAll(out, tok, "官方默认中继")
		}
	}
	return out
}

func redactSyncTextWithKey(text, keyHex string) string {
	if text == "" {
		return ""
	}
	out := reSecretFrag.ReplaceAllString(text, "${1}***")
	out = redactEndpointFromURI(out, lockedPlaceholderURI)
	if uri, ok := unsealOfficialRelayWithKeyHex(keyHex); ok {
		out = redactEndpointFromURI(out, uri)
	}
	return out
}

func redactSyncText(text string) string {
	return redactSyncTextWithKey(text, "")
}

func formatFriendlySyncError(err error) string {
	if err == nil {
		return ""
	}
	se, ok := envelope.AsSyncError(err)
	if !ok {
		return redactSyncText(envelope.RedactMessage(err.Error()))
	}
	switch se.Code {
	case envelope.ErrCodeURIInvalid:
		return "链接或中继格式无效"
	case envelope.ErrCodeTLSPinMismatch:
		return "中继证书不匹配"
	case envelope.ErrCodeTLSCertInvalid:
		return "中继证书无效或已过期"
	case envelope.ErrCodeAuthFailed:
		return "中继鉴权失败"
	case envelope.ErrCodeRelayUnreachable:
		return "中继连接失败"
	case envelope.ErrCodeSASMismatch:
		return "6 位核验码不匹配，连接已关闭"
	case envelope.ErrCodeRoomBurned:
		return "房间已失效，请重新发起"
	case envelope.ErrCodeHandshakeTimeout, envelope.ErrCodePipePeerTimeout:
		return "等待对端超时"
	case envelope.ErrCodeSpoolDisabled:
		return "当前中继未启用离线收件箱，请使用直传"
	case envelope.ErrCodeOfflineQuotaExceeded, envelope.ErrCodeDownloadLimitExceeded, envelope.ErrCodeChunkTooLarge:
		return "离线收件箱配额已满，请清理或改用直传"
	case envelope.ErrCodeDeviceUntrusted, envelope.ErrCodeUnauthorizedToken:
		return "设备未配对或已失效，请重新配对"
	case envelope.ErrCodeMsgReplayDetected, envelope.ErrCodeReplayDetected:
		return "同步数据已处理或过期"
	case envelope.ErrCodeRateLimited:
		return "请求过于频繁，请稍后再试"
	case envelope.ErrCodeNotFound:
		return "房间或同步项不存在或已过期"
	case envelope.ErrCodeCryptoHandshakeFailed:
		return "连接核验失败"
	case envelope.ErrCodeCryptoDecryptFailed, envelope.ErrCodeCryptoSignatureInvalid,
		envelope.ErrCodeHashMismatch, envelope.ErrCodeStreamTruncated, envelope.ErrCodeManifestInvalid:
		return "数据校验失败"
	case envelope.ErrCodeUnsupportedVersion:
		return "版本不兼容，请升级双端"
	case envelope.ErrCodeClockSkew:
		return "系统时间偏差过大，请校准系统时间"
	case envelope.ErrCodeRoomBusy, envelope.ErrCodeConflict, envelope.ErrCodeInvalidState:
		return "房间状态冲突，请重新发起"
	case envelope.ErrCodeCancelled:
		return "已取消"
	default:
		msg := redactSyncText(envelope.RedactMessage(se.Message))
		if msg == "" || strings.HasPrefix(se.Code, "ERR_") {
			return "同步失败"
		}
		return msg
	}
}

func syncPlatformName() string {
	switch runtime.GOOS {
	case "darwin":
		return "macos"
	case "linux":
		return "linux"
	case "windows":
		return "windows"
	default:
		return runtime.GOOS
	}
}

func isDockerHexContainerID(s string) bool {
	if len(s) != 12 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func defaultSyncDeviceLabel() string {
	if envLbl := truncateUTF8(strings.TrimSpace(os.Getenv("CONFIGBOX_DEVICE_LABEL")), 32); envLbl != "" {
		return envLbl
	}
	if h, err := os.Hostname(); err == nil {
		clean := truncateUTF8(strings.TrimSpace(h), 32)
		if clean != "" {
			if _, dErr := os.Stat("/.dockerenv"); dErr == nil && isDockerHexContainerID(clean) {
				return "ConfigBox Server"
			}
			return clean
		}
	}
	switch runtime.GOOS {
	case "darwin":
		return "ConfigBox Mac"
	case "linux":
		return "ConfigBox Linux"
	default:
		return "ConfigBox PC"
	}
}

func truncateUTF8(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes])
}

func extractCleanRelayURI(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	m := reRelayURIExtract.FindString(text)
	if m == "" {
		return ""
	}
	clean := strings.Trim(m, " \t\r\n'\"`<>.,;)]}")
	if !strings.HasPrefix(strings.ToLower(clean), "synctool://relay") {
		return ""
	}
	return clean
}

func extractCleanPairInput(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(text), "synctool://") {
		collapsed := strings.Map(func(r rune) rune {
			switch r {
			case ' ', '\t', '\r', '\n':
				return -1
			default:
				return r
			}
		}, text)
		if m := rePairURIExtract.FindString(collapsed); m != "" {
			clean := strings.Trim(m, " \t\r\n'\"`<>.,;)]}")
			if strings.HasPrefix(strings.ToLower(clean), "synctool://oneshot") {
				return "synctool://pair" + clean[len("synctool://oneshot"):]
			}
			return clean
		}
	}
	if m := rePairURIExtract.FindString(text); m != "" {
		clean := strings.Trim(m, " \t\r\n'\"`<>.,;)]}")
		if strings.HasPrefix(strings.ToLower(clean), "synctool://oneshot") {
			return "synctool://pair" + clean[len("synctool://oneshot"):]
		}
		return clean
	}
	return strings.Trim(text, " \t\r\n'\"`<>")
}

type relaySettingsDisk struct {
	Mode           string `json:"mode"` // "default" | "custom"
	CustomRelayURI string `json:"customRelayUri,omitempty"`
	OfficialKeyHex string `json:"officialKeyHex,omitempty"`
}

type SyncRelayStatusDTO struct {
	Mode             string `json:"mode"` // "default" | "custom"
	HasCustom        bool   `json:"hasCustom"`
	OfficialUnlocked bool   `json:"officialUnlocked"`
}

type SyncPingInfoDTO struct {
	Ok        bool  `json:"ok"`
	LatencyMs int64 `json:"latencyMs"`
}

type SyncPairedDeviceDTO struct {
	DeviceID string `json:"deviceId"`
	Label    string `json:"label"`
	Platform string `json:"platform"`
	PairedAt int64  `json:"pairedAt"`
}

type SyncOverviewDTO struct {
	Relay            SyncRelayStatusDTO    `json:"relay"`
	LocalDeviceID    string                `json:"localDeviceId"`
	LocalDeviceLabel string                `json:"localDeviceLabel"`
	PairedDevices    []SyncPairedDeviceDTO `json:"pairedDevices"`
}

type SyncInboxItemDTO struct {
	ItemID              string   `json:"itemId"`
	MsgID               string   `json:"msgId"`
	SenderDeviceID      string   `json:"senderDeviceId"`
	SenderLabel         string   `json:"senderLabel"`
	SenderPlatform      string   `json:"senderPlatform"`
	CreatedAt           int64    `json:"createdAt"`
	ExpiresAt           int64    `json:"expiresAt"`
	TotalBytes          int64    `json:"totalBytes"`
	ProfileCount        int      `json:"profileCount"`
	ProfileNames        []string `json:"profileNames"`
	ExportedAt          string   `json:"exportedAt"`
	BundleSchemaVersion int      `json:"bundleSchemaVersion,omitempty"`
	NodeCount           int      `json:"nodeCount,omitempty"`
	TemplateCount       int      `json:"templateCount,omitempty"`
	OutputCount         int      `json:"outputCount,omitempty"`
}

type SyncBundleSummary struct {
	ProfileCount        int      `json:"profileCount"`
	ProfileNames        []string `json:"profileNames"`
	ExportedAt          string   `json:"exportedAt,omitempty"`
	SourceDevice        string   `json:"sourceDevice,omitempty"`
	BundleSchemaVersion int      `json:"bundleSchemaVersion,omitempty"`
	NodeCount           int      `json:"nodeCount,omitempty"`
	TemplateCount       int      `json:"templateCount,omitempty"`
	OutputCount         int      `json:"outputCount,omitempty"`
}

type SyncReceivePreviewDTO struct {
	PreviewID           string   `json:"previewId"`
	SourceDevice        string   `json:"sourceDevice"`
	SourcePlatform      string   `json:"sourcePlatform"`
	ExportedAt          string   `json:"exportedAt"`
	ProfileCount        int      `json:"profileCount"`
	ProfileNames        []string `json:"profileNames"`
	BundleSchemaVersion int      `json:"bundleSchemaVersion,omitempty"`
	NodeCount           int      `json:"nodeCount,omitempty"`
	TemplateCount       int      `json:"templateCount,omitempty"`
	OutputCount         int      `json:"outputCount,omitempty"`
}

type SyncFlowSessionDTO struct {
	SessionID string `json:"sessionId"`
	Purpose   string `json:"purpose"` // "pair" | "oneshot" | "direct" | "receive"
	Role      string `json:"role"`    // "initiator" | "responder"
	Mode      int    `json:"mode"`
	State     string `json:"state"`
	PairURI   string `json:"pairUri,omitempty"`
	RoomCode  string `json:"roomCode,omitempty"`
	ExpiresAt string `json:"expiresAt,omitempty"`
}

type SyncFlowStatusDTO struct {
	SessionID            string                 `json:"sessionId"`
	Purpose              string                 `json:"purpose"`
	Role                 string                 `json:"role"`
	Mode                 int                    `json:"mode"`
	State                string                 `json:"state"` // "waiting_peer" | "awaiting_sas_input" | "awaiting_sas_confirm" | "transferring" | "ready_preview" | "completed" | "error" | "cancelled"
	PairURI              string                 `json:"pairUri,omitempty"`
	RoomCode             string                 `json:"roomCode,omitempty"`
	ExpiresAt            string                 `json:"expiresAt,omitempty"`
	SAS                  string                 `json:"sas,omitempty"`
	SASAttemptsRemaining int                    `json:"sasAttemptsRemaining,omitempty"`
	BytesDone            int64                  `json:"bytesDone,omitempty"`
	BytesTotal           int64                  `json:"bytesTotal,omitempty"`
	Message              string                 `json:"message,omitempty"`
	PairedDevice         *SyncPairedDeviceDTO   `json:"pairedDevice,omitempty"`
	Preview              *SyncReceivePreviewDTO `json:"preview,omitempty"`
}

type SyncDirectSendResultDTO struct {
	Status    string `json:"status"` // "sent_spool" | "suggest_pipe" | "pipe_offer_ready"
	MsgID     string `json:"msgId,omitempty"`
	SessionID string `json:"sessionId,omitempty"`
	PairURI   string `json:"pairUri,omitempty"`
	RoomCode  string `json:"roomCode,omitempty"`
	ExpiresAt string `json:"expiresAt,omitempty"`
	Message   string `json:"message,omitempty"`
}

type stagedBundleEntry struct {
	preview    SyncReceivePreviewDTO
	bundleJSON string
	createdAt  time.Time
}

type offerOutcome struct {
	info client.OfferReadyInfo
	err  error
}

type syncFlowEntry struct {
	mu           sync.Mutex
	sessionID    string
	status       SyncFlowStatusDTO
	createdAt    time.Time
	cancel       context.CancelFunc
	sasInputCh   chan string
	sasConfirmCh chan bool
	offerOnce    sync.Once
	offerCh      chan offerOutcome
}

func isTerminalSyncState(st string) bool {
	switch st {
	case "ready_preview", "completed", "error", "cancelled":
		return true
	default:
		return false
	}
}

func formatUnixISO(ts int64) string {
	if ts <= 0 {
		return ""
	}
	return time.Unix(ts, 0).UTC().Format(time.RFC3339)
}

func toPairedDeviceDTO(c envelope.DeviceCard) SyncPairedDeviceDTO {
	lbl := strings.TrimSpace(c.Label)
	if lbl == "" && len(c.DeviceID) >= 8 {
		lbl = c.DeviceID[:8]
	}
	return SyncPairedDeviceDTO{
		DeviceID: c.DeviceID,
		Label:    lbl,
		Platform: c.Platform,
		PairedAt: c.PairedAt,
	}
}

func buildConfigBoxParcel(bundleJSON string, summary SyncBundleSummary, localLabel string) (envelope.ParcelInput, func(), error) {
	rawBytes := []byte(bundleJSON)
	if len(rawBytes) == 0 {
		return envelope.ParcelInput{}, func() {}, errors.New("同步配置数据为空")
	}
	exportedAt := strings.TrimSpace(summary.ExportedAt)
	if exportedAt == "" {
		exportedAt = time.Now().UTC().Format(time.RFC3339)
	}
	names := summary.ProfileNames
	if len(names) > 6 {
		names = append([]string(nil), names[:6]...)
	}
	for i := range names {
		names[i] = truncateUTF8(names[i], 24)
	}
	dev := truncateUTF8(localLabel, 36)
	if dev == "" {
		dev = defaultSyncDeviceLabel()
	}
	schemaVer := 1
	schemaStr := syncSchema
	if summary.BundleSchemaVersion >= 2 {
		schemaVer = 2
		schemaStr = syncSchemaV2
	}
	inline := map[string]any{
		"bundleSchemaVersion": schemaVer,
		"exportedAt":          exportedAt,
		"sourcePlatform":      syncPlatformName(),
		"sourceDevice":        dev,
		"profileCount":        summary.ProfileCount,
		"profileNames":        names,
	}
	if schemaVer >= 2 {
		inline["nodeCount"] = summary.NodeCount
		inline["templateCount"] = summary.TemplateCount
		inline["outputCount"] = summary.OutputCount
	}
	inlineRaw, err := json.Marshal(inline)
	if err != nil {
		return envelope.ParcelInput{}, func() {}, err
	}
	if len(inlineRaw) >= maxInlineSummaryBytes {
		inline["profileNames"] = []string{}
	}

	var gzBuf bytes.Buffer
	gzw, err := gzip.NewWriterLevel(&gzBuf, gzip.BestSpeed)
	if err != nil {
		return envelope.ParcelInput{}, func() {}, err
	}
	_, wErr := gzw.Write(rawBytes)
	cErr := gzw.Close()
	if wErr != nil {
		return envelope.ParcelInput{}, func() {}, wErr
	}
	if cErr != nil {
		return envelope.ParcelInput{}, func() {}, cErr
	}
	gzBytes := append([]byte(nil), gzBuf.Bytes()...)
	clear(gzBuf.Bytes())

	blob := envelope.BlobFromReader(
		syncRoleBundle,
		syncBlobName,
		syncBlobMIME,
		int64(len(gzBytes)),
		func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(gzBytes)), nil
		},
	)
	blob.Encoding = "gzip"
	cleanup := func() {
		clear(gzBytes)
	}
	return envelope.ParcelJSON(syncAppID, schemaStr, inline, blob), cleanup, nil
}

func extractManifestInt(in map[string]any, key string) int {
	if in == nil {
		return 0
	}
	switch v := in[key].(type) {
	case float64:
		if v > 0 {
			return int(v)
		}
	case int:
		if v > 0 {
			return v
		}
	case json.Number:
		if n, err := v.Int64(); err == nil && n > 0 {
			return int(n)
		}
	}
	return 0
}

func extractManifestProfileSummary(m envelope.Manifest) (count int, names []string, exportedAt, sourcePlatform, sourceDevice string, schemaVer, nodeCnt, tplCnt, outCnt int) {
	in := m.InlinePayload
	if in != nil {
		count = extractManifestInt(in, "profileCount")
		schemaVer = extractManifestInt(in, "bundleSchemaVersion")
		nodeCnt = extractManifestInt(in, "nodeCount")
		tplCnt = extractManifestInt(in, "templateCount")
		outCnt = extractManifestInt(in, "outputCount")
		if rawNames, ok := in["profileNames"].([]any); ok {
			for _, item := range rawNames {
				if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
					names = append(names, strings.TrimSpace(s))
				}
			}
		}
		if s, ok := in["exportedAt"].(string); ok {
			exportedAt = strings.TrimSpace(s)
		}
		if s, ok := in["sourcePlatform"].(string); ok {
			sourcePlatform = strings.TrimSpace(s)
		}
		if s, ok := in["sourceDevice"].(string); ok {
			sourceDevice = strings.TrimSpace(s)
		}
	}
	if sourcePlatform == "" {
		sourcePlatform = strings.TrimSpace(m.Sender.Platform)
	}
	if sourceDevice == "" {
		sourceDevice = strings.TrimSpace(m.Sender.Label)
	}
	if exportedAt == "" && m.CreatedAt > 0 {
		exportedAt = formatUnixISO(m.CreatedAt)
	}
	if names == nil {
		names = []string{}
	}
	return
}

func wipeStagingFile(path string) {
	if path == "" {
		return
	}
	_ = os.Remove(path)
}

func decodeReceivedConfigBoxParcel(p envelope.ReceivedParcel) (string, SyncReceivePreviewDTO, error) {
	defer func() {
		for _, b := range p.Blobs {
			wipeStagingFile(b.SafePath)
		}
	}()
	if p.Manifest.AppID != syncAppID {
		return "", SyncReceivePreviewDTO{}, envelope.NewError(envelope.ErrCodeManifestInvalid, false, 0, "应用标识不匹配", nil)
	}
	if p.Manifest.Schema != syncSchema && p.Manifest.Schema != syncSchemaV2 {
		return "", SyncReceivePreviewDTO{}, envelope.NewError(envelope.ErrCodeManifestInvalid, false, 0, "数据版本不兼容", nil)
	}
	if len(p.Blobs) == 0 {
		return "", SyncReceivePreviewDTO{}, envelope.NewError(envelope.ErrCodeManifestInvalid, false, 0, "同步数据包为空", nil)
	}
	targetBlob := p.Blobs[0]
	for _, b := range p.Blobs {
		if b.Descriptor.Role == syncRoleBundle {
			targetBlob = b
			break
		}
	}
	f, err := os.Open(targetBlob.SafePath)
	if err != nil {
		return "", SyncReceivePreviewDTO{}, envelope.WrapError(envelope.ErrCodeStorageIO, false, 0, "读取同步缓存失败", err)
	}
	defer f.Close()

	var reader io.Reader = f
	if targetBlob.Descriptor.Encoding == "gzip" || strings.HasSuffix(targetBlob.Descriptor.Name, ".gz") {
		gzr, gzErr := gzip.NewReader(f)
		if gzErr != nil {
			return "", SyncReceivePreviewDTO{}, envelope.WrapError(envelope.ErrCodeManifestInvalid, false, 0, "解压同步数据失败", gzErr)
		}
		defer gzr.Close()
		reader = gzr
	}
	raw, err := io.ReadAll(io.LimitReader(reader, maxDecompressedBundleBytes+1))
	if err != nil {
		return "", SyncReceivePreviewDTO{}, envelope.WrapError(envelope.ErrCodeManifestInvalid, false, 0, "读取同步数据失败", err)
	}
	if len(raw) > maxDecompressedBundleBytes {
		return "", SyncReceivePreviewDTO{}, envelope.NewError(envelope.ErrCodeManifestInvalid, false, 0, "同步数据超出大小限制", nil)
	}

	var parsed struct {
		SchemaVersion  int    `json:"schemaVersion"`
		ExportedAt     string `json:"exportedAt"`
		SourcePlatform string `json:"sourcePlatform"`
		SourceDevice   string `json:"sourceDevice"`
		Profiles       []struct {
			Meta struct {
				Name string `json:"name"`
			} `json:"meta"`
		} `json:"profiles"`
		Workspace *struct {
			Nodes     []json.RawMessage `json:"nodes"`
			Templates []json.RawMessage `json:"templates"`
			Outputs   []struct {
				Name string `json:"name"`
			} `json:"outputs"`
		} `json:"workspace"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", SyncReceivePreviewDTO{}, envelope.WrapError(envelope.ErrCodeManifestInvalid, false, 0, "解析同步配置失败", err)
	}
	if parsed.SchemaVersion < 1 || parsed.SchemaVersion > 2 {
		return "", SyncReceivePreviewDTO{}, envelope.NewError(envelope.ErrCodeUnsupportedVersion, false, 0, "同步数据版本不兼容", nil)
	}

	_, mNames, mExp, mPlat, mDev, _, mNodes, mTpls, mOuts := extractManifestProfileSummary(p.Manifest)
	names := make([]string, 0, len(parsed.Profiles))
	profileCount := len(parsed.Profiles)
	nodeCount := mNodes
	templateCount := mTpls
	outputCount := mOuts

	if parsed.Workspace != nil {
		nodeCount = len(parsed.Workspace.Nodes)
		templateCount = len(parsed.Workspace.Templates)
		outputCount = len(parsed.Workspace.Outputs)
		profileCount = outputCount
		for _, out := range parsed.Workspace.Outputs {
			if n := strings.TrimSpace(out.Name); n != "" {
				names = append(names, n)
			}
		}
	} else {
		for _, pr := range parsed.Profiles {
			if n := strings.TrimSpace(pr.Meta.Name); n != "" {
				names = append(names, n)
			}
		}
	}
	if len(names) == 0 {
		names = mNames
	}
	srcDev := strings.TrimSpace(parsed.SourceDevice)
	if srcDev == "" {
		srcDev = mDev
	}
	srcPlat := strings.TrimSpace(parsed.SourcePlatform)
	if srcPlat == "" {
		srcPlat = mPlat
	}
	expAt := strings.TrimSpace(parsed.ExportedAt)
	if expAt == "" {
		expAt = mExp
	}

	pv := SyncReceivePreviewDTO{
		SourceDevice:        srcDev,
		SourcePlatform:      srcPlat,
		ExportedAt:          expAt,
		ProfileCount:        profileCount,
		ProfileNames:        names,
		BundleSchemaVersion: parsed.SchemaVersion,
		NodeCount:           nodeCount,
		TemplateCount:       templateCount,
		OutputCount:         outputCount,
	}
	return string(raw), pv, nil
}

type syncDaemonServer struct {
	syncDir      string
	settingsPath string
	keyStore     *envelope.FileKeyStore

	outMu sync.Mutex
	outBW *bufio.Writer

	cliMu     sync.Mutex
	activeCli *client.Client
	activeKey string
	activeMod string

	watchMu      sync.Mutex
	watchCancel  context.CancelFunc
	watchDesired bool
	watchSeq     uint64

	flowMu sync.Mutex
	flows  map[string]*syncFlowEntry

	previewMu sync.Mutex
	previews  map[string]stagedBundleEntry

	rootCtx    context.Context
	rootCancel context.CancelFunc
}

func newSyncDaemonServer(syncDir string, out io.Writer) (*syncDaemonServer, error) {
	cleanDir := strings.TrimSpace(syncDir)
	if cleanDir == "" {
		cleanDir = filepath.Join(".", "BoxConfig", "sync")
	}
	if err := os.MkdirAll(cleanDir, 0o700); err != nil {
		return nil, err
	}
	ks, err := envelope.NewFileKeyStore(cleanDir)
	if err != nil {
		return nil, err
	}
	if lbl, _ := ks.GetLocalLabel(); strings.TrimSpace(lbl) == "" {
		_ = ks.SetLocalLabel(defaultSyncDeviceLabel())
	}
	rootCtx, rootCancel := context.WithCancel(context.Background())
	return &syncDaemonServer{
		syncDir:      cleanDir,
		settingsPath: filepath.Join(cleanDir, "relay_settings.json"),
		keyStore:     ks,
		outBW:        bufio.NewWriterSize(out, 32*1024),
		flows:        make(map[string]*syncFlowEntry),
		previews:     make(map[string]stagedBundleEntry),
		rootCtx:      rootCtx,
		rootCancel:   rootCancel,
	}, nil
}

func (s *syncDaemonServer) closeAll() {
	s.stopWatchInbox()
	s.rootCancel()
	s.cliMu.Lock()
	cli := s.activeCli
	s.activeCli = nil
	s.activeKey = ""
	s.cliMu.Unlock()
	if cli != nil {
		cli.Close()
	}
}

func (s *syncDaemonServer) writeJSONLine(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = s.outBW.Write(data)
	_ = s.outBW.WriteByte('\n')
	_ = s.outBW.Flush()
}

func (s *syncDaemonServer) emitEvent(eventName string, payload any) {
	s.writeJSONLine(map[string]any{
		"event": eventName,
		"data":  payload,
	})
}

func (s *syncDaemonServer) loadRelaySettings() relaySettingsDisk {
	raw, err := os.ReadFile(s.settingsPath)
	if err != nil {
		return relaySettingsDisk{Mode: "default"}
	}
	var st relaySettingsDisk
	if err := json.Unmarshal(raw, &st); err != nil {
		return relaySettingsDisk{Mode: "default"}
	}
	st.Mode = strings.ToLower(strings.TrimSpace(st.Mode))
	st.CustomRelayURI = strings.TrimSpace(st.CustomRelayURI)
	st.OfficialKeyHex = strings.TrimSpace(st.OfficialKeyHex)
	if st.Mode != "custom" || st.CustomRelayURI == "" {
		st.Mode = "default"
	}
	return st
}

func (s *syncDaemonServer) saveRelaySettings(st relaySettingsDisk) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.settingsPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return envelope.RenameWithRetry(tmp, s.settingsPath)
}

func (s *syncDaemonServer) resolveActiveRelay() (*envelope.RelayProfile, SyncRelayStatusDTO, error) {
	st := s.loadRelaySettings()
	_, unlocked := unsealOfficialRelayWithKeyHex(st.OfficialKeyHex)
	if strings.TrimSpace(os.Getenv("SYNCTOOL_DEFAULT_RELAY_URI")) != "" {
		unlocked = true
	}
	dto := SyncRelayStatusDTO{
		Mode:             st.Mode,
		HasCustom:        st.CustomRelayURI != "",
		OfficialUnlocked: unlocked,
	}
	if st.Mode == "custom" && st.CustomRelayURI != "" {
		prof, err := envelope.ParseRelayURI(st.CustomRelayURI)
		if err != nil {
			return nil, dto, err
		}
		return prof, dto, nil
	}
	dto.Mode = "default"
	prof, realUnlocked, err := defaultRelayProfileForKeyHex(st.OfficialKeyHex)
	dto.OfficialUnlocked = realUnlocked
	if err != nil {
		return nil, dto, err
	}
	return prof, dto, nil
}

func (s *syncDaemonServer) localLabel() string {
	if lbl, err := s.keyStore.GetLocalLabel(); err == nil && strings.TrimSpace(lbl) != "" {
		return strings.TrimSpace(lbl)
	}
	return defaultSyncDeviceLabel()
}

func (s *syncDaemonServer) getOrCreateClient() (*client.Client, string, error) {
	prof, dto, err := s.resolveActiveRelay()
	if err != nil {
		return nil, "", err
	}
	lbl := s.localLabel()
	cacheKey := dto.Mode + "|" + prof.Endpoint + "|" + prof.AccessKey + "|" + strings.Join(prof.SPKIPins, ",") + "|" + lbl

	s.cliMu.Lock()
	defer s.cliMu.Unlock()
	if s.activeCli != nil && s.activeKey == cacheKey {
		return s.activeCli, dto.Mode, nil
	}
	old := s.activeCli
	s.activeCli = nil
	s.activeKey = ""
	if old != nil {
		go old.Close()
	}
	cli, err := client.New(client.Config{
		AppID:       syncAppID,
		DeviceLabel: lbl,
		Platform:    syncPlatformName(),
		Relay:       prof,
		KeyStore:    s.keyStore,
		TempDir:     filepath.Join(s.syncDir, "tmp"),
	})
	if err != nil {
		return nil, "", err
	}
	s.activeCli = cli
	s.activeKey = cacheKey
	s.activeMod = dto.Mode
	return cli, dto.Mode, nil
}

func (s *syncDaemonServer) evictClient() {
	s.cliMu.Lock()
	old := s.activeCli
	s.activeCli = nil
	s.activeKey = ""
	s.cliMu.Unlock()
	if old != nil {
		go old.Close()
	}
}

func (s *syncDaemonServer) newEphemeralClient(prof *envelope.RelayProfile) (*client.Client, error) {
	return client.New(client.Config{
		AppID:       syncAppID,
		DeviceLabel: s.localLabel(),
		Platform:    syncPlatformName(),
		Relay:       prof,
		KeyStore:    s.keyStore,
		TempDir:     filepath.Join(s.syncDir, "tmp-ephem-"+newRandomHexID(6)),
	})
}

func (s *syncDaemonServer) stagePreview(pv SyncReceivePreviewDTO, bundleJSON string) SyncReceivePreviewDTO {
	id := newRandomHexID(12)
	pv.PreviewID = id
	s.previewMu.Lock()
	for len(s.previews) >= maxStagedPreviews {
		var oldestID string
		var oldestAt time.Time
		for k, v := range s.previews {
			if oldestID == "" || v.createdAt.Before(oldestAt) {
				oldestID = k
				oldestAt = v.createdAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(s.previews, oldestID)
	}
	s.previews[id] = stagedBundleEntry{
		preview:    pv,
		bundleJSON: bundleJSON,
		createdAt:  time.Now(),
	}
	s.previewMu.Unlock()
	return pv
}

func (s *syncDaemonServer) takePreview(previewID string) (string, bool) {
	id := strings.TrimSpace(previewID)
	if id == "" {
		return "", false
	}
	s.previewMu.Lock()
	entry, ok := s.previews[id]
	if ok {
		delete(s.previews, id)
	}
	s.previewMu.Unlock()
	return entry.bundleJSON, ok
}

func (s *syncDaemonServer) registerFlow(purpose, role string, mode int, cancel context.CancelFunc) *syncFlowEntry {
	id := newRandomHexID(12)
	entry := &syncFlowEntry{
		sessionID: id,
		status: SyncFlowStatusDTO{
			SessionID: id,
			Purpose:   purpose,
			Role:      role,
			Mode:      mode,
			State:     "waiting_peer",
		},
		createdAt:    time.Now(),
		cancel:       cancel,
		sasInputCh:   make(chan string, 1),
		sasConfirmCh: make(chan bool, 1),
		offerCh:      make(chan offerOutcome, 1),
	}

	s.flowMu.Lock()
	for len(s.flows) >= maxTrackedSyncFlows {
		var oldestID string
		var oldestAt time.Time
		for k, v := range s.flows {
			v.mu.Lock()
			term := isTerminalSyncState(v.status.State)
			at := v.createdAt
			v.mu.Unlock()
			if term && (oldestID == "" || at.Before(oldestAt)) {
				oldestID = k
				oldestAt = at
			}
		}
		if oldestID == "" {
			for k, v := range s.flows {
				if oldestID == "" || v.createdAt.Before(oldestAt) {
					oldestID = k
					oldestAt = v.createdAt
				}
			}
		}
		if oldestID == "" {
			break
		}
		if victim := s.flows[oldestID]; victim != nil && victim.cancel != nil {
			victim.cancel()
		}
		delete(s.flows, oldestID)
	}
	s.flows[id] = entry
	s.flowMu.Unlock()
	return entry
}

func (s *syncDaemonServer) getFlow(sessionID string) (*syncFlowEntry, bool) {
	s.flowMu.Lock()
	entry, ok := s.flows[strings.TrimSpace(sessionID)]
	s.flowMu.Unlock()
	return entry, ok
}

func (s *syncDaemonServer) updateFlow(entry *syncFlowEntry, mut func(st *SyncFlowStatusDTO) bool) {
	entry.mu.Lock()
	emit := mut(&entry.status)
	snap := entry.status
	if entry.status.PairedDevice != nil {
		cp := *entry.status.PairedDevice
		snap.PairedDevice = &cp
	}
	if entry.status.Preview != nil {
		cp := *entry.status.Preview
		cp.ProfileNames = append([]string(nil), entry.status.Preview.ProfileNames...)
		snap.Preview = &cp
	}
	entry.mu.Unlock()
	if emit {
		s.emitEvent("sync:flow_status", snap)
	}
}

func (s *syncDaemonServer) finishFlowError(entry *syncFlowEntry, flowCtx context.Context, err error) {
	entry.offerOnce.Do(func() {
		entry.offerCh <- offerOutcome{err: err}
	})
	s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
		if st.State == "cancelled" {
			return false
		}
		if flowCtx.Err() != nil || envelope.IsCode(err, envelope.ErrCodeCancelled) {
			st.State = "cancelled"
			st.Message = "已取消"
			return true
		}
		st.State = "error"
		st.Message = formatFriendlySyncError(err)
		return true
	})
}

func (s *syncDaemonServer) makeOfferReadyCallback(entry *syncFlowEntry) func(client.OfferReadyInfo) {
	return func(info client.OfferReadyInfo) {
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			st.PairURI = info.PairURI
			st.RoomCode = info.DisplayCode
			st.ExpiresAt = formatUnixISO(info.ExpiresAt)
			return true
		})
		entry.offerOnce.Do(func() {
			entry.offerCh <- offerOutcome{info: info}
		})
	}
}

func (s *syncDaemonServer) waitOfferReady(entry *syncFlowEntry) (client.OfferReadyInfo, error) {
	select {
	case out := <-entry.offerCh:
		if out.err != nil {
			return client.OfferReadyInfo{}, errors.New(formatFriendlySyncError(out.err))
		}
		return out.info, nil
	case <-time.After(20 * time.Second):
		if entry.cancel != nil {
			entry.cancel()
		}
		return client.OfferReadyInfo{}, errors.New("创建房间超时")
	case <-s.rootCtx.Done():
		return client.OfferReadyInfo{}, errors.New("已关闭")
	}
}

func (s *syncDaemonServer) makeInitiatorSASCallback(entry *syncFlowEntry, flowCtx context.Context) func() (string, error) {
	calls := 0
	return func() (string, error) {
		calls++
		rem := max(1, 4-calls)
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			if isTerminalSyncState(st.State) {
				return false
			}
			st.State = "awaiting_sas_input"
			st.SASAttemptsRemaining = rem
			if calls > 1 {
				st.Message = fmt.Sprintf("核验码不匹配，剩余 %d 次", rem)
			} else {
				st.Message = "请输入对端显示的 6 位核验码"
			}
			return true
		})
		select {
		case code := <-entry.sasInputCh:
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "transferring"
				st.Message = ""
				return true
			})
			return code, nil
		case <-flowCtx.Done():
			return "", flowCtx.Err()
		}
	}
}

func (s *syncDaemonServer) makeResponderSASConfirmCallback(entry *syncFlowEntry, flowCtx context.Context) func(string) error {
	return func(sas6 string) error {
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			if isTerminalSyncState(st.State) {
				return false
			}
			st.Mode = synccrypto.ModeCommitSAS
			st.State = "awaiting_sas_confirm"
			st.SAS = sas6
			st.Message = "请核对 6 位核验码"
			return true
		})
		select {
		case ok := <-entry.sasConfirmCh:
			if !ok {
				return errors.New("已拒绝核验")
			}
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "transferring"
				st.Message = ""
				return true
			})
			return nil
		case <-flowCtx.Done():
			return flowCtx.Err()
		}
	}
}

func (s *syncDaemonServer) makeProgressCallback(entry *syncFlowEntry) func(envelope.TransferEvent) {
	var (
		mu       sync.Mutex
		lastEmit time.Time
	)
	return func(ev envelope.TransferEvent) {
		now := time.Now()
		mu.Lock()
		due := lastEmit.IsZero() || now.Sub(lastEmit) >= 60*time.Millisecond
		if due {
			lastEmit = now
		}
		mu.Unlock()
		if !due && ev.BytesDone < ev.BytesTotal {
			return
		}
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			if isTerminalSyncState(st.State) {
				return false
			}
			st.State = "transferring"
			st.BytesDone = ev.BytesDone
			st.BytesTotal = ev.BytesTotal
			return true
		})
	}
}

func (s *syncDaemonServer) startWatchInbox() error {
	_, relayDTO, _ := s.resolveActiveRelay()
	if relayDTO.Mode == "default" && !relayDTO.OfficialUnlocked {
		return nil
	}
	cli, _, err := s.getOrCreateClient()
	if err != nil {
		return errors.New(formatFriendlySyncError(err))
	}
	s.watchMu.Lock()
	if s.watchCancel != nil {
		s.watchDesired = true
		s.watchMu.Unlock()
		return nil
	}
	s.watchDesired = true
	s.watchSeq++
	mySeq := s.watchSeq
	watchCtx, cancel := context.WithCancel(s.rootCtx)
	s.watchCancel = cancel
	s.watchMu.Unlock()

	go func() {
		regCtx, regCancel := context.WithTimeout(watchCtx, 12*time.Second)
		_ = cli.EnsureMailboxRegistered(regCtx)
		regCancel()

		_ = cli.WatchInbox(watchCtx, func(ev client.InboxWatchEvent) error {
			if watchCtx.Err() != nil {
				return context.Canceled
			}
			s.emitEvent("sync:inbox_updated", map[string]any{
				"itemId":     ev.ItemID,
				"totalBytes": ev.TotalBytes,
				"createdAt":  ev.CreatedAt,
				"expiresAt":  ev.ExpiresAt,
			})
			return nil
		})
		s.watchMu.Lock()
		if s.watchSeq == mySeq {
			s.watchCancel = nil
		}
		s.watchMu.Unlock()
	}()
	return nil
}

func (s *syncDaemonServer) stopWatchInbox() {
	s.watchMu.Lock()
	s.watchSeq++
	s.watchDesired = false
	cancel := s.watchCancel
	s.watchCancel = nil
	s.watchMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *syncDaemonServer) restartWatchIfDesired() {
	s.watchMu.Lock()
	desired := s.watchDesired
	cancel := s.watchCancel
	s.watchCancel = nil
	s.watchSeq++
	s.watchMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if desired {
		_ = s.startWatchInbox()
	}
}

func validatePairInputAndRelay(raw string) (clean string, offer *envelope.PairOffer, embProf *envelope.RelayProfile, hasRelay bool, err error) {
	clean = extractCleanPairInput(raw)
	if clean == "" {
		return "", nil, nil, false, errors.New("请输入房间码或配对链接")
	}
	if strings.HasPrefix(strings.ToLower(clean), "synctool://") {
		parsedOffer, pErr := envelope.ParsePairURI(clean)
		if pErr != nil {
			return "", nil, nil, false, errors.New(formatFriendlySyncError(pErr))
		}
		emb, has, rErr := client.ParseRelayFromPairURI(clean)
		if rErr != nil {
			return "", nil, nil, false, errors.New(formatFriendlySyncError(rErr))
		}
		return clean, parsedOffer, emb, has, nil
	}
	if _, nErr := synccrypto.NormalizeRoomID(clean); nErr != nil {
		return "", nil, nil, false, errors.New("房间码格式无效")
	}
	return clean, nil, nil, false, nil
}

func (s *syncDaemonServer) handleRPC(method string, params json.RawMessage) (any, error) {
	switch method {
	case "getOverview":
		_, relayDTO, _ := s.resolveActiveRelay()
		var localID string
		if cli, _, err := s.getOrCreateClient(); err == nil {
			localID, _, _, _, _ = cli.Identity()
		}
		cards, _ := s.keyStore.ListDevices()
		devices := make([]SyncPairedDeviceDTO, 0, len(cards))
		for _, c := range cards {
			if c.Revoked {
				continue
			}
			devices = append(devices, toPairedDeviceDTO(c))
		}
		sort.Slice(devices, func(i, j int) bool {
			return devices[i].PairedAt > devices[j].PairedAt
		})
		return SyncOverviewDTO{
			Relay:            relayDTO,
			LocalDeviceID:    localID,
			LocalDeviceLabel: s.localLabel(),
			PairedDevices:    devices,
		}, nil

	case "setRelayMode":
		var req struct {
			Mode      string `json:"mode"`
			CustomURI string `json:"customUri"`
		}
		if len(params) > 0 {
			if err := json.Unmarshal(params, &req); err != nil {
				return nil, errors.New("参数无效")
			}
		}
		cur := s.loadRelaySettings()
		mode := strings.ToLower(strings.TrimSpace(req.Mode))
		if mode == "custom" {
			clean := extractCleanRelayURI(req.CustomURI)
			if clean == "" {
				if cur.CustomRelayURI != "" && strings.TrimSpace(req.CustomURI) == "" {
					clean = cur.CustomRelayURI
				} else {
					return nil, errors.New("请粘贴完整的 synctool://relay 链接")
				}
			}
			if _, err := envelope.ParseRelayURI(clean); err != nil {
				return nil, errors.New(formatFriendlySyncError(err))
			}
			cur.Mode = "custom"
			cur.CustomRelayURI = clean
		} else {
			cur.Mode = "default"
		}
		if err := s.saveRelaySettings(cur); err != nil {
			return nil, errors.New("保存中继配置失败")
		}
		s.evictClient()
		s.restartWatchIfDesired()
		_, dto, _ := s.resolveActiveRelay()
		return dto, nil

	case "unlockOfficialRelay":
		var req struct {
			Code string `json:"code"`
		}
		if len(params) > 0 {
			if err := json.Unmarshal(params, &req); err != nil {
				return nil, errors.New("参数无效")
			}
		}
		keyHex, err := verifyOfficialUnlockCode(req.Code)
		if err != nil {
			return nil, err
		}
		cur := s.loadRelaySettings()
		cur.Mode = "default"
		cur.OfficialKeyHex = keyHex
		if err := s.saveRelaySettings(cur); err != nil {
			return nil, errors.New("保存中继配置失败")
		}
		s.evictClient()
		s.restartWatchIfDesired()
		_, dto, _ := s.resolveActiveRelay()
		return dto, nil

	case "setDeviceLabel":
		var req struct {
			Label string `json:"label"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		clean := truncateUTF8(req.Label, 36)
		if clean == "" {
			return nil, errors.New("设备名称不能为空")
		}
		if err := s.keyStore.SetLocalLabel(clean); err != nil {
			return nil, errors.New("保存设备名称失败")
		}
		s.evictClient()
		s.restartWatchIfDesired()
		return clean, nil

	case "pingRelay":
		var req struct {
			DraftURI string `json:"draftUri"`
		}
		if len(params) > 0 {
			_ = json.Unmarshal(params, &req)
		}
		ctx, cancel := context.WithTimeout(s.rootCtx, 15*time.Second)
		defer cancel()

		draft := strings.TrimSpace(req.DraftURI)
		if draft != "" {
			clean := extractCleanRelayURI(draft)
			if clean == "" {
				return nil, errors.New("中继链接格式无效")
			}
			prof, err := envelope.ParseRelayURI(clean)
			if err != nil {
				return nil, errors.New(formatFriendlySyncError(err))
			}
			ephem, err := s.newEphemeralClient(prof)
			if err != nil {
				return nil, errors.New(formatFriendlySyncError(err))
			}
			defer ephem.Close()
			res, err := ephem.Ping(ctx)
			if err != nil {
				return nil, errors.New(formatFriendlySyncError(err))
			}
			return SyncPingInfoDTO{Ok: true, LatencyMs: max(1, res.RTTMs)}, nil
		}

		cli, _, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		res, err := cli.Ping(ctx)
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		_ = cli.EnsureMailboxRegistered(ctx)
		return SyncPingInfoDTO{Ok: true, LatencyMs: max(1, res.RTTMs)}, nil

	case "listInbox":
		_, relayDTO, _ := s.resolveActiveRelay()
		if relayDTO.Mode == "default" && !relayDTO.OfficialUnlocked {
			return []SyncInboxItemDTO{}, nil
		}
		cli, _, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		ctx, cancel := context.WithTimeout(s.rootCtx, 20*time.Second)
		defer cancel()
		_ = cli.EnsureMailboxRegistered(ctx)
		previews, err := cli.ListInbox(ctx, syncAppID)
		if err != nil {
			if envelope.IsCode(err, envelope.ErrCodeSpoolDisabled) {
				return []SyncInboxItemDTO{}, nil
			}
			return nil, errors.New(formatFriendlySyncError(err))
		}
		out := make([]SyncInboxItemDTO, 0, len(previews))
		for _, pv := range previews {
			cnt, names, expAt, plat, dev, schemaVer, nodeCnt, tplCnt, outCnt := extractManifestProfileSummary(pv.Manifest)
			senderLbl := strings.TrimSpace(pv.Manifest.Sender.Label)
			senderPlat := strings.TrimSpace(pv.Manifest.Sender.Platform)
			if card, _ := s.keyStore.GetDevice(pv.Manifest.Sender.DeviceID); card != nil && !card.Revoked {
				if strings.TrimSpace(card.Label) != "" {
					senderLbl = strings.TrimSpace(card.Label)
				}
				if strings.TrimSpace(card.Platform) != "" {
					senderPlat = strings.TrimSpace(card.Platform)
				}
			}
			if senderLbl == "" {
				senderLbl = dev
			}
			if senderPlat == "" {
				senderPlat = plat
			}
			out = append(out, SyncInboxItemDTO{
				ItemID:              pv.ItemID,
				MsgID:               pv.Manifest.MsgID,
				SenderDeviceID:      pv.Manifest.Sender.DeviceID,
				SenderLabel:         senderLbl,
				SenderPlatform:      senderPlat,
				CreatedAt:           pv.CreatedAt,
				ExpiresAt:           pv.ExpiresAt,
				TotalBytes:          pv.TotalBytes,
				ProfileCount:        cnt,
				ProfileNames:        names,
				ExportedAt:          expAt,
				BundleSchemaVersion: schemaVer,
				NodeCount:           nodeCnt,
				TemplateCount:       tplCnt,
				OutputCount:         outCnt,
			})
		}
		return out, nil

	case "startWatchInbox":
		if err := s.startWatchInbox(); err != nil {
			return nil, err
		}
		return true, nil

	case "stopWatchInbox":
		s.stopWatchInbox()
		return true, nil

	case "fetchInboxBundle":
		var req struct {
			ItemID string `json:"itemId"`
		}
		if err := json.Unmarshal(params, &req); err != nil || strings.TrimSpace(req.ItemID) == "" {
			return nil, errors.New("同步项无效")
		}
		cli, _, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		ctx, cancel := context.WithTimeout(s.rootCtx, 90*time.Second)
		defer cancel()
		var bundleJSON string
		_, err = cli.FetchParcel(ctx, strings.TrimSpace(req.ItemID), func(p envelope.ReceivedParcel) error {
			rawJSON, _, decErr := decodeReceivedConfigBoxParcel(p)
			if decErr != nil {
				return decErr
			}
			bundleJSON = rawJSON
			return nil
		}, client.ReceiveOptions{AppID: syncAppID})
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		return map[string]string{"bundleJson": bundleJSON}, nil

	case "dismissInboxItem":
		var req struct {
			ItemID string `json:"itemId"`
		}
		if err := json.Unmarshal(params, &req); err != nil || strings.TrimSpace(req.ItemID) == "" {
			return nil, errors.New("同步项无效")
		}
		cli, _, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		ctx, cancel := context.WithTimeout(s.rootCtx, 30*time.Second)
		defer cancel()
		_, err = cli.FetchParcel(ctx, strings.TrimSpace(req.ItemID), func(p envelope.ReceivedParcel) error {
			for _, b := range p.Blobs {
				wipeStagingFile(b.SafePath)
			}
			return nil
		}, client.ReceiveOptions{})
		if err != nil && !envelope.IsCode(err, envelope.ErrCodeNotFound) {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		return true, nil

	case "revokeDevice":
		var req struct {
			DeviceID string `json:"deviceId"`
		}
		if err := json.Unmarshal(params, &req); err != nil || strings.TrimSpace(req.DeviceID) == "" {
			return nil, errors.New("设备 ID 无效")
		}
		targetID := strings.TrimSpace(req.DeviceID)
		cli, _, err := s.getOrCreateClient()
		if err != nil {
			_ = s.keyStore.DeleteDevice(targetID)
			return true, nil
		}
		ctx, cancel := context.WithTimeout(s.rootCtx, 15*time.Second)
		defer cancel()
		if rErr := cli.RevokeDevice(ctx, targetID); rErr != nil {
			// RevokeDevice Phase 1 already marked Revoked=true locally; remove local entry if offline.
			_ = s.keyStore.DeleteDevice(targetID)
		}
		return true, nil

	case "sendToDevice":
		var req struct {
			DeviceID     string            `json:"deviceId"`
			DeliveryMode string            `json:"deliveryMode"`
			BundleJSON   string            `json:"bundleJson"`
			Summary      SyncBundleSummary `json:"summary"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		cli, relayMode, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		parcel, cleanup, err := buildConfigBoxParcel(req.BundleJSON, req.Summary, s.localLabel())
		if err != nil {
			return nil, err
		}
		mode := strings.ToLower(strings.TrimSpace(req.DeliveryMode))
		if mode == "" {
			mode = "auto"
		}
		targetID := strings.TrimSpace(req.DeviceID)
		if mode != "pipe" {
			defer cleanup()
			ctx, cancel := context.WithTimeout(s.rootCtx, 90*time.Second)
			defer cancel()
			res, sendErr := cli.SendToDevice(ctx, targetID, parcel, client.SendOptions{
				DeliveryMode: mode,
			})
			if sendErr != nil {
				if envelope.SuggestPipeMode(sendErr) {
					return SyncDirectSendResultDTO{
						Status:  "suggest_pipe",
						Message: formatFriendlySyncError(sendErr),
					}, nil
				}
				return nil, errors.New(formatFriendlySyncError(sendErr))
			}
			return SyncDirectSendResultDTO{
				Status:    "sent_spool",
				MsgID:     res.MsgID,
				ExpiresAt: formatUnixISO(res.ExpiresAt),
				Message:   "已推送",
			}, nil
		}

		flowCtx, cancelFlow := context.WithTimeout(s.rootCtx, time.Duration(defaultSyncFlowTTLSec+30)*time.Second)
		entry := s.registerFlow("direct", "initiator", synccrypto.ModeDirect, cancelFlow)
		go func() {
			defer cleanup()
			defer cancelFlow()
			_, sendErr := cli.SendToDevice(flowCtx, targetID, parcel, client.SendOptions{
				DeliveryMode: "pipe",
				TTLSec:       defaultSyncFlowTTLSec,
				IncludeRelay: relayMode == "custom",
				OnOfferReady: s.makeOfferReadyCallback(entry),
				OnProgress:   s.makeProgressCallback(entry),
			})
			if sendErr != nil {
				s.finishFlowError(entry, flowCtx, sendErr)
				return
			}
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "completed"
				st.Message = "发送完成"
				return true
			})
		}()
		offer, err := s.waitOfferReady(entry)
		if err != nil {
			return nil, err
		}
		return SyncDirectSendResultDTO{
			Status:    "pipe_offer_ready",
			SessionID: entry.sessionID,
			PairURI:   offer.PairURI,
			RoomCode:  offer.DisplayCode,
			ExpiresAt: formatUnixISO(offer.ExpiresAt),
			Message:   "直传已就绪",
		}, nil

	case "startPair":
		var req struct {
			Mode         int  `json:"mode"`
			IncludeRelay bool `json:"includeRelay"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		if req.Mode != synccrypto.ModeQROOB && req.Mode != synccrypto.ModeCommitSAS {
			req.Mode = synccrypto.ModeQROOB
		}
		cli, relayMode, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		flowCtx, cancelFlow := context.WithTimeout(s.rootCtx, time.Duration(defaultSyncFlowTTLSec+30)*time.Second)
		entry := s.registerFlow("pair", "initiator", req.Mode, cancelFlow)
		lbl := s.localLabel()
		incRelay := req.IncludeRelay && relayMode == "custom"

		go func() {
			defer cancelFlow()
			_ = cli.EnsureMailboxRegistered(flowCtx)
			card, bindErr := cli.StartDeviceBind(flowCtx, client.PairOptions{
				Mode:         req.Mode,
				Label:        lbl,
				IncludeRelay: incRelay,
				TTLSec:       defaultSyncFlowTTLSec,
				OnOfferReady: s.makeOfferReadyCallback(entry),
				OnSASInput:   s.makeInitiatorSASCallback(entry, flowCtx),
			})
			if bindErr != nil {
				s.finishFlowError(entry, flowCtx, bindErr)
				return
			}
			pd := toPairedDeviceDTO(*card)
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "completed"
				st.PairedDevice = &pd
				st.Message = "配对完成"
				return true
			})
		}()

		offer, err := s.waitOfferReady(entry)
		if err != nil {
			return nil, err
		}
		return SyncFlowSessionDTO{
			SessionID: entry.sessionID,
			Purpose:   "pair",
			Role:      "initiator",
			Mode:      req.Mode,
			State:     "waiting_peer",
			PairURI:   offer.PairURI,
			RoomCode:  offer.DisplayCode,
			ExpiresAt: formatUnixISO(offer.ExpiresAt),
		}, nil

	case "acceptPair":
		var req struct {
			CodeOrURI string `json:"codeOrUri"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		clean, offer, embProf, hasRelay, err := validatePairInputAndRelay(req.CodeOrURI)
		if err != nil {
			return nil, err
		}
		if offer != nil && (offer.Purpose == "oneshot" || offer.Purpose == "direct") {
			return s.startReceiveFlow(clean, embProf, hasRelay)
		}
		return s.startAcceptPairFlow(clean, embProf, hasRelay)

	case "startOneShotSend":
		var req struct {
			Mode         int               `json:"mode"`
			IncludeRelay bool              `json:"includeRelay"`
			BundleJSON   string            `json:"bundleJson"`
			Summary      SyncBundleSummary `json:"summary"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		if req.Mode != synccrypto.ModeQROOB && req.Mode != synccrypto.ModeCommitSAS {
			req.Mode = synccrypto.ModeQROOB
		}
		cli, relayMode, err := s.getOrCreateClient()
		if err != nil {
			return nil, errors.New(formatFriendlySyncError(err))
		}
		lbl := s.localLabel()
		parcel, cleanup, err := buildConfigBoxParcel(req.BundleJSON, req.Summary, lbl)
		if err != nil {
			return nil, err
		}
		incRelay := req.IncludeRelay && relayMode == "custom"
		flowCtx, cancelFlow := context.WithTimeout(s.rootCtx, time.Duration(defaultSyncFlowTTLSec+60)*time.Second)
		entry := s.registerFlow("oneshot", "initiator", req.Mode, cancelFlow)

		go func() {
			defer cleanup()
			defer cancelFlow()
			_, sendErr := cli.StartOneShotSend(flowCtx, parcel, client.PairOptions{
				Mode:         req.Mode,
				Label:        lbl,
				IncludeRelay: incRelay,
				TTLSec:       defaultSyncFlowTTLSec,
				OnOfferReady: s.makeOfferReadyCallback(entry),
				OnSASInput:   s.makeInitiatorSASCallback(entry, flowCtx),
				OnProgress:   s.makeProgressCallback(entry),
			})
			if sendErr != nil {
				s.finishFlowError(entry, flowCtx, sendErr)
				return
			}
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "completed"
				st.Message = "发送完成"
				return true
			})
		}()

		offer, err := s.waitOfferReady(entry)
		if err != nil {
			return nil, err
		}
		return SyncFlowSessionDTO{
			SessionID: entry.sessionID,
			Purpose:   "oneshot",
			Role:      "initiator",
			Mode:      req.Mode,
			State:     "waiting_peer",
			PairURI:   offer.PairURI,
			RoomCode:  offer.DisplayCode,
			ExpiresAt: formatUnixISO(offer.ExpiresAt),
		}, nil

	case "startReceive":
		var req struct {
			CodeOrURI string `json:"codeOrUri"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		clean, offer, embProf, hasRelay, err := validatePairInputAndRelay(req.CodeOrURI)
		if err != nil {
			return nil, err
		}
		if offer != nil && offer.Purpose == "pair" {
			return s.startAcceptPairFlow(clean, embProf, hasRelay)
		}
		return s.startReceiveFlow(clean, embProf, hasRelay)

	case "takePreviewBundle":
		var req struct {
			PreviewID string `json:"previewId"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		bundleJSON, ok := s.takePreview(req.PreviewID)
		if !ok {
			return nil, errors.New("接收缓存已失效，请重新接收")
		}
		return map[string]string{"bundleJson": bundleJSON}, nil

	case "discardPreview":
		var req struct {
			PreviewID string `json:"previewId"`
		}
		if err := json.Unmarshal(params, &req); err == nil {
			_, _ = s.takePreview(req.PreviewID)
		}
		return true, nil

	case "getFlowStatus":
		var req struct {
			SessionID string `json:"sessionId"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		entry, ok := s.getFlow(req.SessionID)
		if !ok {
			return nil, errors.New("会话不存在")
		}
		entry.mu.Lock()
		snap := entry.status
		entry.mu.Unlock()
		return snap, nil

	case "submitSas":
		var req struct {
			SessionID string `json:"sessionId"`
			SasCode   string `json:"sasCode"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		entry, ok := s.getFlow(req.SessionID)
		if !ok {
			return nil, errors.New("会话不存在")
		}
		code := strings.TrimSpace(req.SasCode)
		if len(code) != 6 {
			return nil, errors.New("请输入 6 位数字核验码")
		}
		select {
		case entry.sasInputCh <- code:
		default:
		}
		return true, nil

	case "confirmSas":
		var req struct {
			SessionID string `json:"sessionId"`
			Approved  bool   `json:"approved"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		entry, ok := s.getFlow(req.SessionID)
		if !ok {
			return nil, errors.New("会话不存在")
		}
		select {
		case entry.sasConfirmCh <- req.Approved:
		default:
		}
		return true, nil

	case "cancelFlow":
		var req struct {
			SessionID string `json:"sessionId"`
		}
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, errors.New("参数无效")
		}
		if entry, ok := s.getFlow(req.SessionID); ok {
			s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
				if isTerminalSyncState(st.State) {
					return false
				}
				st.State = "cancelled"
				st.Message = "已取消"
				return true
			})
			if entry.cancel != nil {
				entry.cancel()
			}
		}
		return true, nil

	default:
		return nil, fmt.Errorf("未知同步指令: %s", method)
	}
}

func (s *syncDaemonServer) startAcceptPairFlow(clean string, embProf *envelope.RelayProfile, hasRelay bool) (SyncFlowSessionDTO, error) {
	var (
		cli        *client.Client
		closeEphem bool
		err        error
	)
	if hasRelay && embProf != nil {
		cli, err = s.newEphemeralClient(embProf)
		if err != nil {
			return SyncFlowSessionDTO{}, errors.New(formatFriendlySyncError(err))
		}
		closeEphem = true
	} else {
		cli, _, err = s.getOrCreateClient()
		if err != nil {
			return SyncFlowSessionDTO{}, errors.New(formatFriendlySyncError(err))
		}
	}

	flowCtx, cancelFlow := context.WithTimeout(s.rootCtx, time.Duration(defaultSyncFlowTTLSec+30)*time.Second)
	entry := s.registerFlow("pair", "responder", 0, cancelFlow)
	lbl := s.localLabel()

	go func() {
		defer cancelFlow()
		if closeEphem {
			defer cli.Close()
		}
		_ = cli.EnsureMailboxRegistered(flowCtx)
		card, bindErr := cli.AcceptDeviceBind(flowCtx, clean, client.PairOptions{
			Label:        lbl,
			OnSASConfirm: s.makeResponderSASConfirmCallback(entry, flowCtx),
		})
		if bindErr != nil {
			s.finishFlowError(entry, flowCtx, bindErr)
			return
		}
		if hasRelay && embProf != nil {
			var sb strings.Builder
			sb.WriteString("synctool://relay?v=1&u=")
			sb.WriteString(url.QueryEscape(embProf.Endpoint))
			if len(embProf.SPKIPins) > 0 {
				sb.WriteString("&pin=")
				sb.WriteString(strings.Join(embProf.SPKIPins, ","))
			}
			sb.WriteString("#k=")
			sb.WriteString(embProf.AccessKey)
			_ = s.saveRelaySettings(relaySettingsDisk{
				Mode:           "custom",
				CustomRelayURI: sb.String(),
			})
			s.evictClient()
			s.restartWatchIfDesired()
		}
		pd := toPairedDeviceDTO(*card)
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			if isTerminalSyncState(st.State) {
				return false
			}
			st.State = "completed"
			st.PairedDevice = &pd
			st.Message = "配对完成"
			return true
		})
	}()

	return SyncFlowSessionDTO{
		SessionID: entry.sessionID,
		Purpose:   "pair",
		Role:      "responder",
		State:     "waiting_peer",
	}, nil
}

func (s *syncDaemonServer) startReceiveFlow(clean string, embProf *envelope.RelayProfile, hasRelay bool) (SyncFlowSessionDTO, error) {
	var (
		cli        *client.Client
		closeEphem bool
		err        error
	)
	if hasRelay && embProf != nil {
		cli, err = s.newEphemeralClient(embProf)
		if err != nil {
			return SyncFlowSessionDTO{}, errors.New(formatFriendlySyncError(err))
		}
		closeEphem = true
	} else {
		cli, _, err = s.getOrCreateClient()
		if err != nil {
			return SyncFlowSessionDTO{}, errors.New(formatFriendlySyncError(err))
		}
	}

	flowCtx, cancelFlow := context.WithTimeout(s.rootCtx, time.Duration(defaultSyncFlowTTLSec+60)*time.Second)
	entry := s.registerFlow("receive", "responder", 0, cancelFlow)

	go func() {
		defer cancelFlow()
		if closeEphem {
			defer cli.Close()
		}
		var staged *SyncReceivePreviewDTO
		_, recvErr := cli.ReceiveFromRoom(flowCtx, clean, func(p envelope.ReceivedParcel) error {
			bundleJSON, pv, decErr := decodeReceivedConfigBoxParcel(p)
			if decErr != nil {
				return decErr
			}
			saved := s.stagePreview(pv, bundleJSON)
			staged = &saved
			return nil
		}, client.ReceiveOptions{
			AppID:        syncAppID,
			OnSASConfirm: s.makeResponderSASConfirmCallback(entry, flowCtx),
			OnProgress:   s.makeProgressCallback(entry),
		})
		if recvErr != nil {
			if staged != nil && staged.PreviewID != "" {
				_, _ = s.takePreview(staged.PreviewID)
			}
			s.finishFlowError(entry, flowCtx, recvErr)
			return
		}
		s.updateFlow(entry, func(st *SyncFlowStatusDTO) bool {
			if isTerminalSyncState(st.State) {
				return false
			}
			st.State = "ready_preview"
			st.Preview = staged
			st.Message = "接收就绪"
			return true
		})
	}()

	return SyncFlowSessionDTO{
		SessionID: entry.sessionID,
		Purpose:   "receive",
		Role:      "responder",
		State:     "waiting_peer",
	}, nil
}

type syncRPCRequest struct {
	ID     uint64          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type syncRPCResponse struct {
	ID     uint64 `json:"id"`
	Ok     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

func runSyncDaemon(syncDir string, in io.Reader, out io.Writer) error {
	srv, err := newSyncDaemonServer(syncDir, out)
	if err != nil {
		return err
	}
	defer srv.closeAll()

	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 32*1024*1024)
	var wg sync.WaitGroup
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req syncRPCRequest
		if err := json.Unmarshal(line, &req); err != nil {
			continue
		}
		wg.Add(1)
		go func(r syncRPCRequest) {
			defer wg.Done()
			res, rErr := srv.handleRPC(r.Method, r.Params)
			if rErr != nil {
				st := srv.loadRelaySettings()
				srv.writeJSONLine(syncRPCResponse{
					ID:    r.ID,
					Ok:    false,
					Error: redactSyncTextWithKey(rErr.Error(), st.OfficialKeyHex),
				})
				return
			}
			srv.writeJSONLine(syncRPCResponse{
				ID:     r.ID,
				Ok:     true,
				Result: res,
			})
		}(req)
	}
	wg.Wait()
	return scanner.Err()
}
