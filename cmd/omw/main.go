package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/oh-my-webbridge/oh-my-webbridge/internal/bridge"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/config"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/service"
	"github.com/oh-my-webbridge/oh-my-webbridge/internal/update"
	"github.com/oh-my-webbridge/oh-my-webbridge/skills"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "omw:", err)
		os.Exit(1)
	}
}
func run(args []string) error {
	// The daemon logs instead; every other command starts with the reminder.
	if len(args) == 0 || args[0] != "serve" {
		remind(os.Stderr)
	}
	if len(args) == 1 && (args[0] == "--version" || args[0] == "version") {
		fmt.Println(bridge.Version)
		return nil
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" {
		fmt.Println("oh-my-webbridge " + bridge.Version + `

omw serve [--cdp ws://127.0.0.1:9222/devtools/browser/...] [--home DIR]
                                foreground daemon
omw start                       start a background daemon (idempotent)
omw stop                        stop this daemon gracefully; leaves tabs open
omw status | doctor             authenticated diagnostics, one line per browser on stderr
omw setup [--non-interactive] [--skills] [--no-open]
                                start the daemon, sync skills across agent clients, and pair
omw pair [--no-open] [--code]   pair an extension via launch link, auto-discovery, or 6-digit code
omw connection                  print the private token, the key fingerprints and
                                the encryption of each extension connection
omw profiles list               list paired browser profiles
omw profiles rename ID ALIAS    set a local profile name
omw profiles bind ID SESSION    resolve an old browser-only session
omw call [--browser BROWSER | --profile ALIAS] [--timeout-ms N] SESSION ACTION [JSON|-]
                                run one action (read JSON from stdin with -)
omw capabilities (--browser BROWSER | --profile ALIAS) [ACTION]
                                inspect a browser before starting a session
omw contributor on|off|status|clear
                                manage local call statistics (off by default)
omw stats                       show recent call timings and failures
omw report-issue --command ACTION --symptom CLASS
                                count a symptom and print a local issue draft
omw service install             start the daemon at login (launchd, systemd or the
                                Windows Run key) and start it now
omw service uninstall           remove the login entry and stop the daemon
omw update [--check | --daemon]
                                install the latest release now and restart the
                                daemon, report it, or wake the running daemon
omw filters [status | update [--file PATH]]
                                inspect or hot-reload adblock filters.bin
omw skill                       print the bundled agent guide
omw install-skill --auto [--quiet]
                                install the guide in detected agent clients
omw install-skill [--refresh] [DIRECTORY]
                                install or refresh the guide and offline references

Use OMW_HOME for a separate configuration directory. The browser endpoint is
fixed at 127.0.0.1:17373; no network-facing bind is supported.

The daemon installs releases without breaking changes on its own. Set
OMW_UPDATE=notify (or "update": "notify" in config.json) to be reminded
instead, or OMW_UPDATE=off to stop checking.`)
		return nil
	}
	if args[0] == "install-skill" {
		return installSkillCommand(args[1:], os.Stdout)
	}
	switch args[0] {
	case "contributor", "stats", "report-issue":
		dir, err := config.Dir()
		if err != nil {
			return err
		}
		return contributorCommand(dir, args, os.Stdout)
	}
	var options serveOptions
	if args[0] == "serve" {
		var err error
		if options, err = parseServe(args[1:]); err != nil {
			return err
		}
		// --home selects the configuration directory like OMW_HOME, for login
		// entries that cannot set environment variables (the Windows Run key).
		if options.home != "" {
			if err = os.Setenv("OMW_HOME", options.home); err != nil {
				return err
			}
		}
	}
	c, err := config.Load()
	if err != nil {
		return err
	}
	switch args[0] {
	case "skill":
		fmt.Print(skills.Guide)
		return nil
	case "serve":
		if options.cdpSet {
			c.CDP = options.cdp
		}
		return serve(c)
	case "setup":
		return setupCommand(c, args[1:], os.Stdout)
	case "pair":
		return pairCommand(c, args[1:], os.Stdout, os.Stdin)
	case "connection":
		return connection(c, os.Stdout, os.Stderr)
	case "status", "doctor":
		if args[0] == "doctor" {
			fmt.Fprintln(os.Stderr, "config:", filepath.Join(c.Dir, "config.json"), "(keep private)")
			if err := updateLine(c); err != nil {
				return err
			}
		}
		return status(c)
	case "update":
		return updateCommand(c, args[1:])
	case "filters":
		return filtersCommand(c, args[1:])
	case "stop":
		return request(c, "POST", "/shutdown", nil)
	case "start":
		return start(c)
	case "profiles":
		if len(args) == 2 && args[1] == "list" {
			return request(c, "GET", "/profiles", nil)
		}
		if len(args) == 4 && (args[1] == "rename" || args[1] == "bind") {
			field := "alias"
			if args[1] == "bind" {
				field = "session"
			}
			body, err := json.Marshal(map[string]string{"id": args[2], field: args[3]})
			if err != nil {
				return err
			}
			return request(c, "POST", "/profiles", body)
		}
		return errors.New("usage: omw profiles list | rename ID ALIAS | bind ID SESSION")
	case "capabilities":
		flags := flag.NewFlagSet("capabilities", flag.ContinueOnError)
		profile := flags.String("profile", "", "profile alias or ID")
		browser := flags.String("browser", "", "chrome or firefox")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if (*profile == "" && *browser != bridge.Chrome && *browser != bridge.Firefox) || (*profile != "" && *browser != "") || flags.NArg() > 1 {
			return errors.New("usage: omw capabilities (--browser chrome|firefox | --profile ALIAS) [ACTION]")
		}
		query := map[string]string{}
		if flags.NArg() == 1 {
			query["action"] = flags.Arg(0)
		}
		body, err := json.Marshal(map[string]any{"browser": *browser, "profile": *profile, "action": "capabilities", "args": query})
		if err != nil {
			return err
		}
		return request(c, "POST", "/command", body)
	case "call":
		cmd, err := callCommand(args[1:], os.Stdin)
		if err != nil {
			return err
		}
		body, err := json.Marshal(cmd)
		if err != nil {
			return err
		}
		return sendCall(c, cmd, body, os.Stdout, os.Stderr)
	case "service":
		switch {
		case len(args) == 2 && args[1] == "install":
			if err := service.Install(c.Dir); err != nil {
				return err
			}
			// launchd and systemd start the daemon when they load the entry;
			// the Run key only applies at the next login.
			if runtime.GOOS == "windows" {
				return start(c)
			}
			return nil
		case len(args) == 2 && args[1] == "uninstall":
			if err := service.Uninstall(); err != nil {
				return err
			}
			// Removing the Run key leaves a running daemon in place.
			if runtime.GOOS == "windows" {
				return stopIfRunning(c)
			}
			return nil
		}
		return errors.New("usage: omw service install | omw service uninstall")
	default:
		return fmt.Errorf("unknown command %q; run omw help", args[0])
	}
}

const serveUsage = "usage: omw serve [--cdp ws://...] [--home DIR]"

type serveOptions struct {
	cdp    string
	cdpSet bool
	home   string
}

// parseServe reads the flags of omw serve. An empty --cdp is an error here;
// serve reads "" in config.json as no endpoint.
func parseServe(args []string) (serveOptions, error) {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	var options serveOptions
	flags.StringVar(&options.cdp, "cdp", "", "")
	flags.StringVar(&options.home, "home", "", "")
	if err := flags.Parse(args); err != nil {
		return options, fmt.Errorf("%w; %s", err, serveUsage)
	}
	if flags.NArg() != 0 {
		return options, errors.New(serveUsage)
	}
	flags.Visit(func(f *flag.Flag) { options.cdpSet = options.cdpSet || f.Name == "cdp" })
	if options.cdpSet {
		if _, err := bridge.ParseCDP(options.cdp); err != nil {
			return options, err
		}
	}
	if options.home != "" {
		home, err := filepath.Abs(options.home)
		if err != nil {
			return options, err
		}
		options.home = home
	}
	return options, nil
}

const callUsage = "usage: omw call [--browser chrome|firefox | --profile ALIAS] [--timeout-ms N] SESSION ACTION [JSON|-]"

// callCommand builds the command that omw call sends. Flags come before the
// session; "--" ends them, for a session name that starts with "-". Without
// --timeout-ms the daemon applies its default deadline.
func callCommand(args []string, stdin io.Reader) (bridge.Command, error) {
	flags := flag.NewFlagSet("call", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	browser := flags.String("browser", "", "")
	profile := flags.String("profile", "", "")
	timeout := flags.Int("timeout-ms", 0, "")
	if err := flags.Parse(args); err != nil {
		return bridge.Command{}, fmt.Errorf("%w; %s", err, callUsage)
	}
	set := map[string]bool{}
	flags.Visit(func(f *flag.Flag) { set[f.Name] = true })
	if set["profile"] && (set["browser"] || *profile == "") {
		return bridge.Command{}, errors.New(callUsage)
	}
	if set["browser"] && *browser != bridge.Chrome && *browser != bridge.Firefox {
		return bridge.Command{}, errors.New("--browser must be chrome or firefox")
	}
	if set["timeout-ms"] && (*timeout < 1 || *timeout > 120000) {
		return bridge.Command{}, errors.New("--timeout-ms must be 1 to 120000")
	}
	rest := flags.Args()
	if len(rest) < 2 || len(rest) > 3 {
		return bridge.Command{}, errors.New(callUsage)
	}
	raw := []byte(`{}`)
	if len(rest) == 3 {
		if rest[2] == "-" {
			var err error
			if raw, err = io.ReadAll(io.LimitReader(stdin, 2<<20)); err != nil {
				return bridge.Command{}, err
			}
		} else {
			raw = []byte(rest[2])
		}
	}
	if !json.Valid(raw) || len(bytes.TrimSpace(raw)) == 0 || bytes.TrimSpace(raw)[0] != '{' {
		return bridge.Command{}, errors.New("args must be a JSON object")
	}
	return bridge.Command{Session: rest[0], Action: rest[1], Browser: *browser, Profile: *profile, Args: raw, TimeoutMS: *timeout}, nil
}

// Pairing can poll for five minutes. Reuse the loopback connection between reads.
var daemonTransport = &http.Transport{IdleConnTimeout: 30 * time.Second}

func clientRequest(c config.Config, method, path string, body []byte) (*http.Response, error) {
	req, err := http.NewRequest(method, "http://"+c.Address+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	timeout := 5 * time.Second
	switch path {
	case "/command":
		timeout = 125 * time.Second
	case "/update", "/filters":
		timeout = 65 * time.Second
	}
	return (&http.Client{Timeout: timeout, Transport: daemonTransport}).Do(req)
}
func request(c config.Config, method, path string, body []byte) error {
	res, err := clientRequest(c, method, path, body)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return printResponseWithWarnings(os.Stdout, os.Stderr, res)
}

func leadingResultWarnings(prefix []byte) []string {
	dec := json.NewDecoder(bytes.NewReader(prefix))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return nil
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil
		}
		if key == "result" {
			tok, err := dec.Token()
			if err != nil || tok != json.Delim('{') || !dec.More() {
				return nil
			}
			firstKey, err := dec.Token()
			if err != nil || firstKey != "warnings" {
				return nil
			}
			var warnings []string
			if err := dec.Decode(&warnings); err != nil {
				return nil
			}
			return warnings
		}
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return nil
		}
	}
	return nil
}

func printResponseWithWarnings(out, warnOut io.Writer, res *http.Response) error {
	if res.StatusCode >= 400 || warnOut == nil {
		return printResponse(out, res)
	}
	prefix, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil {
		return err
	}
	for _, w := range leadingResultWarnings(prefix) {
		fmt.Fprintln(warnOut, "omw: warning:", w)
	}
	_, err = io.Copy(out, io.MultiReader(bytes.NewReader(prefix), res.Body))
	return err
}

func printResponse(out io.Writer, res *http.Response) error {
	if res.StatusCode >= 400 {
		prefix, err := io.ReadAll(io.LimitReader(res.Body, bridge.MaxMessage+1))
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, io.MultiReader(bytes.NewReader(prefix), res.Body)); err != nil {
			return err
		}
		var reply struct {
			Error *struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if len(prefix) <= bridge.MaxMessage && json.Unmarshal(prefix, &reply) == nil && reply.Error != nil {
			code := reply.Error.Code
			if code != "" && len(code) <= 64 && strings.IndexFunc(code, func(r rune) bool {
				return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_')
			}) == -1 {
				return &callFault{res.StatusCode, code}
			}
		}
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	_, err := io.Copy(out, res.Body)
	return err
}

// decode reads one JSON reply of an authenticated request.
func decode(res *http.Response, out any) error {
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return err
	}
	if res.StatusCode >= 400 {
		return fmt.Errorf("HTTP %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}
	return json.Unmarshal(body, out)
}

// pairCommand starts a Pair v1 + 6-digit pairing session, optionally opens the
// local launch URL, and handles interactive SAS confirmation.
func pairCommand(c config.Config, args []string, out io.Writer, in io.Reader) error {
	flags := flag.NewFlagSet("pair", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	noOpen := flags.Bool("no-open", false, "do not launch the default browser")
	codeOnly := flags.Bool("code", false, "print the 6-digit fallback code without opening a browser")
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 {
		return errors.New("usage: omw pair [--no-open] [--code]")
	}
	interactive := !*codeOnly && isInteractiveInput(in)
	path := "/pairing"
	if !interactive {
		path += "?mode=code"
	}
	res, err := clientRequest(c, "POST", path, nil)
	if err != nil {
		return fmt.Errorf("the daemon is not running; start it with omw start: %w", err)
	}
	var started struct {
		Code      string `json:"code"`
		SID       string `json:"sid"`
		LaunchURL string `json:"launch_url"`
		Expires   int    `json:"expires_in_seconds"`
	}
	if err = decode(res, &started); err != nil {
		return fmt.Errorf("start pairing: %w", err)
	}
	if len(started.Code) != 6 {
		return fmt.Errorf("start pairing: unexpected code %q", started.Code)
	}
	if interactive && started.LaunchURL != "" {
		fmt.Fprintf(out, "Pair URL: %s\n", started.LaunchURL)
		if !*noOpen {
			if err := openBrowserURL(started.LaunchURL); err != nil {
				fmt.Fprintf(out, "Open the link above in your browser, or use the manual code below.\n")
			} else {
				fmt.Fprintf(out, "Opening browser setup. Confirm matching SAS code here once the extension connects.\n")
			}
		}
	}
	fmt.Fprintf(out, "Manual 6-digit fallback code (expires in %d min): %s %s\n", started.Expires/60, started.Code[:3], started.Code[3:])

	var prompt pairingPrompt
	scanner := bufio.NewScanner(in)
	expired := errors.New("the pairing session expired; run omw pair again")
	deadline := time.Now().Add(time.Duration(started.Expires)*time.Second + time.Second)

	for time.Now().Before(deadline) {
		res, err = clientRequest(c, "GET", "/pairing", nil)
		if err != nil {
			return fmt.Errorf("check pairing: %w", err)
		}
		var state bridge.PairingState
		if err = decode(res, &state); err != nil {
			return fmt.Errorf("check pairing: %w", err)
		}
		if started.SID != "" && state.SID != "" && started.SID != state.SID {
			return errors.New("another pairing session replaced this one")
		}
		// Re-read the list after Enter before interpreting a candidate number.
		if prompt.answered {
			prompt.answered = false
			if state.State == "proposed" && slices.Equal(prompt.shown, state.Proposals) {
				if err := handleProposalDecision(c, state.SID, prompt.shown, scanner.Text(), out); err != nil {
					fmt.Fprintf(out, "%v\n", err)
				}
				continue
			}
		}
		switch state.State {
		case "paired":
			name := map[string]string{bridge.Chrome: "Chrome", bridge.Firefox: "Firefox"}[state.Browser]
			if name == "" {
				name = state.Browser
			}
			fmt.Fprintf(out, "Paired with %s.\n", name)
			return nil
		case "expired":
			return expired
		case "proposed":
			if !interactive || len(state.Proposals) == 0 {
				time.Sleep(500 * time.Millisecond)
				continue
			}
			prompt.show(state.Proposals, scanner, out)
			select {
			case scanned := <-prompt.input:
				prompt.input = nil
				if !scanned {
					if err := scanner.Err(); err != nil {
						return fmt.Errorf("read pairing decision: %w", err)
					}
					interactive = false
					fmt.Fprintln(out, "Input closed. Use the manual code to finish pairing.")
					continue
				}
				prompt.answered = prompt.shown != nil
			case <-time.After(400 * time.Millisecond):
			}
		default:
			time.Sleep(500 * time.Millisecond)
		}
	}
	return expired
}

type pairingPrompt struct {
	shown    []bridge.PairCandidate
	input    <-chan bool
	answered bool
}

func (p *pairingPrompt) show(candidates []bridge.PairCandidate, scanner *bufio.Scanner, out io.Writer) {
	if p.input != nil {
		// A partially typed line belongs to the list that started the read.
		if p.shown != nil && !slices.Equal(p.shown, candidates) {
			p.shown = nil
			fmt.Fprintln(out, "\nPairing requests changed. Press Enter to review the current codes.")
		}
		return
	}
	p.shown = candidates
	printProposals(out, candidates)
	ready := make(chan bool, 1)
	p.input = ready
	go func() { ready <- scanner.Scan() }()
}

func printProposals(out io.Writer, candidates []bridge.PairCandidate) {
	fmt.Fprintln(out)
	if len(candidates) > 1 {
		fmt.Fprintf(out, "WARNING: %d extensions requested this pairing session.\n", len(candidates))
	} else {
		fmt.Fprintln(out, "Incoming Pair v1 request:")
	}
	for i, cand := range candidates {
		source := cand.Browser
		if cand.Browser == bridge.Chrome {
			if cand.Official {
				source = "Chrome (Chrome Web Store)"
			} else {
				source = "Chrome (unpacked / other extension)"
			}
		}
		fmt.Fprintf(out, "  [%d] %s  SAS: %s  Origin: %s  Key: %s\n", i+1, source, cand.SAS, cand.Origin, cand.KeyFingerprint)
	}
	if len(candidates) > 1 {
		fmt.Fprintf(out, "Enter candidate number [1-%d] matching browser SAS (or n to reject): ", len(candidates))
	} else {
		fmt.Fprintf(out, "Confirm SAS %s matches browser [Y/n]: ", candidates[0].SAS)
	}
}

func handleProposalDecision(c config.Config, sid string, candidates []bridge.PairCandidate, line string, out io.Writer) error {
	if len(candidates) == 0 {
		return nil
	}
	low := strings.ToLower(strings.TrimSpace(line))
	if low == "n" || low == "no" {
		for _, cand := range candidates {
			if err := sendPairDecision(c, sid, cand.ID, true); err != nil {
				return fmt.Errorf("reject pairing: %w", err)
			}
		}
		fmt.Fprintln(out, "Rejected candidate(s).")
		return nil
	}
	var chosen bridge.PairCandidate
	if len(candidates) == 1 {
		if low != "" && low != "y" && low != "yes" && low != "1" {
			return errors.New("enter Y/Enter to approve, or n to reject")
		}
		chosen = candidates[0]
	} else {
		idx, err := strconv.Atoi(low)
		if err != nil || idx < 1 || idx > len(candidates) {
			return fmt.Errorf("multiple candidates present; enter a number between 1 and %d, or n to reject", len(candidates))
		}
		chosen = candidates[idx-1]
	}
	if err := sendPairDecision(c, sid, chosen.ID, false); err != nil {
		return fmt.Errorf("approve pairing: %w", err)
	}
	fmt.Fprintf(out, "Approved candidate (%s). Finalizing encrypted channel...\n", chosen.Origin)
	return nil
}

func sendPairDecision(c config.Config, sid, id string, reject bool) error {
	body, err := json.Marshal(map[string]any{"sid": sid, "proposal_id": id, "reject": reject})
	if err != nil {
		return err
	}
	res, err := clientRequest(c, "POST", "/pairing/approve", body)
	if err != nil {
		return err
	}
	return decode(res, &struct{}{})
}

func isInteractiveInput(in io.Reader) bool {
	f, ok := in.(*os.File)
	return ok && terminalInput(f)
}

func openBrowserURL(rawURL string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", rawURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", rawURL)
	default:
		cmd = exec.Command("xdg-open", rawURL)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func installSkillCommand(args []string, out io.Writer) error {
	flags := flag.NewFlagSet("install-skill", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	refresh := flags.Bool("refresh", false, "replace bundled files in an existing installation")
	auto := flags.Bool("auto", false, "detect agent client directories and sync bundled skills")
	quiet := flags.Bool("quiet", false, "suppress per-client output lines")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *auto && (*refresh || flags.NArg() != 0) {
		return errors.New("usage: omw install-skill --auto [--quiet]")
	}
	dir, err := config.Dir()
	if err != nil && (*auto || flags.NArg() == 0) {
		return err
	}
	if *auto {
		installed, err := skills.InstallDetected(dir, bridge.Version, time.Now(), skills.DetectOptions{})
		if !*quiet {
			for _, item := range installed {
				fmt.Fprintf(out, "%s: %s (v%s)\n", item.Client, filepath.Join(item.Dir, "oh-my-webbridge"), item.Version)
			}
		}
		return err
	}
	if *refresh && flags.NArg() == 0 {
		refreshed, err := skills.RefreshInstalled(dir, bridge.Version, time.Now())
		if err != nil {
			return err
		}
		if !*quiet {
			fmt.Fprintf(out, "refreshed %d skill installation(s)\n", len(refreshed))
		}
		return nil
	}
	if flags.NArg() != 1 {
		return errors.New("usage: omw install-skill --auto [--quiet] | --refresh [DIRECTORY] | DIRECTORY")
	}
	parent := flags.Arg(0)
	if err := skills.Install(parent, *refresh); err != nil {
		return err
	}
	if err != nil {
		slog.Warn("locate skill registry", "error", err)
	} else if err := skills.Record(dir, parent, bridge.Version, time.Now()); err != nil {
		slog.Warn("record installed skill", "dir", parent, "error", err)
	}
	return nil
}

func setupCommand(c config.Config, args []string, out io.Writer) error {
	flags := flag.NewFlagSet("setup", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	nonInteractive := flags.Bool("non-interactive", false, "skip waiting for browser pairing")
	skillsOnly := flags.Bool("skills", false, "only sync agent skills")
	noOpen := flags.Bool("no-open", false, "do not launch the browser automatically during pairing")
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 {
		return errors.New("usage: omw setup [--non-interactive] [--skills] [--no-open]")
	}

	if !*skillsOnly {
		if err := start(c); err != nil {
			return err
		}
	}

	installed, err := skills.InstallDetected(c.Dir, bridge.Version, time.Now(), skills.DetectOptions{})
	if err != nil {
		return fmt.Errorf("sync agent skills: %w", err)
	}
	fmt.Fprintf(out, "Synced skills for %d client(s):\n", len(installed))
	for _, item := range installed {
		fmt.Fprintf(out, "  - %s: %s (v%s)\n", item.Client, item.Dir, item.Version)
	}
	if *skillsOnly {
		return nil
	}

	res, err := clientRequest(c, "GET", "/status", nil)
	if err != nil {
		return fmt.Errorf("check connected browsers: %w", err)
	}
	var rep struct {
		Browsers []bridge.BrowserStatus `json:"browsers"`
	}
	if err := decode(res, &rep); err != nil {
		return fmt.Errorf("check connected browsers: %w", err)
	}
	var connectedCount int
	for _, b := range rep.Browsers {
		if b.Connected {
			connectedCount++
		}
	}
	switch {
	case connectedCount > 0:
		fmt.Fprintf(out, "%d browser profile(s) already connected.\n", connectedCount)
	case *nonInteractive:
		fmt.Fprintln(out, "No browser connected. Run `omw pair` to connect Chrome or Firefox.")
		return nil
	default:
		var pArgs []string
		if *noOpen {
			pArgs = append(pArgs, "--no-open")
		}
		if err := pairCommand(c, pArgs, out, os.Stdin); err != nil {
			return err
		}
	}

	fmt.Fprintln(out, "\nNext: try asking your agent:")
	fmt.Fprintln(out, `  "Use oh-my-webbridge to summarize the current browser tab."`)
	return nil
}

// status prints the daemon's /status JSON and one line per browser on stderr.
func status(c config.Config) error {
	res, err := clientRequest(c, "GET", "/status", nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return err
	}
	if _, err = os.Stdout.Write(body); err != nil {
		return err
	}
	if res.StatusCode >= 400 {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	var report struct {
		Version  string                 `json:"version"`
		Protocol int                    `json:"protocol"`
		Browsers []bridge.BrowserStatus `json:"browsers"`
	}
	if err = json.Unmarshal(body, &report); err != nil {
		return fmt.Errorf("read status: %w", err)
	}
	for _, browser := range []string{bridge.Chrome, bridge.Firefox} {
		line := browser + ": not connected"
		for _, b := range report.Browsers {
			if b.Browser == browser && b.Connected {
				line = browser + ": connected"
				if b.BrowserVersion != "" {
					line += " (" + b.BrowserVersion + ")"
				}
				compat := b.Compatibility
				if compat == "" {
					compat = "unknown-release"
				}
				ext := b.ExtensionVersion
				if ext == "" {
					ext = "unknown"
				}
				line += fmt.Sprintf(" extension %s, daemon %s (%s)", ext, report.Version, compat)
			} else if b.Browser == browser && b.Compatibility == "incompatible-protocol" {
				component := "extension"
				if b.Protocol > report.Protocol {
					component = "daemon"
				}
				line = fmt.Sprintf("%s: incompatible extension protocol %d, daemon protocol %d; update the %s and reconnect", browser, b.Protocol, report.Protocol, component)
			}
		}
		fmt.Fprintln(os.Stderr, line)
	}
	return nil
}

// serve runs the daemon. A native CDP endpoint from config.json is checked as
// --cdp is, before the daemon listens.
func serve(c config.Config) error {
	if c.Address != config.Address {
		return fmt.Errorf("address must be %s", config.Address)
	}
	if c.CDP != "" {
		if _, err := bridge.ParseCDP(c.CDP); err != nil {
			return fmt.Errorf("cdp endpoint %q: %w", c.CDP, err)
		}
	}
	mode, err := updateMode(c)
	if err != nil {
		return err
	}
	exe, err := executable()
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", c.Address)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	api := bridge.New(c)
	if api.Channel, err = bridge.LoadChannel(c.Dir); err != nil {
		return err
	}
	api.Shutdown = stop
	var restarting atomic.Bool
	api.Restart = func() {
		restarting.Store(true)
		stop()
	}
	var adblockEnabled atomic.Bool
	if c.Adblock || strings.EqualFold(os.Getenv("OMW_ADBLOCK"), "true") || os.Getenv("OMW_ADBLOCK") == "1" {
		adblockEnabled.Store(true)
	}
	if adblockEnabled.Load() {
		if cached, state, ok, err := update.ReadCachedFilters(c.Dir); err != nil {
			slog.Warn("ignore invalid cached filters", "error", err)
		} else if ok {
			api.Hub.SetFilters(state.SHA256, cached)
		}
	}
	if refreshed, err := skills.RefreshInstalled(c.Dir, bridge.Version, time.Now()); err != nil {
		slog.Warn("refresh installed skills", "error", err)
	} else if len(refreshed) > 0 {
		slog.Info("refreshed installed skills", "count", len(refreshed), "version", bridge.Version)
	}
	updateTrigger := make(chan struct{}, 1)
	watchReloadSignal(ctx, updateTrigger)
	controller := update.NewController(update.Daemon{
		Dir:            c.Dir,
		Exe:            exe,
		Current:        bridge.Version,
		Mode:           mode,
		URL:            updateURL(),
		FiltersURL:     filtersURL(),
		FiltersEnabled: adblockEnabled.Load,
		Idle:           func() bool { return api.Hub.Inflight() == 0 },
		Restart:        api.Restart,
		FirstCheck:     30 * time.Second,
		Trigger:        updateTrigger,
		OnFilters:      api.Hub.SetFilters,
	})
	api.Hub.OnAdblock = func(enabled bool) {
		adblockEnabled.Store(enabled)
		if !enabled {
			return
		}
		if cached, state, ok, err := update.ReadCachedFilters(c.Dir); err == nil && ok {
			api.Hub.SetFilters(state.SHA256, cached)
		}
		go func() {
			_, _, _ = controller.CheckFiltersNow(ctx)
		}()
	}
	api.CheckUpdate = func(reqCtx context.Context) (any, error) {
		state, installed, err := controller.CheckUpdateNow(reqCtx, ctx)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"checked":    state.Checked,
			"current":    state.Current,
			"latest":     state.Latest,
			"installed":  state.Installed,
			"restarting": installed,
			"breaking":   state.Breaking,
			"security":   state.Security,
			"error":      state.Error,
		}, nil
	}
	api.FiltersStatus = func() any {
		state, err := update.ReadFilterState(c.Dir)
		if err != nil {
			return map[string]any{"error": err.Error()}
		}
		return state
	}
	api.UpdateFilters = func(reqCtx context.Context, path string, raw []byte) (any, error) {
		if path != "" || len(raw) > 0 {
			source := "upload"
			if path != "" {
				source = path
				var err error
				raw, err = os.ReadFile(path)
				if err != nil {
					return nil, err
				}
			}
			saved, err := update.SaveCachedFilters(c.Dir, raw, bridge.Version, source, time.Now())
			if err != nil {
				return nil, err
			}
			api.Hub.SetFilters(saved.SHA256, raw)
			return map[string]any{"updated": true, "state": saved}, nil
		}
		state, updated, err := controller.CheckFiltersNow(reqCtx)
		if err != nil {
			return nil, err
		}
		return map[string]any{"updated": updated, "state": state}, nil
	}
	api.SkillsStatus = func() (any, error) {
		entries, err := skills.List(c.Dir)
		if err != nil {
			return nil, err
		}
		if entries == nil {
			entries = []skills.Entry{}
		}
		for i := range entries {
			if entries[i].Client == "" {
				entries[i].Client = skills.ClientName(entries[i].Dir)
			}
		}
		return map[string]any{"version": bridge.Version, "entries": entries}, nil
	}
	api.RefreshSkills = func() (any, error) {
		refreshed, err := skills.RefreshInstalled(c.Dir, bridge.Version, time.Now())
		if err != nil {
			return nil, err
		}
		return map[string]any{"version": bridge.Version, "refreshed": refreshed}, nil
	}
	go controller.Run(ctx)
	server := &http.Server{Handler: api.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 125 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		<-ctx.Done()
		api.Hub.Close()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			slog.Error("shutdown", "error", err)
		}
	}()
	slog.Info("bridge ready", "address", c.Address, "protocol", bridge.Protocol, "update", mode)
	err = server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		<-shutdownDone
		if restarting.Load() {
			return relaunch(c, exe)
		}
		return nil
	}
	return err
}

// stopIfRunning asks a running daemon to exit; no daemon is not an error.
func stopIfRunning(c config.Config) error {
	res, err := clientRequest(c, "POST", "/shutdown", nil)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("stop the daemon: HTTP %d", res.StatusCode)
	}
	fmt.Println("stopped")
	return nil
}

func start(c config.Config) error {
	res, err := clientRequest(c, "GET", "/status", nil)
	if err == nil {
		res.Body.Close()
		if res.StatusCode == 200 {
			fmt.Println("already running")
			return nil
		}
		return fmt.Errorf("port occupied or credential mismatch (HTTP %d)", res.StatusCode)
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// Keep one bounded startup log; normal operation emits no per-request logs.
	log, err := os.OpenFile(filepath.Join(c.Dir, "daemon.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	defer log.Close()
	process, err := detach(exe, []string{"serve"}, append(os.Environ(), "OMW_HOME="+c.Dir), log)
	if err != nil {
		return err
	}
	_ = process.Release()
	for range 40 {
		time.Sleep(50 * time.Millisecond)
		res, err = clientRequest(c, "GET", "/status", nil)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				fmt.Println("started")
				return nil
			}
			if res.StatusCode == 401 {
				return errors.New("daemon credential mismatch")
			}
		}
	}
	b, _ := os.ReadFile(filepath.Join(c.Dir, "daemon.log"))
	return fmt.Errorf("daemon did not become ready: %s", strings.TrimSpace(string(b)))
}
