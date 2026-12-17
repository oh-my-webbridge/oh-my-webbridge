package bridge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"slices"
	"sync"
	"time"
)

type comparisons struct {
	mu   sync.Mutex
	jobs map[string]*reportJob
}
type reportJob struct {
	mu      sync.Mutex
	sides   [2]Command
	folders [2]string
	aliases [2]string
	id      string
	expires time.Time
	report  *migrationReport
	pairID  string
	matches []linkMatch
	closed  bool
	done    chan struct{}
}
type migrationRequest struct {
	Cmd         string
	Source      string
	Destination string
	Categories  []string
	Folders     []struct{ From, To string }
	ReportID    string
	PairID      string
	Offset      int
}

func (j *reportJob) call(ctx context.Context, s *Server, i int, stage string) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cmd := j.sides[i]
	cmd.stage = stage
	args, err := json.Marshal(map[string]any{
		"cmd": "compare", "reportId": j.id, "pairId": j.pairID,
		"source":      j.aliases[0] + " (" + j.sides[0].target.id + ")",
		"destination": j.aliases[1] + " (" + j.sides[1].target.id + ")",
		"folders":     []map[string]string{{"from": j.folders[0], "to": j.folders[1]}},
	})
	if err != nil {
		return nil, err
	}
	cmd.Args = args
	data, err := s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
	if cmd.expected == "" {
		s.Hub.mu.Lock()
		j.sides[i].expected = s.Hub.routes[cmd.Session].Generation
		s.Hub.mu.Unlock()
		if err == nil && j.sides[i].expected == "" {
			return nil, &Fault{"stale_session", "start the comparison again"}
		}
	}
	return data, err
}

// Each report belongs to the two connections that collected its approvals.
// A later connection cannot complete the old exchange.
func (j *reportJob) waitForEnd(s *Server) {
	timer := time.NewTimer(time.Until(j.expires))
	defer timer.Stop()
	select {
	case <-j.done:
		return
	case <-timer.C:
	case <-j.sides[0].target.closed:
	case <-j.sides[1].target.closed:
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	j.close(s)
}

func (j *reportJob) close(s *Server) {
	if j.closed {
		return
	}
	j.closed = true
	j.report = nil
	if j.done != nil {
		close(j.done)
	}
	s.migrations.mu.Lock()
	delete(s.migrations.jobs, j.id)
	s.migrations.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for i := range j.sides {
		if j.sides[i].expected != "" {
			_, _ = j.call(ctx, s, i, "migration_end")
		}
	}
	temp := j.sides[1]
	if temp.expected != "" {
		temp.Action = "close_session"
		temp.Args = json.RawMessage(`{}`)
		_, _ = s.Hub.CallResolved(ctx, temp.target.browser, temp)
	}
}

// Read the agreement only after both extensions confirm this use. Folder
// pairs have a fixed order, but a comparison can start on either side.
func (j *reportJob) loadMatches(s *Server) error {
	return s.bookmarks.pairs.change(s.Config.Dir, func(pairs map[string]folderPair) (bool, error) {
		pair := pairs[j.pairID]
		stale := &Fault{"stale_ref", "select the current sync pair and compare again"}
		if pair.ID != j.pairID || pair.Matches == nil || len(pair.Matches) > 2000 {
			return false, stale
		}
		first := 0
		if pair.Profiles[1] == j.sides[0].target.id {
			first = 1
		}
		for i, side := range j.sides {
			k := (first + i) % 2
			if pair.Profiles[k] != side.target.id || pair.Folders[k] != j.folders[i] {
				return false, stale
			}
		}
		seen := [2]map[string]bool{{}, {}}
		matches := slices.Clone(pair.Matches)
		for n, m := range matches {
			if m.Hash == "" {
				return false, stale
			}
			for side, id := range m.IDs {
				if id == "" || seen[side][id] {
					return false, stale
				}
				seen[side][id] = true
			}
			if first == 1 {
				matches[n].IDs = [2]string{m.IDs[1], m.IDs[0]}
			}
		}
		if j.report != nil && !slices.Equal(j.matches, matches) {
			return false, stale
		}
		j.matches = matches
		return false, nil
	})
}

func (s *Server) migration(ctx context.Context, cmd Command) (json.RawMessage, error) {
	var req migrationRequest
	dec := json.NewDecoder(bytes.NewReader(cmd.Args))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || !cmd.target.generations || len(req.PairID) > 256 {
		return nil, &Fault{"invalid_args", "choose a paired profile and a comparison scope"}
	}
	if req.ReportID == "" && req.Cmd == "compare" {
		if len(req.Categories) != 1 || req.Categories[0] != "bookmarks" || len(req.Folders) != 1 || req.Folders[0].From == "" || req.Folders[0].To == "" || req.Source == "" || req.Destination == "" || req.Offset != 0 {
			return nil, &Fault{"invalid_args", "select bookmarks and one folder in each profile"}
		}
		other := Command{Profile: req.Destination, Action: "migration", Session: "compare-" + rand.Text(), TimeoutMS: cmd.TimeoutMS}
		if _, err := s.Hub.pin(&other); err != nil {
			return nil, err
		}
		s.Hub.mu.Lock()
		source := s.Hub.profileID(req.Source)
		aliases := [2]string{s.Hub.profiles[cmd.target.id].Alias, s.Hub.profiles[other.target.id].Alias}
		s.Hub.mu.Unlock()
		if source != cmd.target.id || source == other.target.id || !other.target.generations {
			return nil, &Fault{"invalid_args", "choose the current profile as source and a different paired destination"}
		}
		release, err := s.bookmarks.reserve(source, other.target.id)
		if err != nil {
			return nil, err
		}
		defer release()
		j := &reportJob{id: rand.Text(), aliases: aliases, sides: [2]Command{cmd, other}, folders: [2]string{req.Folders[0].From, req.Folders[0].To}, expires: time.Now().Add(5 * time.Minute)}
		j.pairID = req.PairID
		j.mu.Lock()
		defer j.mu.Unlock()
		s.migrations.mu.Lock()
		if len(s.migrations.jobs) >= 8 {
			s.migrations.mu.Unlock()
			return nil, &Fault{"busy", "close another comparison"}
		}
		if s.migrations.jobs == nil {
			s.migrations.jobs = map[string]*reportJob{}
		}
		s.migrations.jobs[j.id] = j
		s.migrations.mu.Unlock()
		for i, stage := range []string{"migration_source", "migration_destination"} {
			if _, err := j.call(ctx, s, i, stage); err != nil {
				j.close(s)
				return nil, err
			}
		}
		j.done = make(chan struct{})
		go j.waitForEnd(s)
		return json.Marshal(map[string]any{"state": "approval_required", "reportId": j.id, "profiles": aliases, "expires": j.expires.UnixMilli()})
	}
	if (req.Cmd != "page" && req.Cmd != "cancel") || req.Source != "" || req.Destination != "" || len(req.Categories) > 0 || len(req.Folders) > 0 || req.Offset < 0 || req.PairID != "" {
		return nil, &Fault{"invalid_args", "select an existing comparison"}
	}
	s.migrations.mu.Lock()
	j := s.migrations.jobs[req.ReportID]
	s.migrations.mu.Unlock()
	stale := &Fault{"stale_ref", "request a new comparison in both profiles"}
	if j == nil {
		return nil, stale
	}
	if !j.mu.TryLock() {
		return nil, &Fault{"busy", "comparison in progress"}
	}
	defer j.mu.Unlock()
	if j.closed || cmd.Session != j.sides[0].Session || cmd.expected != j.sides[0].expected || cmd.target != j.sides[0].target {
		return nil, stale
	}
	if req.Cmd == "cancel" {
		j.close(s)
		return json.RawMessage(`{"state":"cancelled"}`), nil
	}
	check := func() error {
		for i := range j.sides {
			data, err := j.call(ctx, s, i, "migration_check")
			if err != nil {
				if fault(err).Code != "approval_required" {
					j.close(s)
				}
				return err
			}
			if j.pairID != "" {
				var approval struct{ UseMatches bool }
				if json.Unmarshal(data, &approval) != nil || !approval.UseMatches {
					j.close(s)
					return &Fault{"unsupported", "both profiles must confirm the use of saved matches"}
				}
			}
		}
		profiles := [2]string{j.sides[0].target.id, j.sides[1].target.id}
		if !time.Now().Before(j.expires) || s.Hub.bookmarkAliases(profiles) != j.aliases {
			j.close(s)
			return stale
		}
		return nil
	}
	if err := check(); err != nil {
		return nil, err
	}
	if j.report == nil || j.pairID != "" {
		release, err := s.bookmarks.reserve(j.sides[0].target.id, j.sides[1].target.id)
		if err != nil {
			return nil, err
		}
		defer release()
	}
	if j.pairID != "" {
		if err := j.loadMatches(s); err != nil {
			j.close(s)
			return nil, err
		}
	}
	if j.report == nil {
		var views [2]migrationView
		for i := range views {
			data, err := j.call(ctx, s, i, "migration_read")
			if err != nil {
				j.close(s)
				return nil, err
			}
			if len(data) > 8<<20 || json.Unmarshal(data, &views[i]) != nil || views[i].Rows == nil || len(views[i].Rows) > 5000 {
				j.close(s)
				return nil, &Fault{"invalid_reply", "invalid folder projection"}
			}
		}
		report := compareBookmarks(views, j.folders, [2]string{cmd.target.browser, j.sides[1].target.browser}, j.matches)
		report.ID = j.id
		report.Profiles = j.aliases
		report.Expires = j.expires.UnixMilli()
		if err := check(); err != nil {
			return nil, err
		}
		j.report = &report
	}
	return j.report.page(req.Offset)
}
func (s *Server) endComparisons(cmd Command) {
	s.migrations.mu.Lock()
	var pending []*reportJob
	for _, j := range s.migrations.jobs {
		if j.sides[0].Session == cmd.Session {
			pending = append(pending, j)
		}
	}
	s.migrations.mu.Unlock()
	for _, j := range pending {
		j.mu.Lock()
		if j.sides[0].expected == cmd.expected {
			j.close(s)
		}
		j.mu.Unlock()
	}
}
