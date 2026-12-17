package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func sampleFolder(id string, titles ...string) folderView {
	view := folderView{Revision: "r"}
	for i, title := range titles {
		view.Links = append(view.Links, bookmarkLink{ID: id + title, Title: title, URL: "https://example.org/" + title, Index: i})
	}
	return view
}
func TestFolderComparison(t *testing.T) {
	pair := folderPair{Folders: [2]string{"12", "firefox"}}
	original := [2]folderView{sampleFolder("a", "A", "B"), sampleFolder("b", "A", "C")}
	plan, err := compareFolders(pair, original, nil)
	if err != nil || len(plan.conflicts) != 0 {
		t.Fatalf("new links: %v %+v", err, plan)
	}
	for i, title := range []string{"C", "B"} {
		edits := plan.edits[i]
		if len(edits) != 1 || edits[0]["index"] != 2-i || edits[0]["title"] != title || edits[0]["parentId"] != pair.Folders[i] {
			t.Fatalf("order: %v", edits)
		}
	}
	views := [2]folderView{sampleFolder("a", "A", "B", "C"), sampleFolder("b", "A", "B", "C")}
	pair.Matches, err = agreement(views)
	if err != nil {
		t.Fatal(err)
	}
	plan, err = compareFolders(pair, views, nil)
	if err != nil || len(plan.edits[0])+len(plan.edits[1])+len(plan.conflicts) != 0 {
		t.Fatal("second sync must be empty")
	}
	views[1].Links[0].Title = "renamed"
	plan, err = compareFolders(pair, views, nil)
	if err != nil || len(plan.edits[0]) != 1 || plan.edits[0][0]["id"] != "aA" || plan.edits[0][0]["title"] != "renamed" {
		t.Fatalf("rename: %v %+v", err, plan)
	}
	views[0].Links[0].Title = "different"
	plan, err = compareFolders(pair, views, nil)
	if err != nil || len(plan.conflicts) != 1 || plan.conflicts[0].Reason != "different_values" {
		t.Fatalf("conflict: %v %+v", err, plan)
	}
	plan, err = compareFolders(pair, views, map[string]string{"aA": "first"})
	if err != nil || len(plan.edits[1]) != 1 || plan.edits[1][0]["title"] != "different" {
		t.Fatalf("choice: %v %+v", err, plan)
	}
	views[0].Links = views[0].Links[1:]
	plan, err = compareFolders(pair, views, nil)
	if err != nil || len(plan.conflicts) != 1 || plan.conflicts[0].Reason != "missing_or_moved" {
		t.Fatalf("deletion: %v %+v", err, plan)
	}
	if _, err = agreement(views); err == nil {
		t.Fatal("accepted a partial readback")
	}
}
func TestSyncBookmarkTitleAndURL(t *testing.T) {
	views := [2]folderView{sampleFolder("a", "A"), sampleFolder("b", "A")}
	matches, err := agreement(views)
	if err != nil {
		t.Fatal(err)
	}
	pair := folderPair{Matches: matches}
	views[1].Links[0].Title = "New chapter"
	views[1].Links[0].URL = "https://example.org/chapter#opening"
	changed := views[1].Links[0]
	check := func(decisions map[string]string) {
		t.Helper()
		plan, err := compareFolders(pair, views, decisions)
		if err != nil || len(plan.conflicts) != 0 || len(plan.edits[0]) != 1 || len(plan.edits[1]) != 0 {
			t.Fatalf("expected one edit on the first side: %v %+v", err, plan)
		}
		edit := plan.edits[0][0]
		if edit["op"] != "update" || edit["id"] != "aA" || edit["title"] != changed.Title || edit["url"] != changed.URL {
			t.Fatalf("incomplete update: %v", edit)
		}
	}
	check(nil)
	views[0].Links[0].Title = "Other chapter"
	plan, err := compareFolders(pair, views, nil)
	if err != nil || len(plan.conflicts) != 1 || plan.conflicts[0].Reason != "different_values" {
		t.Fatalf("expected a decision: %v %+v", err, plan)
	}
	check(map[string]string{"aA": "second"})
}

func TestDuplicateAndReorderedBookmarks(t *testing.T) {
	views := [2]folderView{sampleFolder("a", "A", "B"), sampleFolder("b", "B", "A")}
	plan, err := compareFolders(folderPair{}, views, nil)
	if err != nil || len(plan.conflicts) != 1 || plan.conflicts[0].Reason != "different_order" {
		t.Fatalf("order: %v %+v", err, plan)
	}
	views[1].Links[1].URL = views[1].Links[0].URL
	plan, err = compareFolders(folderPair{}, views, nil)
	if err != nil || len(plan.conflicts) != 1 || plan.conflicts[0].Reason != "duplicate" {
		t.Fatalf("duplicate: %v %+v", err, plan)
	}
	views[1].Links[1].URL += "#note"
	plan, err = compareFolders(folderPair{}, views, nil)
	if err != nil || len(plan.edits[0]) != 1 || len(plan.edits[1]) != 1 {
		t.Fatalf("fragment: %v %+v", err, plan)
	}
}
func TestPairStorageAndReservations(t *testing.T) {
	dir := t.TempDir()
	var b bookmarkJobs
	release, err := b.reserve("left", "right")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = b.reserve("third", "left"); err == nil {
		t.Fatal("concurrent write accepted")
	}
	third, err := b.reserve("third")
	if err != nil {
		t.Fatal("partial reservation retained")
	}
	third()
	release()
	view := sampleFolder("x", "one")
	matches, err := agreement([2]folderView{view, view})
	if err != nil {
		t.Fatal(err)
	}
	err = b.pairs.change(dir, func(pairs map[string]folderPair) (bool, error) {
		pairs["pair"] = folderPair{ID: "pair", Matches: matches}
		return true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "bookmark-pairs.json"))
	if err != nil || strings.Contains(string(data), "example.org") || !json.Valid(data) {
		t.Fatal("invalid private pair record")
	}
	err = b.pairs.change(dir, func(pairs map[string]folderPair) (bool, error) {
		if !slices.Equal(pairs["pair"].Matches, matches) {
			t.Fatal("missing saved matches")
		}
		return false, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
