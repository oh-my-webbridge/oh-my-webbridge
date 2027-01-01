package skills

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestInvalidSkillRegistrySurvivesRefresh(t *testing.T) {
	for name, contents := range map[string]string{
		"incomplete":      "{",
		"trailing data":   "[] extra",
		"second list":     "[]\n[]",
		"null list":       "null",
		"null entry":      "[null]",
		"missing folder":  "[{}]",
		"relative folder": `[{"dir":"client"}]`,
		"too large":       "[]" + strings.Repeat(" ", 256<<10),
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, StateFile)
			if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := List(dir); err == nil {
				t.Error("read invalid registry")
			}
			if _, err := RefreshInstalled(dir, "0.7.1", time.Now()); err == nil {
				t.Error("refreshed invalid registry")
			}
			if err := Record(dir, t.TempDir(), "0.7.1", time.Now()); err == nil {
				t.Error("updated invalid registry")
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != contents {
				t.Fatalf("original registry changed, read error: %v", err)
			}
		})
	}
}

func TestOversizedSkillRegistryWrite(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, StateFile)
	if err := os.WriteFile(path, []byte("[]"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Record(dir, t.TempDir(), strings.Repeat("1", maxStateBytes), time.Now()); err == nil {
		t.Fatal("oversized registry written")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "[]" {
		t.Fatalf("original registry changed, read error: %v", err)
	}
}

func TestRecordAndRefreshInstalledSkills(t *testing.T) {
	configDir := t.TempDir()
	parent1 := t.TempDir()
	parent2 := t.TempDir()

	if err := Install(parent1, false); err != nil {
		t.Fatal(err)
	}
	if err := Record(configDir, parent1, "0.4.0", time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := Record(configDir, parent2, "0.4.0", time.Now()); err != nil {
		t.Fatal(err)
	}

	guide1 := filepath.Join(parent1, "oh-my-webbridge", "SKILL.md")
	if err := os.WriteFile(guide1, []byte("outdated guide"), 0600); err != nil {
		t.Fatal(err)
	}

	refreshed, err := RefreshInstalled(configDir, "0.4.1", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	abs1, _ := filepath.Abs(parent1)
	if len(refreshed) != 1 || refreshed[0] != abs1 {
		t.Fatalf("refreshed = %v, want [%s]", refreshed, abs1)
	}
	got, err := os.ReadFile(guide1)
	if err != nil || string(got) != Guide {
		t.Fatalf("guide was not refreshed: err=%v len=%d", err, len(got))
	}

	entries, err := List(configDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Dir != abs1 || entries[0].Version != "0.4.1" {
		t.Fatalf("unexpected entries after pruning missing dir: %+v", entries)
	}
}

func TestRecordAndRefreshDeduplicatesSymlinkedSkills(t *testing.T) {
	configDir := t.TempDir()
	realParent := t.TempDir()
	aliasParent := t.TempDir()

	if err := Install(realParent, false); err != nil {
		t.Fatal(err)
	}
	aliasTarget := filepath.Join(aliasParent, "oh-my-webbridge")
	if err := os.Symlink(filepath.Join(realParent, "oh-my-webbridge"), aliasTarget); err != nil {
		if os.IsPermission(err) {
			t.Skipf("creating directory symlink: %v", err)
		}
		t.Fatal(err)
	}

	if err := Record(configDir, realParent, "0.4.0", time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := Record(configDir, aliasParent, "0.4.0", time.Now()); err != nil {
		t.Fatal(err)
	}
	entries, err := List(configDir)
	if err != nil {
		t.Fatal(err)
	}
	absReal, _ := filepath.Abs(realParent)
	absAlias, _ := filepath.Abs(aliasParent)
	if len(entries) != 1 || !sameSkillPath(entries[0].Dir, absReal) || entries[0].Dir == absAlias {
		t.Fatalf("expected canonical single entry [%s], got %+v", absReal, entries)
	}

	// Also verify RefreshInstalled deduplicates pre-existing duplicate entries.
	if err := writeEntries(configDir, filepath.Join(configDir, StateFile), []Entry{
		{Dir: aliasParent, Version: "0.4.0", Updated: time.Now().UTC()},
		{Dir: absReal, Version: "0.4.0", Updated: time.Now().UTC()},
	}); err != nil {
		t.Fatal(err)
	}
	refreshed, err := RefreshInstalled(configDir, "0.4.1", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(refreshed) != 1 {
		t.Fatalf("expected 1 refreshed canonical dir, got %v", refreshed)
	}
	entries, err = List(configDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Version != "0.4.1" {
		t.Fatalf("expected 1 deduplicated entry at 0.4.1, got %+v", entries)
	}
}

func TestRefreshPreservesEditsInLegacyCodexCopies(t *testing.T) {
	for _, tc := range []struct {
		file, client string
		refreshOnly  bool
	}{
		{"SKILL.md", "", false},
		{"references/reference/cli.mdx", "", false},
		{"SKILL.md", ".cursor", false},
		{"references/reference/cli.mdx", ".claude", true},
	} {
		t.Run(filepath.Join(tc.client, tc.file), func(t *testing.T) {
			home, config := t.TempDir(), t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			t.Setenv("PATH", "")
			legacy := filepath.Join(home, ".codex", "skills")
			if err := Install(legacy, false); err != nil {
				t.Fatal(err)
			}
			if err := Record(config, legacy, "0.7.0", time.Now()); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(legacy, "oh-my-webbridge")
			if tc.client != "" {
				parent := filepath.Join(home, tc.client, "skills")
				if err := os.MkdirAll(parent, 0700); err != nil {
					t.Fatal(err)
				}
				link := filepath.Join(parent, "oh-my-webbridge")
				if err := os.Symlink(dir, link); err != nil {
					if os.IsPermission(err) {
						t.Skip(err)
					}
					t.Fatal(err)
				}
				dir = link
			}
			path := filepath.Join(dir, tc.file)
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			edited := string(data) + "\nLocal changes\n"
			if err := os.WriteFile(path, []byte(edited), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.refreshOnly {
				_, err = RefreshInstalled(config, "0.7.1", time.Now())
			} else {
				_, err = InstallDetected(config, "0.7.1", time.Now(), DetectOptions{})
			}
			if err != nil {
				t.Fatal(err)
			}
			entries, err := List(config)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 1 || !sameSkillPath(entries[0].Dir, filepath.Join(home, ".agents", "skills")) {
				t.Fatalf("still tracking the edited copy: %+v", entries)
			}
			if _, err := RefreshInstalled(config, "0.7.2", time.Now()); err != nil {
				t.Fatal(err)
			}
			if got, err := os.ReadFile(path); err != nil || string(got) != edited {
				t.Fatalf("lost edits in %s after migration and refresh: %v", path, err)
			}
		})
	}
}

func TestRefreshMigratesAndCleansLegacyCodexSkills(t *testing.T) {
	t.Run("removes unmodified duplicate and symlink while keeping canonical", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("USERPROFILE", home)
		customCodex := t.TempDir()
		t.Setenv("CODEX_HOME", customCodex)

		configDir := t.TempDir()
		agentsSkills := filepath.Join(home, ".agents", "skills")
		codexSkills := filepath.Join(home, ".codex", "skills")
		customCodexSkills := filepath.Join(customCodex, "skills")

		if err := Install(agentsSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := Install(codexSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(customCodexSkills, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(agentsSkills, "oh-my-webbridge"), filepath.Join(customCodexSkills, "oh-my-webbridge")); err != nil {
			if os.IsPermission(err) {
				t.Skipf("creating symlink: %v", err)
			}
			t.Fatal(err)
		}

		if err := Record(configDir, agentsSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}
		if err := Record(configDir, codexSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}

		refreshed, err := RefreshInstalled(configDir, "0.6.1", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		absAgents, _ := filepath.Abs(agentsSkills)
		if len(refreshed) != 1 || refreshed[0] != absAgents {
			t.Fatalf("refreshed = %v, want [%s]", refreshed, absAgents)
		}
		if _, err := os.Lstat(filepath.Join(codexSkills, "oh-my-webbridge")); !os.IsNotExist(err) {
			t.Fatalf("expected ~/.codex duplicate to be removed, got err=%v", err)
		}
		if _, err := os.Lstat(filepath.Join(customCodexSkills, "oh-my-webbridge")); !os.IsNotExist(err) {
			t.Fatalf("expected CODEX_HOME duplicate symlink to be removed, got err=%v", err)
		}
		if _, err := os.Stat(filepath.Join(agentsSkills, "oh-my-webbridge", "SKILL.md")); err != nil {
			t.Fatalf("expected canonical SKILL.md to remain: %v", err)
		}

		entries, err := List(configDir)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Dir != absAgents || entries[0].Version != "0.6.1" {
			t.Fatalf("unexpected entries after cleanup: %+v", entries)
		}
	})

	t.Run("migrates legacy codex-only installation to ~/.agents/skills", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("USERPROFILE", home)
		t.Setenv("CODEX_HOME", "")

		configDir := t.TempDir()
		agentsSkills := filepath.Join(home, ".agents", "skills")
		codexSkills := filepath.Join(home, ".codex", "skills")

		if err := Install(codexSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := Record(configDir, codexSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}

		refreshed, err := RefreshInstalled(configDir, "0.6.1", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		absAgents, _ := filepath.Abs(agentsSkills)
		if len(refreshed) != 1 || refreshed[0] != absAgents {
			t.Fatalf("refreshed = %v, want [%s]", refreshed, absAgents)
		}
		if _, err := os.Stat(filepath.Join(agentsSkills, "oh-my-webbridge", "SKILL.md")); err != nil {
			t.Fatalf("expected migrated canonical SKILL.md: %v", err)
		}
		if _, err := os.Lstat(filepath.Join(codexSkills, "oh-my-webbridge")); !os.IsNotExist(err) {
			t.Fatalf("expected legacy ~/.codex skill to be removed, got err=%v", err)
		}

		entries, err := List(configDir)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Dir != absAgents || entries[0].Version != "0.6.1" {
			t.Fatalf("unexpected entries after migration: %+v", entries)
		}
	})

	t.Run("preserves ~/.codex/skills when custom user files exist", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("USERPROFILE", home)
		t.Setenv("CODEX_HOME", "")

		configDir := t.TempDir()
		agentsSkills := filepath.Join(home, ".agents", "skills")
		codexSkills := filepath.Join(home, ".codex", "skills")

		if err := Install(agentsSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := Install(codexSkills, false); err != nil {
			t.Fatal(err)
		}
		notesPath := filepath.Join(codexSkills, "oh-my-webbridge", "notes.md")
		if err := os.WriteFile(notesPath, []byte("keep custom notes"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := Record(configDir, agentsSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}
		if err := Record(configDir, codexSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}

		if _, err := RefreshInstalled(configDir, "0.6.1", time.Now()); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(notesPath)
		if err != nil || string(got) != "keep custom notes" {
			t.Fatalf("custom notes.md should be preserved, got %q err=%v", got, err)
		}
	})

	t.Run("does not remove ~/.codex/skills if canonical install fails", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("USERPROFILE", home)
		t.Setenv("CODEX_HOME", "")

		configDir := t.TempDir()
		agentsParent := filepath.Join(home, ".agents")
		// Block ~/.agents/skills creation with a regular file at ~/.agents.
		if err := os.WriteFile(agentsParent, []byte("blocker"), 0600); err != nil {
			t.Fatal(err)
		}
		codexSkills := filepath.Join(home, ".codex", "skills")
		if err := Install(codexSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := Record(configDir, codexSkills, "0.6.0", time.Now()); err != nil {
			t.Fatal(err)
		}

		path := filepath.Join(codexSkills, "oh-my-webbridge", "SKILL.md")
		if err := os.WriteFile(path, []byte("local changes"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := RefreshInstalled(configDir, "0.6.1", time.Now()); err == nil {
			t.Fatal("expected error when ~/.agents is blocked")
		}
		if got, err := os.ReadFile(path); err != nil || string(got) != "local changes" {
			t.Fatalf("legacy guide changed on canonical failure: %v", err)
		}
	})

	t.Run("does not double-refresh symlink alias alongside canonical and legacy", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("USERPROFILE", home)
		t.Setenv("CODEX_HOME", "")

		configDir := t.TempDir()
		agentsSkills := filepath.Join(home, ".agents", "skills")
		claudeSkills := filepath.Join(home, ".claude", "skills")
		codexSkills := filepath.Join(home, ".codex", "skills")

		if err := Install(agentsSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := Install(codexSkills, false); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(claudeSkills, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(agentsSkills, "oh-my-webbridge"), filepath.Join(claudeSkills, "oh-my-webbridge")); err != nil {
			if os.IsPermission(err) {
				t.Skipf("creating symlink: %v", err)
			}
			t.Fatal(err)
		}

		if err := writeEntries(configDir, filepath.Join(configDir, StateFile), []Entry{
			{Dir: claudeSkills, Version: "0.6.0", Updated: time.Now().UTC()},
			{Dir: agentsSkills, Version: "0.6.0", Updated: time.Now().UTC()},
			{Dir: codexSkills, Version: "0.6.0", Updated: time.Now().UTC()},
		}); err != nil {
			t.Fatal(err)
		}

		refreshed, err := RefreshInstalled(configDir, "0.6.1", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		absAgents, _ := filepath.Abs(agentsSkills)
		if len(refreshed) != 1 || refreshed[0] != absAgents {
			t.Fatalf("refreshed = %v, want single [%s]", refreshed, absAgents)
		}
		entries, err := List(configDir)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Dir != absAgents || entries[0].Version != "0.6.1" {
			t.Fatalf("unexpected entries: %+v", entries)
		}
	})
}
