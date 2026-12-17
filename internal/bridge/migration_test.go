package bridge

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestReportByFolder(t *testing.T) {
	roots := [2]string{"a", "b"}
	browsers := [2]string{Chrome, Firefox}
	views := [2]migrationView{}
	link := func(id, parent, address string) migrationEntry {
		return migrationEntry{ID: id, ParentID: parent, Kind: "link", URL: "https://example.org/?edition=1#" + address}
	}
	views[0].Rows = []migrationEntry{
		{ID: "x", ParentID: "a", Kind: "folder", Title: "News"},
		link("1", "x", "same"), link("2", "a", "same"), link("3", "a", "first"),
		{ID: "4", ParentID: "a", Kind: "unresolved"},
	}
	views[1].Rows = []migrationEntry{
		{ID: "y", ParentID: "b", Kind: "folder", Title: "News"},
		link("1", "y", "same"), link("2", "b", "same"), link("3", "b", "second"),
	}
	r := compareBookmarks(views, roots, browsers, nil)
	if r.Totals["matched"] != 3 || r.Totals["unresolved"] != 1 || r.Totals["missing"] != 1 || r.Totals["destinationOnly"] != 1 {
		t.Fatal(r.Totals)
	}
	raw, err := r.page(0)
	if err != nil || !json.Valid(raw) || strings.Contains(string(raw), "edition") {
		t.Fatal("address exposed")
	}
	views[1].Rows = append(views[1].Rows, migrationEntry{ID: "z", ParentID: "b", Kind: "folder", Title: "News"})
	ambiguous := compareBookmarks(views, roots, browsers, nil)
	if ambiguous.Totals["unresolved"] != 3 || ambiguous.Totals["destinationUnresolved"] != 3 {
		t.Fatal(ambiguous.Totals)
	}
	for i := range views {
		views[i].Partial = true
		if row := compareBookmarks(views, roots, browsers, nil); row.Totals != nil || row.Coverage != "incomplete" {
			t.Fatal("partial scan reported totals")
		}
		views[i].Partial = false
		views[i].Unstable = true
		if row := compareBookmarks(views, roots, browsers, nil); row.Totals != nil || row.Coverage != "incomplete" {
			t.Fatal("inconsistent reads reported totals")
		}
		views[i].Unstable = false
	}
}

func TestRepeatedBookmarksAcrossPages(t *testing.T) {
	roots := [2]string{"a", "b"}
	var views [2]migrationView
	for i, root := range roots {
		for n := range 5000 {
			views[i].Rows = append(views[i].Rows, migrationEntry{ID: strconv.Itoa(n), ParentID: root, Kind: "link", URL: "https://example.org/"})
		}
	}
	r := compareBookmarks(views, roots, [2]string{Chrome, Firefox}, nil)
	if r.Totals["unresolved"] != 5000 || r.Totals["destinationUnresolved"] != 5000 || len(r.Items) != 10000 {
		t.Fatal(r.Totals)
	}
	var last migrationReport
	data, err := r.page(9950)
	if err != nil || json.Unmarshal(data, &last) != nil || len(last.Items) != 50 || last.Next != nil {
		t.Fatal("invalid last page")
	}
	if _, err = r.page(10001); err == nil {
		t.Fatal("offset outside report accepted")
	}
}

func TestReportUsesOnlyCurrentLinksInTheApprovedPair(t *testing.T) {
	roots, browsers := [2]string{"a", "b"}, [2]string{Chrome, Firefox}
	const original = "https://example.org/guide#intro"
	views := [2]migrationView{
		{Rows: []migrationEntry{
			{ID: "4", ParentID: "a", Kind: "link", Title: "A", URL: original},
		}},
		{Rows: []migrationEntry{
			{ID: "copy", ParentID: "b", Kind: "link", Title: "A", URL: original},
			{ID: "guide", ParentID: "b", Kind: "link", Title: "B", URL: "https://example.org/guide#updates", Index: 1},
		}},
	}
	saved := []linkMatch{{IDs: [2]string{"4", "guide"}}}
	plain := compareBookmarks(views, roots, browsers, nil)
	if plain.Items[0].To != "copy" || plain.Items[0].Via != "" {
		t.Fatal(plain.Items)
	}
	report := compareBookmarks(views, roots, browsers, saved)
	row := report.Items[0]
	if row.To != "guide" || row.Via != "sync" || row.State != "different" || !slices.Equal(row.Fields, []string{"title", "url", "order"}) || report.Items[1].To != "copy" || report.Items[1].State != "destinationOnly" {
		t.Fatal(report.Items)
	}
	if data, err := report.page(0); err != nil || strings.Contains(string(data), "example.org") {
		t.Fatal("report disclosed the revised address")
	}
	views[1].Rows[1].ParentID = "other"
	moved := compareBookmarks(views, roots, browsers, saved)
	if moved.Items[0].Via != "" || moved.Items[0].To != "copy" {
		t.Fatal(moved.Items)
	}
	views[1].Rows[1].ParentID = "b"
	views[1].Rows[1].Kind = "unresolved"
	blocked := compareBookmarks(views, roots, browsers, saved)
	if blocked.Items[0].Via != "" || blocked.Items[1].State != "destinationUnresolved" {
		t.Fatal(blocked.Items)
	}
}

func TestReportRechecksTheSavedAgreement(t *testing.T) {
	var s Server
	s.Config.Dir = t.TempDir()
	pair := folderPair{
		ID:       "guides",
		Profiles: [2]string{"desk", "travel"},
		Folders:  [2]string{"books", "manuals"},
		Matches:  []linkMatch{{IDs: [2]string{"left", "right"}, Hash: "first"}},
	}
	save := func() {
		t.Helper()
		if err := s.bookmarks.pairs.change(s.Config.Dir, func(records map[string]folderPair) (bool, error) {
			records[pair.ID] = pair
			return true, nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	save()
	j := reportJob{pairID: pair.ID, folders: [2]string{"manuals", "books"}}
	j.sides[0].target = &link{id: "travel"}
	j.sides[1].target = &link{id: "desk"}
	if err := j.loadMatches(&s); err != nil || len(j.matches) != 1 || j.matches[0].IDs != [2]string{"right", "left"} {
		t.Fatal("reverse comparison lost the saved IDs")
	}
	j.report = &migrationReport{}
	if err := j.loadMatches(&s); err != nil {
		t.Fatal(err)
	}
	pair.Matches[0].Hash = "revised"
	save()
	if err := j.loadMatches(&s); err == nil || fault(err).Code != "stale_ref" {
		t.Fatal("reused an old report after sync")
	}
	j.report = nil
	pair.Matches = append(pair.Matches, linkMatch{IDs: [2]string{"another", "right"}, Hash: "second"})
	save()
	if err := j.loadMatches(&s); err == nil || fault(err).Code != "stale_ref" {
		t.Fatal("used a saved bookmark twice")
	}
}
