package bridge

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Pairing hands the extension its token through a short code or through Pair v1:
// an origin-bound X25519 key agreement with terminal SAS confirmation and one-time
// AES-256-GCM token encapsulation.
const (
	pairingTTL           = 5 * time.Minute
	pairingAttempts      = 5
	pairV1Protocol       = "pair.v1"
	pairV1MaxProposals   = 3
	pairV1RateWindow     = 5 * time.Second
	pairV1RateMaxCalls   = 15
	officialChromeOrigin = "chrome-extension://gfhmonnkmdapbocacedanaplhgkofebi"
	chromeStoreURL       = "https://chromewebstore.google.com/detail/gfhmonnkmdapbocacedanaplhgkofebi"
	firefoxStoreURL      = "https://addons.mozilla.org/firefox/addon/oh-my-webbridge/"
)

var validSID = regexp.MustCompile(`^[0-9a-f]{32,64}$`)

type pairing struct {
	mu          sync.Mutex
	code        string
	sid         string
	ephemeral   *ecdh.PrivateKey
	daemonKey   *ecdh.PrivateKey
	expires     time.Time
	attempts    int
	browser     string
	proposals   []*pairV1Proposal
	approvedID  string
	claimed     bool
	rateStart   time.Time
	rateCount   int
	now         func() time.Time
}

type pairV1Proposal struct {
	ID             string
	Origin         string
	Browser        string
	Official       bool
	ExtVersion     string
	StaticKey      string
	KeyFingerprint string
	SAS            string
	Transcript     []byte
	ClaimKey       []byte
	WrapKey        []byte
	Approved       bool
	Rejected       bool
	Claimed        bool
	CreatedAt      time.Time
}

// PairCandidate describes one extension proposing to pair on the active sid.
type PairCandidate struct {
	ID             string `json:"id"`
	Origin         string `json:"origin"`
	Browser        string `json:"browser"`
	Official       bool   `json:"official"`
	ExtVersion     string `json:"ext_version,omitempty"`
	KeyFingerprint string `json:"key_fingerprint"`
	SAS            string `json:"sas"`
}

// PairingState is what `omw pair` polls while waiting for Pair v1 or 6-digit completion.
type PairingState struct {
	State     string          `json:"state"`
	SID       string          `json:"sid,omitempty"`
	Browser   string          `json:"browser,omitempty"`
	Proposals []PairCandidate `json:"proposals,omitempty"`
}

// PairDiscovery exposes only public session parameters on GET /ping while pending.
type PairDiscovery struct {
	Protocol     string `json:"protocol"`
	SID          string `json:"sid"`
	DaemonEph    string `json:"daemon_eph"`
	DaemonStatic string `json:"daemon_static"`
	ExpiresIn    int    `json:"expires_in_seconds"`
}

func randomHex(nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func keyFingerprint(keyB64 string) (string, error) {
	pub, err := parsePublic(keyB64)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(pub.Bytes())
	return hex.EncodeToString(sum[:8]), nil
}

func formatKeyGroups(hexDigest string) string {
	var groups []string
	for i := 0; i+4 <= len(hexDigest); i += 4 {
		groups = append(groups, hexDigest[i:i+4])
	}
	return strings.Join(groups, " ")
}

func pairV1Transcript(sid, origin, browser, ephD, staticD, ephX, staticX string) []byte {
	fields := []string{pairV1Protocol, sid, origin, browser, ephD, staticD, ephX, staticX}
	size := 0
	for _, f := range fields {
		size += 4 + len(f)
	}
	buf := make([]byte, 0, size)
	var lenBuf [4]byte
	for _, f := range fields {
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(f)))
		buf = append(buf, lenBuf[:]...)
		buf = append(buf, f...)
	}
	digest := sha256.Sum256(buf)
	return digest[:]
}

func derivePairV1Keys(daemonEph, daemonStatic *ecdh.PrivateKey, sid string, transcript []byte, extEphB64, extStaticB64 string) (sas string, kClaim, kWrap []byte, err error) {
	extEphPub, err := parsePublic(extEphB64)
	if err != nil {
		return "", nil, nil, fmt.Errorf("extension ephemeral key: %w", err)
	}
	extStaticPub, err := parsePublic(extStaticB64)
	if err != nil {
		return "", nil, nil, fmt.Errorf("extension static key: %w", err)
	}
	ee, err := daemonEph.ECDH(extEphPub)
	if err != nil {
		return "", nil, nil, fmt.Errorf("ee agreement: %w", err)
	}
	es, err := daemonStatic.ECDH(extEphPub)
	if err != nil {
		return "", nil, nil, fmt.Errorf("es agreement: %w", err)
	}
	se, err := daemonEph.ECDH(extStaticPub)
	if err != nil {
		return "", nil, nil, fmt.Errorf("se agreement: %w", err)
	}
	ikm := make([]byte, 0, len(ee)+len(es)+len(se))
	ikm = append(ikm, ee...)
	ikm = append(ikm, es...)
	ikm = append(ikm, se...)
	info := pairV1Protocol + " keys " + hex.EncodeToString(transcript)
	okm, err := hkdf.Key(sha256.New, ikm, []byte(sid), info, 96)
	if err != nil {
		return "", nil, nil, err
	}
	val := binary.BigEndian.Uint32(okm[:4]) % 1_000_000
	sas = fmt.Sprintf("%06d", val)
	kClaim = append([]byte(nil), okm[32:64]...)
	kWrap = append([]byte(nil), okm[64:96]...)
	return sas, kClaim, kWrap, nil
}

// start replaces any pending code and Pair v1 session with a fresh session.
func (p *pairing) start(daemonStatic *ecdh.PrivateKey) (code, sid string, ttl time.Duration, err error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", "", 0, fmt.Errorf("generate pairing code: %w", err)
	}
	sid, err = randomHex(16)
	if err != nil {
		return "", "", 0, fmt.Errorf("generate pairing sid: %w", err)
	}
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", 0, fmt.Errorf("generate ephemeral key: %w", err)
	}
	if daemonStatic == nil {
		daemonStatic = eph
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.code = fmt.Sprintf("%06d", n.Int64())
	p.sid = sid
	p.ephemeral = eph
	p.daemonKey = daemonStatic
	p.expires = p.now().Add(pairingTTL)
	p.attempts = 0
	p.browser = ""
	p.proposals = nil
	p.approvedID = ""
	p.claimed = false
	return p.code, p.sid, pairingTTL, nil
}

func (p *pairing) discovery() *PairDiscovery {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sid == "" || p.ephemeral == nil || p.daemonKey == nil || !p.now().Before(p.expires) || p.claimed || p.browser != "" {
		return nil
	}
	rem := max(1, int(p.expires.Sub(p.now()).Seconds()))
	return &PairDiscovery{
		Protocol:     pairV1Protocol,
		SID:          p.sid,
		DaemonEph:    b64.EncodeToString(p.ephemeral.PublicKey().Bytes()),
		DaemonStatic: b64.EncodeToString(p.daemonKey.PublicKey().Bytes()),
		ExpiresIn:    rem,
	}
}

func (p *pairing) state() PairingState {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.browser != "":
		return PairingState{State: "paired", SID: p.sid, Browser: p.browser}
	case p.sid != "" && p.now().Before(p.expires):
		candidates := make([]PairCandidate, 0, len(p.proposals))
		for _, prop := range p.proposals {
			if prop.Rejected {
				continue
			}
			candidates = append(candidates, PairCandidate{
				ID:             prop.ID,
				Origin:         prop.Origin,
				Browser:        prop.Browser,
				Official:       prop.Official,
				ExtVersion:     prop.ExtVersion,
				KeyFingerprint: formatKeyGroups(prop.KeyFingerprint),
				SAS:            prop.SAS[:3] + " " + prop.SAS[3:],
			})
		}
		if p.approvedID != "" {
			return PairingState{State: "approved", SID: p.sid, Proposals: candidates}
		}
		if len(candidates) > 0 {
			return PairingState{State: "proposed", SID: p.sid, Proposals: candidates}
		}
		if p.code != "" {
			return PairingState{State: "pending", SID: p.sid}
		}
	}
	return PairingState{State: "expired"}
}

// redeem accepts the pending 6-digit code once.
func (p *pairing) redeem(code, browser string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.code == "" || !p.now().Before(p.expires) {
		p.code = ""
		return false
	}
	if subtle.ConstantTimeCompare([]byte(code), []byte(p.code)) != 1 {
		p.attempts++
		if p.attempts >= pairingAttempts {
			p.code = ""
		}
		return false
	}
	p.code = ""
	p.sid = ""
	p.ephemeral = nil
	p.proposals = nil
	p.browser = browser
	return true
}

var errPairRateLimited = errors.New("too many pairing proposals; try again briefly")
var errPairTooManyCandidates = errors.New("maximum proposals reached for this session")
var errPairInvalidSession = errors.New("no matching active pairing session")

func (p *pairing) propose(sid, origin, browser, ephX, staticX, extVersion string) (string, int, error) {
	now := p.now()
	p.mu.Lock()
	defer p.mu.Unlock()

	if p.rateStart.IsZero() || now.Sub(p.rateStart) >= pairV1RateWindow {
		p.rateStart = now
		p.rateCount = 0
	}
	p.rateCount++
	if p.rateCount > pairV1RateMaxCalls {
		return "", 0, errPairRateLimited
	}
	if p.sid == "" || !now.Before(p.expires) || subtle.ConstantTimeCompare([]byte(sid), []byte(p.sid)) != 1 {
		return "", 0, errPairInvalidSession
	}
	if p.ephemeral == nil || p.daemonKey == nil || p.approvedID != "" || p.claimed || p.browser != "" {
		return "", 0, errPairInvalidSession
	}

	// Replace existing proposal from the same origin+key cleanly, otherwise cap candidates.
	for _, existing := range p.proposals {
		if existing.Origin == origin && existing.StaticKey == staticX && !existing.Rejected {
			rem := max(1, int(p.expires.Sub(now).Seconds()))
			return existing.ID, rem, nil
		}
	}
	activeCount := 0
	for _, existing := range p.proposals {
		if !existing.Rejected {
			activeCount++
		}
	}
	if activeCount >= pairV1MaxProposals {
		return "", 0, errPairTooManyCandidates
	}

	ephD := b64.EncodeToString(p.ephemeral.PublicKey().Bytes())
	staticD := b64.EncodeToString(p.daemonKey.PublicKey().Bytes())
	transcript := pairV1Transcript(sid, origin, browser, ephD, staticD, ephX, staticX)
	sas, kClaim, kWrap, err := derivePairV1Keys(p.ephemeral, p.daemonKey, sid, transcript, ephX, staticX)
	if err != nil {
		return "", 0, err
	}
	fp, err := keyFingerprint(staticX)
	if err != nil {
		return "", 0, err
	}
	id, err := randomHex(8)
	if err != nil {
		return "", 0, err
	}
	p.proposals = append(p.proposals, &pairV1Proposal{
		ID:             id,
		Origin:         origin,
		Browser:        browser,
		Official:       origin == officialChromeOrigin,
		ExtVersion:     extVersion,
		StaticKey:      staticX,
		KeyFingerprint: fp,
		SAS:            sas,
		Transcript:     transcript,
		ClaimKey:       kClaim,
		WrapKey:        kWrap,
		CreatedAt:      now,
	})
	rem := max(1, int(p.expires.Sub(now).Seconds()))
	return id, rem, nil
}

func (p *pairing) approve(sid, proposalID string, reject bool) (*pairV1Proposal, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sid == "" || !p.now().Before(p.expires) || subtle.ConstantTimeCompare([]byte(sid), []byte(p.sid)) != 1 {
		return nil, errPairInvalidSession
	}
	for _, prop := range p.proposals {
		if prop.ID != proposalID {
			continue
		}
		if reject {
			prop.Rejected = true
			return prop, nil
		}
		prop.Approved = true
		p.approvedID = prop.ID
		return prop, nil
	}
	return nil, errors.New("proposal not found")
}

func (p *pairing) claim(sid, proposalID, origin, proofB64, token, daemonKey string) (nonceB64, cipherB64 string, browser string, staticKey string, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sid == "" || !p.now().Before(p.expires) || p.claimed || subtle.ConstantTimeCompare([]byte(sid), []byte(p.sid)) != 1 {
		return "", "", "", "", errPairInvalidSession
	}
	var target *pairV1Proposal
	for _, prop := range p.proposals {
		if prop.ID == proposalID {
			target = prop
			break
		}
	}
	if target == nil || target.Origin != origin || target.Rejected || target.Claimed {
		return "", "", "", "", errors.New("invalid or rejected pairing proposal")
	}
	if !target.Approved {
		return "", "", "", "", errClaimPending
	}
	mac := hmac.New(sha256.New, target.ClaimKey)
	mac.Write([]byte("claim"))
	mac.Write(target.Transcript)
	expectedProof := mac.Sum(nil)
	gotProof, decErr := base64.RawURLEncoding.DecodeString(proofB64)
	if decErr != nil || !hmac.Equal(gotProof, expectedProof) {
		return "", "", "", "", errors.New("invalid claim proof")
	}

	payload, err := json.Marshal(struct {
		Token string `json:"token"`
		Key   string `json:"key"`
	}{Token: token, Key: daemonKey})
	if err != nil {
		return "", "", "", "", err
	}
	block, err := aes.NewCipher(target.WrapKey)
	if err != nil {
		return "", "", "", "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", "", "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", "", "", "", err
	}
	sealed := gcm.Seal(nil, nonce, payload, target.Transcript)

	// One-time release: wipe session secrets immediately.
	target.Claimed = true
	p.claimed = true
	p.browser = target.Browser
	p.code = ""
	p.ephemeral = nil
	for _, prop := range p.proposals {
		clear(prop.ClaimKey)
		clear(prop.WrapKey)
	}
	return base64.RawURLEncoding.EncodeToString(nonce), base64.RawURLEncoding.EncodeToString(sealed), target.Browser, target.StaticKey, nil
}

var errClaimPending = errors.New("waiting for terminal approval")

// ping lets the extension see a running daemon before it has a token, and
// publishes public Pair v1 discovery metadata while pairing is pending.
func (s *Server) ping(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"name": "oh-my-webbridge", "version": Version, "protocol": Protocol}
	if s.Channel != nil {
		out["channel"] = ChannelVersion
	}
	if disc := s.pairing.discovery(); disc != nil {
		out["pairing"] = disc
	}
	jsonOut(w, 200, out)
}

func (s *Server) startPairing(w http.ResponseWriter, r *http.Request) {
	var staticPriv *ecdh.PrivateKey
	if s.Channel != nil {
		staticPriv = s.Channel.private
	}
	code, sid, ttl, err := s.pairing.start(staticPriv)
	if err != nil {
		jsonOut(w, 500, Reply{Error: &Fault{Code: "internal", Message: err.Error()}})
		return
	}
	jsonOut(w, 200, map[string]any{
		"code":               code,
		"sid":                sid,
		"launch_url":         fmt.Sprintf("http://%s/pair/launch?sid=%s", s.Config.Address, sid),
		"expires_in_seconds": int(ttl.Seconds()),
	})
}

func (s *Server) pairingState(w http.ResponseWriter, r *http.Request) {
	jsonOut(w, 200, s.pairing.state())
}

func (s *Server) pairLaunch(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sid")
	if sid != "" && !validSID.MatchString(sid) {
		http.Error(w, "invalid sid", 400)
		return
	}
	ua := strings.ToLower(r.Header.Get("User-Agent"))
	primaryURL, primaryLabel := chromeStoreURL, "Install Chrome Extension"
	altURL, altLabel := firefoxStoreURL, "Firefox Add-ons"
	if strings.Contains(ua, "firefox") {
		primaryURL, primaryLabel = firefoxStoreURL, "Install Firefox Add-on"
		altURL, altLabel = chromeStoreURL, "Chrome Web Store"
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(200)
	_, _ = fmt.Fprintf(w, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Pair oh-my-webbridge</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #171717; margin: 0; padding: 48px 20px; }
  main { max-width: 520px; margin: 0 auto; border: 1px solid #eaeaea; padding: 24px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { font-size: 13px; line-height: 1.5; color: #555; margin: 0 0 16px; }
  a.btn { display: inline-block; background: #171717; color: #fff; text-decoration: none; font-size: 13px; font-weight: 500; padding: 8px 14px; border-radius: 6px; margin-right: 10px; }
  a.alt { font-size: 13px; color: #171717; }
  code { font-family: ui-monospace, monospace; background: #f4f4f5; padding: 2px 6px; border-radius: 4px; font-size: 12px; }
</style>
</head>
<body>
<main>
  <h1>Install the oh-my-webbridge browser extension</h1>
  <p>The installed extension intercepts this URL automatically and opens its pairing page. Install the extension below, then return or keep session <code>%s</code> running.</p>
  <div>
    <a class="btn" href="%s" rel="noreferrer">%s</a>
    <a class="alt" href="%s" rel="noreferrer">%s</a>
  </div>
</main>
</body>
</html>`, html.EscapeString(sid), primaryURL, primaryLabel, altURL, altLabel)
}

func (s *Server) pairV1Propose(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SID        string `json:"sid"`
		Eph        string `json:"eph"`
		Static     string `json:"static"`
		ExtVersion string `json:"ext_version"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 2<<10)).Decode(&body); err != nil {
		jsonOut(w, 400, Reply{Error: &Fault{Code: "invalid_request", Message: "invalid propose payload"}})
		return
	}
	origin := r.Header.Get("Origin")
	browser := originBrowser(origin)
	id, rem, err := s.pairing.propose(body.SID, origin, browser, body.Eph, body.Static, body.ExtVersion)
	if err != nil {
		status := 400
		if errors.Is(err, errPairRateLimited) || errors.Is(err, errPairTooManyCandidates) {
			status = 429
		} else if errors.Is(err, errPairInvalidSession) {
			status = 404
		}
		jsonOut(w, status, Reply{Error: &Fault{Code: "propose_failed", Message: err.Error()}})
		return
	}
	jsonOut(w, 200, map[string]any{"proposal_id": id, "expires_in_seconds": rem})
}

func (s *Server) pairV1Approve(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SID        string `json:"sid"`
		ProposalID string `json:"proposal_id"`
		Reject     bool   `json:"reject"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		jsonOut(w, 400, Reply{Error: &Fault{Code: "invalid_request", Message: "expected sid and proposal_id"}})
		return
	}
	prop, err := s.pairing.approve(body.SID, body.ProposalID, body.Reject)
	if err != nil {
		jsonOut(w, 404, Reply{Error: &Fault{Code: "approval_failed", Message: err.Error()}})
		return
	}
	if !body.Reject && s.Channel != nil {
		if err := s.Channel.Enroll(prop.Browser, prop.StaticKey); err != nil {
			jsonOut(w, 500, Reply{Error: &Fault{Code: "internal", Message: "save the extension key: " + err.Error()}})
			return
		}
	}
	jsonOut(w, 200, map[string]any{"ok": true, "rejected": body.Reject})
}

func (s *Server) pairV1Claim(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SID        string `json:"sid"`
		ProposalID string `json:"proposal_id"`
		Proof      string `json:"proof"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		jsonOut(w, 400, Reply{Error: &Fault{Code: "invalid_request", Message: "expected sid, proposal_id, proof"}})
		return
	}
	origin := r.Header.Get("Origin")
	var daemonKey string
	if s.Channel != nil {
		daemonKey = s.Channel.Public()
	} else {
		s.pairing.mu.Lock()
		if s.pairing.daemonKey != nil {
			daemonKey = b64.EncodeToString(s.pairing.daemonKey.PublicKey().Bytes())
		}
		s.pairing.mu.Unlock()
	}
	nonce, ciphertext, browser, staticKey, err := s.pairing.claim(body.SID, body.ProposalID, origin, body.Proof, s.Config.Token, daemonKey)
	if err != nil {
		if errors.Is(err, errClaimPending) {
			jsonOut(w, 202, map[string]any{"state": "pending"})
			return
		}
		status := 403
		if errors.Is(err, errPairInvalidSession) {
			status = 404
		}
		jsonOut(w, status, Reply{Error: &Fault{Code: "claim_failed", Message: err.Error()}})
		return
	}
	if s.Channel != nil {
		_ = s.Channel.Enroll(browser, staticKey)
	}
	jsonOut(w, 200, map[string]any{"nonce": nonce, "ciphertext": ciphertext})
}

// pair redeems a fallback 6-digit code. An extension that sends its static key
// gets the daemon's in return and connects encrypted from then on.
func (s *Server) pair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
		Key  string `json:"key"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		jsonOut(w, 400, Reply{Error: &Fault{Code: "invalid_request", Message: "expected {\"code\": \"123456\"}"}})
		return
	}
	if body.Key != "" {
		if _, err := parsePublic(body.Key); err != nil {
			jsonOut(w, 400, Reply{Error: &Fault{Code: "invalid_request", Message: err.Error()}})
			return
		}
	}
	browser := originBrowser(r.Header.Get("Origin"))
	if !s.pairing.redeem(body.Code, browser) {
		jsonOut(w, 401, Reply{Error: &Fault{Code: "pairing_failed", Message: "the code is wrong or expired; run omw pair for a new one"}})
		return
	}
	out := map[string]string{"token": s.Config.Token}
	if body.Key != "" && s.Channel != nil {
		if err := s.Channel.Enroll(browser, body.Key); err != nil {
			jsonOut(w, 500, Reply{Error: &Fault{Code: "internal", Message: "save the extension key: " + err.Error()}})
			return
		}
		out["key"] = s.Channel.Public()
	}
	jsonOut(w, 200, out)
}
