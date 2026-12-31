package skills

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/gofrs/flock"
	docs "github.com/oh-my-webbridge/oh-my-webbridge/docs/content/docs"
)

// StateFile in the daemon configuration directory records installed skill
// directories and the release version last written to each.
const StateFile = "skills.json"

const maxStateBytes = 256 << 10

// Entry tracks one installed skill parent directory and its installed version.
type Entry struct {
	Client  string    `json:"client,omitempty"`
	Dir     string    `json:"dir"`
	Version string    `json:"version"`
	Updated time.Time `json:"updated"`
}

// List reads the tracked skill installations from configDir.
func List(configDir string) ([]Entry, error) {
	if configDir == "" {
		return nil, nil
	}
	return readEntries(filepath.Join(configDir, StateFile))
}

// Record stores parent in configDir/skills.json with version so future daemon
// releases can refresh it automatically.
func Record(configDir, parent, version string, now time.Time) error {
	abs, err := filepath.Abs(parent)
	if err != nil {
		return err
	}
	return recordTargets(configDir, []TargetStatus{{Dir: abs, Version: version}}, now)
}

func recordTargets(configDir string, targets []TargetStatus, now time.Time) error {
	if configDir == "" || len(targets) == 0 {
		return nil
	}
	if err := os.MkdirAll(configDir, 0700); err != nil {
		return err
	}
	lock := flock.New(filepath.Join(configDir, ".skills.lock"))
	if err := lock.Lock(); err != nil {
		return err
	}
	defer lock.Unlock()
	statePath := filepath.Join(configDir, StateFile)
	entries, err := readEntries(statePath)
	if err != nil {
		return err
	}
	entries, _ = normalizeAndDeduplicateEntries(entries, targets[0].Version)
	byKey := make(map[string]int, len(entries))
	for i := range entries {
		byKey[canonicalSkillKey(entries[i].Dir)] = i
	}
	for _, target := range targets {
		parent := canonicalSkillParent(target.Dir)
		key := canonicalSkillKey(parent)
		entry := Entry{Client: target.Client, Dir: parent, Version: target.Version, Updated: now.UTC()}
		if i, ok := byKey[key]; ok {
			if entry.Client == "" {
				entry.Client = entries[i].Client
			}
			entries[i] = entry
		} else {
			byKey[key] = len(entries)
			entries = append(entries, entry)
		}
	}
	return writeEntries(configDir, statePath, entries)
}

// RefreshInstalled updates any tracked skill directory whose recorded version
// differs from version and whose installation still exists on disk. Missing
// directories are pruned from skills.json.
func RefreshInstalled(configDir, version string, now time.Time) ([]string, error) {
	if configDir == "" {
		return nil, nil
	}
	statePath := filepath.Join(configDir, StateFile)
	if _, err := os.Stat(statePath); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	lock := flock.New(filepath.Join(configDir, ".skills.lock"))
	if err := lock.Lock(); err != nil {
		return nil, err
	}
	defer lock.Unlock()
	entries, err := readEntries(statePath)
	if err != nil {
		return nil, err
	}
	ts := now.UTC()
	var kept []Entry
	var refreshed []string
	var errs []error
	entries, changed := normalizeAndDeduplicateEntries(entries, version)

	canonicalDir, codexDirs, manageCodex := homeCodexPaths(entries)
	canonicalOK := false
	if manageCodex {
		var migErr error
		var migRefreshed []string
		var migChanged bool
		entries, migRefreshed, migChanged, canonicalOK, migErr = prepareCanonicalSkill(entries, canonicalDir, codexDirs, version, ts)
		refreshed = append(refreshed, migRefreshed...)
		changed = changed || migChanged
		if migErr != nil {
			errs = append(errs, migErr)
		}
		if canonicalOK {
			canonicalTarget := filepath.Join(canonicalDir, "oh-my-webbridge")
			for _, codexSkills := range codexDirs {
				if sameSkillPath(codexSkills, canonicalDir) {
					continue
				}
				removed, cleanErr := cleanupLegacyCodexSkill(codexSkills, canonicalTarget, DetectOptions{})
				if cleanErr != nil {
					errs = append(errs, cleanErr)
				}
				if removed {
					entries, changed = pruneSkillDir(entries, codexSkills, changed)
				}
			}
		}
	}

	seen := make(map[string]bool)
	for _, entry := range entries {
		guide := filepath.Join(entry.Dir, "oh-my-webbridge", "SKILL.md")
		if _, err := os.Stat(guide); errors.Is(err, fs.ErrNotExist) {
			changed = true
			continue
		}
		key := canonicalSkillKey(entry.Dir)
		if seen[key] {
			changed = true
			continue
		}
		seen[key] = true
		if entry.Version != version {
			if err := Install(entry.Dir, true); err != nil {
				errs = append(errs, err)
				kept = append(kept, entry)
				continue
			}
			entry.Version = version
			entry.Updated = ts
			refreshed = append(refreshed, entry.Dir)
			changed = true
		}
		kept = append(kept, entry)
	}
	if changed {
		if err := writeEntries(configDir, statePath, kept); err != nil {
			errs = append(errs, err)
		}
	}
	return refreshed, errors.Join(errs...)
}

func readEntries(path string) ([]Entry, error) {
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxStateBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxStateBytes {
		return nil, fmt.Errorf("%s exceeds %d bytes", path, maxStateBytes)
	}
	var entries []Entry
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	if entries == nil {
		return nil, fmt.Errorf("%s must contain a list of skill directories", path)
	}
	for i, entry := range entries {
		if !filepath.IsAbs(entry.Dir) {
			return nil, fmt.Errorf("%s: entry %d requires an absolute skill directory", path, i+1)
		}
	}
	return entries, nil
}

func writeEntries(dir, path string, entries []Entry) error {
	if entries == nil {
		entries = []Entry{}
	}
	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return err
	}
	if len(data)+1 > maxStateBytes {
		return fmt.Errorf("%s exceeds %d bytes", path, maxStateBytes)
	}
	f, err := os.CreateTemp(dir, ".skills-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(append(data, '\n')); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func canonicalSkillParent(abs string) string {
	// A recorded parent must still resolve <parent>/oh-my-webbridge on refresh.
	if resolved, err := resolveSymlinkDir(filepath.Join(abs, "oh-my-webbridge")); err == nil && filepath.Base(resolved) == "oh-my-webbridge" {
		return filepath.Dir(resolved)
	}
	if resolved, err := resolveSymlinkDir(abs); err == nil && resolved != "" {
		return resolved
	}
	return abs
}

func canonicalSkillKey(parent string) string {
	target := filepath.Join(parent, "oh-my-webbridge")
	key := target
	if resolved, err := filepath.EvalSymlinks(target); err == nil {
		key = resolved
	} else if abs, err := filepath.Abs(target); err == nil {
		key = abs
	}
	if runtime.GOOS == "windows" {
		return strings.ToLower(key)
	}
	return key
}

func normalizeAndDeduplicateEntries(entries []Entry, version string) ([]Entry, bool) {
	var out []Entry
	indexByKey := make(map[string]int, len(entries))
	changed := false
	for _, entry := range entries {
		guide := filepath.Join(entry.Dir, "oh-my-webbridge", "SKILL.md")
		if _, err := os.Stat(guide); errors.Is(err, fs.ErrNotExist) {
			changed = true
			continue
		}
		isAlias := false
		canonical := canonicalSkillParent(entry.Dir)
		if canonical != entry.Dir {
			entry.Dir = canonical
			isAlias = true
			changed = true
		}
		key := canonicalSkillKey(entry.Dir)
		if idx, exists := indexByKey[key]; exists {
			changed = true
			if !isAlias && out[idx].Dir != entry.Dir {
				out[idx].Dir = entry.Dir
			}
			if entry.Version == version && out[idx].Version != version {
				out[idx].Version = entry.Version
				out[idx].Updated = entry.Updated
			}
			continue
		}
		indexByKey[key] = len(out)
		out = append(out, entry)
	}
	return out, changed
}

func codexSkillDirs(opts DetectOptions) []string {
	codexDirs := []string{filepath.Join(opts.Home, ".codex", "skills")}
	if codexHome := strings.TrimSpace(opts.Getenv("CODEX_HOME")); codexHome != "" {
		extra := filepath.Join(codexHome, "skills")
		if !sameSkillPath(extra, codexDirs[0]) {
			codexDirs = append(codexDirs, extra)
		}
	}
	return codexDirs
}

func homeCodexPaths(entries []Entry) (string, []string, bool) {
	opts := defaultDetectOptions(DetectOptions{})
	if opts.Home == "" {
		return "", nil, false
	}
	canonicalDir := filepath.Join(opts.Home, ".agents", "skills")
	if abs, err := filepath.Abs(canonicalDir); err == nil {
		canonicalDir = abs
	}
	codexDirs := codexSkillDirs(opts)
	for _, entry := range entries {
		if sameSkillPath(entry.Dir, canonicalDir) {
			return canonicalDir, codexDirs, true
		}
		for _, codexDir := range codexDirs {
			if sameSkillPath(entry.Dir, codexDir) {
				return canonicalDir, codexDirs, true
			}
		}
	}
	return "", nil, false
}

func prepareCanonicalSkill(entries []Entry, canonicalDir string, codexDirs []string, version string, ts time.Time) ([]Entry, []string, bool, bool, error) {
	canonicalSkill := filepath.Join(canonicalDir, "oh-my-webbridge")
	guidePath := filepath.Join(canonicalSkill, "SKILL.md")
	_, guideErr := os.Stat(guidePath)
	canonicalExists := guideErr == nil
	if guideErr != nil && !errors.Is(guideErr, fs.ErrNotExist) {
		return entries, nil, false, false, guideErr
	}

	canonicalIdx := -1
	hasExistingLegacy := false
	for i, entry := range entries {
		if sameSkillPath(entry.Dir, canonicalDir) {
			canonicalIdx = i
			continue
		}
		for _, codexDir := range codexDirs {
			if sameSkillPath(entry.Dir, codexDir) {
				if _, err := os.Stat(filepath.Join(entry.Dir, "oh-my-webbridge", "SKILL.md")); err == nil {
					hasExistingLegacy = true
					break
				}
			}
		}
	}

	if canonicalIdx >= 0 && canonicalExists {
		if entries[canonicalIdx].Version == version {
			return entries, nil, false, true, nil
		}
		if err := Install(canonicalDir, true); err != nil {
			return entries, nil, false, false, err
		}
		entries[canonicalIdx].Version = version
		entries[canonicalIdx].Updated = ts
		return entries, []string{canonicalDir}, true, true, nil
	}

	if !hasExistingLegacy && !canonicalExists {
		return entries, nil, false, false, nil
	}
	_, lstatErr := os.Lstat(canonicalSkill)
	if err := Install(canonicalDir, lstatErr == nil); err != nil {
		return entries, nil, false, false, err
	}
	if canonicalIdx >= 0 {
		entries[canonicalIdx].Version = version
		entries[canonicalIdx].Updated = ts
	} else {
		entries = append(entries, Entry{Dir: canonicalDir, Version: version, Updated: ts})
	}
	return entries, []string{canonicalDir}, true, true, nil
}

func legacySkillInUse(codexSkills string, legacy fs.FileInfo, opts DetectOptions) bool {
	opts = defaultDetectOptions(opts)
	clients := clientTargets(opts, true)
	for _, dir := range codexSkillDirs(opts) {
		if !sameSkillPath(dir, codexSkills) {
			clients = append(clients, ClientTarget{Dir: dir})
		}
	}
	legacyPath := filepath.Join(codexSkills, "oh-my-webbridge")
	for _, client := range clients {
		path := filepath.Join(client.Dir, "oh-my-webbridge")
		if sameSkillPath(path, legacyPath) && (legacy.IsDir() || usesSkillLink(path, legacy)) {
			return true
		}
	}
	return false
}

// Two clients can reach the same guide through independent chains. Compare
// each link itself and keep the legacy path if the chain cannot be resolved.
func usesSkillLink(path string, legacy fs.FileInfo) bool {
	for range 64 {
		info, err := os.Lstat(path)
		if err != nil || os.SameFile(info, legacy) {
			return true
		}
		if info.Mode()&os.ModeSymlink == 0 {
			return false
		}
		link, err := os.Readlink(path)
		if err != nil {
			return true
		}
		// Let the filesystem resolve ".." after any linked ancestor. Joining
		// or cleaning first can redirect the lookup to a different profile.
		if !filepath.IsAbs(link) {
			dir, _ := filepath.Split(path)
			link = dir + link
		}
		path = strings.TrimRight(filepath.FromSlash(link), string(filepath.Separator))
		if base := filepath.Base(path); base == "." || base == ".." {
			return true
		}
	}
	return true
}

func cleanupLegacyCodexSkill(codexSkills, canonicalTarget string, opts DetectOptions) (bool, error) {
	codexTarget := filepath.Join(codexSkills, "oh-my-webbridge")
	info, err := os.Lstat(codexTarget)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	lockPath := filepath.Join(codexSkills, ".oh-my-webbridge.lock")
	lock := flock.New(lockPath)
	if err := lock.Lock(); err != nil {
		return false, err
	}
	removed := false
	defer func() {
		_ = lock.Unlock()
		if removed {
			_ = os.Remove(lockPath)
		}
	}()

	// Re-check under lock.
	info, err = os.Lstat(codexTarget)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if legacySkillInUse(codexSkills, info, opts) {
		return false, nil
	}
	if info.Mode()&os.ModeSymlink != 0 {
		// The canonical installation may itself depend on the legacy link.
		canonical, err := os.Lstat(canonicalTarget)
		if err != nil {
			return false, err
		}
		if !canonical.IsDir() || !sameSkillPath(codexTarget, canonicalTarget) {
			return false, nil
		}
		if err := os.Remove(codexTarget); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return false, err
		}
		removed = true
		slog.Info("removed duplicate codex skill link", "path", codexTarget)
		return true, nil
	}
	if !info.IsDir() || sameSkillPath(codexTarget, canonicalTarget) {
		return false, nil
	}
	managed, err := isManagedSkillCopy(codexTarget)
	if err != nil {
		return false, err
	}
	if !managed {
		slog.Warn("kept duplicate skill with custom files", "path", codexTarget)
		return false, nil
	}
	if err := os.RemoveAll(codexTarget); err != nil {
		return false, err
	}
	removed = true
	slog.Info("removed duplicate codex skill", "path", codexTarget)
	return true, nil
}

func isManagedSkillCopy(dir string) (bool, error) {
	guidePath := filepath.Join(dir, "SKILL.md")
	guideInfo, err := os.Lstat(guidePath)
	if err != nil || !guideInfo.Mode().IsRegular() {
		return false, nil
	}
	data, err := os.ReadFile(guidePath)
	if err != nil || !bytes.Contains(data, []byte("oh-my-webbridge")) {
		return false, nil
	}
	clean := true
	err = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		if entry.Type()&os.ModeSymlink != 0 {
			clean = false
			return fs.SkipAll
		}
		name := entry.Name()
		if entry.Type().IsRegular() && (relSlash == "SKILL.md" || name == ".DS_Store" || name == "Thumbs.db") {
			return nil
		}
		if relSlash == "references" && entry.IsDir() {
			return nil
		}
		if path, ok := strings.CutPrefix(relSlash, "references/"); ok {
			if shipped, err := fs.Stat(docs.References, path); err == nil && shipped.Mode().Type() == entry.Type() {
				return nil
			}
		}
		clean = false
		return fs.SkipAll
	})
	if err != nil {
		return false, err
	}
	return clean, nil
}

func pruneSkillDir(entries []Entry, dir string, changed bool) ([]Entry, bool) {
	var out []Entry
	for _, entry := range entries {
		if sameSkillPath(entry.Dir, dir) {
			changed = true
			continue
		}
		out = append(out, entry)
	}
	return out, changed
}

func sameSkillPath(a, b string) bool {
	absA, errA := filepath.Abs(a)
	absB, errB := filepath.Abs(b)
	if errA == nil && errB == nil {
		if absA == absB || (runtime.GOOS == "windows" && strings.EqualFold(absA, absB)) {
			return true
		}
	}
	if infoA, errA := os.Stat(a); errA == nil {
		if infoB, errB := os.Stat(b); errB == nil && os.SameFile(infoA, infoB) {
			return true
		}
	}
	evalA, errA := filepath.EvalSymlinks(a)
	evalB, errB := filepath.EvalSymlinks(b)
	if errA == nil && errB == nil {
		return evalA == evalB || (runtime.GOOS == "windows" && strings.EqualFold(evalA, evalB))
	}
	return false
}
