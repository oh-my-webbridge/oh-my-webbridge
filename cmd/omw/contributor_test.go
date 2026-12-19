package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/oh-my-webbridge/oh-my-webbridge/internal/bridge"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/config"
)

func TestContributorPrivacyAndConsent(t *testing.T) {
	t.Setenv("OMW_TELEMETRY", "")
	c := config.Config{Dir: t.TempDir(), Token: "private-token"}
	s := bridge.New(c)
	defer s.Hub.Close()
	server := httptest.NewServer(s.Handler())
	defer server.Close()
	c.Address = strings.TrimPrefix(server.URL, "http://")
	mode := func(op string) {
		t.Helper()
		if err := contributorCommand(c.Dir, []string{"contributor", op}, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	call := func() {
		t.Helper()
		cmd := bridge.Command{Session: "private-session", Action: "private-action", Browser: "firefox", Args: json.RawMessage(`{"url":"https://private.invalid"}`)}
		raw, err := json.Marshal(cmd)
		if err != nil {
			t.Fatal(err)
		}
		var response bytes.Buffer
		err = sendCall(c, cmd, raw, &response, io.Discard)
		if err == nil || !strings.Contains(response.String(), "browser_offline") {
			t.Fatalf("expected offline response, got %v %s", err, response.String())
		}
	}
	path := filepath.Join(c.Dir, "contributor.json")
	absent := func() {
		t.Helper()
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("unexpected ledger: %v", err)
		}
	}
	call()
	absent()
	mode("on")
	old, err := generation(c.Dir)
	if err != nil {
		t.Fatal(err)
	}
	call()
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte("private")) || !bytes.Contains(data, []byte("extension_disconnected")) {
		t.Fatalf("ledger: %s, %v", data, err)
	}
	mode("off")
	call()
	l, err := readLedger(c.Dir)
	if err != nil || len(l.Calls) != 1 || l.Calls[0].Action != "other" {
		t.Fatalf("disabled recording changed history: %+v %v", l, err)
	}
	mode("on")
	mode("clear")
	if err := updateLedger(c.Dir, old, func(*ledger) error { return errors.New("late write") }); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OMW_TELEMETRY", "0")
	call()
	absent()
	if err := contributorCommand(c.Dir, []string{"contributor", "on"}, io.Discard); err == nil {
		t.Fatal("enabled despite override")
	}
}

func TestContributorReports(t *testing.T) {
	t.Setenv("OMW_TELEMETRY", "")
	dir := t.TempDir()
	report := func(action, class string) error {
		return contributorCommand(dir, []string{"report-issue", "--command", action, "--symptom", class}, io.Discard)
	}
	if report("click", "silent_miss") == nil {
		t.Fatal("recorded without consent")
	}
	if err := contributorCommand(dir, []string{"contributor", "on"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if report("click", "private") == nil || report("private", "timeout") == nil {
		t.Fatal("accepted free-form report data")
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if err := report("click", "silent_miss"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	l, err := readLedger(dir)
	if err != nil || len(l.Reports) != 1 || l.Reports[bridge.Version+"/click/silent_miss"] != 8 || len(l.Calls) != 0 {
		t.Fatalf("reports: %+v, %v", l, err)
	}
	actions := []string{"keyboard", "mouse", "dialog_status", "search_detail", "bookmarks", "workspace", "local_bookmarks", "migration"}
	for _, action := range actions {
		if err := report(action, "timeout"); err != nil {
			t.Fatal(err)
		}
	}
	var stats bytes.Buffer
	if err := contributorCommand(dir, []string{"stats"}, &stats); err != nil {
		t.Fatal(err)
	}
	var summary struct{ Reports map[string]int }
	if err := json.Unmarshal(stats.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	for _, action := range actions {
		if summary.Reports[bridge.Version+"/"+action+"/timeout"] != 1 {
			t.Fatalf("missing separate count for %s: %s", action, stats.String())
		}
	}
}

func TestContributorBatchFailure(t *testing.T) {
	response := httptest.NewRecorder()
	response.WriteHeader(408)
	response.WriteString(`{"error":{"code":"wait_timeout","message":"batch step 2 of 3 (wait): private"}}`)
	err := printResponse(io.Discard, response.Result())
	l := ledger{Calls: []callSample{
		{"1", "chrome", "batch", failureClass(err), 90},
		{"1", "chrome", "evaluate", "", 5},
		{"1", "chrome", "batch", "", 15},
		{"1", "chrome", "batch", "", 30},
	}}
	a := l.stats()["actions"].(map[string]*actionStats)["1/chrome/batch"]
	if a.Failures["timeout"] != 1 || a.SuccessRate != 2.0/3 || a.P50 != 30 || a.P95 != 90 || a.ThenEval != 1 {
		t.Fatalf("partial batch statistics: %+v", a)
	}
	if failureClass(&callFault{502, "private_code"}) != "other" {
		t.Fatal("persisted unknown fault class")
	}
}
