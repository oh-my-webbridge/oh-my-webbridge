package skills

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestDetectTargetsAndInstallDetected(t *testing.T) {
	work := t.TempDir()
	home := filepath.Join(work, "home")
	configDir := filepath.Join(work, "omw-home")

	// Empty stray .claude without binary or .claude.json must not trigger Claude Code.
	if err := os.MkdirAll(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	// Cursor, Antigravity, OpenCode, and Pi markers exist.
	for _, rel := range []string{".cursor", ".gemini/config", ".config/opencode", ".pi/agent"} {
		if err := os.MkdirAll(filepath.Join(home, rel), 0700); err != nil {
			t.Fatal(err)
		}
	}
	// Antigravity skills symlinked onto ~/.agents/skills must be deduplicated cleanly.
	canonical := filepath.Join(home, ".agents", "skills")
	if err := os.MkdirAll(canonical, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(canonical, filepath.Join(home, ".gemini", "config", "skills")); err != nil {
		t.Fatal(err)
	}

	opts := DetectOptions{
		Home:     home,
		Getenv:   func(string) string { return "" },
		LookPath: func(string) (string, error) { return "", os.ErrNotExist },
	}
	installed, err := InstallDetected(configDir, "0.7.0", time.Unix(1_700_000_000, 0), opts)
	if err != nil {
		t.Fatalf("InstallDetected: %v", err)
	}

	gotClients := map[string]bool{}
	for _, entry := range installed {
		gotClients[entry.Client] = true
	}
	for _, want := range []string{"Agent Skills / Codex", "Cursor", "OpenCode", "Pi Agent"} {
		if !gotClients[want] {
			t.Errorf("missing expected installed client %q in %+v", want, installed)
		}
	}
	if gotClients["Claude Code"] {
		t.Errorf("unexpected Claude Code installation for stray ~/.claude")
	}
	if gotClients["Antigravity"] {
		t.Errorf("expected symlinked Antigravity target to deduplicate onto canonical ~/.agents/skills")
	}

	recorded, err := List(configDir)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(recorded) != 4 {
		t.Fatalf("got %d recorded entries, want 4: %+v", len(recorded), recorded)
	}
}

func TestInstallDetectedClaudeCodeCustomConfigDir(t *testing.T) {
	work := t.TempDir()
	home := filepath.Join(work, "home")
	customClaude := filepath.Join(work, "custom-home")
	configDir := filepath.Join(work, "omw-home")

	if err := os.MkdirAll(filepath.Join(home, ".local", "bin"), 0700); err != nil {
		t.Fatal(err)
	}
	claudeBin := filepath.Join(home, ".local", "bin", "claude")
	if err := os.WriteFile(claudeBin, []byte("#!/bin/sh\n"), 0755); err != nil {
		t.Fatal(err)
	}

	opts := DetectOptions{
		Home: home,
		Getenv: func(k string) string {
			if k == "CLAUDE_CONFIG_DIR" {
				return customClaude
			}
			return ""
		},
		LookPath: func(string) (string, error) { return "", os.ErrNotExist },
	}
	installed, err := InstallDetected(configDir, "0.7.0", time.Unix(1_700_000_000, 0), opts)
	if err != nil {
		t.Fatalf("InstallDetected: %v", err)
	}
	var foundClaude bool
	for _, entry := range installed {
		if entry.Client == "Claude Code" && entry.Dir == filepath.Join(customClaude, "skills") {
			foundClaude = true
		}
	}
	if !foundClaude {
		t.Fatalf("Claude Code not installed into %s: %+v", customClaude, installed)
	}
	entries, err := List(configDir)
	if err != nil || len(entries) != 2 || entries[1].Client != "Claude Code" {
		t.Fatalf("tracked custom client: %+v, %v", entries, err)
	}
}

func TestInstallDetectedTracksOnlyLiveTargets(t *testing.T) {
	home := t.TempDir()
	configDir := t.TempDir()
	legacy := filepath.Join(home, ".codex", "skills")
	if err := Install(legacy, false); err != nil {
		t.Fatal(err)
	}
	if err := Record(configDir, legacy, "0.6.0", time.Now()); err != nil {
		t.Fatal(err)
	}
	opts := DetectOptions{
		Home:     home,
		Getenv:   func(string) string { return "" },
		LookPath: func(string) (string, error) { return "", os.ErrNotExist },
	}
	if _, err := InstallDetected(configDir, "0.7.0", time.Now(), opts); err != nil {
		t.Fatal(err)
	}
	entries, err := List(configDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || !sameSkillPath(entries[0].Dir, filepath.Join(home, ".agents", "skills")) {
		t.Fatalf("tracked skills after migration: %+v", entries)
	}
}

func TestInstallDetectedPreservesCustomCodexReferences(t *testing.T) {
	home := t.TempDir()
	legacy := filepath.Join(home, ".codex", "skills")
	if err := Install(legacy, false); err != nil {
		t.Fatal(err)
	}
	notes := filepath.Join(legacy, "oh-my-webbridge", "references", "reference", "notes.mdx")
	if err := os.WriteFile(notes, []byte("local notes"), 0600); err != nil {
		t.Fatal(err)
	}
	opts := DetectOptions{
		Home:     home,
		Getenv:   func(string) string { return "" },
		LookPath: func(string) (string, error) { return "", os.ErrNotExist },
	}
	if _, err := InstallDetected(t.TempDir(), "0.7.0", time.Now(), opts); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(notes); err != nil || string(got) != "local notes" {
		t.Fatalf("custom reference: %q, %v", got, err)
	}
}

func TestInstallDetectedPreservesCustomCodexLinks(t *testing.T) {
	for _, linked := range []bool{false, true} {
		home := t.TempDir()
		legacy := filepath.Join(home, ".codex", "skills", "oh-my-webbridge")
		canonical := filepath.Join(home, ".agents", "skills", "oh-my-webbridge")
		for _, path := range []string{legacy, canonical} {
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
		}
		target := filepath.Join(home, "managed", "oh-my-webbridge")
		if err := Install(filepath.Dir(target), false); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, legacy); err != nil {
			if os.IsPermission(err) {
				t.Skip(err)
			}
			t.Fatal(err)
		}
		if linked {
			if err := os.Symlink(legacy, canonical); err != nil {
				t.Fatal(err)
			}
		}
		opts := DetectOptions{
			Home:     home,
			Getenv:   func(string) string { return "" },
			LookPath: func(string) (string, error) { return "", os.ErrNotExist },
		}
		if _, err := InstallDetected(t.TempDir(), "0.7.0", time.Now(), opts); err != nil {
			t.Fatal(err)
		}
		for _, path := range []string{legacy, canonical} {
			if _, err := os.Stat(filepath.Join(path, "SKILL.md")); err != nil {
				t.Errorf("linked=%v: %v", linked, err)
			}
		}
	}
}

func TestLegacySkillUsedByAnotherClient(t *testing.T) {
	for _, kind := range []string{
		"skill", "parent", "chain", "independent", "independent chain", "dependent chain",
		"custom codex", "inactive client", "inactive default profile", "trailing separator", "linked ancestor",
		"shared traversal", "independent traversal", "linked parent", "different destination", "notes only",
	} {
		t.Run(kind, func(t *testing.T) {
			home, config := t.TempDir(), t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			t.Setenv("CODEX_HOME", "")
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			t.Setenv("PATH", "")
			canonical := filepath.Join(home, ".agents", "skills", "oh-my-webbridge")
			legacy := filepath.Join(home, ".codex", "skills", "oh-my-webbridge")
			client := filepath.Join(home, ".cursor", "skills", "oh-my-webbridge")
			rawLink := func(target, path string) {
				t.Helper()
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(target, path); err != nil {
					if os.IsPermission(err) {
						t.Skip(err)
					}
					t.Fatal(err)
				}
			}
			link := func(target, path string) {
				t.Helper()
				rel, err := filepath.Rel(filepath.Dir(path), target)
				if err != nil {
					t.Fatal(err)
				}
				rawLink(rel, path)
			}
			independent := kind == "independent" || kind == "independent chain" || kind == "independent traversal"
			linked := independent || kind == "chain" || kind == "dependent chain" ||
				kind == "trailing separator" || kind == "linked ancestor" ||
				kind == "shared traversal" || kind == "linked parent" || kind == "different destination"
			if linked {
				if err := Install(filepath.Dir(canonical), false); err != nil {
					t.Fatal(err)
				}
				link(canonical, legacy)
			} else if kind == "notes only" {
				if err := os.MkdirAll(legacy, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(legacy, "notes.md"), []byte("keep"), 0600); err != nil {
					t.Fatal(err)
				}
			} else if err := Install(filepath.Dir(legacy), false); err != nil {
				t.Fatal(err)
			}
			switch kind {
			case "parent":
				link(filepath.Dir(legacy), filepath.Dir(client))
			case "independent":
				link(canonical, client)
			case "trailing separator", "linked ancestor":
				target := legacy + string(filepath.Separator)
				if kind == "linked ancestor" {
					alias := filepath.Join(home, ".agents", "alias")
					link(filepath.Dir(legacy), alias)
					target = alias + filepath.FromSlash("/../skills/oh-my-webbridge")
				}
				rawLink(target, client)
			case "linked parent", "shared traversal", "independent traversal", "different destination":
				if runtime.GOOS == "windows" {
					t.Skip("Windows resolves parent segments before following directory links")
				}
				via := filepath.Join(home, "shared", "guide")
				switch kind {
				case "linked parent":
					rawLink(legacy+"/..", filepath.Dir(client))
				case "different destination":
					if err := Install(filepath.Join(home, ".agents", "other"), false); err != nil {
						t.Fatal(err)
					}
					rawLink(legacy+"/../../other/oh-my-webbridge", via)
					link(via, client)
				case "independent traversal":
					rawLink(canonical+"/../oh-my-webbridge", via)
					link(via, client)
				default:
					rawLink("../.codex/skills/oh-my-webbridge/../oh-my-webbridge", via)
					link(via, client)
				}
				if _, err := os.Stat(filepath.Join(client, "SKILL.md")); err != nil {
					t.Fatal(err)
				}
			case "independent chain", "dependent chain":
				via := filepath.Join(home, "shared", "guide")
				if independent {
					link(canonical, via)
				} else {
					link(legacy, via)
				}
				link(via, client)
			case "custom codex":
				t.Setenv("CODEX_HOME", filepath.Join(home, "custom"))
				client = filepath.Join(os.Getenv("CODEX_HOME"), "skills", "oh-my-webbridge")
				link(legacy, client)
			case "inactive client", "inactive default profile":
				if kind == "inactive default profile" {
					t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, "work-profile"))
				}
				client = filepath.Join(home, ".claude", "skills", "oh-my-webbridge")
				link(legacy, client)
			default:
				link(legacy, client)
			}
			if _, err := InstallDetected(config, "0.7.0", time.Now(), DetectOptions{}); err != nil {
				t.Fatal(err)
			}
			check := func() {
				t.Helper()
				if kind == "notes only" {
					if got, err := os.ReadFile(filepath.Join(client, "notes.md")); err != nil || string(got) != "keep" {
						t.Fatalf("shared notes: %q, %v", got, err)
					}
				}
				for _, path := range []string{canonical, client} {
					if _, err := os.Stat(filepath.Join(path, "SKILL.md")); err != nil {
						t.Fatal(err)
					}
				}
				if independent {
					if _, err := os.Lstat(legacy); !os.IsNotExist(err) {
						t.Errorf("expected unused legacy link to be removed, got %v", err)
					}
				}
			}
			check()
			if _, err := RefreshInstalled(config, "0.7.1", time.Now()); err != nil {
				t.Fatal(err)
			}
			check()
		})
	}
}

func TestInstallDetectedKeepsRenamedSymlinkTargetRefreshable(t *testing.T) {
	home := t.TempDir()
	configDir := t.TempDir()
	parent := filepath.Join(home, ".agents", "skills")
	if err := os.MkdirAll(parent, 0700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(home, "custom-guide")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(parent, "oh-my-webbridge")); err != nil {
		if os.IsPermission(err) {
			t.Skip(err)
		}
		t.Fatal(err)
	}
	opts := DetectOptions{
		Home:     home,
		Getenv:   func(string) string { return "" },
		LookPath: func(string) (string, error) { return "", os.ErrNotExist },
	}
	if _, err := InstallDetected(configDir, "0.7.0", time.Now(), opts); err != nil {
		t.Fatal(err)
	}
	refreshed, err := RefreshInstalled(configDir, "0.7.1", time.Now())
	if err != nil || len(refreshed) != 1 || !sameSkillPath(refreshed[0], parent) {
		t.Fatalf("refresh via alias: %v, %v", refreshed, err)
	}
}
