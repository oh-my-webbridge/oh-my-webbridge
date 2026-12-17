package bridge

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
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
