package bridge

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
)

// Only local IDs and fingerprints survive a sync. Previews and addresses stay in memory.
type folderPair struct {
	ID       string      `json:"pairId"`
	Profiles [2]string   `json:"profiles"`
	Folders  [2]string   `json:"folders"`
	Matches  []linkMatch `json:"matches"`
}
type linkMatch struct {
	IDs  [2]string `json:"ids"`
	Hash string    `json:"hash"`
}
type bookmarkLink struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
	Index int    `json:"index"`
}

func (b bookmarkLink) hash() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(b.Title+"\x00"+b.URL)))
}

type folderView struct {
	Revision string         `json:"revision"`
	Links    []bookmarkLink `json:"links"`
	Skipped  int            `json:"skipped"`
}
type bookmarkConflict struct {
	ID     string          `json:"id"`
	Reason string          `json:"reason"`
	Links  [2]bookmarkLink `json:"links"`
}
type bookmarkEdit map[string]any
type syncPlan struct {
	edits     [2][]bookmarkEdit
	conflicts []bookmarkConflict
}

func compareFolders(pair folderPair, views [2]folderView, decisions map[string]string) (syncPlan, error) {
	plan := syncPlan{edits: [2][]bookmarkEdit{{}, {}}}
	// Use the last agreed IDs first. Exact addresses can identify new pairs only
	// when both sides have at most one unmatched occurrence.
	var byID [2]map[string]bookmarkLink
	var seen [2]map[string]bool
	var unique [2]map[string]bookmarkLink
	for i, v := range views {
		if len(v.Links) > 2000 || v.Revision == "" {
			return plan, &Fault{"invalid_result", "incomplete bookmark scan"}
		}
		byID[i] = map[string]bookmarkLink{}
		seen[i] = map[string]bool{}
		unique[i] = map[string]bookmarkLink{}
		for _, b := range v.Links {
			if b.ID == "" || b.URL == "" || byID[i][b.ID].ID != "" {
				return plan, &Fault{"invalid_result", "invalid bookmark record"}
			}
			byID[i][b.ID] = b
		}
	}
	matches := slices.Clone(pair.Matches)
	for _, m := range matches {
		for i, id := range m.IDs {
			seen[i][id] = true
		}
	}
	for i, v := range views {
		for _, b := range v.Links {
			if seen[i][b.ID] {
				continue
			}
			if _, dup := unique[i][b.URL]; dup {
				plan.conflicts = append(plan.conflicts, bookmarkConflict{ID: b.ID, Reason: "duplicate"})
			}
			unique[i][b.URL] = b
		}
	}
	for _, b := range views[0].Links {
		if seen[0][b.ID] {
			continue
		}
		if other, ok := unique[1][b.URL]; ok {
			matches = append(matches, linkMatch{IDs: [2]string{b.ID, other.ID}})
			seen[0][b.ID], seen[1][other.ID] = true, true
		}
	}
	if len(plan.conflicts) > 0 {
		return plan, nil
	}
	used := 0
	var common [2][]string
	for _, m := range matches {
		a, b := byID[0][m.IDs[0]], byID[1][m.IDs[1]]
		issue := bookmarkConflict{ID: m.IDs[0], Links: [2]bookmarkLink{a, b}}
		if a.ID == "" && b.ID == "" {
			continue
		}
		if a.ID == "" || b.ID == "" {
			issue.Reason = "missing_or_moved"
			plan.conflicts = append(plan.conflicts, issue)
			continue
		}
		if a.hash() == b.hash() {
			continue
		}
		source := -1
		switch {
		case m.Hash == a.hash():
			source = 1
		case m.Hash == b.hash():
			source = 0
		case decisions[issue.ID] == "first":
			source = 0
			used++
		case decisions[issue.ID] == "second":
			source = 1
			used++
		default:
			issue.Reason = "different_values"
			plan.conflicts = append(plan.conflicts, issue)
			continue
		}
		dst := 1 - source
		from, to := issue.Links[source], issue.Links[dst]
		if from.Title != to.Title && from.URL != to.URL {
			issue.Reason = "title_and_url_changed"
			plan.conflicts = append(plan.conflicts, issue)
		} else if from.Title != to.Title {
			plan.edits[dst] = append(plan.edits[dst], bookmarkEdit{"op": "rename", "id": to.ID, "title": from.Title})
		} else {
			plan.edits[dst] = append(plan.edits[dst], bookmarkEdit{"op": "update", "id": to.ID, "url": from.URL})
		}
	}
	if used != len(decisions) {
		return plan, &Fault{"invalid_args", "select a current conflict and choose first or second"}
	}
	if len(plan.conflicts) > 0 {
		return plan, nil
	}
	// The two sequences of agreed items must match. Within the gap between
	// anchors, put the first profile's new links before the second's.
	type gap struct {
		items []bookmarkLink
		index int
	}
	var gaps [2][]gap
	for i, v := range views {
		anchor := map[string]string{}
		for _, m := range matches {
			anchor[m.IDs[i]] = m.IDs[0]
		}
		gaps[i] = []gap{{}}
		for _, b := range v.Links {
			g := &gaps[i][len(gaps[i])-1]
			if key, ok := anchor[b.ID]; ok {
				common[i] = append(common[i], key)
				gaps[i] = append(gaps[i], gap{index: b.Index + 1})
			} else {
				g.items = append(g.items, b)
				if i == 0 {
					g.index = b.Index + 1
				}
			}
		}
	}
	if !slices.Equal(common[0], common[1]) {
		plan.conflicts = append(plan.conflicts, bookmarkConflict{Reason: "different_order"})
		return plan, nil
	}
	for i := range views {
		added := 0
		for pos, group := range gaps[1-i] {
			for _, b := range group.items {
				plan.edits[i] = append(plan.edits[i], bookmarkEdit{"op": "create", "parentId": pair.Folders[i], "title": b.Title, "url": b.URL, "index": gaps[i][pos].index + added})
				added++
			}
		}
		if len(plan.edits[i]) > 25 {
			return plan, &Fault{"result_too_large", "sync up to 25 edits per folder"}
		}
	}
	return plan, nil
}

func agreement(views [2]folderView) ([]linkMatch, error) {
	if len(views[0].Links) != len(views[1].Links) {
		return nil, &Fault{"stale_preview", "folder sizes differ after sync"}
	}
	result := make([]linkMatch, 0, len(views[0].Links))
	for i, a := range views[0].Links {
		b := views[1].Links[i]
		if a.ID == "" || b.ID == "" || a.hash() != b.hash() {
			return nil, &Fault{"stale_preview", "bookmarks differ after sync"}
		}
		result = append(result, linkMatch{IDs: [2]string{a.ID, b.ID}, Hash: a.hash()})
	}
	return result, nil
}

type pairStore struct{ mu sync.Mutex }

func (p *pairStore) change(dir string, update func(map[string]folderPair) (bool, error)) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if dir == "" {
		return &Fault{"storage_error", "a private configuration directory is required"}
	}
	path := filepath.Join(dir, "bookmark-pairs.json")
	pairs := map[string]folderPair{}
	f, err := os.Open(path)
	if err == nil {
		data, err := io.ReadAll(io.LimitReader(f, 8<<20+1))
		f.Close()
		if err != nil || len(data) > 8<<20 || json.Unmarshal(data, &pairs) != nil || pairs == nil {
			return &Fault{"storage_error", "cannot read bookmark pairs"}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	changed, err := update(pairs)
	if !changed || err != nil {
		return err
	}
	data, err := json.Marshal(pairs)
	if err != nil {
		return err
	}
	if len(pairs) > 32 || len(data) > 8<<20 {
		return &Fault{"busy", "remove an unused folder pair"}
	}
	return savePrivate(dir, path, data)
}

func savePrivate(dir, path string, data []byte) error {
	f, err := os.CreateTemp(dir, ".bookmarks-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
