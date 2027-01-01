package skills

import (
	"bytes"
	"crypto/sha256"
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
	return recordTargets(configDir, []TargetStatus{{Dir: abs, Version: version}}, nil, now)
}

func recordTargets(configDir string, targets []TargetStatus, retired []string, now time.Time) error {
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
	for _, dir := range retired {
		entries, _ = pruneSkillDir(entries, dir, false)
	}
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
	// A failed migration can leave an unchecked copy in the registry. Don't
	// overwrite its files in the general refresh pass below.
	skipRefresh := make(map[string]bool)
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
			for _, dir := range codexDirs {
				skipRefresh[canonicalSkillKey(dir)] = true
			}
		}
		if canonicalOK {
			canonicalTarget := filepath.Join(canonicalDir, "oh-my-webbridge")
			for _, codexSkills := range codexDirs {
				if sameSkillPath(codexSkills, canonicalDir) {
					continue
				}
				retired, cleanErr := cleanupLegacyCodexSkill(codexSkills, canonicalTarget, DetectOptions{})
				if cleanErr != nil {
					errs = append(errs, cleanErr)
					skipRefresh[canonicalSkillKey(codexSkills)] = true
					continue
				}
				if retired {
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
		if !skipRefresh[key] && entry.Version != version {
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
	for _, client := range clients {
		path := filepath.Join(client.Dir, "oh-my-webbridge")
		if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if usesSkillPath(path, legacy) {
			return true
		}
	}
	return false
}

// A link followed by ".." is still needed to reach the next directory.
// Expand the outermost link first, leaving the remaining path intact.
func usesSkillPath(path string, legacy fs.FileInfo) bool {
	const sep = string(filepath.Separator)
	for range 64 {
		var link string
		volume := filepath.VolumeName(path)
		for part := strings.TrimRight(path, sep); len(part) > len(volume); {
			info, err := os.Lstat(part)
			if err != nil || os.SameFile(info, legacy) {
				return true
			}
			if info.Mode()&os.ModeSymlink != 0 {
				link = part
			}
			dir, _ := filepath.Split(part)
			part = strings.TrimRight(dir, sep)
		}
		if link == "" {
			return false
		}
		target, err := os.Readlink(link)
		if err != nil {
			return true
		}
		if !filepath.IsAbs(target) {
			dir, _ := filepath.Split(link)
			target = dir + target
		}
		path = filepath.FromSlash(target) + path[len(link):]
	}
	return true
}

// The result tells refresh to retire a removed or locally edited copy from
// skills.json. A shared path can stay on disk without receiving updates.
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
	shared := legacySkillInUse(codexSkills, info, opts)
	if info.Mode()&os.ModeSymlink != 0 {
		if shared {
			return false, nil
		}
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
	managed, err := isManagedSkillCopy(codexTarget, shared)
	if err != nil {
		return false, err
	}
	if !managed {
		slog.Warn("kept duplicate skill with custom files", "path", codexTarget)
		return true, nil
	}
	if shared {
		return false, nil
	}
	if err := os.RemoveAll(codexTarget); err != nil {
		return false, err
	}
	removed = true
	slog.Info("removed duplicate codex skill", "path", codexTarget)
	return true, nil
}

func isManagedSkillCopy(dir string, shared bool) (bool, error) {
	files := os.DirFS(dir)
	manifest := sha256.New()
	current, hasGuide, extra := true, false, false
	// Extra files prevent deletion. A shared copy only gets refreshed, which
	// leaves unrelated files alone and can fill in missing bundled files.
	unrelated := func(entry fs.DirEntry) error {
		if !shared {
			extra = true
			return fs.SkipAll
		}
		if entry.IsDir() {
			return fs.SkipDir
		}
		return nil
	}
	err := fs.WalkDir(files, ".", func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == "." || (entry.IsDir() && path == "references") {
			return nil
		}
		if entry.Type().IsRegular() && (entry.Name() == ".DS_Store" || entry.Name() == "Thumbs.db") {
			return nil
		}
		var bundled []byte
		switch {
		case path == "SKILL.md" && entry.Type().IsRegular():
			hasGuide = true
			bundled = []byte(Guide)
		case strings.HasPrefix(path, "references/"):
			ref := strings.TrimPrefix(path, "references/")
			shipped, err := fs.Stat(docs.References, ref)
			if errors.Is(err, fs.ErrNotExist) {
				return unrelated(entry)
			}
			if err != nil {
				return err
			}
			if shipped.Mode().Type() != entry.Type() {
				extra = true
				return fs.SkipAll
			}
			if entry.IsDir() {
				return nil
			}
			bundled, err = docs.References.ReadFile(ref)
			if err != nil {
				return err
			}
		default:
			return unrelated(entry)
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.Size() > 1<<20 {
			extra = true
			return fs.SkipAll
		}
		data, err := fs.ReadFile(files, path)
		if err != nil {
			return err
		}
		current = current && bytes.Equal(data, bundled)
		fmt.Fprintf(manifest, "%x  %s\n", sha256.Sum256(data), path)
		return nil
	})
	if err != nil || extra || (!hasGuide && !shared) {
		return false, err
	}
	return current || isLegacyBundle(fmt.Sprintf("%x", manifest.Sum(nil))), nil
}

// Before automatic client detection, installs recorded a version but no file
// hashes. Only recognize complete published bundles, using the SHA-256 of
// sha256sum output for SKILL.md and its references in WalkDir order.
func isLegacyBundle(digest string) bool {
	switch digest {
	case "e3cbc24be7e2c6b27d9298147fe46b99f80d5205898f3a5bcae4f911ea7f1bf2", // 0.1.1
		"abdf439e77d09d8116e7c6afa5911f5b9627cc69bdfa4b121ce6990a64c3f529", // 0.2.0–0.2.1
		"2a9818f0774bd86085e18144531e44d6f1844c75399d28a928b0e45febcff2bc", // 0.2.2
		"3da5beabe6018a64df30c59c3db8894efd2ede7a0b307085bafe0dca75acb378", // 0.3.0
		"dec43089b66d049ba476cc6bb08c30117d27f937df2486a6b4043d266a355d53", // 0.3.1
		"ad23912be2962c9379740247466c25da355dd5348e19df55e8a1d9664a305be5", // 0.4.0
		"bef0e736040d05bd214fe0734cdfc2233e35c698f0a131f9fd8b7e7431f7e35c", // 0.4.1
		"6b8d2355a1974f907c522902c059a575cc047e9718eba5ba5cd157006e0f03cc", // 0.5.0
		"2f3ed8581092d2e615367d648fd96b38989c86b32f8621224e6cc4254eb1afa2", // 0.6.0–0.6.1
		"f14de1cf1b0337857c4fbcb10414096ce4546a20355031bea6e9f4f283998f1d", // 0.6.2
		"2e92939d32064117220c593bc71f24ef376dafdbaceebd90b3e44a69d95270ad": // 0.7.0
		return true
	}
	return false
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
