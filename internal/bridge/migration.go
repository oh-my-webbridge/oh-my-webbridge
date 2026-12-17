package bridge

import "encoding/json"

type migrationEntry struct {
	ID       string
	ParentID string
	Kind     string
	URL      string
	Title    string
	Index    int
}
type migrationView struct {
	Rows     []migrationEntry
	Partial  bool
	Unstable bool
	Start    int64
	End      int64
}
type comparison struct {
	From   string   `json:"from,omitempty"`
	To     string   `json:"to,omitempty"`
	State  string   `json:"state"`
	Via    string   `json:"via,omitempty"`
	Fields []string `json:"fields,omitempty"`
}
type migrationReport struct {
	ID               string         `json:"reportId"`
	Category         string         `json:"category"`
	Profiles         [2]string      `json:"profiles"`
	Expires          int64          `json:"expires"`
	Read             [2][2]int64    `json:"observed"`
	Coverage         string         `json:"coverage"`
	SourceCount      int            `json:"sourceCount"`
	DestinationCount int            `json:"destinationCount"`
	Partial          [2]bool        `json:"partial"`
	Unstable         [2]bool        `json:"unstable"`
	Totals           map[string]int `json:"totals"`
	Items            []comparison   `json:"items"`
	Offset           int            `json:"offset"`
	Next             *int           `json:"next,omitempty"`
}

func (r migrationReport) page(offset int) (json.RawMessage, error) {
	if offset < 0 || offset > len(r.Items) {
		return nil, &Fault{"invalid_args", "select a report page"}
	}
	end := min(offset+50, len(r.Items))
	if end < len(r.Items) {
		r.Next = &end
	}
	r.Offset = offset
	r.Items = r.Items[offset:end]
	data, err := json.Marshal(r)
	if len(data) > 64<<10 {
		return nil, &Fault{"result_too_large", "report page exceeds 64 KiB"}
	}
	return data, err
}

type migrationKey struct{ parent, kind, value string }

func (row migrationEntry) key(parent, agreed string) migrationKey {
	if agreed != "" {
		return migrationKey{parent, "sync", agreed}
	}
	if row.Kind == "folder" {
		return migrationKey{parent, row.Kind, row.Title}
	}
	return migrationKey{parent, row.Kind, row.URL}
}

// Sync records refer to direct web links. A move out of either selected
// folder leaves that match out of the comparison.
func pairedLinks(views [2]migrationView, folders [2]string, matches []linkMatch) [2]map[string]string {
	var paired [2]map[string]string
	if len(matches) == 0 {
		return paired
	}
	var present [2]map[string]bool
	for i, v := range views {
		paired[i] = make(map[string]string)
		present[i] = make(map[string]bool)
		for _, row := range v.Rows {
			if row.ParentID == folders[i] && row.Kind == "link" {
				present[i][row.ID] = true
			}
		}
	}
	for _, match := range matches {
		a, b := match.IDs[0], match.IDs[1]
		if present[0][a] && present[1][b] {
			paired[0][a], paired[1][b] = a, a
		}
	}
	return paired
}

func compareBookmarks(views [2]migrationView, folders [2]string, browsers [2]string, saved []linkMatch) migrationReport {
	left, right := views[0].Rows, views[1].Rows
	r := migrationReport{Category: "bookmarks", SourceCount: len(left), DestinationCount: len(right), Coverage: "complete", Items: []comparison{}}
	for i, v := range views {
		r.Read[i] = [2]int64{v.Start, v.End}
		r.Partial[i] = v.Partial
		r.Unstable[i] = v.Unstable
		if v.Partial || v.Unstable {
			r.Coverage = "incomplete"
		}
	}
	if r.Coverage == "incomplete" {
		return r
	}
	r.Totals = map[string]int{"matched": 0, "different": 0, "unresolved": 0, "incompatible": 0, "missing": 0, "destinationOnly": 0, "destinationUnresolved": 0}
	add := func(row comparison) {
		r.Items = append(r.Items, row)
		r.Totals[row.State]++
	}
	paired := pairedLinks(views, folders, saved)
	counts := map[migrationKey]int{}
	for _, a := range left {
		counts[a.key(a.ParentID, paired[0][a.ID])]++
	}
	index := map[migrationKey][]migrationEntry{}
	for _, b := range right {
		k := b.key(b.ParentID, paired[1][b.ID])
		index[k] = append(index[k], b)
	}
	used := map[string]bool{}
	uncertain := map[string]bool{}
	// Parents precede children in each projection. Only a unique parent pair
	// establishes a path in the other browser.
	parents := map[string]string{folders[0]: folders[1]}
	absent := map[string]bool{}
	for _, a := range left {
		row := comparison{From: a.ID, State: "unresolved"}
		if a.Kind == "browser" && browsers[0] != browsers[1] {
			row.State = "incompatible"
		}
		if a.Kind == "folder" || a.Kind == "link" {
			parent, ok := parents[a.ParentID]
			agreed := paired[0][a.ID]
			matches := index[a.key(parent, agreed)]
			switch {
			case absent[a.ParentID]:
				row.State = "missing"
			case !ok:
			case len(matches) == 0:
				row.State = "missing"
			case len(matches) > 1 || counts[a.key(a.ParentID, agreed)] > 1:
				if uncertain[matches[0].ID] {
					break
				}
				for _, b := range matches {
					uncertain[b.ID] = true
				}
			default:
				b := matches[0]
				row.To = b.ID
				used[b.ID] = true
				if agreed != "" {
					row.Via = "sync"
				}
				if a.Kind == "folder" {
					parents[a.ID] = b.ID
				}
				if a.Title != b.Title {
					row.Fields = append(row.Fields, "title")
				}
				if a.URL != b.URL {
					row.Fields = append(row.Fields, "url")
				}
				if a.Index != b.Index {
					row.Fields = append(row.Fields, "order")
				}
				row.State = "matched"
				if len(row.Fields) > 0 {
					row.State = "different"
				}
			}
		}
		if a.Kind == "folder" && row.State == "missing" {
			absent[a.ID] = true
		}
		add(row)
	}
	for _, b := range right {
		if used[b.ID] {
			continue
		}
		state := "destinationOnly"
		if uncertain[b.ID] || uncertain[b.ParentID] || b.Kind != "folder" && b.Kind != "link" {
			state = "destinationUnresolved"
			uncertain[b.ID] = true
		}
		add(comparison{To: b.ID, State: state})
	}
	return r
}
