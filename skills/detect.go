package skills

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// ClientTarget describes an installed agent client directory eligible for skill sync.
type ClientTarget struct {
	Client string `json:"client"`
	Dir    string `json:"dir"`
}

// TargetStatus summarizes one detected skill installation after InstallDetected runs.
type TargetStatus struct {
	Client  string `json:"client"`
	Dir     string `json:"dir"`
	Version string `json:"version"`
}

// DetectOptions allows deterministic overrides in tests while defaulting to os/exec.
type DetectOptions struct {
	Home     string
	Getenv   func(string) string
	LookPath func(string) (string, error)
}

func defaultDetectOptions(opts DetectOptions) DetectOptions {
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.Getenv == nil {
		opts.Getenv = os.Getenv
	}
	if opts.LookPath == nil {
		opts.LookPath = exec.LookPath
	}
	return opts
}

// DetectTargets returns the canonical ~/.agents/skills root plus each present
// agent client skills directory on this machine, without deduplication.
func DetectTargets(opts DetectOptions) []ClientTarget {
	return clientTargets(defaultDetectOptions(opts), false)
}

// Cleanup also checks links left by clients whose executable or profile is gone.
func clientTargets(opts DetectOptions, includeInactive bool) []ClientTarget {
	if opts.Home == "" {
		return nil
	}
	targets := []ClientTarget{
		{Client: "Agent Skills / Codex", Dir: filepath.Join(opts.Home, ".agents", "skills")},
	}
	if includeInactive || hasClaudeCode(opts) {
		claudeDir := strings.TrimSpace(opts.Getenv("CLAUDE_CONFIG_DIR"))
		if claudeDir == "" {
			claudeDir = filepath.Join(opts.Home, ".claude")
		} else if includeInactive {
			targets = append(targets, ClientTarget{
				Client: "Claude Code",
				Dir:    filepath.Join(opts.Home, ".claude", "skills"),
			})
		}
		targets = append(targets, ClientTarget{
			Client: "Claude Code",
			Dir:    filepath.Join(claudeDir, "skills"),
		})
	}
	if includeInactive || dirExists(filepath.Join(opts.Home, ".cursor")) || cmdExists(opts.LookPath, "cursor") {
		targets = append(targets, ClientTarget{
			Client: "Cursor",
			Dir:    filepath.Join(opts.Home, ".cursor", "skills"),
		})
	}
	if includeInactive || dirExists(filepath.Join(opts.Home, ".codeium", "windsurf")) {
		targets = append(targets, ClientTarget{
			Client: "Windsurf",
			Dir:    filepath.Join(opts.Home, ".codeium", "windsurf", "skills"),
		})
	}
	if includeInactive || dirExists(filepath.Join(opts.Home, ".gemini", "config")) || dirExists(filepath.Join(opts.Home, ".gemini", "antigravity")) {
		targets = append(targets, ClientTarget{
			Client: "Antigravity",
			Dir:    filepath.Join(opts.Home, ".gemini", "config", "skills"),
		})
	}
	if includeInactive || dirExists(filepath.Join(opts.Home, ".config", "opencode")) || cmdExists(opts.LookPath, "opencode") {
		targets = append(targets, ClientTarget{
			Client: "OpenCode",
			Dir:    filepath.Join(opts.Home, ".config", "opencode", "skills"),
		})
	}
	if includeInactive || dirExists(filepath.Join(opts.Home, ".pi", "agent")) {
		targets = append(targets, ClientTarget{
			Client: "Pi Agent",
			Dir:    filepath.Join(opts.Home, ".pi", "agent", "skills"),
		})
	}
	return targets
}

// InstallDetected installs or refreshes the bundled skill across all detected
// client directories, deduplicating symlinked aliases and pruning legacy Codex duplicates.
func InstallDetected(configDir, version string, now time.Time, opts DetectOptions) ([]TargetStatus, error) {
	opts = defaultDetectOptions(opts)
	targets := DetectTargets(opts)
	if len(targets) == 0 {
		return nil, errors.New("cannot determine user home directory")
	}

	var results []TargetStatus
	var errs []error
	seenKeys := make(map[string]bool)
	installTarget := func(target ClientTarget) {
		absDir, err := filepath.Abs(target.Dir)
		if err != nil {
			errs = append(errs, err)
			return
		}
		skillPath := filepath.Join(absDir, "oh-my-webbridge")
		// Drop broken symlinks left behind by moved profiles before checking target state.
		if info, err := os.Lstat(skillPath); err == nil && info.Mode()&os.ModeSymlink != 0 {
			if _, statErr := os.Stat(skillPath); errors.Is(statErr, os.ErrNotExist) {
				if err := os.Remove(skillPath); err != nil && !errors.Is(err, os.ErrNotExist) {
					errs = append(errs, err)
					return
				}
			}
		}

		if seenKeys[canonicalSkillKey(absDir)] {
			return
		}

		_, existErr := os.Stat(skillPath)
		refresh := existErr == nil
		if err := Install(absDir, refresh); err != nil {
			errs = append(errs, err)
			return
		}
		seenKeys[canonicalSkillKey(absDir)] = true
		results = append(results, TargetStatus{Client: target.Client, Dir: absDir, Version: version})
	}

	// Inspect legacy copies before another client can refresh one through a
	// link. If the canonical install failed, leave those copies untouched.
	canonicalDir := targets[0].Dir
	installTarget(targets[0])
	var retired []string
	canonicalTarget := filepath.Join(canonicalDir, "oh-my-webbridge")
	for _, codexSkills := range codexSkillDirs(opts) {
		if sameSkillPath(codexSkills, canonicalDir) {
			continue
		}
		if len(results) == 0 {
			seenKeys[canonicalSkillKey(codexSkills)] = true
			continue
		}
		retire, err := cleanupLegacyCodexSkill(codexSkills, canonicalTarget, opts)
		if err != nil {
			errs = append(errs, err)
		} else if retire {
			retired = append(retired, codexSkills)
		}
		if retire || err != nil {
			seenKeys[canonicalSkillKey(codexSkills)] = true
		}
	}
	for _, target := range targets[1:] {
		installTarget(target)
	}

	if err := recordTargets(configDir, results, retired, now); err != nil {
		errs = append(errs, err)
	}
	return results, errors.Join(errs...)
}

func hasClaudeCode(opts DetectOptions) bool {
	if cmdExists(opts.LookPath, "claude") {
		return true
	}
	claudeDir := strings.TrimSpace(opts.Getenv("CLAUDE_CONFIG_DIR"))
	if claudeDir == "" {
		claudeDir = filepath.Join(opts.Home, ".claude")
	}
	bins := []string{
		filepath.Join(opts.Home, ".local", "bin", "claude"),
		filepath.Join(claudeDir, "local", "claude"),
		filepath.Join(opts.Home, ".claude", "local", "claude"),
		filepath.Join(opts.Home, ".bun", "bin", "claude"),
		filepath.Join(opts.Home, ".npm-global", "bin", "claude"),
	}
	if runtime.GOOS == "windows" {
		if local := opts.Getenv("LOCALAPPDATA"); local != "" {
			bins = append(bins, filepath.Join(local, "Programs", "claude", "claude.exe"))
		}
		if data := opts.Getenv("APPDATA"); data != "" {
			bins = append(bins, filepath.Join(data, "npm", "claude.cmd"))
		}
		bins = append(bins,
			filepath.Join(opts.Home, ".local", "bin", "claude.exe"),
			filepath.Join(claudeDir, "local", "claude.exe"),
			filepath.Join(opts.Home, ".claude", "local", "claude.exe"),
			filepath.Join(opts.Home, ".bun", "bin", "claude.exe"),
			filepath.Join(opts.Home, ".npm-global", "bin", "claude.cmd"),
		)
	}
	for _, b := range bins {
		if fileExists(b) {
			return true
		}
	}
	if dirExists(claudeDir) && (fileExists(filepath.Join(opts.Home, ".claude.json")) || fileExists(filepath.Join(claudeDir, ".claude.json"))) {
		return true
	}
	extRoots := []string{
		filepath.Join(opts.Home, ".vscode", "extensions"),
		filepath.Join(opts.Home, ".vscode-insiders", "extensions"),
		filepath.Join(opts.Home, ".cursor", "extensions"),
		filepath.Join(opts.Home, ".windsurf", "extensions"),
	}
	for _, root := range extRoots {
		matches, _ := filepath.Glob(filepath.Join(root, "anthropic.claude-code-*"))
		if len(matches) > 0 {
			return true
		}
	}
	return false
}

func cmdExists(lookPath func(string) (string, error), name string) bool {
	if lookPath == nil {
		return false
	}
	_, err := lookPath(name)
	return err == nil
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// ClientName derives a readable client label from a tracked skills parent path.
func ClientName(dir string) string {
	clean := strings.ToLower(filepath.ToSlash(filepath.Clean(dir)))
	switch {
	case strings.Contains(clean, "/.agents/skills"):
		return "Agent Skills / Codex"
	case strings.Contains(clean, "claude"):
		return "Claude Code"
	case strings.Contains(clean, "/.cursor/"):
		return "Cursor"
	case strings.Contains(clean, "windsurf"):
		return "Windsurf"
	case strings.Contains(clean, "/.gemini/"):
		return "Antigravity"
	case strings.Contains(clean, "opencode"):
		return "OpenCode"
	case strings.Contains(clean, "/.pi/"):
		return "Pi Agent"
	default:
		return filepath.Base(filepath.Dir(dir))
	}
}
