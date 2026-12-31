package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/oh-my-webbridge/oh-my-webbridge/internal/bridge"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/config"
)

func TestPrintResponseKeepsStdoutAndReportsFaultCode(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   string
	}{
		{502, `{"error":{"code":"tab_missing","message":"private detail"}}`, "HTTP 502 (tab_missing)"},
		{502, `{"error":{"code":"evaluation_failed","message":"private detail"}}`, "HTTP 502 (evaluation_failed)"},
		{502, `{"error":{"code":"evaluation_failed","message":"` + strings.Repeat("x", 8192) + `"}}`, "HTTP 502 (evaluation_failed)"},
		{502, `{"error":{"code":"unsafe\ncode"}}`, "HTTP 502"},
		{401, "unauthorized\n", "HTTP 401"},
		{502, strings.Repeat("x", 8192), "HTTP 502"},
		{200, `{"result":{}}`, ""},
	} {
		var out strings.Builder
		response := &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}
		err := printResponse(&out, response)
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || err.Error() != tc.want) {
			t.Errorf("HTTP %d: got %v, want %q", tc.status, err, tc.want)
		}
		if out.String() != tc.body {
			t.Errorf("HTTP %d: response body changed", tc.status)
		}
	}
}

func TestPrintResponseWithWarningsWritesWarningsBeforeBody(t *testing.T) {
	body := `{"id":"1","result":{"warnings":["unknown arg(s) for snapshot: interactiveOnly (supported: tabId, tab, interactive, compact, maxDepth, maxLines, maxChars, selector)"],"tree":"` + strings.Repeat("a", 80*1024) + `"}}`
	var out, warnOut strings.Builder
	response := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}
	if err := printResponseWithWarnings(&out, &warnOut, response); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(warnOut.String(), "omw: warning: unknown arg(s) for snapshot: interactiveOnly") {
		t.Fatalf("warnings stderr = %q", warnOut.String())
	}
	if out.String() != body {
		t.Fatalf("stdout body changed (len %d vs %d)", out.Len(), len(body))
	}

	var cleanOut, cleanWarn strings.Builder
	cleanBody := `{"id":"2","result":{"tree":"\"warnings\":[\"ignored\"]"}}`
	cleanResp := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(cleanBody))}
	if err := printResponseWithWarnings(&cleanOut, &cleanWarn, cleanResp); err != nil {
		t.Fatal(err)
	}
	if cleanWarn.Len() != 0 {
		t.Fatalf("expected no warning for normal tree text, got %q", cleanWarn.String())
	}
}

func TestParseServe(t *testing.T) {
	options, err := parseServe([]string{"--cdp", "ws://127.0.0.1:9222/devtools/browser/x", "--home", "relative"})
	if err != nil {
		t.Fatal(err)
	}
	if !options.cdpSet || options.cdp != "ws://127.0.0.1:9222/devtools/browser/x" || !filepath.IsAbs(options.home) || filepath.Base(options.home) != "relative" {
		t.Fatalf("options %+v", options)
	}
	if options, err = parseServe(nil); err != nil || options.cdpSet || options.home != "" {
		t.Fatalf("no flags: %+v, %v", options, err)
	}
	for _, args := range [][]string{{"--cdp", ""}, {"--cdp", "http://127.0.0.1:9222"}, {"extra"}, {"--port", "1"}} {
		if _, err := parseServe(args); err == nil {
			t.Errorf("%q: accepted", args)
		}
	}
}

func TestCallCommandFlags(t *testing.T) {
	cmd, err := callCommand([]string{"--timeout-ms", "5000", "repro", "wait", `{"url":"*nomatch*"}`}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Session != "repro" || cmd.Action != "wait" || cmd.TimeoutMS != 5000 || cmd.Browser != "" || string(cmd.Args) != `{"url":"*nomatch*"}` {
		t.Fatalf("timeout flag: %+v", cmd)
	}
	cmd, err = callCommand([]string{"--browser", "firefox", "--timeout-ms=200", "repro", "snapshot"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Browser != "firefox" || cmd.TimeoutMS != 200 || string(cmd.Args) != "{}" {
		t.Fatalf("both flags: %+v", cmd)
	}
	cmd, err = callCommand([]string{"repro", "snapshot"}, nil)
	if err != nil || cmd.TimeoutMS != 0 {
		t.Fatalf("default deadline: %+v %v", cmd, err)
	}
	cmd, err = callCommand([]string{"--", "-task", "click", "-"}, strings.NewReader(`{"selector":"#go"}`))
	if err != nil || cmd.Session != "-task" || string(cmd.Args) != `{"selector":"#go"}` {
		t.Fatalf("session after --: %+v %v", cmd, err)
	}
}

func TestCallCommandRejectsBadArguments(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"--timeout-ms", "0", "repro", "wait"}, "--timeout-ms must be 1 to 120000"},
		{[]string{"--timeout-ms", "120001", "repro", "wait"}, "--timeout-ms must be 1 to 120000"},
		{[]string{"--timeout-ms", "soon", "repro", "wait"}, "usage: omw call"},
		{[]string{"--browser", "safari", "repro", "wait"}, "--browser must be chrome or firefox"},
		{[]string{"--browser", "", "repro", "wait"}, "--browser must be chrome or firefox"},
		{[]string{"--retries", "2", "repro", "wait"}, "usage: omw call"},
		{[]string{"repro"}, "usage: omw call"},
		{[]string{"repro", "wait", "[1]"}, "args must be a JSON object"},
	} {
		if _, err := callCommand(tc.args, nil); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%q: got %v, want %q", tc.args, err, tc.want)
		}
	}
}

// A native CDP endpoint from config.json is checked as --cdp is, before the
// daemon listens.
func TestServeRejectsAnInvalidCDPEndpoint(t *testing.T) {
	done := make(chan error, 1)
	go func() {
		done <- serve(config.Config{Address: config.Address, CDP: "http://127.0.0.1:9222/devtools/browser/x"})
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "requires an explicit ws:// or wss:// browser endpoint") {
			t.Fatalf("serve with an http:// cdp endpoint: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve started with an invalid cdp endpoint")
	}
}

func TestHandleProposalDecisionEnforcesCollisionSelection(t *testing.T) {
	var approvedID string
	var rejectedCount int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := strings.Split(r.Host, ":")[0]
		if host != "127.0.0.1" {
			http.Error(w, "bad host", 403)
			return
		}
		var body struct {
			SID        string `json:"sid"`
			ProposalID string `json:"proposal_id"`
			Reject     bool   `json:"reject"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Reject {
			rejectedCount++
		} else {
			approvedID = body.ProposalID
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	addr := strings.TrimPrefix(srv.URL, "http://")
	cfg := config.Config{Address: addr, Token: strings.Repeat("a", 64)}
	candidates := []bridge.PairCandidate{
		{ID: "p-rogue", Origin: "chrome-extension://" + strings.Repeat("b", 32), Browser: bridge.Chrome, Official: false, SAS: "719 044"},
		{ID: "p-official", Origin: "chrome-extension://gfhmonnkmdapbocacedanaplhgkofebi", Browser: bridge.Chrome, Official: true, SAS: "482 913"},
	}

	var out bytes.Buffer
	// Multiple candidates must reject empty Enter confirmation.
	if err := handleProposalDecision(cfg, "sid-1", candidates, "", &out); err == nil {
		t.Fatal("expected empty input with multiple candidates to return an error")
	}
	if err := handleProposalDecision(cfg, "sid-1", candidates, "2", &out); err != nil {
		t.Fatalf("explicit index 2 selection: %v", err)
	}
	if approvedID != "p-official" {
		t.Fatalf("approved proposal = %q, want p-official", approvedID)
	}

	if err := handleProposalDecision(cfg, "sid-1", candidates, "n", &out); err != nil || rejectedCount != 2 {
		t.Fatalf("reject all: err=%v rejected=%d", err, rejectedCount)
	}

	// Single candidate permits bare Enter confirmation.
	approvedID = ""
	if err := handleProposalDecision(cfg, "sid-1", candidates[1:], "", &out); err != nil || approvedID != "p-official" {
		t.Fatalf("single candidate Enter: err=%v approved=%q", err, approvedID)
	}
}

func TestInstallSkillAutoRejectsConflictingTargets(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("OMW_HOME", filepath.Join(home, "config"))
	t.Setenv("CODEX_HOME", "")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("PATH", "")
	for _, args := range [][]string{{"--auto", "--refresh"}, {"--auto", filepath.Join(home, "custom")}} {
		if err := installSkillCommand(args, io.Discard); err == nil || !strings.Contains(err.Error(), "usage:") {
			t.Errorf("install-skill %q: %v", args, err)
		}
	}
	if _, err := os.Stat(filepath.Join(home, ".agents")); !os.IsNotExist(err) {
		t.Fatalf("invalid arguments changed the home directory: %v", err)
	}
}

func TestPairingPromptRequiresNewInputWhenRequestsChange(t *testing.T) {
	scanner := bufio.NewScanner(strings.NewReader("1\n2\n"))
	var out bytes.Buffer
	var prompt pairingPrompt
	first := []bridge.PairCandidate{{ID: "first", SAS: "123 456"}}
	current := []bridge.PairCandidate{first[0], {ID: "second", SAS: "654 321"}}
	prompt.show(first, scanner, &out)
	input := prompt.input
	prompt.show(first, scanner, &out)
	if prompt.input != input || len(prompt.shown) != 1 || strings.Count(out.String(), "Confirm SAS") != 1 {
		t.Fatal("polling replaced the active prompt")
	}
	prompt.show(current, scanner, &out)
	prompt.show(current, scanner, &out)
	if prompt.input != input || prompt.shown != nil || strings.Count(out.String(), "Press Enter to review") != 1 {
		t.Fatal("the earlier line still applies to the changed request list")
	}
	if !<-input || scanner.Text() != "1" {
		t.Fatal("missing original input")
	}
	prompt.input = nil
	prompt.show(current, scanner, &out)
	if !<-prompt.input || scanner.Text() != "2" || len(prompt.shown) != 2 || !strings.Contains(out.String(), current[1].SAS) {
		t.Fatal("the new request list needs a fresh choice")
	}
}

func TestPairIgnoresRedirectedInput(t *testing.T) {
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer null.Close()
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()
	if isInteractiveInput(null) || isInteractiveInput(reader) || isInteractiveInput(strings.NewReader("y\n")) {
		t.Fatal("redirected input should select manual pairing")
	}
}

func TestPairCommandStopsWhenAnotherSessionStarts(t *testing.T) {
	cfg := config.Config{Token: strings.Repeat("c", 64), Dir: t.TempDir()}
	api := bridge.New(cfg)
	defer api.Hub.Close()
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	cfg.Address = server.Listener.Addr().String()

	reader, writer := io.Pipe()
	defer reader.Close()
	done := make(chan error, 1)
	go func() {
		err := pairCommand(cfg, []string{"--code"}, writer, nil)
		writer.Close()
		done <- err
	}()
	// The first command blocks writing its code until the next session has begun.
	var first [1]byte
	if _, err := io.ReadFull(reader, first[:]); err != nil {
		t.Fatal(err)
	}
	res, err := clientRequest(cfg, "POST", "/pairing", nil)
	if err != nil {
		t.Fatal(err)
	}
	var next struct{ Code string }
	if err := decode(res, &next); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", server.URL+"/pair", strings.NewReader(`{"code":"`+next.Code+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
	redeemed, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	redeemed.Body.Close()
	if redeemed.StatusCode != http.StatusOK {
		t.Fatalf("second pairing: HTTP %d", redeemed.StatusCode)
	}
	output, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-done; err == nil || !strings.Contains(err.Error(), "replaced") || bytes.Contains(output, []byte("Paired with")) {
		t.Fatalf("first command reported the second pairing: %q, %v", output, err)
	}
}

func TestRejectedDecisionReportsDaemonFailure(t *testing.T) {
	cfg := config.Config{Token: strings.Repeat("a", 64), Dir: t.TempDir()}
	api := bridge.New(cfg)
	defer api.Hub.Close()
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	cfg.Address = server.Listener.Addr().String()
	var out bytes.Buffer
	err := handleProposalDecision(cfg, "expired", []bridge.PairCandidate{{ID: "past"}}, "n", &out)
	if err == nil || !strings.Contains(err.Error(), "404") || out.Len() != 0 {
		t.Fatalf("failed rejection: err=%v output=%q", err, out.String())
	}
}
