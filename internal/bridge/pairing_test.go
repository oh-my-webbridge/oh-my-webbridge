package bridge

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/oh-my-webbridge/oh-my-webbridge/internal/config"
)

const extensionOrigin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
const rogueExtensionOrigin = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

func pairingServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	s := New(config.Config{Token: strings.Repeat("b", 64), Dir: t.TempDir()})
	server := httptest.NewServer(s.Handler())
	t.Cleanup(server.Close)
	t.Cleanup(s.Hub.Close)
	return s, server
}

func pairingCall(t *testing.T, server *httptest.Server, method, path, body, token, origin string, out any) int {
	t.Helper()
	req, err := http.NewRequest(method, server.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil && strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") {
		if err = json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	return res.StatusCode
}

func TestPairingCodeHandsOutTheTokenOnce(t *testing.T) {
	s, server := pairingServer(t)
	var started struct {
		Code    string `json:"code"`
		Expires int    `json:"expires_in_seconds"`
	}
	if code := pairingCall(t, server, "POST", "/pairing", "", s.Config.Token, "", &started); code != 200 {
		t.Fatalf("start pairing: HTTP %d", code)
	}
	if len(started.Code) != 6 || started.Expires != 300 {
		t.Fatalf("unexpected pairing code %+v", started)
	}
	wrong := "000000"
	if started.Code == wrong {
		wrong = "111111"
	}
	if code := pairingCall(t, server, "POST", "/pair", `{"code":"`+wrong+`"}`, "", extensionOrigin, nil); code != 401 {
		t.Fatalf("wrong code: HTTP %d", code)
	}
	var state PairingState
	pairingCall(t, server, "GET", "/pairing", "", s.Config.Token, "", &state)
	if state.State != "pending" {
		t.Fatalf("state after a wrong guess: %+v", state)
	}
	var paired struct {
		Token string `json:"token"`
	}
	if code := pairingCall(t, server, "POST", "/pair", `{"code":"`+started.Code+`"}`, "", extensionOrigin, &paired); code != 200 || paired.Token != s.Config.Token {
		t.Fatalf("redeem: HTTP %d, token %q", code, paired.Token)
	}
	if code := pairingCall(t, server, "POST", "/pair", `{"code":"`+started.Code+`"}`, "", extensionOrigin, nil); code != 401 {
		t.Fatalf("second redeem: HTTP %d", code)
	}
	pairingCall(t, server, "GET", "/pairing", "", s.Config.Token, "", &state)
	if state.State != "paired" || state.Browser != Chrome {
		t.Fatalf("state after pairing: %+v", state)
	}
}

func TestPairingEndpointsRequireTheirCallers(t *testing.T) {
	s, server := pairingServer(t)
	cases := []struct {
		method, path, token, origin string
		status                      int
	}{
		{"GET", "/ping", "", extensionOrigin, 200},
		{"GET", "/ping", "", "moz-extension://12345678-1234-1234-1234-123456789abc", 200},
		{"GET", "/ping", "", "", 200},
		{"GET", "/ping", "", "https://evil.test", 403},
		{"POST", "/pair", "", "", 403},
		{"POST", "/pair", "", "https://evil.test", 403},
		{"POST", "/pairing", "", "", 401},
		{"POST", "/pairing", s.Config.Token, extensionOrigin, 403},
		{"GET", "/pairing", "", "", 401},
		{"GET", "/skills", s.Config.Token, extensionOrigin, 200},
		{"GET", "/skills", "", extensionOrigin, 401},
		{"POST", "/skills", s.Config.Token, extensionOrigin, 501},
		{"POST", "/skills", "", extensionOrigin, 401},
		{"GET", "/skills", s.Config.Token, "https://example.test", 403},
	}
	for _, tc := range cases {
		if code := pairingCall(t, server, tc.method, tc.path, `{"code":"123456"}`, tc.token, tc.origin, nil); code != tc.status {
			t.Errorf("%s %s origin %q: got %d want %d", tc.method, tc.path, tc.origin, code, tc.status)
		}
	}
}

func TestPairingCodeStopsAfterRepeatedGuessesOrExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	p := pairing{now: func() time.Time { return now }}
	channel, err := LoadChannel(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	code, _, _, err := p.start(channel.private)
	if err != nil {
		t.Fatal(err)
	}
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	for range pairingAttempts {
		if p.redeem(wrong, Chrome, "", nil) == nil {
			t.Fatal("accepted a wrong code")
		}
	}
	if p.redeem(code, Chrome, "", nil) == nil || p.state().State != "expired" || p.discovery() != nil {
		t.Fatalf("pairing still active after %d wrong guesses", pairingAttempts)
	}
	code, _, _, err = p.start(nil)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(pairingTTL)
	if p.redeem(code, Chrome, "", nil) == nil || p.state().State != "expired" {
		t.Fatal("code still works after it expired")
	}
}

func TestPairingManualCompletionKeepsSessionIdentity(t *testing.T) {
	p := pairing{now: time.Now}
	code, sid, _, err := p.start(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.redeem(code, Firefox, "", nil); err != nil {
		t.Fatal(err)
	}
	if state := p.state(); state.State != "paired" || state.SID != sid || p.discovery() != nil {
		t.Fatalf("manual completion: %+v", state)
	}
}

func TestCodeOnlyPairingSkipsDiscoveryAndWaitsForStorage(t *testing.T) {
	s, server := pairingServer(t)
	channel, err := LoadChannel(s.Config.Dir)
	if err != nil {
		t.Fatal(err)
	}
	s.Channel = channel
	var started struct {
		Code      string `json:"code"`
		LaunchURL string `json:"launch_url"`
	}
	if code := pairingCall(t, server, "POST", "/pairing?mode=code", "", s.Config.Token, "", &started); code != 200 {
		t.Fatalf("start: HTTP %d", code)
	}
	if len(started.Code) != 6 || started.LaunchURL != "" || s.pairing.discovery() != nil {
		t.Fatal("expected only a manual code")
	}
	client, err := LoadChannel(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	body := `{"code":"` + started.Code + `","key":"` + client.Public() + `"}`
	path := channel.path
	channel.path = filepath.Join(s.Config.Dir, "missing", channelFile)
	if code := pairingCall(t, server, "POST", "/pair", body, "", extensionOrigin, nil); code != 500 {
		t.Fatalf("save failed: HTTP %d", code)
	}
	if channel.enrolled(Chrome, client.Public()) || s.pairing.state().State != "pending" {
		t.Fatal("failed enrollment marked the browser paired")
	}
	channel.path = path
	if code := pairingCall(t, server, "POST", "/pair", body, "", extensionOrigin, nil); code != 200 {
		t.Fatalf("retry: HTTP %d", code)
	}
}

func TestPairV1ReplacesChangedProposalsAndReleasesSlots(t *testing.T) {
	now := time.Now()
	p := pairing{now: func() time.Time { return now }}
	channel, err := LoadChannel(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, sid, _, err := p.start(channel.private)
	if err != nil {
		t.Fatal(err)
	}
	key := func() string {
		k, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		return b64.EncodeToString(k.PublicKey().Bytes())
	}
	propose := func(eph, static string) string {
		id, _, err := p.propose(sid, extensionOrigin, Chrome, eph, static, Version)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	eph, static := key(), key()
	id := propose(eph, static)
	if propose(eph, static) != id {
		t.Fatal("identical proposal changed id")
	}
	next := propose(key(), static)
	if next == id || len(p.proposals) != 1 {
		t.Fatalf("changed agreement must replace the pending proposal: %+v", p.state())
	}
	for range pairV1MaxProposals - 1 {
		propose(key(), key())
	}
	if _, _, err := p.propose(sid, extensionOrigin, Chrome, key(), key(), Version); err != errPairTooManyCandidates {
		t.Fatalf("extra proposal: %v", err)
	}
	if err := p.approve(sid, next, true); err != nil {
		t.Fatal(err)
	}
	if err := p.approve(sid, next, false); err == nil {
		t.Fatal("rejected request accepted")
	}
	propose(key(), key())
	if len(p.proposals) != pairV1MaxProposals {
		t.Fatalf("rejected proposals still held: %d", len(p.proposals))
	}
	now = now.Add(pairingTTL)
	if p.state().State != "expired" || p.discovery() != nil || len(p.proposals) != 0 || p.ephemeral != nil {
		t.Fatal("expired session still retained")
	}
}

func TestPairV1HandshakeCollisionAndOneTimeClaim(t *testing.T) {
	s, server := pairingServer(t)
	var err error
	if s.Channel, err = LoadChannel(s.Config.Dir); err != nil {
		t.Fatal(err)
	}

	// Start Pair v1 + fallback session.
	var started struct {
		Code      string `json:"code"`
		SID       string `json:"sid"`
		LaunchURL string `json:"launch_url"`
	}
	if code := pairingCall(t, server, "POST", "/pairing", "", s.Config.Token, "", &started); code != 200 {
		t.Fatalf("POST /pairing: HTTP %d", code)
	}
	if started.SID == "" || started.LaunchURL != server.URL+"/pair/launch?sid="+started.SID {
		t.Fatalf("unexpected start response: %+v", started)
	}

	// Discovery on GET /ping omits token and exposes ephemeral + static public keys.
	var ping struct {
		Pairing *PairDiscovery `json:"pairing"`
	}
	if code := pairingCall(t, server, "GET", "/ping", "", "", extensionOrigin, &ping); code != 200 || ping.Pairing == nil {
		t.Fatalf("GET /ping discovery: HTTP %d, %+v", code, ping)
	}
	if ping.Pairing.SID != started.SID || ping.Pairing.DaemonStatic != s.Channel.Public() {
		t.Fatalf("unexpected discovery: %+v", ping.Pairing)
	}

	// /pair/launch refuses web origins and serves CSP-hardened HTML without Origin.
	if code := pairingCall(t, server, "GET", "/pair/launch?sid="+started.SID, "", "", "https://evil.test", nil); code != 403 {
		t.Fatalf("web origin on /pair/launch: HTTP %d", code)
	}
	if code := pairingCall(t, server, "GET", "/pair/launch?sid="+started.SID, "", "", "", nil); code != 200 {
		t.Fatalf("GET /pair/launch: HTTP %d", code)
	}

	// Extension A proposes, then rogue extension B collides on the same sid.
	ephA, _ := ecdh.X25519().GenerateKey(rand.Reader)
	staticA, _ := ecdh.X25519().GenerateKey(rand.Reader)
	ephA64 := b64.EncodeToString(ephA.PublicKey().Bytes())
	staticA64 := b64.EncodeToString(staticA.PublicKey().Bytes())

	var propA struct {
		ID string `json:"proposal_id"`
	}
	bodyA := `{"sid":"` + started.SID + `","eph":"` + ephA64 + `","static":"` + staticA64 + `","ext_version":"0.7.0"}`
	if code := pairingCall(t, server, "POST", "/pair/v1/propose", bodyA, "", extensionOrigin, &propA); code != 200 || propA.ID == "" {
		t.Fatalf("propose A: HTTP %d %+v", code, propA)
	}

	ephB, _ := ecdh.X25519().GenerateKey(rand.Reader)
	staticB, _ := ecdh.X25519().GenerateKey(rand.Reader)
	bodyB := `{"sid":"` + started.SID + `","eph":"` + b64.EncodeToString(ephB.PublicKey().Bytes()) + `","static":"` + b64.EncodeToString(staticB.PublicKey().Bytes()) + `"}`
	if code := pairingCall(t, server, "POST", "/pair/v1/propose", bodyB, "", rogueExtensionOrigin, nil); code != 200 {
		t.Fatalf("propose B: HTTP %d", code)
	}

	var state PairingState
	if code := pairingCall(t, server, "GET", "/pairing", "", s.Config.Token, "", &state); code != 200 {
		t.Fatalf("GET /pairing: HTTP %d", code)
	}
	if state.State != "proposed" || len(state.Proposals) != 2 {
		t.Fatalf("expected 2 candidates in proposed state, got %+v", state)
	}
	if state.Proposals[0].KeyFingerprint != Fingerprint(staticA64) {
		t.Fatal("terminal fingerprint differs from connection details")
	}
	if state.Proposals[0].ID == state.Proposals[1].ID || state.Proposals[0].Origin == state.Proposals[1].Origin {
		t.Fatalf("expected distinct requests: %+v", state.Proposals)
	}

	// Extension A derives matching SAS, ClaimKey, WrapKey using WebCrypto-compatible Noise inputs (ee || es || se).
	transcriptA := pairV1Transcript(started.SID, extensionOrigin, Chrome, ping.Pairing.DaemonEph, ping.Pairing.DaemonStatic, ephA64, staticA64)
	daemonEphPub, err := parsePublic(ping.Pairing.DaemonEph)
	if err != nil {
		t.Fatal(err)
	}
	daemonStaticPub, err := parsePublic(ping.Pairing.DaemonStatic)
	if err != nil {
		t.Fatal(err)
	}
	eeA, _ := ephA.ECDH(daemonEphPub)
	esA, _ := ephA.ECDH(daemonStaticPub)
	seA, _ := staticA.ECDH(daemonEphPub)
	ikmA := append(append(append([]byte(nil), eeA...), esA...), seA...)
	okmA, err := hkdf.Key(sha256.New, ikmA, []byte(started.SID), pairV1Protocol+" keys "+hex.EncodeToString(transcriptA), 96)
	if err != nil {
		t.Fatal(err)
	}
	rawSAS := fmt.Sprintf("%06d", binary.BigEndian.Uint32(okmA[:4])%1_000_000)
	expectedSAS := rawSAS[:3] + " " + rawSAS[3:]
	kClaimA := okmA[32:64]
	kWrapA := okmA[64:96]
	if expectedSAS != state.Proposals[0].SAS {
		t.Fatalf("SAS mismatch: client=%s daemon=%s", expectedSAS, state.Proposals[0].SAS)
	}

	// Before approval, claim returns 202 pending.
	mac := hmac.New(sha256.New, kClaimA)
	mac.Write([]byte("claim"))
	mac.Write(transcriptA)
	proofA := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	claimBodyA := `{"sid":"` + started.SID + `","proposal_id":"` + propA.ID + `","proof":"` + proofA + `"}`
	if code := pairingCall(t, server, "POST", "/pair/v1/claim", claimBodyA, "", extensionOrigin, nil); code != 202 {
		t.Fatalf("claim before approval: HTTP %d want 202", code)
	}

	// Approve A from authenticated CLI caller.
	approveBody := `{"sid":"` + started.SID + `","proposal_id":"` + propA.ID + `"}`
	if code := pairingCall(t, server, "POST", "/pairing/approve", approveBody, s.Config.Token, "", nil); code != 200 {
		t.Fatalf("approve A: HTTP %d", code)
	}
	if s.Channel.enrolled(Chrome, staticA64) {
		t.Fatal("registered a browser before pairing completed")
	}
	other := `{"sid":"` + started.SID + `","proposal_id":"` + state.Proposals[1].ID + `"}`
	if code := pairingCall(t, server, "POST", "/pairing/approve", other, s.Config.Token, "", nil); code < 400 {
		t.Fatalf("second approval: HTTP %d", code)
	}

	// Rogue origin trying to claim proposal A must be rejected.
	if code := pairingCall(t, server, "POST", "/pair/v1/claim", claimBodyA, "", rogueExtensionOrigin, nil); code != 403 {
		t.Fatalf("rogue claim of A: HTTP %d want 403", code)
	}

	// A failed file write must not report a paired browser or consume the request.
	path := s.Channel.path
	s.Channel.path = filepath.Join(s.Config.Dir, "missing", channelFile)
	if code := pairingCall(t, server, "POST", "/pair/v1/claim", claimBodyA, "", extensionOrigin, nil); code != 500 {
		t.Fatalf("save failed: HTTP %d", code)
	}
	if s.Channel.enrolled(Chrome, staticA64) || s.pairing.state().State != "approved" {
		t.Fatal("failed enrollment changed paired browsers")
	}
	s.Channel.path = path

	// Legitimate extension A claims encrypted secret bundle once.
	var claimed struct {
		Nonce      string `json:"nonce"`
		Ciphertext string `json:"ciphertext"`
	}
	if code := pairingCall(t, server, "POST", "/pair/v1/claim", claimBodyA, "", extensionOrigin, &claimed); code != 200 {
		t.Fatalf("claim A: HTTP %d", code)
	}
	if !s.Channel.enrolled(Chrome, staticA64) || s.pairing.state().State != "paired" {
		t.Fatal("missing enrollment after claim")
	}
	nonceBytes, _ := base64.RawURLEncoding.DecodeString(claimed.Nonce)
	cipherBytes, _ := base64.RawURLEncoding.DecodeString(claimed.Ciphertext)
	block, _ := aes.NewCipher(kWrapA)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonceBytes, cipherBytes, transcriptA)
	if err != nil {
		t.Fatalf("decrypt sealed token: %v", err)
	}
	var secret struct {
		Token string `json:"token"`
		Key   string `json:"key"`
	}
	if err := json.Unmarshal(plain, &secret); err != nil || secret.Token != s.Config.Token || secret.Key != s.Channel.Public() {
		t.Fatalf("unexpected decrypted payload: %+v err=%v", secret, err)
	}

	// Replaying claim fails after one-time wipe.
	if code := pairingCall(t, server, "POST", "/pair/v1/claim", claimBodyA, "", extensionOrigin, nil); code == 200 {
		t.Fatal("replay of claimed bundle unexpectedly succeeded")
	}
}
