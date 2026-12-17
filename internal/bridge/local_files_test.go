package bridge

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestInspectFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix file paths")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	source, search := filepath.Join(root, "source"), filepath.Join(root, "archive")
	for _, p := range []string{source, search} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	name := "说明 文档.pdf"
	candidate := filepath.Join(search, name)
	if err := os.WriteFile(candidate, []byte("A"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(search, filepath.Join(search, "link")); err != nil {
		t.Fatal(err)
	}
	input := fileInput{Source: source, Search: search}
	for _, path := range []string{filepath.Join(source, name), candidate, filepath.Join(source, "offline", name)} {
		u := url.URL{Scheme: "file", Path: path, Fragment: "page=7"}
		input.Links = append(input.Links, struct{ BookmarkID, URL string }{"item", u.String()})
	}
	scan, err := inspectFiles(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if scan.Skipped != 1 || len(scan.Items[0].Candidates) != 1 || scan.Items[1].Status != "outside" || scan.Items[2].Status != "unavailable" {
		t.Fatal("scope or coverage mismatch")
	}
	match := scan.Items[0].Candidates[0]
	if !scan.valid(input, "item", match.CandidateID) || scan.valid(input, "other", match.CandidateID) {
		t.Fatal("candidate identity mismatch")
	}
	if err := os.Rename(source, source+"-offline"); err != nil {
		t.Fatal(err)
	}
	if scan.valid(input, "item", match.CandidateID) {
		t.Fatal("source directory disappeared")
	}
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	if scan.valid(input, "item", match.CandidateID) {
		t.Fatal("source directory replaced")
	}
}

func TestLocalFileURLSegments(t *testing.T) {
	for _, raw := range []string{
		"file:///books/one%2Ftwo.pdf",
		"file:///books/one%2ftwo.pdf",
		"file:///books/reading list%2Fone.pdf",
		"file:///books/手冊%2Fone.pdf",
		"file:///books/one%00two.pdf",
		"file:///books/%FF.pdf",
		"file:///books/index.pdf?revision=1",
		"file://archive/books/index.pdf",
	} {
		if localFileURL(raw) != nil {
			t.Errorf("expected unsupported file URL %q", raw)
		}
	}
	const literal = "file:///books/one%252Ftwo%20%23.pdf#page=7&part=one%2Ftwo"
	u := localFileURL(literal)
	if u == nil || u.Path != "/books/one%2Ftwo #.pdf" || u.String() != literal {
		t.Fatal("literal percent sequence or fragment changed")
	}
}

func TestInspectionExpiry(t *testing.T) {
	a, b := time.NewTimer(time.Hour), time.NewTimer(time.Hour)
	defer a.Stop()
	defer b.Stop()
	cache := inspectionCache{reports: map[string]inspection{
		"desk":   {id: "current", timer: a},
		"travel": {id: "other", timer: b},
	}}
	cache.forget("desk", "earlier")
	if len(cache.reports) != 2 {
		t.Fatal("a replaced inspection expired the new one")
	}
	cache.forget("desk", "")
	if len(cache.reports) != 1 || cache.reports["travel"].id != "other" || a.Stop() {
		t.Fatal("preparing a review should retire just the current profile's report and timer")
	}
	cache.forget("travel", "other")
	if len(cache.reports) != 0 || b.Stop() {
		t.Fatal("finished inspection still cached")
	}
}
