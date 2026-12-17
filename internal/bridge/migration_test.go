package bridge

import (
	"encoding/json"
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
	r := compareBookmarks(views, roots, browsers)
	if r.Totals["matched"] != 3 || r.Totals["unresolved"] != 1 || r.Totals["missing"] != 1 || r.Totals["destinationOnly"] != 1 {
		t.Fatal(r.Totals)
	}
	raw, err := r.page(0)
	if err != nil || !json.Valid(raw) || strings.Contains(string(raw), "edition") {
		t.Fatal("address exposed")
	}
	views[1].Rows = append(views[1].Rows, migrationEntry{ID: "z", ParentID: "b", Kind: "folder", Title: "News"})
	ambiguous := compareBookmarks(views, roots, browsers)
	if ambiguous.Totals["unresolved"] != 3 || ambiguous.Totals["destinationUnresolved"] != 3 {
		t.Fatal(ambiguous.Totals)
	}
	for i := range views {
		views[i].Partial = true
		if row := compareBookmarks(views, roots, browsers); row.Totals != nil || row.Coverage != "incomplete" {
			t.Fatal("partial scan reported totals")
		}
		views[i].Partial = false
		views[i].Unstable = true
		if row := compareBookmarks(views, roots, browsers); row.Totals != nil || row.Coverage != "incomplete" {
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
	r := compareBookmarks(views, roots, [2]string{Chrome, Firefox})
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
