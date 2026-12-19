package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gofrs/flock"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/bridge"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/config"
)

const (
	callLimit   = 512
	reportLimit = 128
	symptoms    = "selector_stale hidden_trap timeout cdp_detached extension_disconnected outcome_unknown action_failed truncated silent_miss evaluate_fallback other"
)

// Action and fault names come from untrusted inputs. Never persist an unknown
// name, even when it looks like a valid identifier.
func knownAction(name string) bool {
	switch name {
	case "navigate", "history", "list_tabs", "find_tab", "borrow_tab", "switch_tab", "release_tabs",
		"close_tab", "close_session", "window_new", "snapshot", "read_page", "find", "get", "is",
		"locate", "click", "dblclick", "mouse_click", "hover", "drag", "fill", "check", "uncheck",
		"focus", "scroll", "select_option", "key_type", "send_keys", "wait", "frame", "batch",
		"keyboard", "mouse", "dialog_status",
		"capabilities", "search", "search_detail", "bookmark_suggestions", "bookmarks", "inbox",
		"workspace", "tabs", "downloads", "extract", "watch", "diagnose", "local_bookmarks", "migration",
		"evaluate", "console", "network", "cookies", "storage", "dialog", "upload", "download",
		"screenshot", "save_as_pdf", "emulate", "preset", "cdp", "cdp_attach", "cdp_detach",
		"list_targets", "artifact_read", "artifact_close":
		return true
	}
	return false
}

type callFault struct {
	status int
	code   string
}

func (e *callFault) Error() string { return fmt.Sprintf("HTTP %d (%s)", e.status, e.code) }

func failureClass(err error) string {
	if err == nil {
		return ""
	}
	var f *callFault
	if errors.As(err, &f) {
		switch f.code {
		case "stale_ref":
			return "selector_stale"
		case "element_hidden":
			return "hidden_trap"
		case "wait_timeout", "timeout":
			return "timeout"
		case "cdp_detached", "debugger_detached":
			return "cdp_detached"
		case "browser_offline", "extension_disconnected":
			return "extension_disconnected"
		case "outcome_unknown":
			return "outcome_unknown"
		case "element_action_failed", "element_not_found":
			return "action_failed"
		}
	}
	if os.IsTimeout(err) {
		return "timeout"
	}
	return "other"
}

type callSample struct {
	Version string `json:"version"`
	Browser string `json:"browser"`
	Action  string `json:"action"`
	Failure string `json:"failure,omitempty"`
	MS      int64  `json:"ms"`
}

type ledger struct {
	Calls   []callSample   `json:"calls,omitempty"`
	Reports map[string]int `json:"reports,omitempty"`
}

func generation(dir string) (string, error) {
	if os.Getenv("OMW_TELEMETRY") == "0" {
		return "", nil
	}
	b, err := os.ReadFile(filepath.Join(dir, "contributor.enabled"))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return string(b), err
}

func replacePrivate(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".contributor-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func readLedger(dir string) (ledger, error) {
	var l ledger
	data, err := os.ReadFile(filepath.Join(dir, "contributor.json"))
	if errors.Is(err, os.ErrNotExist) {
		return l, nil
	}
	if err != nil {
		return l, err
	}
	err = json.Unmarshal(data, &l)
	return l, err
}

func locked(dir string, fn func() error) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock := flock.New(filepath.Join(dir, "contributor.lock"), flock.SetPermissions(0600))
	if err := lock.Lock(); err != nil {
		return err
	}
	defer lock.Unlock()
	return fn()
}

func updateLedger(dir, epoch string, change func(*ledger) error) error {
	return locked(dir, func() error {
		current, err := generation(dir)
		// A clear or off/on while a command was running invalidates its sample.
		if err != nil || current != epoch || current == "" {
			return err
		}
		l, err := readLedger(dir)
		if err != nil {
			return err
		}
		if err := change(&l); err != nil {
			return err
		}
		data, err := json.Marshal(l)
		if err != nil {
			return err
		}
		return replacePrivate(filepath.Join(dir, "contributor.json"), data)
	})
}

func sendCall(c config.Config, cmd bridge.Command, body []byte, out, warnings io.Writer) error {
	epoch, readErr := generation(c.Dir)
	if readErr != nil {
		fmt.Fprintln(warnings, "omw: cannot read contributor mode:", readErr)
	}
	start := time.Now()
	res, err := clientRequest(c, "POST", "/command", body)
	if err == nil {
		defer res.Body.Close()
		err = printResponseWithWarnings(out, warnings, res)
	}
	if epoch == "" || readErr != nil {
		return err
	}
	action := cmd.Action
	if !knownAction(action) {
		action = "other"
	}
	browser := cmd.Browser
	if res != nil && browser == "" {
		browser = res.Header.Get("X-Omw-Browser")
	}
	if browser != bridge.Chrome && browser != bridge.Firefox {
		browser = "auto"
	}
	sample := callSample{bridge.Version, browser, action, failureClass(err), time.Since(start).Milliseconds()}
	saveErr := updateLedger(c.Dir, epoch, func(l *ledger) error {
		if len(l.Calls) >= callLimit {
			l.Calls = l.Calls[len(l.Calls)-callLimit+1:]
		}
		l.Calls = append(l.Calls, sample)
		return nil
	})
	if saveErr != nil {
		fmt.Fprintln(warnings, "omw: cannot save call statistics:", saveErr)
	}
	return err
}

func contributorCommand(dir string, args []string, out io.Writer) error {
	switch args[0] {
	case "stats":
		if len(args) != 1 {
			return errors.New("usage: omw stats")
		}
		l, err := readLedger(dir)
		if err != nil {
			return err
		}
		return json.NewEncoder(out).Encode(l.stats())
	case "report-issue":
		return reportIssue(dir, args[1:], out)
	}
	const usage = "usage: omw contributor on|off|status|clear"
	if len(args) != 2 {
		return errors.New(usage)
	}
	if args[1] == "status" {
		epoch, err := generation(dir)
		if err != nil {
			return err
		}
		state := "off"
		if os.Getenv("OMW_TELEMETRY") == "0" {
			state = "off (OMW_TELEMETRY=0)"
		} else if epoch != "" {
			state = "on"
		}
		_, err = fmt.Fprintln(out, state)
		return err
	}
	return locked(dir, func() error {
		marker := filepath.Join(dir, "contributor.enabled")
		switch args[1] {
		case "on":
			if os.Getenv("OMW_TELEMETRY") == "0" {
				return errors.New("unset OMW_TELEMETRY=0 to enable contributor mode")
			}
			if epoch, err := generation(dir); err != nil || epoch != "" {
				return err
			}
			return replacePrivate(marker, []byte(rand.Text()))
		case "off":
			return removeIfPresent(marker)
		case "clear":
			if _, err := os.Stat(marker); err == nil {
				if err := replacePrivate(marker, []byte(rand.Text())); err != nil {
					return err
				}
			} else if !errors.Is(err, os.ErrNotExist) {
				return err
			}
			return removeIfPresent(filepath.Join(dir, "contributor.json"))
		default:
			return errors.New(usage)
		}
	})
}

func removeIfPresent(path string) error {
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func reportIssue(dir string, args []string, out io.Writer) error {
	fs := flag.NewFlagSet("report-issue", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	action := fs.String("command", "", "")
	symptom := fs.String("symptom", "", "")
	if fs.Parse(args) != nil || fs.NArg() != 0 || !knownAction(*action) || !slices.Contains(strings.Fields(symptoms), *symptom) {
		return errors.New("usage: omw report-issue --command ACTION --symptom CLASS; classes: " + symptoms)
	}
	epoch, err := generation(dir)
	if err != nil {
		return err
	}
	if epoch == "" {
		return errors.New("reporting requires contributor mode; check omw contributor status")
	}
	key := bridge.Version + "/" + *action + "/" + *symptom
	count := 0
	err = updateLedger(dir, epoch, func(l *ledger) error {
		if l.Reports == nil {
			l.Reports = make(map[string]int)
		}
		if l.Reports[key] == 0 && len(l.Reports) >= reportLimit {
			return errors.New("report limit reached; review omw stats before running omw contributor clear")
		}
		l.Reports[key]++
		count = l.Reports[key]
		return nil
	})
	if err != nil {
		return err
	}
	if count == 0 {
		return errors.New("recording inactive or changed; check omw contributor status")
	}
	_, err = fmt.Fprintf(out, "## Observed behavior\n\n`%s` on omw %s: `%s`. Local report count: %d.\n\n<!-- Add a minimal example, expected behavior and a comparison before sharing. Omit private data. -->\n", *action, bridge.Version, *symptom, count)
	return err
}

type actionStats struct {
	Calls       int            `json:"calls"`
	SuccessRate float64        `json:"successRate"`
	P50         int64          `json:"p50Ms"`
	P95         int64          `json:"p95Ms"`
	Failures    map[string]int `json:"failures,omitempty"`
	ThenEval    int            `json:"failedThenEvaluate"`
	times       []int64
}

func (l ledger) stats() map[string]any {
	actions := make(map[string]*actionStats)
	for i, sample := range l.Calls {
		key := sample.Version + "/" + sample.Browser + "/" + sample.Action
		a := actions[key]
		if a == nil {
			a = &actionStats{Failures: make(map[string]int)}
			actions[key] = a
		}
		a.Calls++
		a.times = append(a.times, sample.MS)
		if sample.Failure == "" {
			a.SuccessRate++
		} else {
			a.Failures[sample.Failure]++
			if i+1 < len(l.Calls) && l.Calls[i+1].Action == "evaluate" && l.Calls[i+1].Browser == sample.Browser && l.Calls[i+1].Version == sample.Version {
				a.ThenEval++
			}
		}
	}
	for _, a := range actions {
		slices.Sort(a.times)
		a.SuccessRate /= float64(a.Calls)
		a.P50 = a.times[(a.Calls-1)/2]
		a.P95 = a.times[(95*a.Calls-1)/100]
	}
	return map[string]any{"actions": actions, "reports": l.Reports}
}
